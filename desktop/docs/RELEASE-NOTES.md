# PTZ Thief 0.6.0 · Integrated bridge preview

Download **PTZ-Thief-0.6.0-macOS-universal.dmg** for Apple silicon or Intel Macs on macOS 14+, or **PTZ-Thief-0.6.0-Windows-x64-Setup.exe** for Windows 10/11 x64. The desktop installers include the engine, private Python runtime, ATEM SDK interface files and optional Companion module.

1. Open **Control → Setup check**. For Studio, install [Blackmagic ATEM Switchers](https://www.blackmagicdesign.com/support/family/atem-live-production-switchers). For Thunderbolt pictures on Mac, install [Desktop Video](https://www.blackmagicdesign.com/support/family/capture-and-playback). Drivers and the vendor runtime come from Blackmagic.
2. Choose **Rehearsal** to try motion offline or **Recall lab** to compare timing and tracking. Save each destination's requested time separately.
3. On a commissioned rig, save the three routes and measured lens range. Close Ronin and any previous bridge. Choose **Start built-in bridge**. Studio connects disarmed. Disconnect closes the engine.

Studio targets Sony 01-05, RS 3 Pro with RavenEye, and the Pocket 6K on ATEM Mini Extreme ISO G2 input 6. Zoom goes to the DJI motor. Electronic focus and supported one-push autofocus go to the ATEM. The app includes combined joystick motion, firm-stop tuning, preset storage, a prompter and studio clock.

**Engineering preview for supervised off-air use.** The Mac image is ad hoc signed and unnotarized. Windows Setup has no publisher signature. Operating systems may block these files. Check SHA256SUMS.txt and follow local security policy. The packaged hardware paths require commissioning. Windows uses an experimental COM focus adapter. Thunderbolt preview, snapshots and picture-based verification require a compatible Mac. Timed trajectories run in simulation only. Live recall is limited to qualified checks with the operator present. A lost link can prevent a stop reaching the rig.

[Installation and setup](https://github.com/amateurmenace/ptz-thief/blob/v0.6.0/desktop/docs/INSTALL.md) · [Preset and Studio controls](https://github.com/amateurmenace/ptz-thief/blob/v0.6.0/desktop/docs/BRIDGE.md)
