export interface PowerEvents {
    on(event: 'suspend', listener: () => void): unknown;
    on(event: 'lock-screen', listener: () => void): unknown;
    on(event: 'resume', listener: () => void): unknown;
    on(event: 'unlock-screen', listener: () => void): unknown;
}

export interface AwayPausablePlayer {
    pauseWhileAway(): Promise<boolean>;
    keepPausedWhileAway(): Promise<boolean>;
}

export function pauseWhenAway(power: PowerEvents, player: AwayPausablePlayer, log: (message: string) => void): void {
    const pause = (reason: string) => {
        void player.pauseWhileAway().then(paused => { if (paused) log(`Paused the Vora player because ${reason}`); });
    };
    const keepPaused = (reason: string) => {
        void player.keepPausedWhileAway().then(paused => { if (paused) log(`Paused the Vora player again because it was still playing when ${reason}`); });
    };
    power.on('suspend', () => pause('the computer is going to sleep'));
    power.on('lock-screen', () => pause('the screen was locked'));
    power.on('resume', () => keepPaused('the computer woke'));
    power.on('unlock-screen', () => keepPaused('the screen was unlocked'));
}
