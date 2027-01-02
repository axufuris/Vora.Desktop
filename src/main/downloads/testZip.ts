import { deflateRawSync } from 'node:zlib';

export function zipOf(files: Record<string, { body: Buffer | string; isStored?: boolean }>): Buffer {
    const locals: Buffer[] = [];
    const central: Buffer[] = [];
    let offset = 0;
    for (const [name, { body, isStored }] of Object.entries(files)) {
        const plain = Buffer.from(body);
        const packed = isStored ? plain : deflateRawSync(plain);
        const nameBytes = Buffer.from(name);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(isStored ? 0 : 8, 8);
        local.writeUInt32LE(packed.length, 18);
        local.writeUInt32LE(plain.length, 22);
        local.writeUInt16LE(nameBytes.length, 26);
        const entry = Buffer.alloc(46);
        entry.writeUInt32LE(0x02014b50, 0);
        entry.writeUInt16LE(isStored ? 0 : 8, 10);
        entry.writeUInt32LE(packed.length, 20);
        entry.writeUInt32LE(plain.length, 24);
        entry.writeUInt16LE(nameBytes.length, 28);
        entry.writeUInt32LE(offset, 42);
        locals.push(local, nameBytes, packed);
        central.push(entry, nameBytes);
        offset += 30 + nameBytes.length + packed.length;
    }
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Object.keys(files).length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
}
