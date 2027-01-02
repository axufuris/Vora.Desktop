import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DownloadFile, DownloadHold, DownloadState, SavedDownload } from '../../shared/bridge';
import { readJson, writeJson } from '../jsonFile';
import type { JsonValue } from '../values';
import { isFiniteNumber, isRecord } from '../values';

const RECORD = 'download.json';
const SETTINGS = 'settings.json';
const TEXTS = 'texts';
const STATES: readonly DownloadState[] = ['waiting', 'saving', 'paused', 'failed', 'saved'];
const HOLDS: readonly DownloadHold[] = ['person', 'device-space', 'limit', 'connection', 'address'];

export interface StoredFile extends DownloadFile {
    path: string;
    etag: string | null;
    isComplete: boolean;
}

export interface DownloadRecord {
    profileId: string;
    key: string;
    info: string;
    state: DownloadState;
    hold: DownloadHold | null;
    addedAt: string;
    files: StoredFile[];
}

function fileFrom(value: JsonValue): StoredFile | null {
    if (!isRecord(value)) return null;
    const { name, url, sizeBytes, contentType, path, etag, isComplete } = value;
    if (typeof name !== 'string' || typeof url !== 'string' || typeof path !== 'string' || !/^\d+\.bin$/.test(path)) return null;
    return { name, url, path, contentType: typeof contentType === 'string' ? contentType : null, sizeBytes: isFiniteNumber(sizeBytes) ? sizeBytes : null, etag: typeof etag === 'string' ? etag : null, isComplete: isComplete === true };
}

function recordFrom(value: JsonValue): DownloadRecord | null {
    if (!isRecord(value) || !Array.isArray(value.files)) return null;
    const { profileId, key, info, addedAt } = value;
    const state = STATES.find(known => known === value.state);
    if (typeof profileId !== 'string' || typeof key !== 'string' || typeof info !== 'string' || typeof addedAt !== 'string' || !state) return null;
    const files = value.files.map(fileFrom);
    if (!files.every(file => file !== null)) return null;
    return { profileId, key, info, addedAt, files, state: state === 'saving' ? 'waiting' : state, hold: HOLDS.find(known => known === value.hold) ?? null };
}

function sizeOf(path: string): number {
    return statSync(path, { throwIfNoEntry: false })?.size ?? 0;
}

function folders(path: string): string[] {
    return existsSync(path) ? readdirSync(path, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name) : [];
}

export function serverFolderName(origin: string): string {
    return createHash('sha256').update(origin.toLowerCase()).digest('hex').slice(0, 16);
}

export class DownloadStore {
    readonly folder: string;
    private readonly records = new Map<string, DownloadRecord>();

    constructor(root: string, origin: string) {
        this.folder = join(root, serverFolderName(origin));
        for (const profileId of folders(this.profilesFolder)) {
            for (const key of folders(join(this.profilesFolder, profileId))) {
                const record = readJson(join(this.profilesFolder, profileId, key, RECORD), recordFrom, null);
                if (record?.profileId === profileId && record.key === key) this.records.set(this.idOf(profileId, key), record);
            }
        }
    }

    all(): DownloadRecord[] {
        return [...this.records.values()].sort((a, b) => a.addedAt.localeCompare(b.addedAt) || a.key.localeCompare(b.key));
    }

    of(profileId: string): DownloadRecord[] {
        return this.all().filter(record => record.profileId === profileId);
    }

    profiles(): string[] {
        return [...new Set(this.all().map(record => record.profileId))];
    }

    find(profileId: string, key: string): DownloadRecord | null {
        return this.records.get(this.idOf(profileId, key)) ?? null;
    }

    put(record: DownloadRecord): void {
        writeJson(join(this.folderOf(record), RECORD), { ...record, files: record.files.map(file => ({ ...file })) });
        this.records.set(this.idOf(record.profileId, record.key), record);
    }

    remove(record: Pick<DownloadRecord, 'profileId' | 'key'>): void {
        this.records.delete(this.idOf(record.profileId, record.key));
        this.empty(this.folderOf(record));
    }

    removeProfile(profileId: string): void {
        for (const record of this.of(profileId)) this.records.delete(this.idOf(profileId, record.key));
        for (const folder of [join(this.profilesFolder, profileId), this.textFolder(profileId, null)]) this.empty(folder);
    }

    removeAll(): void {
        this.records.clear();
        for (const folder of [this.profilesFolder, join(this.folder, TEXTS)]) this.empty(folder);
    }

    pathOf(record: Pick<DownloadRecord, 'profileId' | 'key'>, file: StoredFile): string {
        return join(this.folderOf(record), file.path);
    }

    savedBytes(record: DownloadRecord): number {
        return record.files.reduce((sum, file) => sum + sizeOf(this.pathOf(record, file)), 0);
    }

    totalBytes(record: DownloadRecord): number {
        return record.files.reduce((sum, file) => sum + (file.sizeBytes ?? sizeOf(this.pathOf(record, file))), 0);
    }

    usedBytes(profileId: string): number {
        return this.of(profileId).reduce((sum, record) => sum + this.savedBytes(record), 0);
    }

    limitBytes(profileId: string): number | null {
        return readJson(join(this.profilesFolder, profileId, SETTINGS), value => (isRecord(value) && isFiniteNumber(value.limitBytes) ? value.limitBytes : null), null);
    }

    setLimit(profileId: string, limitBytes: number | null): void {
        writeJson(join(this.profilesFolder, profileId, SETTINGS), { limitBytes });
    }

    readText(profileId: string | null, key: string | null, name: string): string | null {
        try {
            return readFileSync(join(this.textFolder(profileId, key), name), 'utf8');
        } catch {
            return null;
        }
    }

    writeText(profileId: string | null, key: string | null, name: string, text: string): void {
        if (profileId && key && !this.find(profileId, key)) throw new Error('That download is no longer here.');
        const folder = this.textFolder(profileId, key);
        mkdirSync(folder, { recursive: true });
        const path = join(folder, name);
        writeFileSync(`${path}.tmp`, text, 'utf8');
        renameSync(`${path}.tmp`, path);
    }

    view(record: DownloadRecord): SavedDownload {
        return {
            profileId: record.profileId,
            key: record.key,
            info: record.info,
            state: record.state,
            hold: record.hold,
            addedAt: record.addedAt,
            savedBytes: this.savedBytes(record),
            totalBytes: this.totalBytes(record),
            files: record.files.map(file => file.name),
        };
    }

    private empty(folder: string): void {
        rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }

    private get profilesFolder(): string {
        return join(this.folder, 'profiles');
    }

    private textFolder(profileId: string | null, key: string | null): string {
        if (!profileId) return join(this.folder, TEXTS);
        return key ? join(this.profilesFolder, profileId, key, TEXTS) : join(this.folder, TEXTS, profileId);
    }

    private folderOf({ profileId, key }: Pick<DownloadRecord, 'profileId' | 'key'>): string {
        return join(this.profilesFolder, profileId, key);
    }

    private idOf(profileId: string, key: string): string {
        return `${profileId}/${key}`;
    }
}
