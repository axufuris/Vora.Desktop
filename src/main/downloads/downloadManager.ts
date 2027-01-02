import type { DownloadChange, DownloadFile, DownloadHold, DownloadSpace, SavedDownload } from '../../shared/bridge';
import type { FileLogger } from '../logger';
import type { DownloadRecord, DownloadStore, StoredFile } from './downloadStore';
import { DiskFull, transferFile, type TransferFetcher } from './fileTransfer';

export const KEEP_FREE_BYTES = 2 * 1024 ** 3;
export const RETRY_MS = 30_000;
const TELL_EVERY_MS = 500;
const CHECK_SPACE_EVERY_BYTES = 32 * 1024 * 1024;

export interface DownloadManagerOptions {
    store: DownloadStore;
    origin: string;
    fetcher: TransferFetcher;
    freeBytes: () => Promise<number>;
    tell: (change: DownloadChange) => void;
    logger: Pick<FileLogger, 'info' | 'warn'>;
    now?: () => Date;
}

const RETRIED: ReadonlySet<DownloadHold | null> = new Set(['device-space', 'limit', 'connection']);

function sameFiles(before: StoredFile[], after: DownloadFile[]): boolean {
    return before.length === after.length && after.every((file, index) => file.name === before[index].name && file.sizeBytes === before[index].sizeBytes);
}

export class DownloadManager {
    private readonly options: DownloadManagerOptions;
    private readonly store: DownloadStore;
    private running: { record: DownloadRecord; stop: AbortController } | null = null;
    private working: Promise<void> | null = null;
    private timer: NodeJS.Timeout | null = null;
    private isStopped = true;

    constructor(options: DownloadManagerOptions) {
        this.options = options;
        this.store = options.store;
    }

    start(): void {
        this.isStopped = false;
        this.timer ??= setInterval(() => this.retryHeld(), RETRY_MS);
        this.retryHeld();
    }

    async stop(): Promise<void> {
        this.isStopped = true;
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        this.running?.stop.abort();
        await this.working;
    }

    list(profileId: string): SavedDownload[] {
        return this.store.of(profileId).map(record => this.store.view(record));
    }

    async space(profileId: string): Promise<DownloadSpace> {
        return { freeBytes: await this.options.freeBytes(), usedBytes: this.store.usedBytes(profileId), limitBytes: this.store.limitBytes(profileId) };
    }

    setLimit(profileId: string, limitBytes: number | null): Promise<DownloadSpace> {
        this.store.setLimit(profileId, limitBytes);
        this.retryHeld();
        return this.space(profileId);
    }

    async save(profileId: string, key: string, info: string, files: DownloadFile[]): Promise<SavedDownload> {
        await this.halt(profileId, key);
        const before = this.store.find(profileId, key);
        const keepsGoing = before !== null && before.state !== 'saved' && sameFiles(before.files, files);
        if (before && !keepsGoing) this.store.remove(before);
        const record: DownloadRecord = {
            profileId,
            key,
            info,
            state: 'waiting',
            hold: null,
            addedAt: before?.addedAt ?? (this.options.now?.() ?? new Date()).toISOString(),
            files: files.map((file, index) => keepsGoing
                ? { ...before.files[index], url: file.url }
                : { ...file, path: `${index}.bin`, etag: null, isComplete: false }),
        };
        this.change(record, {});
        this.work();
        return this.store.view(record);
    }

    setInfo(profileId: string, key: string, info: string): void {
        const record = this.store.find(profileId, key);
        if (record) this.change(record, { info });
    }

    async pause(profileId: string, key: string): Promise<void> {
        await this.halt(profileId, key);
        const record = this.store.find(profileId, key);
        if (record && record.state !== 'saved') this.change(record, { state: 'paused', hold: 'person' });
        this.work();
    }

    resume(profileId: string, key: string): void {
        const record = this.store.find(profileId, key);
        if (record && (record.state === 'paused' || record.state === 'failed')) this.change(record, { state: 'waiting', hold: null });
        this.work();
    }

    async remove(profileId: string, key: string): Promise<void> {
        await this.halt(profileId, key);
        this.store.remove({ profileId, key });
        this.options.tell({ type: 'removed', profileId, key });
        this.retryHeld();
    }

    async removeProfile(profileId: string): Promise<void> {
        await this.halt(profileId);
        const keys = this.store.of(profileId).map(record => record.key);
        this.store.removeProfile(profileId);
        for (const key of keys) this.options.tell({ type: 'removed', profileId, key });
        this.retryHeld();
    }

