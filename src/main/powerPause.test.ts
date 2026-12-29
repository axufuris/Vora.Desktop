import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { pauseWhenAway } from './powerPause';

function setUp(answers: { pause?: boolean; keepPaused?: boolean } = {}) {
    const power = new EventEmitter();
    const calls: string[] = [];
    const logged: string[] = [];
    const player = {
        pauseWhileAway: () => { calls.push('pause'); return answers.pause ?? true; },
        keepPausedWhileAway: () => { calls.push('keep paused'); return answers.keepPaused ?? false; },
    };
    pauseWhenAway(power, player, message => { logged.push(message); });
    return { power, calls, logged };
}

describe('pausing the Vora player when nobody can be watching', () => {
    it('pauses when the computer goes to sleep, on Windows and Linux', () => {
        const { power, calls, logged } = setUp();

        power.emit('suspend');

        expect(calls).toEqual(['pause']);
        expect(logged).toEqual(['Paused the Vora player because the computer is going to sleep']);
    });

    it('pauses when the screen is locked on Windows', () => {
        const { power, calls, logged } = setUp();

        power.emit('lock-screen');

        expect(calls).toEqual(['pause']);
        expect(logged).toEqual(['Paused the Vora player because the screen was locked']);
    });

    it('pauses again on waking or unlocking, and says so only when the player was still playing', () => {
        const stillPlaying = setUp({ keepPaused: true });
        stillPlaying.power.emit('resume');
        stillPlaying.power.emit('unlock-screen');

        const alreadyPaused = setUp({ keepPaused: false });
        alreadyPaused.power.emit('resume');

        expect(stillPlaying.calls).toEqual(['keep paused', 'keep paused']);
        expect(stillPlaying.logged).toEqual([
            'Paused the Vora player again because it was still playing when the computer woke',
            'Paused the Vora player again because it was still playing when the screen was unlocked',
        ]);
        expect(alreadyPaused.calls).toEqual(['keep paused']);
        expect(alreadyPaused.logged).toEqual([]);
    });

    it('logs nothing when no pause was sent', () => {
        const { power, calls, logged } = setUp({ pause: false });

        power.emit('suspend');
        power.emit('lock-screen');

        expect(calls).toEqual(['pause', 'pause']);
        expect(logged).toEqual([]);
    });
});
