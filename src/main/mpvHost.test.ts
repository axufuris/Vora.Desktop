import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChromeIntent, DesktopPlatform, OpenRequest, PlayerEvent } from '../shared/bridge';
import { DefaultSettings } from './desktopSettings';
import { ipcPathFor } from './mpvConfig';
import { MpvHost } from './mpvHost';
import { splitMessages, type MpvMessage } from './mpvIpc';
import type { JsonValue } from './values';

const platform: DesktopPlatform = process.platform === 'win32' ? 'windows' : 'linux';

class FakeMpv {
    readonly commands: JsonValue[][] = [];
    paused = false;
    ignorePause = false;
    refusePause = false;
    holdLoadfile = false;
    private heldLoadfile: (() => void) | null = null;
    private atEnd = false;
    private readonly path: string;
    private readonly server: Server;
    private socket: Socket | null = null;
    private child: ChildProcess | null = null;

    constructor(path: string) {
        this.path = path;
        this.server = createServer(socket => this.accept(socket));
    }

    start(): ChildProcess {
        this.server.listen(this.path);
        this.child = spawn(process.execPath, ['-e', 'setTimeout(() => undefined, 60000)'], { stdio: 'ignore' });
        return this.child;
    }

    setPaused(paused: boolean): void {
        if (paused === this.paused) return;
        this.paused = paused;
        this.send({ event: 'property-change', id: 3, name: 'pause', data: paused });
    }

    end(): void {
        this.atEnd = true;
        this.setPaused(true);
        this.send({ event: 'property-change', id: 5, name: 'eof-reached', data: true });
    }

    releaseLoadfile(): void {
        const release = this.heldLoadfile;
        this.heldLoadfile = null;
        release?.();
    }

    get isHoldingLoadfile(): boolean {
        return this.heldLoadfile !== null;
    }

    intent(intent: ChromeIntent): void {
        this.send({ event: 'client-message', args: ['vora-intent', JSON.stringify(intent)] });
    }

    pauseCommands(from = 0): JsonValue[] {
        return this.commands.slice(from).flatMap(command => command[0] === 'set_property' && command[1] === 'pause' ? [command[2]] : []);
    }

    loadOrder(from = 0): string[] {
        return this.commands.slice(from).flatMap(command => {
            if (command[0] === 'loadfile') return ['loadfile'];
            if (command[0] === 'set_property' && command[1] === 'pause') return [`pause ${String(command[2])}`];
            return [];
        });
    }

    close(): void {
        this.child?.kill();
        this.socket?.destroy();
        this.server.close();
    }

    private accept(socket: Socket): void {
        this.socket = socket;
        socket.on('error', () => undefined);
        socket.setEncoding('utf8');
        let buffer = '';
        socket.on('data', (chunk: string) => {
            const { messages, rest } = splitMessages(buffer + chunk);
            buffer = rest;
            for (const message of messages) this.receive(message);
        });
    }

    private receive(message: MpvMessage): void {
        const command = message.command;
        if (!Array.isArray(command)) return;
        this.commands.push(command);
        if (command[0] === 'loadfile' && this.holdLoadfile) {
            this.heldLoadfile = () => this.answer(message, command);
            return;
        }
        this.answer(message, command);
    }

    private answer(message: MpvMessage, command: JsonValue[]): void {
        const isPause = command[0] === 'set_property' && command[1] === 'pause';
        if (isPause && this.refusePause) {
            this.send({ request_id: message.request_id ?? null, error: 'error running command' });
            return;
        }
        this.send({ request_id: message.request_id ?? null, error: 'success', data: command[0] === 'get_property' ? [] : null });
        switch (command[0]) {
            case 'observe_property':
                if (command[2] === 'pause') this.send({ event: 'property-change', id: command[1] ?? null, name: 'pause', data: this.paused });
                return;
            case 'set_property':
                if (isPause && typeof command[2] === 'boolean' && !this.ignorePause) {
                    this.setPaused(command[2]);
                    if (this.atEnd) this.setPaused(true);
                }
                return;
            case 'loadfile':
                this.atEnd = false;
                this.send({ event: 'file-loaded' });
                return;
            case 'quit':
                this.child?.kill();
                return;
        }
    }

