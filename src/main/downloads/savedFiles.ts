import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import type { JsonValue } from '../values';
import { isRecord } from '../values';
import type { DownloadRecord, DownloadStore, StoredFile } from './downloadStore';
import { ZipArchive } from './zipArchive';

export const SAVED_PREFIX = '/vora-saved/';
export const SAVED_POLICY = "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; font-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const MAX_MANIFEST = 32 * 1024 * 1024;
const OPEN_ARCHIVES = 8;

const TYPES: Record<string, string> = {
    json: 'application/json', xhtml: 'application/xhtml+xml', html: 'text/html', htm: 'text/html', css: 'text/css', svg: 'image/svg+xml',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp',
    woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'video/mp4',
    ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', vtt: 'text/vtt',
};

interface Package {
    archive: ZipArchive;
    types: ReadonlyMap<string, string>;
}

interface Body {
    size: number;
    contentType: string;
    canSkip: boolean;
    read: (start: number, end: number) => Promise<Readable>;
}

function decoded(text: string): string | null {
    try {
        return decodeURIComponent(text);
    } catch {
        return null;
    }
}

function typesIn(manifest: JsonValue, types: Map<string, string>): void {
    if (Array.isArray(manifest)) {
        for (const item of manifest) typesIn(item, types);
        return;
    }
    if (!isRecord(manifest)) return;
    if (typeof manifest.href === 'string' && typeof manifest.type === 'string') {
        const path = decoded(manifest.href.split(/[?#]/)[0]);
        if (path) types.set(path, manifest.type);
    }
    for (const value of Object.values(manifest)) if (typeof value === 'object') typesIn(value, types);
}

async function packageAt(path: string): Promise<Package> {
    const archive = await ZipArchive.open(path);
    const types = new Map<string, string>();
    const manifest = archive.entry('manifest.json');
    if (manifest && manifest.size <= MAX_MANIFEST) typesIn(JSON.parse(await text(await archive.read(manifest))), types);
    return { archive, types };
}

export class SavedFiles {
    private readonly store: DownloadStore;
    private readonly packages = new Map<string, Promise<Package>>();

    constructor(store: DownloadStore) {
        this.store = store;
    }

    async answer(path: string, range: string | null): Promise<Response> {
        const body = await this.find(path.slice(SAVED_PREFIX.length).split('/'));
        if (!body) return new Response(null, { status: 404 });
        const headers: Record<string, string> = {
            'Content-Type': body.contentType,
            'Content-Security-Policy': SAVED_POLICY,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
            ...(body.canSkip ? { 'Accept-Ranges': 'bytes' } : {}),
        };
        if (body.size === 0) return new Response('', { headers });
        const wanted = body.canSkip && range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
        if (!wanted || (!wanted[1] && !wanted[2])) {
            return new Response(Readable.toWeb(await body.read(0, body.size - 1)) as ReadableStream, { headers: { ...headers, 'Content-Length': String(body.size) } });
        }
        const start = wanted[1] ? Number(wanted[1]) : Math.max(0, body.size - Number(wanted[2]));
        const end = wanted[1] && wanted[2] ? Math.min(Number(wanted[2]), body.size - 1) : body.size - 1;
        if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${body.size}` } });
        return new Response(Readable.toWeb(await body.read(start, end)) as ReadableStream, {
            status: 206,
            headers: { ...headers, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${body.size}` },
        });
    }

    pathOf(address: string): string | null {
        const [profileId, key, name, ...inside] = address.slice(SAVED_PREFIX.length).split('/');
        return inside.length === 0 ? this.saved(profileId, key, name)?.path ?? null : null;
    }

    private saved(profileId: string, key: string, encodedName?: string): { record: DownloadRecord; file: StoredFile; path: string } | null {
        const name = decoded(encodedName ?? '');
        const record = this.store.find(profileId, key);
        const file = record?.state === 'saved' ? record.files.find(each => each.name === name) : undefined;
        return record && file ? { record, file, path: this.store.pathOf(record, file) } : null;
    }

    private async find([profileId, key, encodedName, ...inside]: string[]): Promise<Body | null> {
        const saved = this.saved(profileId, key, encodedName);
        if (!saved) return null;
        const { record, file, path } = saved;
        if (inside.length === 0) {
            const { size } = await stat(path);
            return { size, contentType: file.contentType ?? 'application/octet-stream', canSkip: true, read: (start, end) => Promise.resolve(createReadStream(path, { start, end })) };
        }
        const entryName = decoded(inside.join('/'));
        if (!entryName) return null;
        const { archive, types } = await this.packageOf(path, `${path}|${file.etag ?? ''}|${record.addedAt}`);
        const entry = archive.entry(entryName);
        if (!entry) return null;
        const ending = entryName.slice(entryName.lastIndexOf('.') + 1).toLowerCase();
        const contentType = types.get(entryName) ?? types.get(entryName.replace(/^content\//, '')) ?? TYPES[ending] ?? 'application/octet-stream';
        return { size: entry.size, contentType, canSkip: archive.canSkipInto(entry), read: (start, end) => archive.read(entry, start, end) };
    }

    private packageOf(path: string, id: string): Promise<Package> {
        const open = this.packages.get(id);
        if (open) return open;
        const opening = packageAt(path);
        opening.catch(() => this.packages.delete(id));
        this.packages.set(id, opening);
        for (const oldest of this.packages.keys()) {
            if (this.packages.size <= OPEN_ARCHIVES) break;
            this.packages.delete(oldest);
        }
        return opening;
    }
}
