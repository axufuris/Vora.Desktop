import { mkdirSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import type { DownloadChange } from '../../shared/bridge';
import type { FileLogger } from '../logger';
import { DownloadManager } from './downloadManager';
import { DownloadStore } from './downloadStore';
import type { TransferFetcher } from './fileTransfer';
import { ProfilePins } from './profilePins';
import { SavedApp } from './savedApp';
import { SAVED_PREFIX, SavedFiles } from './savedFiles';

export interface ServerDownloads {
    origin: string;
    store: DownloadStore;
    manager: DownloadManager;
    pins: ProfilePins;
    app: SavedApp;
    files: SavedFiles;
}

export interface SchemeHandlers {
    handle(scheme: string, handler: (request: Request) => Promise<Response>): void;
    unhandle(scheme: string): void;
}

export interface DownloadsOptions {
    root: string;
    fetcher: TransferFetcher;
    schemes: SchemeHandlers;
    passOn: (request: Request) => Promise<Response>;
    tell: (change: DownloadChange) => void;
    logger: FileLogger;
}

async function freeBytesAt(folder: string): Promise<number> {
    const { bavail, bsize } = await statfs(folder);
    return bavail * bsize;
}

export class Downloads {
    private readonly options: DownloadsOptions;
    private readonly servers = new Map<string, ServerDownloads>();
    private active: ServerDownloads | null = null;
    private offlineScheme: string | null = null;

    constructor(options: DownloadsOptions) {
        this.options = options;
    }

    get isOffline(): boolean {
        return this.offlineScheme !== null;
    }

    current(): ServerDownloads {
        if (!this.active) throw new Error('No server is open.');
        return this.active;
    }

    async open(origin: string | null): Promise<void> {
        if (this.active?.origin === origin) return;
        this.goOnline();
        const before = this.active;
        this.active = origin ? this.serverFor(origin) : null;
        await before?.manager.stop();
    }

    playerAddress(address: string): string {
        const { pathname, origin } = new URL(address);
        const isSaved = this.active?.origin === origin && pathname.startsWith(SAVED_PREFIX);
        return (isSaved ? this.active?.files.pathOf(pathname) : null) ?? address;
    }

    startSaving(): void {
        if (!this.isOffline) this.active?.manager.start();
    }

    goOffline(): boolean {
        const server = this.active;
        if (this.isOffline) return true;
        if (!server?.app.isReady || server.store.all().length === 0) return false;
        void server.manager.stop();
        this.offlineScheme = new URL(server.origin).protocol.slice(0, -1);
        this.options.schemes.handle(this.offlineScheme, request => this.answer(server, request));
        this.options.logger.info('Opening the downloads without the server', server.origin);
        return true;
    }

    goOnline(): void {
        if (!this.offlineScheme) return;
        this.options.schemes.unhandle(this.offlineScheme);
        this.offlineScheme = null;
    }

    private async answer(server: ServerDownloads, request: Request): Promise<Response> {
        const url = new URL(request.url);
        if (url.origin !== server.origin) return this.options.passOn(request);
        if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 503 });
        try {
            if (url.pathname.startsWith(SAVED_PREFIX)) return await server.files.answer(url.pathname, request.headers.get('range'));
            if (/^\/(api|hubs)\//i.test(url.pathname)) return new Response(null, { status: 503 });
            return await server.app.answer(url.pathname) ?? new Response(null, { status: 404 });
        } catch (error: unknown) {
            this.options.logger.warn('A saved file could not be read', error);
            return new Response(null, { status: 404 });
        }
    }

    private serverFor(origin: string): ServerDownloads {
        const known = this.servers.get(origin);
        if (known) return known;
        const { root, fetcher, tell, logger } = this.options;
        const store = new DownloadStore(root, origin);
        mkdirSync(store.folder, { recursive: true });
        const server: ServerDownloads = {
            origin,
            store,
            manager: new DownloadManager({
                store,
                origin,
                fetcher,
                logger,
                freeBytes: () => freeBytesAt(store.folder),
                tell: change => { if (this.active?.origin === origin) tell(change); },
            }),
            pins: new ProfilePins(store.folder),
            app: new SavedApp(store.folder),
            files: new SavedFiles(store),
        };
        this.servers.set(origin, server);
        return server;
    }
}

export function downloadsFolder(platform: NodeJS.Platform, appName: string, environment: NodeJS.ProcessEnv, home: string, join: (...parts: string[]) => string): string {
    if (platform === 'win32') return join(environment.LOCALAPPDATA || join(home, 'AppData', 'Local'), appName, 'downloads');
    return join(environment.XDG_DATA_HOME || join(home, '.local', 'share'), appName, 'downloads');
}
