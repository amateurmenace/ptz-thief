# Build an engineering preview

Use Node.js 22.24.0, npm 10 and the Apple command line tools on Mac. Run from the desktop directory of a clean checkout. The build verifies the downloaded CPython runtime and includes the three Blackmagic SDK interface files under native/sdk. It never copies installed drivers, application support data or camera settings.

```sh
npm ci
npm audit
npm test
npm run e2e
npm run package:mac
npm run smoke
npm run package:win
npm run stage
```

For a longer offline check on macOS after preparing the runtime, run the isolated worker with simulated observations. This adds 30 recall trials with varied response gain and sample timing.

```sh
.tmp/runtime-darwin/ptz-worker -I -B -S -X utf8 test/worker.py --long-recalls
```

On Windows x64 use the same first four commands, then run `npm run package:win`, `npm run smoke` and `npm run stage -- windows`. GitHub Actions can check both platforms. The optional compatibility and source refresh scripts require an adjacent engineering checkout. They are unnecessary for a clean desktop build.

Review the allowlisted source in release/local-source-v0.9.3 and the checksummed installers under release/v0.9.3. Stage compares embedded modules, the SDK, Companion archive and application assets. Inspect screenshots for private data. Keep profiles, credential material, local evidence, captures and signing tools out of the repository.

These preview builds use a Mac ad hoc seal and unsigned Windows Setup. Before a production release, test on clean hosts and off-air hardware. Sign nested Mac executables and bundles, notarize and staple the disk image. Sign Windows executables and the final installer with a trusted publisher certificate. Regenerate checksums after signing and verify the downloaded files.

## Installer validation

On a clean test machine, with no live rig or other bridge, check that only missing components are offered. Confirm cancel leaves the system unchanged. Test a normal vendor installation after reviewing the native prompts, restart if required and recheck. Verify another run offers no replacement. For macOS check both products. For Windows x64 check only ATEM. Test missing internet and low space. Review any new vendor version, installer publisher, archive contents and download action before changing the pins in src/core/drivers.ts and src/host/packages.ts. Never commit vendor archives or temporary URLs.

## Mac network identity

The Universal launcher ships with two Electron build UUIDs shared by unrelated products. After fuse configuration and before signing, scripts/build-id.mjs gives each architecture a distinct build UUID derived from its original UUID, app identifier, version and packaged archive. The packager verifies both values after signing. Verify permission attribution on a clean Mac. Use an Apple-issued signing identity for distribution. See [Apple TN3179](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy) and [TN3178](https://developer.apple.com/documentation/technotes/tn3178-checking-for-and-resolving-build-uuid-problems).

On macOS, keep one installed copy for day-to-day use. Store earlier releases as disk images instead of launching several extracted bundles with the same name. Apple describes [why multiple versions can confuse Local Network settings](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy) and [why ad hoc code identities change across builds](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements). Fresh build UUIDs cannot supply a stable signing identity.

The native UDP check waits up to three seconds for a path, including during a permission prompt. The desktop retries that read-only check up to twice for a denied or unavailable path. Before starting the built-in bridge, it revalidates routes and the relay. Never retry camera commands, change privacy preferences, reuse another executable's UUID or disable network protections as part of a diagnostic.

For attended verification, quit PTZ Thief and other bridge sessions. With a saved Studio profile on a Mac, run the following command against an installed copy. It checks only the selected rig's paths and reads HDMI 6 capabilities. A first permission prompt can interrupt the check. Allow PTZ Thief, then repeat. The output contains local addresses and should stay private.

```sh
open -n -W --stdout /dev/stdout --stderr /dev/stderr '/Applications/PTZ Thief.app' --args --verify-rig
```

## Production acceptance

- Verify the same mounted lens, zero reference, off-air feed and physical stop. Alternate short and long recalls from both Sony and the app, including the 3 ↔ 2 path. Compare settled pictures to saved Thunderbolt snapshots. Log target error, travel and settling time, overshoot and visible stalls for each run.
- Exercise manual takeover, camera selection changes, a missed release and interrupted telemetry. Measure receiver-side expiry under supervision. Verify reconnect never restarts a move. Run a full real shift with idle periods, repeated moves, thumbnail saves and preview enabled. Monitor CPU, memory and dropped frames.
- Verify red focus peaking stays local. Check color undo, concurrent external edits, failed writes and interrupted batch resets on HDMI 6. Review exported logs for sensitive data.
- Run fresh-install and upgrade tests on supported Mac and Windows hardware. Verify permissions, ATEM capabilities, settings migration and rollback with user presets intact. Sign and notarize Mac builds and sign Windows installers before public distribution.
- Confirm license terms for the project and each redistributable. Validate any wired adapter separately before advertising support. Record real hardware and software versions with test results.

## Transfer to a signing Mac and a Windows PC

From the desktop folder after staging both previews, ZIP the matching local-source-vVERSION folder as release/PTZ-Thief-VERSION-source.zip, then run `python3 scripts/transfer/prepare.py`. The resulting transfer-vVERSION directory contains two independently checksummed kits and operator instructions. Transfer each whole ZIP to its target machine. Verify the SHA-256 of the ZIP against the original build Mac before opening. Each kit includes the matching source ZIP. Keep keys on the signing machines. Never distribute the transfer kits as public installers.

The Mac command signs nested code before the main bundle. It permits JIT for Electron and restricts the third-party library exception to the two native Blackmagic helpers. A local ad hoc rehearsal uses `--rehearse` and discards the result. Only a real Developer ID, hardened runtime launch, Apple acceptance and a stapled distribution pass the Mac signing gate. See [Apple code signing](https://developer.apple.com/library/archive/technotes/tn2206/_index.html) and [notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).

On Windows use the included offline and separate hardware checks. Optional signing uses a Windows code signing identity from the current user certificate store and [SignTool](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool) with SHA-256 and timestamping. Test the signed installer, application and uninstaller on a clean PC. Do not publish a preview as a signed build.
