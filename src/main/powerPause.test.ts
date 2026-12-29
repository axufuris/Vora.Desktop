import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { PlayerCommand } from '../shared/bridge';
import { pauseWhenAway } from './powerPause';

function setUp(isPlaying = true) {
    const power = new EventEmitter();
    const commands: PlayerCommand[] = [];
    const logged: string[] = [];
    const player = { isPlaying, command: (command: PlayerCommand) => { commands.push(command); } };
    pauseWhenAway(power, player, message => { logged.push(message); });
    return { power, player, commands, logged };
}

describe('pausing the Vora player when nobody can be watching', () => {
    it('pauses when the computer goes to sleep', () => {
        const { power, commands, logged } = setUp();

        power.emit('suspend');

        expect(commands).toEqual([{ type: 'pause' }]);
        expect(logged).toEqual(['Paused the Vora player because the computer is going to sleep']);
    });

    it('pauses when the screen is locked', () => {
        const { power, commands } = setUp();

        power.emit('lock-screen');

        expect(commands).toEqual([{ type: 'pause' }]);
    });

    it('stays paused when the computer wakes or the screen is unlocked', () => {
        const { power, commands } = setUp();

        power.emit('suspend');
        power.emit('resume');
        power.emit('lock-screen');
        power.emit('unlock-screen');

        expect(commands).toEqual([{ type: 'pause' }, { type: 'pause' }]);
    });

    it('does nothing when nothing is playing', () => {
        const { power, commands, logged } = setUp(false);

        power.emit('suspend');
        power.emit('lock-screen');

        expect(commands).toEqual([]);
        expect(logged).toEqual([]);
    });
});
