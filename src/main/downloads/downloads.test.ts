import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadChange, DownloadFile } from '../../shared/bridge';
import { DownloadManager, KEEP_FREE_BYTES } from './downloadManager';
import { appFilesFrom, filesFrom, keyFrom, pinFrom, profileIdFrom, textNameFrom } from './downloadRequests';
import { DownloadStore } from './downloadStore';
import { Downloads, downloadsFolder } from './downloads';
import { ProfilePins } from './profilePins';
import { SavedFiles } from './savedFiles';
import { zipOf } from './testZip';
import { ZipArchive } from './zipArchive';

const PROFILE = '11111111-2222-3333-4444-555555555555';
const OTHER = '99999999-2222-3333-4444-555555555555';
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const sound = Buffer.from(Array.from({ length: 200_000 }, (_, index) => index % 251));

let root: string;
let server: Server;
let origin: string;
let asked: IncomingMessage[];
let respond: (request: IncomingMessage, response: ServerResponse) => void;

function serveFile(body: Buffer, etag = '"one"') {
    return (request: IncomingMessage, response: ServerResponse) => {
        const from = request.headers['if-range'] === etag ? Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0) : 0;
        response.writeHead(from ? 206 : 200, {
            etag,
            'content-type': 'audio/mpeg',
            'content-length': body.length - from,
            ...(from ? { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` } : {}),
        });
        response.end(body.subarray(from));
    };
}

const file = (name = 'part-0.mp3', sizeBytes: number | null = sound.length): DownloadFile => ({ name, url: `/api/downloads/file/${name}`, sizeBytes, contentType: 'audio/mpeg' });

beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'vora-downloads-'));
    asked = [];
    respond = serveFile(sound);
    server = createServer((request, response) => {
        asked.push(request);
        respond(request, response);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function started(free: () => number = () => 100 * KEEP_FREE_BYTES) {
    const store = new DownloadStore(root, origin);
    const changes: DownloadChange[] = [];
    const manager = new DownloadManager({ store, origin, fetcher: fetch, freeBytes: () => Promise.resolve(free()), tell: change => changes.push(change), logger });
    manager.start();
    const state = (key = 'book-1') => manager.list(PROFILE).find(saved => saved.key === key);
    return { store, manager, changes, state };
}

const digest = (bytes: Buffer) => createHash('sha1').update(bytes).digest('hex');

describe('saving a download', () => {
    it('saves every file and remembers it after a restart', async () => {
        const { manager, state, store } = started();
        await manager.save(PROFILE, 'book-1', '{"title":"A"}', [file('part-0.mp3'), file('part-1.mp3', null)]);
        await vi.waitFor(() => expect(state()?.state).toBe('saved'));
        await manager.stop();
        const again = new DownloadStore(root, origin);
        const record = again.find(PROFILE, 'book-1');
        expect(record?.state).toBe('saved');
        expect(record && digest(readFileSync(again.pathOf(record, record.files[1])))).toBe(digest(sound));
        expect(store.usedBytes(PROFILE)).toBe(sound.length * 2);
        expect(again.of(OTHER)).toEqual([]);
    });

    it('goes on from where it stopped when the connection drops', async () => {
        respond = (_request, response) => {
            response.writeHead(200, { etag: '"one"', 'content-length': sound.length });
            response.write(sound.subarray(0, 80_000), () => setTimeout(() => response.destroy(), 30));
        };
        const { manager, state, store } = started();
        await manager.save(PROFILE, 'book-1', '', [file()]);
        await vi.waitFor(() => expect(state()).toMatchObject({ state: 'paused', hold: 'connection' }));
        respond = serveFile(sound);
        manager.resume(PROFILE, 'book-1');
        await vi.waitFor(() => expect(state()?.state).toBe('saved'));
        await manager.stop();
        expect(asked[1].headers.range).toMatch(/^bytes=\d+-$/);
        const record = store.find(PROFILE, 'book-1');
        expect(record && digest(readFileSync(store.pathOf(record, record.files[0])))).toBe(digest(sound));
    });

    it('starts the file again when it changed on the server', async () => {
        respond = (_request, response) => {
            response.writeHead(200, { etag: '"old"', 'content-length': sound.length });
            response.write(Buffer.alloc(50_000, 7), () => setTimeout(() => response.destroy(), 30));
        };
        const { manager, state, store } = started();
        await manager.save(PROFILE, 'book-1', '', [file()]);
        await vi.waitFor(() => expect(state()?.hold).toBe('connection'));
        respond = serveFile(sound, '"new"');
        manager.resume(PROFILE, 'book-1');
        await vi.waitFor(() => expect(state()?.state).toBe('saved'));
        await manager.stop();
        const record = store.find(PROFILE, 'book-1');
        expect(record && digest(readFileSync(store.pathOf(record, record.files[0])))).toBe(digest(sound));
    });

    it('asks for a new address when the old one ran out, and keeps what it has', async () => {
        respond = (_request, response) => { response.writeHead(404).end(); };
        const { manager, state } = started();
        await manager.save(PROFILE, 'book-1', '', [file()]);
        await vi.waitFor(() => expect(state()).toMatchObject({ state: 'paused', hold: 'address' }));
        respond = serveFile(sound);
        await manager.save(PROFILE, 'book-1', '', [{ ...file(), url: '/api/downloads/file/fresh' }]);
        await vi.waitFor(() => expect(state()?.state).toBe('saved'));
        await manager.stop();
        expect(asked.at(-1)?.url).toBe('/api/downloads/file/fresh');
    });

    it('keeps to the limit, and goes on when something is removed', async () => {
        const { manager, state } = started();
        await manager.setLimit(PROFILE, sound.length + 10);
        await manager.save(PROFILE, 'book-1', '', [file()]);
        await vi.waitFor(() => expect(state()?.state).toBe('saved'));
        await manager.save(PROFILE, 'book-2', '', [file()]);
        await vi.waitFor(() => expect(state('book-2')).toMatchObject({ state: 'paused', hold: 'limit' }));
        await manager.remove(PROFILE, 'book-1');
        await vi.waitFor(() => expect(state('book-2')?.state).toBe('saved'));
        await manager.stop();
        expect(state('book-1')).toBeUndefined();
    });

    it('leaves two gigabytes free on the disk', async () => {
        let free = KEEP_FREE_BYTES + 100;
        const { manager, state } = started(() => free);
        await manager.save(PROFILE, 'book-1', '', [file()]);
        await vi.waitFor(() => expect(state()).toMatchObject({ state: 'paused', hold: 'device-space' }));
        expect(asked).toHaveLength(0);
        free = KEEP_FREE_BYTES * 2;
        manager.resume(PROFILE, 'book-1');
        await vi.waitFor(() => expect(state()?.state).toBe('saved'));
        await manager.stop();
    });

    it('stays paused when the person paused it in the middle', async () => {
        respond = (_request, response) => {
            response.writeHead(200, { etag: '"one"', 'content-length': sound.length });
            response.write(sound.subarray(0, 50_000));
        };
        const { manager, state, store } = started();
        await manager.save(PROFILE, 'book-1', '', [file()]);
        await vi.waitFor(() => expect(state()?.savedBytes).toBe(50_000));
        await manager.pause(PROFILE, 'book-1');
        expect(state()).toMatchObject({ state: 'paused', hold: 'person' });
        await manager.setLimit(PROFILE, null);
        expect(state()?.state).toBe('paused');
        await manager.remove(PROFILE, 'book-1');
        await manager.stop();
        expect(store.all()).toEqual([]);
    });

    it('takes only pictures, sound and video from another site', async () => {
        respond = (_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }).end('<p>'); };
        const { manager, state } = started();
        await manager.save(PROFILE, 'book-1', '', [{ name: 'cover', url: `${origin}/cover`, sizeBytes: null, contentType: null }]);
        await vi.waitFor(() => expect(state()?.state).toBe('failed'));
        await manager.stop();
    });
});

describe('opening a saved book', () => {
    const archive = zipOf({
        'manifest.json': { body: JSON.stringify({ readingOrder: [{ href: 'content/one%20a.xhtml', type: 'application/xhtml+xml' }], resources: [{ href: 'content/odd.bin', type: 'font/woff2' }] }) },
        'content/one a.xhtml': { body: '<html>é</html>' },
        'content/odd.bin': { body: 'font' },
        'content/sound.mp3': { body: sound, isStored: true },
    });

    async function saved() {
        respond = serveFile(archive);
        const { manager, state, store } = started();
        await manager.save(PROFILE, 'book-1', '', [file('book.zip', archive.length)]);
        await vi.waitFor(() => expect(state()?.state).toBe('saved'));
        await manager.stop();
        return new SavedFiles(store);
    }

    it('reads the pages from the package with their own types and no scripts', async () => {
        const files = await saved();
        const page = await files.answer(`/vora-saved/${PROFILE}/book-1/book.zip/content/one%20a.xhtml`, null);
        expect(page.headers.get('content-type')).toBe('application/xhtml+xml');
        expect(page.headers.get('content-security-policy')).toContain("sandbox; default-src 'none'");
        expect(await page.text()).toBe('<html>é</html>');
        expect((await files.answer(`/vora-saved/${PROFILE}/book-1/book.zip/content/odd.bin`, null)).headers.get('content-type')).toBe('font/woff2');
    });

    it('answers a range inside the package and of a whole file', async () => {
        const files = await saved();
        const inside = await files.answer(`/vora-saved/${PROFILE}/book-1/book.zip/content/sound.mp3`, 'bytes=1000-1999');
        expect(inside.status).toBe(206);
        expect(inside.headers.get('content-range')).toBe(`bytes 1000-1999/${sound.length}`);
        expect(digest(Buffer.from(await inside.arrayBuffer()))).toBe(digest(sound.subarray(1000, 2000)));
        const tail = await files.answer(`/vora-saved/${PROFILE}/book-1/book.zip`, 'bytes=-22');
        expect(digest(Buffer.from(await tail.arrayBuffer()))).toBe(digest(archive.subarray(-22)));
        expect((await files.answer(`/vora-saved/${PROFILE}/book-1/book.zip`, `bytes=${archive.length}-`)).status).toBe(416);
    });

    it('finds nothing for another profile, a missing page or a way out of the package', async () => {
        const files = await saved();
        for (const path of [`${OTHER}/book-1/book.zip`, `${PROFILE}/book-1/book.zip/content/none`, `${PROFILE}/book-1/book.zip/..%2f..%2fdownload.json`, `${PROFILE}/book-1/..%2fdownload.json`, `${PROFILE}/book-1/%E0%A4%A`, '']) {
            expect((await files.answer(`/vora-saved/${path}`, null)).status).toBe(404);
        }
    });

    it('says so when a package is damaged', async () => {
        const path = join(root, 'broken.zip');
        writeFileSync(path, 'not a zip at all');
        await expect(ZipArchive.open(path)).rejects.toThrow('not an archive');
    });
});

describe('opening Vora without the server', () => {
    it('serves the saved pages and downloads on the server address until it is back', async () => {
        const handlers = new Map<string, (request: Request) => Promise<Response>>();
        respond = (request, response) => {
            if (request.url?.startsWith('/api/')) return serveFile(sound)(request, response);
            const body = request.url === '/' ? '<html>Vora</html>' : 'code';
            response.writeHead(200, { 'content-type': request.url === '/' ? 'text/html' : 'text/javascript', 'content-security-policy': "object-src 'none'" }).end(body);
        };
        const passOn = vi.fn(() => Promise.resolve(new Response('elsewhere')));
        const downloads = new Downloads({
            root, fetcher: fetch, passOn, tell: () => undefined,
            logger: logger as never,
            schemes: { handle: (scheme, handler) => handlers.set(scheme, handler), unhandle: scheme => handlers.delete(scheme) },
        });
        await downloads.open(origin);
        downloads.startSaving();
        expect(downloads.goOffline()).toBe(false);
        const { app, manager } = downloads.current();
        await app.save(origin, ['/assets/index.js'], fetch);
        expect(downloads.goOffline()).toBe(false);
        await manager.save(PROFILE, 'book-1', '', [file()]);
        await vi.waitFor(() => expect(manager.list(PROFILE)[0].state).toBe('saved'));

        expect(downloads.goOffline()).toBe(true);
        const ask = (path: string, init?: RequestInit) => handlers.get('http')!(new Request(new URL(path, origin), init));
        const page = await ask('/downloads');
        expect(await page.text()).toBe('<html>Vora</html>');
        expect(page.headers.get('content-security-policy')).toBe("object-src 'none'");
        expect(await (await ask('/assets/index.js')).text()).toBe('code');
        expect((await ask('/assets/gone.js')).status).toBe(404);
        expect((await ask('/api/books/1')).status).toBe(503);
        expect((await ask('/downloads', { method: 'POST' })).status).toBe(503);
        expect((await ask(`/vora-saved/${PROFILE}/book-1/part-0.mp3`, { headers: { range: 'bytes=0-9' } })).status).toBe(206);
        expect(await (await ask('http://elsewhere.test/a.png')).text()).toBe('elsewhere');
        const saved = `${origin}/vora-saved/${PROFILE}/book-1/part-0.mp3`;
        expect(readFileSync(downloads.playerAddress(saved))).toEqual(sound);
        for (const other of [`${origin}/api/streaming/play/1`, `${origin}/vora-saved/${PROFILE}/book-1/gone.mp3`, `${origin}/vora-saved/${PROFILE}/book-2/part-0.mp3`, 'http://elsewhere.test/vora-saved/a/b/c']) {
            expect(downloads.playerAddress(other)).toBe(other);
        }
        downloads.goOnline();
        expect(handlers.size).toBe(0);
        await downloads.open(null);
    });
});

describe('the profile PIN without the server', () => {
    it('keeps no PIN in the clear, and waits longer after every five wrong tries', async () => {
        let now = 1_000_000;
        const pins = new ProfilePins(root, () => now);
        expect(await pins.check(PROFILE, '1234')).toEqual({ kind: 'unknown' });
        await pins.remember(PROFILE, '1234');
        expect(readFileSync(join(root, 'pins.json'), 'utf8')).not.toContain('1234"');
        expect(await pins.check(PROFILE, '1234')).toEqual({ kind: 'right' });
        for (let i = 0; i < 4; i++) expect(await pins.check(PROFILE, '0000')).toEqual({ kind: 'wrong', waitSeconds: 0 });
        expect(await pins.check(PROFILE, '0000')).toEqual({ kind: 'wrong', waitSeconds: 60 });
        expect(await new ProfilePins(root, () => now).check(PROFILE, '1234')).toEqual({ kind: 'wait', waitSeconds: 60 });
        now += 61_000;
        expect(await pins.check(PROFILE, '1234')).toEqual({ kind: 'right' });
        await pins.remember(PROFILE, null);
        expect(await pins.check(PROFILE, '1234')).toEqual({ kind: 'unknown' });
    }, 60_000);
});

describe('what the page may ask for', () => {
    it('takes addresses under the server’s API and covers and episodes from other sites, never from the home network over http', () => {
        expect(filesFrom([{ ...file() }], origin)[0].url).toBe('/api/downloads/file/part-0.mp3');
        expect(filesFrom([{ ...file(), url: 'https://covers.example.com/a.jpg' }], origin)[0].url).toBe('https://covers.example.com/a.jpg');
        expect(filesFrom([{ ...file(), url: 'http://talk.example.com/1.mp3' }], origin)[0].url).toBe('http://talk.example.com/1.mp3');
        for (const url of ['http://localhost/a.mp3', 'http://nas/a.mp3', 'http://nas.local/a.mp3', 'http://0x7f.1/a.mp3', 'http://[::1]/a.mp3', 'file:///C:/secret', '//evil.example.com/api/a', '/api/../admin', 'http://10.0.0.1/a.jpg', '/other', 'https://me:pw@evil.example.com/a']) {
            expect(() => filesFrom([{ ...file(), url }], origin), url).toThrow();
        }
    });

    it('refuses names that could leave the folder', () => {
        for (const name of ['../a', 'a/b', 'a\\b', '', 'con', '.hidden']) {
            expect(() => filesFrom([{ ...file(), name }], origin), name).toThrow();
            expect(() => keyFrom(name), name).toThrow();
            expect(() => textNameFrom(name), name).toThrow();
        }
        expect(() => profileIdFrom('..')).toThrow();
        expect(() => filesFrom([{ ...file() }, { ...file() }], origin)).toThrow();
        expect(() => pinFrom('12a4')).toThrow();
        expect(() => appFilesFrom(['/assets/../../a.js'])).toThrow();
        expect(() => appFilesFrom(['/api/users'])).toThrow();
        expect(appFilesFrom(['/assets/a-1_b.js'])).toEqual(['/assets/a-1_b.js']);
    });

    it('keeps texts per profile and per download', () => {
        const store = new DownloadStore(root, origin);
        store.writeText(null, null, 'profiles.json', '[]');
        store.writeText(PROFILE, null, 'progress.json', '[1]');
        expect(store.readText(null, null, 'profiles.json')).toBe('[]');
        expect(store.readText(PROFILE, null, 'progress.json')).toBe('[1]');
        expect(store.readText(OTHER, null, 'progress.json')).toBeNull();
        expect(() => store.writeText(PROFILE, 'book-1', 'answers.json', '{}')).toThrow();
    });
});

it('forgets the texts and the PIN of whoever is removed', async () => {
    const store = new DownloadStore(root, origin);
    store.writeText(PROFILE, null, 'progress.json', '{}');
    store.writeText(OTHER, null, 'progress.json', '{}');
    store.writeText(null, null, 'device.json', '{}');
    const pins = new ProfilePins(root);
    await pins.remember(PROFILE, '1234');

    store.removeProfile(PROFILE);
    expect(store.readText(PROFILE, null, 'progress.json')).toBeNull();
    expect(store.readText(OTHER, null, 'progress.json')).toBe('{}');

    store.removeAll();
    pins.forgetAll();
    expect([store.readText(OTHER, null, 'progress.json'), store.readText(null, null, 'device.json')]).toEqual([null, null]);
    expect(await new ProfilePins(root).check(PROFILE, '1234')).toEqual({ kind: 'unknown' });
});

it('keeps downloads on this computer, outside the folder that roams', () => {
    expect(downloadsFolder('win32', 'Vora', { LOCALAPPDATA: 'L' }, 'H', (...parts) => parts.join('/'))).toBe('L/Vora/downloads');
    expect(downloadsFolder('linux', 'Vora', {}, 'H', (...parts) => parts.join('/'))).toBe('H/.local/share/Vora/downloads');
    expect(existsSync(root)).toBe(true);
});
