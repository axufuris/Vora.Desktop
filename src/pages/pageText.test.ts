import { describe, expect, it } from 'vitest';
import { problemText } from './pageText';

describe('what the connect page says when a server is not found', () => {
    it('offers http for an address on the internet, and says what that means', () => {
        const text = problemText({ kind: 'unreachable', url: 'https://vora.example.com', message: 'net::ERR_SSL_PROTOCOL_ERROR', tried: 'https' });

        expect(text).toContain("Couldn't reach https://vora.example.com (net::ERR_SSL_PROTOCOL_ERROR).");
        expect(text).toContain('type http:// in front of the address');
        expect(text).toContain('Your password is then sent without protection');
    });

    it('names a home address the way it was typed', () => {
        expect(problemText({ kind: 'unreachable', url: 'http://192.168.1.20:5000', message: 'The server did not answer in time.', tried: 'both' }))
            .toBe("Couldn't reach 192.168.1.20:5000. The server did not answer in time.");
    });

    it('offers nothing when the scheme was typed', () => {
        expect(problemText({ kind: 'unreachable', url: 'http://vora.example.com', message: 'net::ERR_CONNECTION_REFUSED' }))
            .toBe("Couldn't reach http://vora.example.com. net::ERR_CONNECTION_REFUSED");
    });
});