    private send(message: MpvMessage): void {
        this.socket?.write(`${JSON.stringify(message)}\n`);
    }
}

const cleanUps: (() => Promise<void>)[] = [];

afterEach(async () => {
    for (const cleanUp of cleanUps.splice(0)) await cleanUp();
});

function setUp() {
    const work = mkdtempSync(join(tmpdir(), 'vora-host-test-'));
    const advancedConf = join(work, 'user-mpv.conf');
    writeFileSync(advancedConf, '', 'utf8');
    const folders = { runtime: join(work, 'runtime'), temp: join(work, 'temp'), logs: join(work, 'logs'), sockets: work };
    const mpv = new FakeMpv(ipcPathFor(platform, process.pid, 1, folders.sockets));
    const events: PlayerEvent[] = [];
    const warnings: string[] = [];
    const host = new MpvHost({
        platform,
        folders,
        discovery: () => ({
            status: { available: true, version: '0.39.0', reason: null },
            binary: { path: 'mpv', version: { major: 0, minor: 39, patch: 0, label: '0.39.0' }, videoDecoders: new Set(), audioDecoders: new Set() },
        }),
        settings: () => DefaultSettings,
        advancedConf: () => advancedConf,
        verifyTls: () => true,
        window: { hide: () => undefined, restore: () => undefined },
        send: event => { events.push(event); },
        logger: { info: () => undefined, warn: message => { warnings.push(message); } },
        playerFolder: null,
        decodeImage: () => null,
        spawnProcess: () => mpv.start(),
    });
    cleanUps.push(async () => {
        await host.close();
        mpv.close();
    });
    return { mpv, host, events, warnings };
}

const video = (title: string): OpenRequest => ({ url: `http://127.0.0.1:1/api/streaming/play/${title}.mkv`, startSeconds: 0, title, audioTrack: null, subtitleTrack: null });

async function until(check: () => boolean, timeoutMs = 4000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
        if (Date.now() > deadline) throw new Error('The player never got there');
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}

const loads = (events: PlayerEvent[]) => events.filter(event => event.type === 'loaded').length;

function pausedStates(events: PlayerEvent[]): boolean[] {
    return events.flatMap(event => event.type === 'paused' ? [event.paused] : []);
}

function lastPaused(events: PlayerEvent[]): boolean | null {
    return pausedStates(events).at(-1) ?? null;
}

async function playNext(subject: ReturnType<typeof setUp>, title: string, whileLoading?: () => Promise<unknown>): Promise<{ events: PlayerEvent[]; order: string[] }> {
    const fromEvent = subject.events.length;
    const fromCommand = subject.mpv.commands.length;
    let released = fromCommand;
    subject.mpv.holdLoadfile = whileLoading !== undefined;
    subject.host.command({ type: 'load-next', request: video(title) });
    if (whileLoading) {
        await until(() => subject.mpv.isHoldingLoadfile);
        await whileLoading();
        subject.mpv.holdLoadfile = false;
        released = subject.mpv.commands.length;
        subject.mpv.releaseLoadfile();
    }
    await until(() => {
        const order = subject.mpv.loadOrder(fromCommand);
        const events = subject.events.slice(fromEvent);
        const answered = whileLoading ? subject.mpv.pauseCommands(released).length > 0 : order.at(-1) !== 'loadfile' && order.includes('loadfile');
        return loads(events) === 1 && answered && lastPaused(events) === subject.mpv.paused;
    });
    return { events: subject.events.slice(fromEvent), order: subject.mpv.loadOrder(fromCommand) };
}

const PLAYING_ORDER = ['loadfile', 'pause false'];
const AWAY_ORDER = ['pause true', 'loadfile', 'pause true'];
const PAUSED_WHILE_LOADING_ORDER = ['loadfile', 'pause true', 'pause true'];

