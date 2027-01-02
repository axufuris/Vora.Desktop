import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isHomeAddress, normaliseServerUrl, probeServer } from './serverProbe';

let server: Server | null = null;

async function serve(handler: (path: string) => { status: number; body: string } | null): Promise<string> {
    server = createServer((request, response) => {
        const answer = handler(request.url ?? '/');
        if (!answer) return;
        response.writeHead(answer.status, { 'Content-Type': 'application/json' });
        response.end(answer.body);
    });
    await new Promise<void>(resolve => server?.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()));
    server = null;
});

describe('a server address typed on the connect page', () => {
    it('defaults to https and drops a trailing slash', () => {
        expect(normaliseServerUrl(' vora.example.com/ ')).toBe('https://vora.example.com');
    });

    it('keeps a port and a plain http LAN address', () => {
        expect(normaliseServerUrl('nas.local:5000')).toBe('https://nas.local:5000');
        expect(normaliseServerUrl('http://192.168.1.20:5000')).toBe('http://192.168.1.20:5000');
    });

    it('keeps a path a reverse proxy serves Vora under, without query or fragment', () => {
        expect(normaliseServerUrl('https://home.example.com/vora/?x=1#top')).toBe('https://home.example.com/vora');
    });

    it('refuses what is not a web address', () => {
        expect(normaliseServerUrl('')).toBeNull();
        expect(normaliseServerUrl('file:///etc/passwd')).toBeNull();
        expect(normaliseServerUrl('ftp://vora.example.com')).toBeNull();
        expect(normaliseServerUrl('https://user:secret@vora.example.com')).toBeNull();
    });
});

describe('an address on the home network', () => {
    it.each(['192.168.1.20:5000', ' 192.168.1.20/vora ', '10.0.0.5', '172.16.0.1', '172.31.255.1', '127.0.0.1', '169.254.3.4', 'localhost:8080', 'nas', 'NAS:5000', 'tower.local', '[::1]:8080', '[fd12:3456::1]', '[fe80::1]'])('includes %s', address => {
        expect(isHomeAddress(address)).toBe(true);
    });

    it.each(['vora.example.com', '8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.1.1', '11.0.0.1', '134744072', '010.0.0.1', '012.0.0.1', '10.0.0.01', '192.168.01.5:5000', '10.1', '3232235777', '0xc0a80101', '', 'nas.local.example.com', '10.example.com', 'local.com', 'fd12.example.com', '[2001:db8::1]', '[::ffff:8.8.8.8]'])('leaves out %s', address => {
        expect(isHomeAddress(address)).toBe(false);
    });
});

describe('probing a server', () => {
    it('reads the server name from the setup status the login page uses', async () => {
        const url = await serve(path => (path === '/api/auth/setup-status'
            ? { status: 200, body: JSON.stringify({ isClaimed: true, registrationMode: 0, serverName: 'Living Room', emailEnabled: false }) }
            : { status: 404, body: '{}' }));

        expect(await probeServer(url, fetch)).toEqual({ kind: 'ok', name: 'Living Room' });
    });

    it('calls a server with no name set "Vora"', async () => {
        const url = await serve(() => ({ status: 200, body: JSON.stringify({ isClaimed: false, serverName: '' }) }));

        expect(await probeServer(url, fetch)).toEqual({ kind: 'ok', name: 'Vora' });
    });

    it('says when something else answers', async () => {
        const url = await serve(() => ({ status: 200, body: '<html>router login</html>' }));

        expect(await probeServer(url, fetch)).toEqual({ kind: 'not-vora' });
    });

    it('gives up on a server that never answers', async () => {
        const url = await serve(() => null);

        expect(await probeServer(url, fetch, 50)).toEqual({ kind: 'failed', message: 'The server did not answer in time.' });
    });

    it('reports a server that is not there', async () => {
        const result = await probeServer('http://127.0.0.1:1', fetch);

        expect(result.kind).toBe('failed');
    });
});
