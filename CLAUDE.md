# Vora Desktop — guide for Claude

The design lives in the server repo, not here: **`VoraMediaServer/docs/clients/desktop/`**
(start at its `README.md`, then the numbered docs). Read the doc for what you are working
on before changing code. If this code and those docs disagree, tell Andy, and fix the doc
in VoraMediaServer.

## What this repo is

An Electron shell that loads the Vora web client from the user's own server and plays video
in mpv (doc 04) under a Lua chrome that copies the web player; installers and releases are doc 05.

| Path | Holds |
| --- | --- |
| `src/main/` | The main process: window (`windowManager.ts`), connect flow, certificate trust, settings, logging, IPC router, pausing the player when the computer sleeps, or on Windows when the screen locks, and keeping the next video paused until the viewer presses play, plays the next or previous video, or picks a quality, audio or subtitle track (`powerPause.ts`); a pause the viewer pressed holds through the next video's load and through a quality, audio or subtitle pick, and only play, Next, Previous or the end of the video lets the next one start playing (`mpvHost.ts`) |
| `src/main/mpv*.ts` | The player: finding mpv (`mpvDiscovery.ts`), its settings file and arguments (`mpvConfig.ts`), the JSON IPC (`mpvIpc.ts`), mpv events → `PlayerEvent`s (`mpvPlayback.ts`), the server's track choice → mpv track ids (`mpvTracks.ts`), and the process itself (`mpvHost.ts`) |
| `src/preload/index.ts` | Exposes `window.voraDesktop` to the server's page or `window.voraShell` to the bundled pages, never both, and only what the main process allows |
| `src/shared/bridge.ts` | The bridge contract, a byte-for-byte copy of `VoraMediaServer/src/Vora.Web/src/desktop/desktopBridge.ts` |
| `src/shared/shell.ts` | IPC channel names and the bundled pages' API |
| `src/pages/` | The bundled connect and error pages |
| `src/player/` | What mpv loads: the chrome (`vora/main.lua` for state, input and timers, `view.lua` for the layout, `draw.lua` for ASS drawing, `icons.lua` generated), `input.conf` (every key and mouse event goes to the chrome), `icons/` (the web player's SVGs) and `fonts/` (Inter, SIL OFL) |
| `docs/player-parity.md` | Every web player element and where it is in the desktop player |
| `electron-builder.config.ts` | The installers: one config, QA or prod from `VORA_CHANNEL`, fuses, bundled mpv and player files |
| `src/main/updater.ts`, `updatePolicy.ts` | Auto-update from GitHub Releases, per channel: 30 s after start, hourly, and on focus after 15 min; never prompts during playback |
| `src/main/appIdentity.ts` | Each app's id, name, executable name, icon and Windows notification id; the builder config and the app both read it |
| `src/main/notificationShortcut.ts`, `notificationRegistration.ts` | Puts the app id and notification id on the Start menu shortcut at startup, which Windows needs before it shows a notification |
| `.github/workflows/` | `pr.yml` (checks, mpv, bridge, installers), `package.yml` (the shared packaging), `qa.yml` (a QA prerelease per push to `main`), `release.yml` (prod installers for a published release) |
| `.github/RELEASING.md` | How to release, the unsigned installers, and the Linux release notes |
| `resources/` | Icons, and the Windows mpv (`resources/mpv/`, git-ignored, filled by `npm run fetch-mpv` from the pin in `scripts/mpv-windows.json`) |

## Rules

- **TypeScript is strict.** No `any`. `unknown` only for a caught error. IPC payloads are
  `IpcValue` (`src/main/values.ts`) and go through a validator before use.
- **No comments in code.** Comments in workflow YAML are fine.
- **The bridge contract is defined in Vora.Web.** Change `desktopBridge.ts` there first
  (additive only; bump `DESKTOP_BRIDGE_VERSION` when a member is added), then copy it to
  `src/shared/bridge.ts`. The `Bridge contract` check fails on any difference.
- **The renderer runs code from a network server.** Every `ipcMain` handler goes through
  the access check in `registerBridge` (the server's page or a bundled page) and validates
  its payload (`playerRequests.ts`, `desktopSettings.ts`, `externalLinks.ts`). Only https links
  leave the app, in the system browser. The one exception is `bridge.openExternal`, which also
  opens an http(s) address on the connected server's own origin (the pairing page for "Sign in
  with your browser", the start address of a provider sign-in) and nothing else. Its https
  addresses are exactly what the window-open rule already sends to the browser (Account
  settings' Link opens the identity provider's own sign-in address). Never accept a certificate error except a pinned fingerprint for
  a saved Vora server. Never hand mpv or `shell.openPath` a path or address that came from
  the renderer unchecked. Never add `--no-sandbox`, `nodeIntegration` or webviews.
- **No Vora logic in the shell or in Lua.** What plays, when auto-skip fires and what Up
  Next shows are decided in Vora.Web's `usePlaybackController`. The chrome draws
  `PlayerChromeState` and sends `ChromeIntent`s; only volume, mute and fullscreen are its own.
- **The chrome must run on mpv 0.37** (Ubuntu 24.04's). Keep Lua to what that version has,
  and take one value from calls that may return more (`format_json` returns a second
  value there). The `Player with mpv` check runs the chrome in that version.
- **`icons.lua` is generated.** Change an SVG in `src/player/icons/` and run
  `npm run build-icons`; a test fails when the two disagree.
- **QA and prod differ only through `appIdentity.ts`.** Never hard-code an app id, name or
  icon elsewhere. The packaged `productName` must be the app's own (`extraMetadata`): it
  names `userData`, so a QA build that said "Vora" shared prod's settings.
- **Windows shows a notification only for an app id a Start menu shortcut carries.** The
  app sets its id and a fixed notification id (`setAppUserModelId`,
  `setToastActivatorCLSID`) and writes both onto its shortcut at startup. Left to Electron,
  the shortcut is rewritten when the first notification is shown, and Windows drops that
  notification.
- **State is JSON in `userData`,** written with `writeJson` (temp file, then rename).
- **Ask before adding a dependency** the plan doesn't name.
- **Before pushing:** `npm run lint` (0 errors, 0 warnings), `npm run typecheck`,
  `npm test`, `npm run build`. In a VS Code terminal, unset `ELECTRON_RUN_AS_NODE` before
  starting Electron, or it runs as plain Node.
- **Branch and PR for every change;** `main` is protected.
