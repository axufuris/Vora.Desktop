import { createReadStream } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { createInflateRaw } from 'node:zlib';

const END_SIGNATURE = 0x06054b50;
const END64_LOCATOR_SIGNATURE = 0x07064b50;
const END64_SIGNATURE = 0x06064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_SIZE = 22;
const LONGEST_COMMENT = 65_535;
const MAX_DIRECTORY = 64 * 1024 * 1024;
const STORED = 0;
const DEFLATED = 8;
const ENCRYPTED = 1;
const NEEDS_64 = 0xffffffff;

export interface ZipEntry {
    size: number;
    packedSize: number;
    method: number;
    offset: number;
}

export class UnreadableArchive extends Error {}

async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, position);
    if (bytesRead < length) throw new UnreadableArchive('The saved file is cut off.');
    return buffer;
}

async function directoryOf(file: FileHandle): Promise<Buffer> {
    const { size } = await file.stat();
    const tailLength = Math.min(size, END_SIZE + LONGEST_COMMENT);
    const tail = await readAt(file, size - tailLength, tailLength);
    let end = tail.length - END_SIZE;
    while (end >= 0 && tail.readUInt32LE(end) !== END_SIGNATURE) end--;
    if (end < 0) throw new UnreadableArchive('The saved file is not an archive.');
    let length = tail.readUInt32LE(end + 12);
    let offset = tail.readUInt32LE(end + 16);
    const locator = end - 20;
    if ((length === NEEDS_64 || offset === NEEDS_64) && locator >= 0 && tail.readUInt32LE(locator) === END64_LOCATOR_SIGNATURE) {
        const end64 = await readAt(file, Number(tail.readBigUInt64LE(locator + 8)), 56);
        if (end64.readUInt32LE(0) !== END64_SIGNATURE) throw new UnreadableArchive('The saved file is damaged.');
        length = Number(end64.readBigUInt64LE(40));
        offset = Number(end64.readBigUInt64LE(48));
    }
    if (length > MAX_DIRECTORY || offset + length > size) throw new UnreadableArchive('The saved file is damaged.');
    return readAt(file, offset, length);
}

function withSizes64(entry: ZipEntry, extra: Buffer): ZipEntry {
    for (let at = 0; at + 4 <= extra.length;) {
        const id = extra.readUInt16LE(at);
        const length = extra.readUInt16LE(at + 2);
        if (id === 1) {
            let next = at + 4;
            const take = (value: number): number => {
                if (value !== NEEDS_64 || next + 8 > extra.length) return value;
                next += 8;
                return Number(extra.readBigUInt64LE(next - 8));
            };
            return { ...entry, size: take(entry.size), packedSize: take(entry.packedSize), offset: take(entry.offset) };
        }
        at += 4 + length;
    }
    return entry;
}

function entriesOf(directory: Buffer): Map<string, ZipEntry> {
    const entries = new Map<string, ZipEntry>();
    for (let at = 0; at + 46 <= directory.length && directory.readUInt32LE(at) === CENTRAL_SIGNATURE;) {
        const flags = directory.readUInt16LE(at + 8);
        const method = directory.readUInt16LE(at + 10);
        const nameLength = directory.readUInt16LE(at + 28);
        const extraLength = directory.readUInt16LE(at + 30);
        const commentLength = directory.readUInt16LE(at + 32);
        const nameEnd = at + 46 + nameLength;
        const name = directory.toString('utf8', at + 46, nameEnd);
        const readable = (flags & ENCRYPTED) === 0 && (method === STORED || method === DEFLATED);
        if (readable && !name.endsWith('/')) {
            entries.set(name, withSizes64({
                method,
                packedSize: directory.readUInt32LE(at + 20),
                size: directory.readUInt32LE(at + 24),
                offset: directory.readUInt32LE(at + 42),
            }, directory.subarray(nameEnd, nameEnd + extraLength)));
        }
        at = nameEnd + extraLength + commentLength;
    }
    return entries;
}

export class ZipArchive {
    private readonly path: string;
    private readonly entries: ReadonlyMap<string, ZipEntry>;

    private constructor(path: string, entries: ReadonlyMap<string, ZipEntry>) {
        this.path = path;
        this.entries = entries;
    }

    static async open(path: string): Promise<ZipArchive> {
        const file = await open(path, 'r');
        try {
            return new ZipArchive(path, entriesOf(await directoryOf(file)));
        } finally {
            await file.close();
        }
    }

    entry(name: string): ZipEntry | null {
        return this.entries.get(name) ?? null;
    }

    canSkipInto(entry: ZipEntry): boolean {
        return entry.method === STORED;
    }

    async read(entry: ZipEntry, start = 0, end = entry.size - 1): Promise<Readable> {
        const file = await open(this.path, 'r');
        let data: number;
        try {
            const header = await readAt(file, entry.offset, 30);
            if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) throw new UnreadableArchive('The saved file is damaged.');
            data = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
        } finally {
            await file.close();
        }
        if (entry.method === STORED) return createReadStream(this.path, { start: data + start, end: data + end });
        const packed = createReadStream(this.path, { start: data, end: data + entry.packedSize - 1 });
        const unpacked = createInflateRaw();
        packed.on('error', error => unpacked.destroy(error));
        unpacked.on('close', () => packed.destroy());
        return packed.pipe(unpacked);
    }
}
