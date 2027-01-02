import type { DesktopChannel, DesktopLook, DesktopPlatform, MpvStatus } from './bridge';

export interface SavedServer {
    id: string;
    url: string;
    name: string;
    lastUsedAt: string;
}

export type ProbeResult =
    | { kind: 'ok'; url: string; name: string }
    | { kind: 'invalid'; message: string }
    | { kind: 'untrusted'; url: string; host: string; fingerprint: string; changed: boolean }
    | { kind: 'unreachable'; url: string; message: string; tried?: 'https' | 'both' }
    | { kind: 'not-vora'; url: string };

export interface VoraShellApi {
    shellVersion: string;
    channel: DesktopChannel;
    look: DesktopLook | null;
    servers(): Promise<SavedServer[]>;
    probe(input: string): Promise<ProbeResult>;
    trust(url: string, fingerprint: string): Promise<ProbeResult>;
    connect(url: string): Promise<ProbeResult>;
    open(id: string): Promise<void>;
    forget(id: string): Promise<SavedServer[]>;
    retry(): void;
    switchServer(): void;
}

export type PageInit =
    | { kind: 'server'; bridgeVersion: number; shellVersion: string; channel: DesktopChannel; platform: DesktopPlatform; mpv: MpvStatus; isOffline: boolean }
    | { kind: 'shell'; shellVersion: string; channel: DesktopChannel; look: DesktopLook | null }
    | { kind: 'none' };

export type LoadFailure =
    | { kind: 'unreachable'; url: string; message: string }
    | { kind: 'untrusted'; url: string; host: string; fingerprint: string; changed: boolean };

export const Ipc = {
    pageInit: 'vora:page-init',
    capabilities: 'vora:capabilities',
    openExternal: 'vora:open-external',
    setLook: 'vora:set-look',
    settingsGet: 'vora:settings-get',
    settingsSet: 'vora:settings-set',
    settingsOpenAdvanced: 'vora:settings-open-advanced',
    playerOpen: 'vora:player-open',
    playerCommand: 'vora:player-command',
    playerChromeState: 'vora:player-chrome-state',
    playerScrubSprite: 'vora:player-scrub-sprite',
    playerClose: 'vora:player-close',
    playerEvent: 'vora:player-event',
    mpvChanged: 'vora:mpv-changed',
    downloadsList: 'vora:downloads-list',
    downloadsProfiles: 'vora:downloads-profiles',
    downloadsSpace: 'vora:downloads-space',
    downloadsSetLimit: 'vora:downloads-set-limit',
    downloadsSave: 'vora:downloads-save',
    downloadsSetInfo: 'vora:downloads-set-info',
    downloadsPause: 'vora:downloads-pause',
    downloadsResume: 'vora:downloads-resume',
    downloadsRemove: 'vora:downloads-remove',
    downloadsRemoveProfile: 'vora:downloads-remove-profile',
    downloadsRemoveAll: 'vora:downloads-remove-all',
    downloadsReadText: 'vora:downloads-read-text',
    downloadsWriteText: 'vora:downloads-write-text',
    downloadsRememberPin: 'vora:downloads-remember-pin',
    downloadsCheckPin: 'vora:downloads-check-pin',
    downloadsSaveApp: 'vora:downloads-save-app',
    downloadsServerAnswers: 'vora:downloads-server-answers',
    downloadsGoOffline: 'vora:downloads-go-offline',
    downloadsGoOnline: 'vora:downloads-go-online',
    downloadsChanged: 'vora:downloads-changed',
    switchServer: 'vora:switch-server',
    shellServers: 'vora:shell-servers',
    shellProbe: 'vora:shell-probe',
    shellTrust: 'vora:shell-trust',
    shellConnect: 'vora:shell-connect',
    shellOpen: 'vora:shell-open',
    shellForget: 'vora:shell-forget',
    shellRetry: 'vora:shell-retry',
} as const;
