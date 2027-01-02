import { createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type TransferFetcher = (url: string, init: { signal: AbortSignal; headers: Record<string, string>; redirect: 'error' | 'follow' }) => Promise<Response>;

export interface TransferRequest {
    url: string;
    path: string;
    etag: string | null;
    sizeBytes: number | null;
    isElsewhere: boolean;
    signal: AbortSignal;
    onStart: (etag: string | null, contentType: string | null) => void;
    onBytes: (count: number) => void;
}

export type TransferResult = { kind: 'done' } | { kind: 'address' } | { kind: 'connection' } | { kind: 'refused'; status: number };

const EXPIRED = new Set([401, 403, 404, 410]);
const MEDIA = /^((image|audio|video)\/|(application|binary)\/octet-stream)/i;
const TRY_LATER = new Set([408, 429, 500, 502, 503, 504]);

export class DiskFull extends Error {}

async function sizeOf(path: string): Promise<number> {
    try {
        return (await stat(path)).size;
    } catch {
        return 0;
    }
}

export async function transferFile(request: TransferRequest, fetcher: TransferFetcher): Promise<TransferResult> {
    const { path, signal, sizeBytes } = request;
    await mkdir(dirname(path), { recursive: true });
    const have = request.etag ? await sizeOf(path) : 0;
    if (have > 0 && have === sizeBytes) return { kind: 'done' };

    let response: Response;
    try {
        response = await fetcher(request.url, {
            signal,
            redirect: request.isElsewhere ? 'follow' : 'error',
            headers: have > 0 && request.etag ? { Range: `bytes=${have}-`, 'If-Range': request.etag } : {},
        });
    } catch (error: unknown) {
        if (signal.aborted) throw error;
        return { kind: 'connection' };
    }
    if (response.status === 416) {
        await rm(path, { force: true });
        return { kind: 'connection' };
    }
    if (EXPIRED.has(response.status)) return { kind: 'address' };
    if (TRY_LATER.has(response.status)) return { kind: 'connection' };
    if (!response.ok || !response.body) return { kind: 'refused', status: response.status };

    const contentType = response.headers.get('content-type');
    if (request.isElsewhere && !MEDIA.test(contentType ?? '')) return { kind: 'refused', status: response.status };

    const goesOn = response.status === 206 && response.headers.get('content-range')?.startsWith(`bytes ${have}-`) === true;
    if (response.status === 206 && !goesOn) {
        await rm(path, { force: true });
        return { kind: 'connection' };
    }
    request.onStart(response.headers.get('etag'), contentType);
    const expected = Number(response.headers.get('content-length') ?? NaN) + (goesOn ? have : 0);

    const disk = createWriteStream(path, { flags: goesOn ? 'a' : 'w' });
    const body = Readable.fromWeb(response.body);
    const lost = { isLost: false };
    body.on('error', () => { lost.isLost = true; });
    body.on('data', (piece: Buffer) => request.onBytes(piece.length));
    try {
        await pipeline(body, disk, { signal });
    } catch (error: unknown) {
        if (signal.aborted) throw error;
        if (lost.isLost) return { kind: 'connection' };
        throw error instanceof Error && 'code' in error && error.code === 'ENOSPC' ? new DiskFull() : error;
    }
    const saved = await sizeOf(path);
    return Number.isFinite(expected) && response.headers.get('content-encoding') === null && saved !== expected ? { kind: 'connection' } : { kind: 'done' };
}