    async removeAll(): Promise<void> {
        await this.halt();
        const gone = this.store.all();
        this.store.removeAll();
        for (const { profileId, key } of gone) this.options.tell({ type: 'removed', profileId, key });
    }

    private async halt(profileId?: string, key?: string): Promise<void> {
        const running = this.running;
        if (!running || (profileId && running.record.profileId !== profileId) || (key && running.record.key !== key)) return;
        Object.assign(running.record, { state: 'paused', hold: 'person' });
        running.stop.abort();
        while (this.running === running) await new Promise(resolve => setTimeout(resolve, 5));
    }

    private change(record: DownloadRecord, patch: Partial<DownloadRecord>): void {
        Object.assign(record, patch);
        this.store.put(record);
        this.options.tell({ type: 'changed', download: this.store.view(record) });
    }

    private retryHeld(): void {
        for (const record of this.store.all()) {
            if (record.state === 'paused' && RETRIED.has(record.hold)) this.change(record, { state: 'waiting' });
        }
        this.work();
    }

    private work(): void {
        if (this.isStopped || this.working) return;
        this.working = this.workThrough()
            .then(() => true, (error: unknown) => {
                this.options.logger.warn('Downloading stopped', error);
                return false;
            })
            .then(isWell => {
                this.working = null;
                if (isWell && this.store.all().some(record => record.state === 'waiting')) this.work();
            });
    }

    private async workThrough(): Promise<void> {
        while (!this.isStopped) {
            const record = this.store.all().find(waiting => waiting.state === 'waiting');
            if (!record) return;
            await this.run(record);
        }
    }

    private async holdFor(record: DownloadRecord): Promise<DownloadHold | null> {
        const left = Math.max(0, this.store.totalBytes(record) - this.store.savedBytes(record));
        const limit = this.store.limitBytes(record.profileId);
        if (limit !== null && this.store.usedBytes(record.profileId) + left > limit) return 'limit';
        return await this.options.freeBytes() - left < KEEP_FREE_BYTES ? 'device-space' : null;
    }

    private async run(record: DownloadRecord): Promise<void> {
        const stop = new AbortController();
        this.running = { record, stop };
        try {
            const hold = await this.holdFor(record);
            if (stop.signal.aborted) return;
            if (hold) {
                this.change(record, { state: 'paused', hold });
                return;
            }
            this.change(record, { state: 'saving', hold: null });
            for (const file of record.files) {
                if (file.isComplete) continue;
                const problem = await this.transfer(record, file, stop);
                if (problem) {
                    this.change(record, problem);
                    return;
                }
                file.isComplete = true;
                this.store.put(record);
            }
            this.change(record, { state: 'saved', hold: null });
            this.options.logger.info('Saved a download', record.key);
        } catch (error: unknown) {
            if (error instanceof DiskFull) this.change(record, { state: 'paused', hold: 'device-space' });
            else if (stop.signal.aborted) {
                if (record.state === 'saving') this.change(record, { state: 'waiting' });
            } else {
                this.options.logger.warn('A download failed', error);
                this.change(record, { state: 'failed', hold: null });
            }
        } finally {
            this.running = null;
        }
    }

    private async transfer(record: DownloadRecord, file: StoredFile, stop: AbortController): Promise<Partial<DownloadRecord> | null> {
        let toldAt = 0;
        let unchecked = 0;
        let ranOut = false;
        const checkSpace = async () => {
            if (await this.options.freeBytes() >= KEEP_FREE_BYTES) return;
            ranOut = true;
            stop.abort();
        };
        try {
            const result = await transferFile({
                url: new URL(file.url, this.options.origin).href,
                isElsewhere: !file.url.startsWith('/'),
                path: this.store.pathOf(record, file),
                etag: file.etag,
                sizeBytes: file.sizeBytes,
                signal: stop.signal,
                onStart: (etag, contentType) => {
                    file.etag = etag;
                    file.contentType ??= contentType;
                    this.store.put(record);
                },
                onBytes: count => {
                    unchecked += count;
                    if (unchecked >= CHECK_SPACE_EVERY_BYTES) {
                        unchecked = 0;
                        void checkSpace();
                    }
                    if (Date.now() - toldAt < TELL_EVERY_MS) return;
                    toldAt = Date.now();
                    this.options.tell({ type: 'changed', download: this.store.view(record) });
                },
            }, this.options.fetcher);
            if (result.kind === 'done') return null;
            if (result.kind === 'refused') return { state: 'failed', hold: null };
            return { state: 'paused', hold: result.kind };
        } catch (error: unknown) {
            throw ranOut ? new DiskFull() : error;
        }
    }
}
