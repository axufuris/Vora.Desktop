import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { readJson, writeJson } from '../jsonFile';
import type { JsonValue } from '../values';
import { isRecord } from '../values';
import type { TransferFetcher } from './fileTransfer';

const PAGE = '/';
const LIST = 'app.json';
const AT_ONCE = 6;

interface AppFile {
    file: string;
    contentType: string;
    policy: string | null;
}

interface SavedVersion {
    folder: string;
    files: Record<string, AppFile>;
}

function versionFrom(value: JsonValue): SavedVersion | null {
    if (!isRecord(value) || typeof value.folder !== 'string' || !/^[0-9a-f]{16}$/.test(value.folder) || !isRecord(value.files)) return null;
    const files: Record<string, AppFile> = {};
    for (const [path, entry] of Object.entries(value.files)) {
        if (!isRecord(entry) || typeof entry.file !== 'string' || !/^[0-9a-f]{40}$/.test(entry.file) || typeof entry.contentType !== 'string') return null;
        files[path] = { file: entry.file, contentType: entry.contentType, policy: typeof entry.policy === 'string' ? entry.policy : null };
    }
    return files[PAGE] ? { folder: value.folder, files } : null;
}

const digest = (text: string | Buffer): string => createHash('sha1').update(text).digest('hex');

export class SavedApp {
    private readonly folder: string;
    private version: SavedVersion | null;
    private saving: Promise<void> | null = null;

    constructor(serverFolder: string) {
        this.folder = join(serverFolder, 'app');
        const version = readJson(join(this.folder, LIST), versionFrom, null);
        this.version = version && existsSync(join(this.folder, version.folder)) ? version : null;
    }

    get isReady(): boolean {
        return this.version !== null;
    }

    save(origin: string, paths: string[], fetcher: TransferFetcher): Promise<void> {
        this.saving ??= this.fetchVersion(origin, paths, fetcher).finally(() => { this.saving = null; });
        return this.saving;
    }

    async answer(path: string): Promise<Response | null> {
        const version = this.version;
        if (!version) return null;
        const isPage = !/\.[a-z0-9]+$/i.test(path);
        const entry = version.files[path] ?? (isPage ? version.files[PAGE] : undefined);
        if (!entry) return null;
        const file = join(this.folder, version.folder, entry.file);
        const { size } = await stat(file);
        return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
            headers: {
                'Content-Type': entry.contentType,
                'Content-Length': String(size),
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff',
                ...(entry.policy ? { 'Content-Security-Policy': entry.policy } : {}),
            },
        });
    }

    private async fetchVersion(origin: string, paths: string[], fetcher: TransferFetcher): Promise<void> {
        const fetchFile = async (path: string) => {
            const response = await fetcher(`${origin}${path}`, { signal: AbortSignal.timeout(60_000), headers: {}, redirect: 'error' });
            if (!response.ok) throw new Error(`The server answered ${response.status} for ${path}.`);
            return { body: Buffer.from(await response.arrayBuffer()), contentType: response.headers.get('content-type') ?? 'application/octet-stream', policy: response.headers.get('content-security-policy') };
        };
        const page = await fetchFile(PAGE);
        const name = digest(Buffer.concat([page.body, Buffer.from([...paths].sort().join('\n'))])).slice(0, 16);
        if (this.version?.folder === name) return;

        const folder = join(this.folder, name);
        rmSync(folder, { recursive: true, force: true });
        mkdirSync(folder, { recursive: true });
        const files: Record<string, AppFile> = {};
        const keep = (path: string, { body, contentType, policy }: typeof page) => {
            const file = digest(path);
            writeFileSync(join(folder, file), body);
            files[path] = { file, contentType, policy };
        };
        keep(PAGE, page);
        const left = paths.filter(path => path !== PAGE);
        await Promise.all(Array.from({ length: AT_ONCE }, async () => {
            for (let path = left.shift(); path !== undefined; path = left.shift()) keep(path, await fetchFile(path));
        }));
        this.version = { folder: name, files };
        writeJson(join(this.folder, LIST), { folder: name, files: Object.fromEntries(Object.entries(files).map(([path, entry]) => [path, { ...entry }])) });
        for (const old of readdirSync(this.folder)) {
            if (old !== name && old !== LIST) rmSync(join(this.folder, old), { recursive: true, force: true });
        }
    }
}
