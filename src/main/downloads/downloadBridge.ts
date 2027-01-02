import { Ipc } from '../../shared/shell';
import type { IpcValue } from '../values';
import { appFilesFrom, filesFrom, infoFrom, keyFrom, limitFrom, orNull, pinFrom, profileIdFrom, textFrom, textNameFrom } from './downloadRequests';
import type { Downloads } from './downloads';
import type { TransferFetcher } from './fileTransfer';

export type Handle = <T>(channel: string, handler: (...args: IpcValue[]) => T | Promise<T>) => void;

export function registerDownloads(handle: Handle, downloads: Downloads, fetcher: TransferFetcher, serverAnswers: () => Promise<boolean>): void {
    const manager = () => downloads.current().manager;
    const store = () => downloads.current().store;

    handle(Ipc.downloadsList, profileId => manager().list(profileIdFrom(profileId)));
    handle(Ipc.downloadsProfiles, () => store().profiles());
    handle(Ipc.downloadsSpace, profileId => manager().space(profileIdFrom(profileId)));
    handle(Ipc.downloadsSetLimit, (profileId, limit) => manager().setLimit(profileIdFrom(profileId), limitFrom(limit)));
    handle(Ipc.downloadsSave, (profileId, key, info, files) =>
        manager().save(profileIdFrom(profileId), keyFrom(key), infoFrom(info), filesFrom(files, downloads.current().origin)));
    handle(Ipc.downloadsSetInfo, (profileId, key, info) => manager().setInfo(profileIdFrom(profileId), keyFrom(key), infoFrom(info)));
    handle(Ipc.downloadsPause, (profileId, key) => manager().pause(profileIdFrom(profileId), keyFrom(key)));
    handle(Ipc.downloadsResume, (profileId, key) => manager().resume(profileIdFrom(profileId), keyFrom(key)));
    handle(Ipc.downloadsRemove, (profileId, key) => manager().remove(profileIdFrom(profileId), keyFrom(key)));
    handle(Ipc.downloadsRemoveProfile, async profileId => {
        await downloads.current().pins.remember(profileIdFrom(profileId), null);
        await manager().removeProfile(profileIdFrom(profileId));
    });
    handle(Ipc.downloadsRemoveAll, () => {
        downloads.current().pins.forgetAll();
        return manager().removeAll();
    });
    handle(Ipc.downloadsReadText, (profileId, key, name) => store().readText(orNull(profileId, profileIdFrom), orNull(key, keyFrom), textNameFrom(name)));
    handle(Ipc.downloadsWriteText, (profileId, key, name, text) =>
        store().writeText(orNull(profileId, profileIdFrom), orNull(key, keyFrom), textNameFrom(name), textFrom(text)));
    handle(Ipc.downloadsRememberPin, (profileId, pin) => downloads.current().pins.remember(profileIdFrom(profileId), orNull(pin, pinFrom)));
    handle(Ipc.downloadsCheckPin, (profileId, pin) => downloads.current().pins.check(profileIdFrom(profileId), pinFrom(pin)));
    handle(Ipc.downloadsSaveApp, files => {
        if (downloads.isOffline) return Promise.resolve();
        const { app, origin } = downloads.current();
        return app.save(origin, appFilesFrom(files), fetcher);
    });
    handle(Ipc.downloadsServerAnswers, serverAnswers);
}
