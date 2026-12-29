import type { PlayerCommand } from '../shared/bridge';

export interface PowerEvents {
    on(event: 'suspend', listener: () => void): unknown;
    on(event: 'lock-screen', listener: () => void): unknown;
}

export interface PausablePlayer {
    readonly isPlaying: boolean;
    command(command: PlayerCommand): void;
}

export function pauseWhenAway(power: PowerEvents, player: PausablePlayer, log: (message: string) => void): void {
    const pause = (reason: string) => {
        if (!player.isPlaying) return;
        log(`Paused the Vora player because ${reason}`);
        player.command({ type: 'pause' });
    };
    power.on('suspend', () => pause('the computer is going to sleep'));
    power.on('lock-screen', () => pause('the screen was locked'));
}
