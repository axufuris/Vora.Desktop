import type { JsonValue } from './values';
import { isRecord } from './values';

export const PROBE_TIMEOUT_MS = 10_000;

export function normaliseServerUrl(input: string): string | null {
    const trimmed = input.trim();
    if (!trimmed) return null;
    const withScheme = typedWithoutScheme(trimmed) ? `https://${trimmed}` : trimmed;

    let url: URL;
    try {
        url = new URL(withScheme);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (!url.hostname || url.username || url.password) return null;

    const path = url.pathname.replace(/\/+$/, '');
    return `${url.protocol}//${url.host}${path}`;
}

const IPV4_ADDRESS = /^\d+\.\d+\.\d+\.\d+$/;

/**
 * Whether an address typed without a scheme is on the home network. `new URL` rewrites
 * spellings like 10.0.0.01, 10.1 and 3232235777 to a normal IP address; other apps read
 * those differently, so an IP address only counts when it was typed the way it is used.
 */
export function isHomeAddress(typed: string): boolean {
    const url = normaliseServerUrl(typed);
    if (!url) return false;
    const host = hostOf(url);
    if (IPV4_ADDRESS.test(host) && typed.trim().split(/[:/?#]/)[0] !== host) return false;
    return isHomeHost(host);
}

function isHomeHost(hostname: string): boolean {
    const host = hostname.toLowerCase();
    if (host.startsWith('[')) return host === '[::1]' || /^\[f[cd][0-9a-f]{2}:/.test(host) || /^\[fe[89ab][0-9a-f]:/.test(host);
    if (IPV4_ADDRESS.test(host)) {
        const [first, second] = host.split('.').map(Number);
        return first === 10 || first === 127
            || (first === 172 && second >= 16 && second <= 31)
            || (first === 192 && second === 168)
            || (first === 169 && second === 254);
    }
    return !host.includes('.') || host.endsWith('.local') || host.endsWith('.localhost');
}

export function typedWithoutScheme(input: string): boolean {
    return !/^[a-z][a-z0-9+.-]*:\/\//i.test(input.trim());
}

export function hostOf(serverUrl: string): string {
    return new URL(serverUrl).hostname;
}

export function originOf(serverUrl: string): string {
    return new URL(serverUrl).origin;
}

export type ProbeOutcome =
    | { kind: 'ok'; name: string }
    | { kind: 'not-vora' }
    | { kind: 'failed'; message: string };

export type Fetcher = (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<Response>;

function serverNameFrom(value: JsonValue): string | null {
    if (!isRecord(value)) return null;
    const name = value.serverName;
    if (typeof name === 'string' && name.trim()) return name.trim();
    return 'isClaimed' in value ? 'Vora' : null;
}

export async function probeServer(serverUrl: string, fetcher: Fetcher, timeoutMs = PROBE_TIMEOUT_MS): Promise<ProbeOutcome> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetcher(`${serverUrl}/api/auth/setup-status`, {
            signal: controller.signal,
            headers: { Accept: 'application/json' },
        });
        if (!response.ok) return { kind: 'not-vora' };
        const text = await response.text();
        let body: JsonValue;
        try {
            body = JSON.parse(text);
        } catch {
            return { kind: 'not-vora' };
        }
        const name = serverNameFrom(body);
        return name ? { kind: 'ok', name } : { kind: 'not-vora' };
    } catch (error: unknown) {
        if (controller.signal.aborted) return { kind: 'failed', message: 'The server did not answer in time.' };
        return { kind: 'failed', message: error instanceof Error && error.message ? error.message : 'The server could not be reached.' };
    } finally {
        clearTimeout(timer);
    }
}
