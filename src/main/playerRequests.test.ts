import { describe, expect, it } from 'vitest';
import type { PlayerChromeState } from '../shared/bridge';
import { DEFAULT_SKIP_SECONDS, chromeIntentFrom, chromeStateFrom, openRequestFrom, playerCommandFrom, scrubSpriteFrom, skipSecondsFrom } from './playerRequests';
import type { IpcValue } from './values';

const server = 'https://vora.example.com';
const request = {
    url: 'https://vora.example.com/api/streaming/play/session-1?t=signed',
    startSeconds: 754,
    title: 'Pilot',
    audioTrack: { position: 1, codec: 'truehd', language: 'eng' },
    subtitleTrack: null,
};

describe('a request to open the Vora player', () => {
    it('is taken when it plays from the connected server', () => {
        expect(openRequestFrom(request, server)).toEqual(request);
    });

    it('is refused for any other address, so mpv never opens a local file or another site', () => {
        expect(openRequestFrom({ ...request, url: 'file:///C:/Users/me/secret.mkv' }, server)).toBeNull();
        expect(openRequestFrom({ ...request, url: 'https://evil.example.com/a.mkv' }, server)).toBeNull();
        expect(openRequestFrom({ ...request, url: 'http://vora.example.com/api/streaming/play/1' }, server)).toBeNull();
        expect(openRequestFrom(request, null)).toBeNull();
    });

    it('is refused when a field is wrong or extra', () => {
        expect(openRequestFrom({ ...request, startSeconds: -5 }, server)).toBeNull();
        expect(openRequestFrom({ ...request, audioTrack: { position: 1.5, codec: null, language: null } }, server)).toBeNull();
        expect(openRequestFrom({ ...request, mpvArguments: '--script=evil.lua' }, server)).toBeNull();
    });
});

describe('a player command', () => {
    it('is taken in each of its forms', () => {
        expect(playerCommandFrom({ type: 'pause' }, server)).toEqual({ type: 'pause' });
        expect(playerCommandFrom({ type: 'seek', seconds: 90 }, server)).toEqual({ type: 'seek', seconds: 90 });
        expect(playerCommandFrom({ type: 'tracks', subtitleTrack: null }, server)).toEqual({ type: 'tracks', subtitleTrack: null });
        expect(playerCommandFrom({ type: 'sub-add', subtitle: { title: 'English', vtt: 'WEBVTT' } }, server)).toEqual({ type: 'sub-add', subtitle: { title: 'English', vtt: 'WEBVTT' } });
        expect(playerCommandFrom({ type: 'load-next', request }, server)).toEqual({ type: 'load-next', request });
    });

    it('is refused when it is not one the player knows', () => {
        expect(playerCommandFrom({ type: 'run', command: 'quit' }, server)).toBeNull();
        expect(playerCommandFrom({ type: 'seek', seconds: Number.NaN }, server)).toBeNull();
        expect(playerCommandFrom({ type: 'load-next', request: { ...request, url: 'https://evil.example.com/' } }, server)).toBeNull();
        expect(playerCommandFrom('pause', server)).toBeNull();
    });
});

describe('the scrub thumbnails', () => {
    it('are taken as the sprite bytes and the cue grid', () => {
        const image = new ArrayBuffer(16);

        expect(scrubSpriteFrom({ image, cueWidth: 240, cueHeight: 135, cues: [{ start: 0, end: 10, x: 0, y: 0 }] }))
            .toEqual({ image, cueWidth: 240, cueHeight: 135, cues: [{ start: 0, end: 10, x: 0, y: 0 }] });
        expect(scrubSpriteFrom(null)).toBeNull();
    });

    it('are refused when they are not', () => {
        expect(scrubSpriteFrom({ image: 'C:/sprite.jpg', cueWidth: 240, cueHeight: 135, cues: [] })).toBeUndefined();
        expect(scrubSpriteFrom({ image: new ArrayBuffer(4), cueWidth: 0, cueHeight: 135, cues: [] })).toBeUndefined();
        expect(scrubSpriteFrom({ image: new ArrayBuffer(4), cueWidth: 240, cueHeight: 135, cues: [{ start: -1, end: 1, x: 0, y: 0 }] })).toBeUndefined();
    });
});

