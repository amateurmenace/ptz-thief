# Building a review candidate

## Build and stage

From desktop on a Mac with Apple command line tools and Node.js 22.24.0, use the following sequence. The scripts download pinned Electron binaries and verify the NSIS compiler archive against its SHA-256 before extraction. Keep sequential builds in the same working directory.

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

Use npm run stage -- mac or npm run stage -- windows for a single platform. Staging replaces the generated version folder. Stage both together for the combined checksum file. The source directory is generated only by a combined run.

| Location | Purpose |
| --- | --- |
| dist | Local build workspace. Do not distribute this directory. |
| release/v0.1.0 | Review candidates, operator instructions, release notes, notices and SHA256SUMS.txt. |
| release/source | Standalone source allowlist including the desktop workflow. Review the files before using as a repository root. |

Staging checks each app archive against an exact file list and the current build, rejects unexpected files and checks for common private data patterns. Each staged checksum is reread and verified. Always inspect the result for confidential names, network details and unexpected resources. Keep credentials, captures, fixture dumps and site configuration out of the build. Never publish the surrounding hardware workspace as source.

For Windows on a clean Windows x64 host, run npm ci, npm test, npm run e2e, npm run package:win and npm run smoke. Test the resulting installer separately. The workflow uses a clean hosted Windows runner to install, reinstall, launch and remove the app. Its Mac job mounts the DMG read-only, copies the app to a temporary location, checks all Mach-O architectures and launches the demo using the native CPU. The smoke path does not poll a bridge. Do not force Intel execution on an Apple silicon Mac.

The workflow runs on relevant pull requests or a manual dispatch. It has read-only repository permission. A manual dispatch can save short-lived, unsigned review artifacts in GitHub Actions. It never creates a GitHub release. No secrets are needed. Do not use this build path with publisher credentials.

## Third-party review

- The build collects loaded package licenses for Electron, React, React DOM, Scheduler, Zod and Lucide, including the Feather notices, and the SIL Open Font License text for Inter, Space Grotesk and IBM Plex Mono. Inspect THIRD-PARTY-NOTICES.txt and LICENSES.chromium.html in the packaged product. Include required source distributions or offers for applicable upstream components in a public release. Retain corresponding Electron/Chromium versions for that review.
- The Windows installer uses [NSIS](https://nsis.sourceforge.io/License) with zlib compression. Its license text is appended to the Windows notices. Neither the compiler bundle nor optional community plugins are copied into the application.
- No Blackmagic SDK, ATEM binary, DJI software, Sony software, Companion module, Python service, site logo or operator configuration is bundled. Obtain permission and perform a separate license review before adding any of them.
- The current publisher name and bundle ID are provisional. Confirm ownership and select the project license before publishing source. The package is private and UNLICENSED.

## Before a trusted public release

1. Assign a release owner and version. Review source, notices and intended hardware claims. Run the workflow on a reviewed checkout and inspect both artifacts.
2. Follow the [Electron signing guide](https://www.electronjs.org/docs/latest/tutorial/code-signing) with a separately authorized signing process. On macOS, replace the ad-hoc test seal after the final fuse edits with proper inside-out Developer ID Application signing and hardened runtime entitlements. Sign the DMG, submit for [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution), staple, validate and test a quarantined download. No Apple identity or notarization service is used by these scripts.
3. On Windows, apply publisher Authenticode signatures to the finished app executable before compiling the installer. Arrange uninstaller signing during NSIS compilation. Sign and timestamp the final Setup executable. Verify the chain and timestamp on a clean computer with [SignTool](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool). The current script performs no publisher signing.
4. Repeat native install, restart, update, rollback, disconnected operation, high-DPI checks and uninstall on clean computers. Confirm profile preservation. Test Apple silicon and a physical Intel Mac if claiming both. Test Windows 10 and 11 x64 before claiming support for each. Exercise the bridge only with separately commissioned equipment and a supervising operator.
5. Update the candidate wording and regenerate SHA-256 from the final bytes after signing and stapling. Verify every file against SHA256SUMS.txt. Attach only the reviewed version folder contents to a draft release. Inspect downloads and obtain final release approval before publishing. Do not direct users to turn off platform protections.
