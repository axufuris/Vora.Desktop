import type { DownloadFile } from '../../shared/bridge';
import type { IpcValue } from '../values';
import { hasOnlyKeys, isFiniteNumber, isRecord, stringOrNull } from '../values';

const MAX_INFO = 64 * 1024;
const MAX_TEXT = 32 * 1024 * 1024;
const MAX_FILES = 500;
const MAX_APP_FILES = 4000;
const MAX_URL = 4096;
const PROFILE_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const KEY = /^[a-z0-9][a-z0-9-]{0,79}$/i;
const FILE_NAME = /^[a-z0-9][a-z0-9 ._()-]{0,119}$/i;
const TEXT_NAME = /^[a-z][a-z0-9-]{0,39}\.json$/;
const APP_FILE = /^\/[a-z0-9_-][a-z0-9 ._/-]{0,200}$/i;
const PUBLIC_NAME = /^([a-z0-9_-]+\.)+[a-z][a-z0-9-]*[a-z0-9]$/i;
const HOME_NAME = /\.(local|localhost|localdomain|internal|intranet|lan|home|corp|arpa)$/i;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

export class NotUnderstood extends Error {
    constructor() {
        super('The download request was not understood.');
    }
}

function matching(value: IpcValue, pattern: RegExp): string {
    if (typeof value !== 'string' || !pattern.test(value) || RESERVED.test(value)) throw new NotUnderstood();
    return value;
}

function longText(value: IpcValue, maxLength: number): string {
    if (typeof value !== 'string' || value.length > maxLength) throw new NotUnderstood();
    return value;
}

export const profileIdFrom = (value: IpcValue): string => matching(value, PROFILE_ID).toLowerCase();

export const keyFrom = (value: IpcValue): string => matching(value, KEY).toLowerCase();

export const textNameFrom = (value: IpcValue): string => matching(value, TEXT_NAME);

export const infoFrom = (value: IpcValue): string => longText(value, MAX_INFO);

export const textFrom = (value: IpcValue): string => longText(value, MAX_TEXT);

export const orNull = <T>(value: IpcValue, read: (value: IpcValue) => T): T | null => (value === null ? null : read(value));

export function pinFrom(value: IpcValue): string {
    return matching(value, /^\d{1,12}$/);
}

export function limitFrom(value: IpcValue): number | null {
    if (value === null) return null;
    if (!isFiniteNumber(value) || value < 0) throw new NotUnderstood();
    return Math.floor(value);
}

const isPublicName = (host: string): boolean => PUBLIC_NAME.test(host) && !HOME_NAME.test(host);

function addressOn(origin: string, value: IpcValue): string {
    if (typeof value !== 'string' || value.length > MAX_URL || !/^(\/api\/|https?:\/\/)/.test(value)) throw new NotUnderstood();
    let url: URL;
    try {
        url = new URL(value, origin);
    } catch {
        throw new NotUnderstood();
    }
    if (url.origin !== origin) {
        if (value.startsWith('/') || url.username || url.password || (url.protocol !== 'https:' && !isPublicName(url.hostname))) throw new NotUnderstood();
        return url.href;
    }
    if (!url.pathname.startsWith('/api/')) throw new NotUnderstood();
    return `${url.pathname}${url.search}`;
}

function fileFrom(value: IpcValue, origin: string): DownloadFile {
    if (!isRecord(value) || !hasOnlyKeys(value, ['name', 'url', 'sizeBytes', 'contentType'])) throw new NotUnderstood();
    const { sizeBytes } = value;
    const contentType = stringOrNull(value.contentType, 200);
    if (contentType === undefined || (sizeBytes !== null && (!isFiniteNumber(sizeBytes) || sizeBytes < 0))) throw new NotUnderstood();
    return { name: matching(value.name, FILE_NAME), url: addressOn(origin, value.url), sizeBytes, contentType };
}

export function filesFrom(value: IpcValue, origin: string): DownloadFile[] {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_FILES) throw new NotUnderstood();
    const files = value.map(file => fileFrom(file, origin));
    if (new Set(files.map(file => file.name)).size !== files.length) throw new NotUnderstood();
    return files;
}

export function appFilesFrom(value: IpcValue): string[] {
    if (!Array.isArray(value) || value.length > MAX_APP_FILES) throw new NotUnderstood();
    return value.map(path => {
        const file = matching(path, APP_FILE);
        if (file.split('/').includes('..') || /^\/(api|hubs)\//i.test(file)) throw new NotUnderstood();
        return file;
    });
}