const chrome: PlayerChromeState = {
    title: 'I Love My Country',
    subtitle: 'S2 E2 - Lioness',
    theme: { accent: '#e8a33d', surface: '#16161d', text: '#f4f4f6', textMuted: '#9a9aa8' },
    status: 'playing',
    statusText: null,
    markers: [{ kind: 'Intro', start: 30, end: 90 }],
    skip: { label: 'Skip Intro' },
    skipSeconds: { back: 15, forward: 5 },
    upNext: { title: 'Shatter the Moon', subtitle: null, countdownSeconds: 8, dismissible: true },
    audio: [{ id: 'a1', label: 'English', detail: 'TrueHD 7.1', selected: true }],
    subtitles: [{ id: 's1', label: 'English', detail: null, selected: false }],
    quality: { options: [{ id: 'v1', label: '4K · HDR10', selected: true }], currentLabel: '4K · HDR10 · Direct Play' },
    info: [{ label: 'Playback', value: 'Direct Play' }],
    canPlayNext: true,
    canPlayPrevious: false,
};

const asIpc = (value: PlayerChromeState): IpcValue => JSON.parse(JSON.stringify(value));

describe('the player chrome state', () => {
    it('passes a state the web client builds', () => {
        expect(chromeStateFrom(asIpc(chrome))).toEqual(chrome);
        expect(chromeStateFrom(asIpc({ ...chrome, skip: null, upNext: null, status: 'error', statusText: 'Stopped' }))).not.toBeNull();
    });

    it("passes the template's buttons and corners, and leaves out what is not a color or a size", () => {
        const radii = { button: 9999, chip: 4, row: 6, indicator: 12, panel: 16 };
        const theme = { ...chrome.theme, accentLit: '#ffc060', onAccent: '#1a1207', button: { fill: '#222233' }, radii };
        const state = asIpc(chrome) as Record<string, IpcValue>;
        expect(chromeStateFrom(asIpc({ ...chrome, theme }))?.theme).toEqual(theme);
        expect(chromeStateFrom({ ...state, theme: { ...theme, button: { fill: 'red' }, radii: { ...radii, panel: 'big' } } })?.theme)
            .toEqual({ ...chrome.theme, accentLit: '#ffc060', onAccent: '#1a1207', button: {} });
    });

    it('offers Keep watching only when the web client says the episode is still playing', () => {
        const olderUpNext = { title: 'Shatter the Moon', subtitle: null, countdownSeconds: 8 };
        expect(chromeStateFrom({ ...asIpc(chrome) as Record<string, IpcValue>, upNext: olderUpNext })?.upNext?.dismissible).toBe(false);
        expect(chromeStateFrom({ ...asIpc(chrome) as Record<string, IpcValue>, upNext: { ...olderUpNext, dismissible: 'yes' } })?.upNext?.dismissible).toBe(false);
    });

    it('refuses a state with something the chrome cannot draw', () => {
        expect(chromeStateFrom({ ...asIpc(chrome) as Record<string, IpcValue>, status: 'dancing' })).toBeNull();
        expect(chromeStateFrom({ ...asIpc(chrome) as Record<string, IpcValue>, title: 'x'.repeat(501) })).toBeNull();
        expect(chromeStateFrom({ ...asIpc(chrome) as Record<string, IpcValue>, markers: [{ kind: 'Ads', start: 0, end: 1 }] })).toBeNull();
        expect(chromeStateFrom({ ...asIpc(chrome) as Record<string, IpcValue>, audio: Array.from({ length: 201 }, () => ({ id: 'a', label: 'a', detail: null, selected: false })) })).toBeNull();
        expect(chromeStateFrom({ ...asIpc(chrome) as Record<string, IpcValue>, canPlayNext: 'yes' })).toBeNull();
        expect(chromeStateFrom('state')).toBeNull();
    });

    it('passes the skip steps the device has', () => {
        expect(chromeStateFrom(asIpc(chrome))?.skipSeconds).toEqual({ back: 15, forward: 5 });
        expect(chromeStateFrom({ ...asIpc(chrome) as Record<string, IpcValue>, skipSeconds: { back: 30, forward: 10 } })?.skipSeconds).toEqual({ back: 30, forward: 10 });
    });

    it('skips back 10 s and forward 30 s when an older server sends no skip steps', () => {
        const older = asIpc(chrome) as Record<string, IpcValue>;
        delete older.skipSeconds;
        expect(DEFAULT_SKIP_SECONDS).toEqual({ back: 10, forward: 30 });
        expect(chromeStateFrom(older)?.skipSeconds).toEqual({ back: 10, forward: 30 });
        expect(chromeStateFrom({ ...older, skipSeconds: null })?.skipSeconds).toEqual({ back: 10, forward: 30 });
    });

    it('takes the default for each skip step that is not a usable number of seconds, and keeps the other', () => {
        const withSteps = (skipSeconds: IpcValue) => chromeStateFrom({ ...asIpc(chrome) as Record<string, IpcValue>, skipSeconds })?.skipSeconds;
        expect(withSteps({ back: 0, forward: 15 })).toEqual({ back: 10, forward: 15 });
        expect(withSteps({ back: 5, forward: -30 })).toEqual({ back: 5, forward: 30 });
        expect(withSteps({ back: '15', forward: true })).toEqual({ back: 10, forward: 30 });
        expect(withSteps({ back: Number.NaN, forward: Number.POSITIVE_INFINITY })).toEqual({ back: 10, forward: 30 });
        expect(withSteps({ back: 601, forward: 600 })).toEqual({ back: 10, forward: 600 });
        expect(withSteps({ forward: 15 })).toEqual({ back: 10, forward: 15 });
        expect(withSteps([5, 15])).toEqual({ back: 10, forward: 30 });
        expect(withSteps(15)).toEqual({ back: 10, forward: 30 });
    });

    it('never refuses a state for its skip steps', () => {
        expect(chromeStateFrom({ ...asIpc(chrome) as Record<string, IpcValue>, skipSeconds: 'fast' })).not.toBeNull();
        expect(skipSecondsFrom(undefined)).toEqual({ back: 10, forward: 30 });
        expect(skipSecondsFrom({ back: 5, forward: 15, extra: 1 })).toEqual({ back: 5, forward: 15 });
    });
});

describe('what the player chrome asks for', () => {
    it('takes the intents the web client handles', () => {
        expect(chromeIntentFrom({ type: 'seek', to: 42 })).toEqual({ type: 'seek', to: 42 });
        expect(chromeIntentFrom({ type: 'select-subtitle', id: null })).toEqual({ type: 'select-subtitle', id: null });
        expect(chromeIntentFrom({ type: 'select-audio', id: 'a2' })).toEqual({ type: 'select-audio', id: 'a2' });
        expect(chromeIntentFrom({ type: 'exit' })).toEqual({ type: 'exit' });
        expect(chromeIntentFrom({ type: 'dismiss-up-next' })).toEqual({ type: 'dismiss-up-next' });
    });

    it('refuses anything else', () => {
        expect(chromeIntentFrom({ type: 'exit', now: true })).toBeNull();
        expect(chromeIntentFrom({ type: 'seek', to: -1 })).toBeNull();
        expect(chromeIntentFrom({ type: 'select-audio', id: 3 })).toBeNull();
        expect(chromeIntentFrom({ type: 'format-disk' })).toBeNull();
    });
});