async function pauseByViewer(subject: ReturnType<typeof setUp>): Promise<void> {
    subject.host.command({ type: 'pause' });
    await until(() => subject.mpv.paused && lastPaused(subject.events) === true);
}

async function openPlaying(subject: ReturnType<typeof setUp>): Promise<void> {
    await subject.host.open(video('First'));
    await until(() => loads(subject.events) === 1 && lastPaused(subject.events) === false);
}

describe('pausing the Vora player and the next video', () => {
    it('starts the next video playing after the last one ended paused, as the other Vora clients do', async () => {
        const subject = setUp();
        await openPlaying(subject);
        subject.mpv.end();
        await until(() => lastPaused(subject.events) === true);

        const next = await playNext(subject, 'Next');

        expect(next.order).toEqual(PLAYING_ORDER);
        expect(subject.mpv.paused).toBe(false);
        expect(lastPaused(next.events)).toBe(false);
    });

    it('keeps the next video paused after the computer slept, until the viewer presses play', async () => {
        const subject = setUp();
        await openPlaying(subject);

        expect(await subject.host.pauseWhileAway()).toBe(true);
        await until(() => subject.mpv.paused && lastPaused(subject.events) === true);
        const next = await playNext(subject, 'Next');

        expect(next.order).toEqual(AWAY_ORDER);
        expect(subject.mpv.paused).toBe(true);
        expect(lastPaused(next.events)).toBe(true);

        subject.host.command({ type: 'play' });
        await until(() => !subject.mpv.paused);
        subject.mpv.end();
        await until(() => lastPaused(subject.events) === true);
        const after = await playNext(subject, 'After');

        expect(after.order).toEqual(PLAYING_ORDER);
        expect(lastPaused(after.events)).toBe(false);
    });

    it('keeps an up-next countdown that was paused at the end from playing the next video when the computer wakes', async () => {
        const subject = setUp();
        await openPlaying(subject);
        subject.mpv.end();
        await until(() => lastPaused(subject.events) === true);

        expect(await subject.host.pauseWhileAway()).toBe(false);
        const fromEvent = subject.events.length;
        const next = await playNext(subject, 'Next');

        expect(next.order).toEqual(AWAY_ORDER);
        expect(subject.mpv.paused).toBe(true);
        await until(() => pausedStates(subject.events.slice(fromEvent)).length >= 2);
        await new Promise(resolve => setTimeout(resolve, 100));
        expect(pausedStates(subject.events.slice(fromEvent))).toEqual([true, true]);
    });

    it('keeps the next video paused when the computer sleeps while it loads', async () => {
        const subject = setUp();
        await openPlaying(subject);

        const next = await playNext(subject, 'Next', () => subject.host.pauseWhileAway());

        expect(next.order).toEqual(PAUSED_WHILE_LOADING_ORDER);
        expect(subject.mpv.paused).toBe(true);
        expect(lastPaused(next.events)).toBe(true);
    });

    it('keeps the next video paused when the viewer pauses while it loads', async () => {
        const subject = setUp();
        await openPlaying(subject);

        const next = await playNext(subject, 'Next', () => pauseByViewer(subject));

        expect(next.order).toEqual(PAUSED_WHILE_LOADING_ORDER);
        expect(subject.mpv.paused).toBe(true);
        expect(lastPaused(next.events)).toBe(true);

        subject.host.command({ type: 'play' });
        await until(() => !subject.mpv.paused);
        subject.mpv.end();
        await until(() => lastPaused(subject.events) === true);
        const after = await playNext(subject, 'After');

        expect(after.order).toEqual(PLAYING_ORDER);
        expect(subject.mpv.paused).toBe(false);
    });

    it.each<ChromeIntent>([
        { type: 'select-quality', id: 'original' },
        { type: 'select-audio', id: 'a1' },
        { type: 'select-subtitle', id: null },
    ])('keeps a video the viewer paused paused when it restarts for a new track ($type)', async intent => {
        const subject = setUp();
        await openPlaying(subject);
        await pauseByViewer(subject);

        subject.mpv.intent(intent);
        await until(() => subject.events.some(event => event.type === 'intent'));
        const next = await playNext(subject, 'Restarted');

        expect(next.order).toEqual(AWAY_ORDER);
        expect(subject.mpv.paused).toBe(true);
        expect(lastPaused(next.events)).toBe(true);
    });

    it.each<ChromeIntent>([
        { type: 'play-next' },
        { type: 'play-previous' },
    ])('starts the next video playing when the viewer paused and then chose another video ($type)', async intent => {
        const subject = setUp();
        await openPlaying(subject);
        await pauseByViewer(subject);

        subject.mpv.intent(intent);
        await until(() => subject.events.some(event => event.type === 'intent'));
        const next = await playNext(subject, 'Next');

        expect(next.order).toEqual(PLAYING_ORDER);
        expect(subject.mpv.paused).toBe(false);
        expect(lastPaused(next.events)).toBe(false);
    });

    it('starts the next video playing when the viewer paused and the video then reached its end', async () => {
        const subject = setUp();
        await openPlaying(subject);
        await pauseByViewer(subject);

        subject.mpv.end();
        await until(() => subject.events.some(event => event.type === 'ended'));
        const next = await playNext(subject, 'Next');

        expect(next.order).toEqual(PLAYING_ORDER);
        expect(subject.mpv.paused).toBe(false);
    });

    it('keeps the next video paused after a pause the viewer pressed before the player was ready', async () => {
        const subject = setUp();

        const opening = subject.host.open(video('First'));
        subject.host.command({ type: 'pause' });
        await opening;
        await until(() => loads(subject.events) === 1 && lastPaused(subject.events) === true);

        expect(subject.mpv.loadOrder()).toEqual(AWAY_ORDER);
        expect(subject.mpv.paused).toBe(true);
    });

    it('adds a subtitle the page sent before mpv was ready once the video is loaded', async () => {
        const subject = setUp();

        const opening = subject.host.open(video('First'));
        subject.host.command({ type: 'tracks', subtitleTrack: null });
        subject.host.command({ type: 'sub-add', subtitle: { title: 'French', vtt: 'WEBVTT' } });
        await opening;
        await until(() => subject.mpv.commands.some(command => command[0] === 'sub-add'));

        const names = subject.mpv.commands.map(command => command[0] === 'set_property' ? command[1] : command[0]);
        expect(names.lastIndexOf('sid')).toBeLessThan(names.indexOf('sub-add'));
        expect(subject.mpv.commands.find(command => command[0] === 'sub-add')?.at(-1)).toBe('French');
    });

    it('only warns, and shows no error, when mpv does not answer the pause for the next video', async () => {
        const subject = setUp();
        await openPlaying(subject);
        await subject.host.pauseWhileAway();
        await until(() => subject.mpv.paused);
        subject.mpv.refusePause = true;

        const next = await playNext(subject, 'Away');
        await until(() => subject.warnings.length === 2);
        await new Promise(resolve => setTimeout(resolve, 100));

        expect(next.order).toEqual(AWAY_ORDER);
        expect(subject.warnings).toEqual(['mpv did not keep the next video paused', 'mpv did not keep the next video paused']);
        expect(subject.events.some(event => event.type === 'error')).toBe(false);
        expect(subject.host.isPlaying).toBe(true);
    });

    it('only warns, and shows no error, when mpv does not answer the play for the next video', async () => {
        const subject = setUp();
        await openPlaying(subject);
        subject.mpv.refusePause = true;

        const next = await playNext(subject, 'Next');
        await until(() => subject.warnings.length === 1);
        await new Promise(resolve => setTimeout(resolve, 100));

        expect(next.order).toEqual(PLAYING_ORDER);
        expect(subject.warnings).toEqual(['mpv did not start the next video playing']);
        expect(subject.events.some(event => event.type === 'error')).toBe(false);
    });

    it.each<ChromeIntent>([
        { type: 'play-next' },
        { type: 'play-previous' },
        { type: 'select-quality', id: 'original' },
        { type: 'select-audio', id: 'a1' },
        { type: 'select-subtitle', id: null },
    ])('starts the next video playing when the viewer is back and uses the player ($type)', async intent => {
        const subject = setUp();
        await openPlaying(subject);
        await subject.host.pauseWhileAway();
        await until(() => subject.mpv.paused);

        subject.mpv.intent(intent);
        await until(() => subject.events.some(event => event.type === 'intent'));
        subject.mpv.end();
        const next = await playNext(subject, 'Next');

        expect(next.order).toEqual(PLAYING_ORDER);
        expect(subject.mpv.paused).toBe(false);
    });

    it('keeps the next video paused when the computer sleeps after the viewer used the player', async () => {
        const subject = setUp();
        await openPlaying(subject);
        await subject.host.pauseWhileAway();
        subject.mpv.intent({ type: 'play-next' });
        await until(() => subject.events.some(event => event.type === 'intent'));

        await subject.host.pauseWhileAway();
        const next = await playNext(subject, 'Next');

        expect(next.order).toEqual(AWAY_ORDER);
        expect(subject.mpv.paused).toBe(true);
    });

    it('keeps the next video paused through chrome intents that do not change the video', async () => {
        const subject = setUp();
        await openPlaying(subject);
        await subject.host.pauseWhileAway();
        subject.mpv.intent({ type: 'cancel-up-next' });
        await until(() => subject.events.some(event => event.type === 'intent'));

        const next = await playNext(subject, 'Next');

        expect(next.order).toEqual(AWAY_ORDER);
    });

    it('starts the video paused when the computer sleeps before mpv answers', async () => {
        const subject = setUp();

        const opening = subject.host.open(video('First'));
        expect(await subject.host.pauseWhileAway()).toBe(false);
        await opening;
        await until(() => loads(subject.events) === 1);

        expect(subject.mpv.loadOrder()).toEqual(AWAY_ORDER);
        expect(subject.mpv.paused).toBe(true);
        expect(lastPaused(subject.events)).toBe(true);
    });

    it('pauses again on waking when mpv had not paused before the computer slept', async () => {
        const subject = setUp();
        await openPlaying(subject);
        subject.mpv.ignorePause = true;

        expect(await subject.host.pauseWhileAway()).toBe(true);
        subject.mpv.ignorePause = false;
        expect(subject.mpv.paused).toBe(false);

        expect(await subject.host.keepPausedWhileAway()).toBe(true);
        await until(() => subject.mpv.paused && lastPaused(subject.events) === true);
        expect(await subject.host.keepPausedWhileAway()).toBe(false);
    });

    it('says the player did not pause, with a warning, when mpv refuses the pause', async () => {
        const subject = setUp();
        await openPlaying(subject);
        subject.mpv.refusePause = true;

        expect(await subject.host.pauseWhileAway()).toBe(false);
        expect(await subject.host.keepPausedWhileAway()).toBe(false);
        expect(subject.warnings).toEqual(['mpv did not pause the Vora player', 'mpv did not pause the Vora player']);
        expect(subject.mpv.paused).toBe(false);
    });

    it('never pauses on waking a video the viewer was not away from, or played again', async () => {
        const subject = setUp();
        await openPlaying(subject);

        expect(await subject.host.keepPausedWhileAway()).toBe(false);
        await subject.host.pauseWhileAway();
        await until(() => subject.mpv.paused);
        subject.host.command({ type: 'play' });
        await until(() => !subject.mpv.paused);
        const fromCommand = subject.mpv.commands.length;

        expect(await subject.host.keepPausedWhileAway()).toBe(false);
        await new Promise(resolve => setTimeout(resolve, 100));
        expect(subject.mpv.pauseCommands(fromCommand)).toEqual([]);
        expect(subject.mpv.paused).toBe(false);
    });

    it('does nothing while nothing is playing', async () => {
        const { host } = setUp();

        expect(await host.pauseWhileAway()).toBe(false);
        expect(await host.keepPausedWhileAway()).toBe(false);
    });
});
