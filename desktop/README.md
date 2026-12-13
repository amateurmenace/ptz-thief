# PTZ Thief

Desktop rig planning and status monitoring for camera operators. Use the [operator guide](docs/INSTALL.md) for installation, backup and recovery. See [release notes](docs/RELEASE-NOTES.md) and the [release checklist](docs/RELEASING.md) for candidate status.

![Generated demo signals in PTZ Thief](docs/monitor.png)

## What ships

The app runs without a terminal, Python, login or network service. A built-in demo animates generated signals and never connects to equipment. For live monitoring a compatible BIG PTZ bridge must be running on the same computer. This repository contains the desktop client. It provides no camera driver, relay installation, calibration, arming or movement.

The reference system routes Sony RM-IP500 events through Companion to a bridge. A DJI RS 3 Pro and RavenEye handle pan and tilt. The DJI motor turns the physical zoom ring. Electronic focus travels through the ATEM connection. Combined mode and one-push AF in the reference engine require the verified Pocket 6K path on HDMI 6. Profiles can describe other assignments for planning. No hardware support is inferred from a profile.

## Data boundaries

- The main process reads only GET /status from a fixed loopback HTTP endpoint at 127.0.0.1 port 8765. One in-flight request, nominal 500 ms cadence, 1.2 s deadline, 64 KiB ceiling and no redirects. The client retries after failure. The local service has no authentication. Only use it on a trusted host. Never expose the bridge on a network.
- A sandboxed renderer loads packaged assets through a local application protocol. It has no Node access, arbitrary filesystem APIs, external navigation or network permission. The preload exposes a limited API with sender checks in the main process. Status parsing drops unneeded payload fields. Only a short history of samples stays in memory. There is no analytics service.
- Local adapter labels use macOS network service order or OS interface names. Check routes explicitly selects a source address via a temporary connected UDP socket without writing a datagram. No port claiming on the controller, address changes, firewall modifications or network scans. The app does not prove reachability or incoming interface ownership.
- Save writes rigs-v1.json atomically under Electron userData. The app rejects malformed libraries without overwriting them. Imported plans are strictly validated as big-ptz-rig/1 with a 16 KiB limit. The editor never reads engine config files. Exports use new names and private permissions where supported.
- The technician handoff is for review in a distinct, stopped bridge installation. It includes a complete defaults.toml, a config.json with the engine's allowed overrides, rig.bigptz.json and instructions. It omits measured limits and grants no approvals. The current engine has a fixed Wi-Fi service label, site-specific relay and combined-mode checks, and Mac-specific transport helpers. Adapting and recommissioning them requires separate work.

## Develop

Use Node.js 22.24.0 and npm 10 from this folder. All runtime code, fonts and icons are bundled by esbuild. A lockfile pins the build toolchain. No global packages are required.

```sh
npm ci
npm test
npm run e2e
npm start
```

The tests use generated fixtures, an ephemeral loopback server and temporary profiles under .tmp. The UI suite runs the native Electron app, mocks file selection, disables device route checks and captures only synthetic data. It covers disabled and idle states, lost status, stale revisions, storage, restart, handoff and recovery.

When a compatible bridge checkout is adjacent to this folder, npm run compat -- /path/to/python runs the optional Python 3.11+ contract test. It points the engine's configuration readers at generated files in a temporary directory. It never starts an engine or accesses a production configuration.

The renderer lives in src/ui, shared data contracts in src/core, and host permissions and storage in src/host. Repeated hardware details in the original schematic are generated in scripts/rig-art.mjs. The app and platform icons share assets/mark.svg.

## Distribution

Run npm run package:mac on macOS for a Universal disk image. Run npm run package:win on Windows x64 or macOS to compile the Windows x64 per-user installer. Both include third-party notices and Chromium credits. Run npm run smoke on the target OS, then follow the [release checklist](docs/RELEASING.md).

No open-source license has been granted for the original application. Dependencies retain their respective licenses. Product names belong to their owners. No vendor endorsement is implied.
