import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { pauseWhenAway } from './powerPause';

function setUp(answers: { pause?: Promise<boolean>; keepPaused?: boolean } = {}) {
    const power = new EventEmitter();
    const calls: string[] = [];
    const logged: string[] = [];
    const player = {
        pauseWhileAway: () => { calls.push('pause'); return answers.pause ?? Promise.resolve(true); },
        keepPausedWhileAway: () => { calls.push('keep paused'); return Promise.resolve(answers.keepPaused ?? false); },
    };
    pauseWhenAway(power, player, message => { logged.push(message); });
    return { power, calls, logged };
}

const answered = () => new Promise(resolve => setTimeout(resolve, 0));

describe('pausing the Vora player when nobody can be watching', () => {
    it('pauses when the computer goes to sleep, on Windows and Linux', async () => {
        const { power, calls, logged } = setUp();

        power.emit('suspend');
        await answered();

        expect(calls).toEqual(['pause']);
        expect(logged).toEqual(['Paused the Vora player because the computer is going to sleep']);
    });

    it('pauses when the screen is locked on Windows', async () => {
        const { power, calls, logged } = setUp();

        power.emit('lock-screen');
        await answered();

        expect(calls).toEqual(['pause']);
        expect(logged).toEqual(['Paused the Vora player because the screen was locked']);
    });

    it('says it paused only once mpv has answered', async () => {
        let answer: (paused: boolean) => void = () => undefined;
        const { power, logged } = setUp({ pause: new Promise<boolean>(resolve => { answer = resolve; }) });

        power.emit('suspend');
        await answered();
        expect(logged).toEqual([]);

        answer(true);
        await answered();
        expect(logged).toEqual(['Paused the Vora player because the computer is going to sleep']);
    });

    it('pauses again on waking or unlocking, and says so only when the player was still playing', async () => {
        const stillPlaying = setUp({ keepPaused: true });
        stillPlaying.power.emit('resume');
        stillPlaying.power.emit('unlock-screen');

        const alreadyPaused = setUp({ keepPaused: false });
        alreadyPaused.power.emit('resume');
        await answered();

        expect(stillPlaying.calls).toEqual(['keep paused', 'keep paused']);
        expect(stillPlaying.logged).toEqual([
            'Paused the Vora player again because it was still playing when the computer woke',
            'Paused the Vora player again because it was still playing when the screen was unlocked',
        ]);
        expect(alreadyPaused.calls).toEqual(['keep paused']);
        expect(alreadyPaused.logged).toEqual([]);
    });

    it('logs nothing when no pause was sent or mpv did not take it', async () => {
        const { power, calls, logged } = setUp({ pause: Promise.resolve(false) });

        power.emit('suspend');
        power.emit('lock-screen');
        await answered();

        expect(calls).toEqual(['pause', 'pause']);
        expect(logged).toEqual([]);
    });
});
