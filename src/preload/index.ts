import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { DownloadChange, MpvStatus, PlayerEvent, VoraDesktopBridge } from '../shared/bridge';
import { Ipc, type PageInit, type VoraShellApi } from '../shared/shell';

function subscribe<T>(channel: string, handler: (payload: T) => void): () => void {
    const listener = (_event: IpcRendererEvent, payload: T) => handler(payload);
    ipcRenderer.on(channel, listener);
    return () => { ipcRenderer.removeListener(channel, listener); };
}

function desktopBridge(init: Extract<PageInit, { kind: 'server' }>): VoraDesktopBridge {
    // The answer can arrive before the page asks for changes, so the last one is kept for it.
    let latestMpv: MpvStatus | null = null;
    subscribe<MpvStatus>(Ipc.mpvChanged, status => { latestMpv = status; });
    return {
        bridgeVersion: init.bridgeVersion,
        shellVersion: init.shellVersion,
        channel: init.channel,
        platform: init.platform,
        mpv: init.mpv,
        onMpvChanged: handler => {
            if (latestMpv) handler(latestMpv);
            return subscribe<MpvStatus>(Ipc.mpvChanged, handler);
        },
        capabilities: () => ipcRenderer.invoke(Ipc.capabilities),
        openExternal: url => ipcRenderer.invoke(Ipc.openExternal, url),
        setLook: look => ipcRenderer.send(Ipc.setLook, look),
        player: {
            open: request => ipcRenderer.invoke(Ipc.playerOpen, request),
            command: command => ipcRenderer.send(Ipc.playerCommand, command),
            setChromeState: state => ipcRenderer.send(Ipc.playerChromeState, state),
            setScrubSprite: spec => ipcRenderer.invoke(Ipc.playerScrubSprite, spec),
            close: () => ipcRenderer.invoke(Ipc.playerClose),
            onEvent: handler => subscribe<PlayerEvent>(Ipc.playerEvent, handler),
        },
        settings: {
            get: () => ipcRenderer.invoke(Ipc.settingsGet),
            set: patch => ipcRenderer.invoke(Ipc.settingsSet, patch),
            openAdvancedFolder: () => ipcRenderer.invoke(Ipc.settingsOpenAdvanced),
        },
        servers: {
            switchServer: () => ipcRenderer.send(Ipc.switchServer),
        },
        downloads: {
            isOffline: init.isOffline,
            list: profileId => ipcRenderer.invoke(Ipc.downloadsList, profileId),
            profiles: () => ipcRenderer.invoke(Ipc.downloadsProfiles),
            space: profileId => ipcRenderer.invoke(Ipc.downloadsSpace, profileId),
            setLimit: (profileId, limitBytes) => ipcRenderer.invoke(Ipc.downloadsSetLimit, profileId, limitBytes),
            save: (profileId, key, info, files) => ipcRenderer.invoke(Ipc.downloadsSave, profileId, key, info, files),
            setInfo: (profileId, key, info) => ipcRenderer.invoke(Ipc.downloadsSetInfo, profileId, key, info),
            pause: (profileId, key) => ipcRenderer.invoke(Ipc.downloadsPause, profileId, key),
            resume: (profileId, key) => ipcRenderer.invoke(Ipc.downloadsResume, profileId, key),
            remove: (profileId, key) => ipcRenderer.invoke(Ipc.downloadsRemove, profileId, key),
            removeProfile: profileId => ipcRenderer.invoke(Ipc.downloadsRemoveProfile, profileId),
            removeAll: () => ipcRenderer.invoke(Ipc.downloadsRemoveAll),
            readText: (profileId, key, name) => ipcRenderer.invoke(Ipc.downloadsReadText, profileId, key, name),
            writeText: (profileId, key, name, text) => ipcRenderer.invoke(Ipc.downloadsWriteText, profileId, key, name, text),
            rememberPin: (profileId, pin) => ipcRenderer.invoke(Ipc.downloadsRememberPin, profileId, pin),
            checkPin: (profileId, pin) => ipcRenderer.invoke(Ipc.downloadsCheckPin, profileId, pin),
            saveApp: files => ipcRenderer.invoke(Ipc.downloadsSaveApp, files),
            serverAnswers: () => ipcRenderer.invoke(Ipc.downloadsServerAnswers),
            goOffline: () => ipcRenderer.invoke(Ipc.downloadsGoOffline),
            goOnline: () => ipcRenderer.send(Ipc.downloadsGoOnline),
            onChange: handler => subscribe<DownloadChange>(Ipc.downloadsChanged, handler),
        },
    };
}

function shellApi(init: Extract<PageInit, { kind: 'shell' }>): VoraShellApi {
    return {
        shellVersion: init.shellVersion,
        channel: init.channel,
        look: init.look,
        servers: () => ipcRenderer.invoke(Ipc.shellServers),
        probe: input => ipcRenderer.invoke(Ipc.shellProbe, input),
        trust: (url, fingerprint) => ipcRenderer.invoke(Ipc.shellTrust, url, fingerprint),
        connect: url => ipcRenderer.invoke(Ipc.shellConnect, url),
        open: id => ipcRenderer.invoke(Ipc.shellOpen, id),
        forget: id => ipcRenderer.invoke(Ipc.shellForget, id),
        retry: () => ipcRenderer.send(Ipc.shellRetry),
        switchServer: () => ipcRenderer.send(Ipc.switchServer),
    };
}

const init: PageInit = ipcRenderer.sendSync(Ipc.pageInit);

if (init.kind === 'server') contextBridge.exposeInMainWorld('voraDesktop', desktopBridge(init));
else if (init.kind === 'shell') contextBridge.exposeInMainWorld('voraShell', shellApi(init));
