# PTZ Thief 0.6.2 · Guided setup and Mac network access

Download **PTZ-Thief-0.6.2-macOS-universal.dmg** for Apple silicon or Intel Macs on macOS 14+, or **PTZ-Thief-0.6.2-Windows-x64-Setup.exe** for Windows 10/11 x64. The desktop installers include the engine, private Python runtime, ATEM SDK interface files and optional Companion module.

Start with **Control → Guided setup**. Review an existing rig with **Check saved connections** or follow eight steps to save a new one. Mac builds now use distinct launcher identifiers. Allow PTZ Thief in **Privacy & Security → Local Network** when prompted. The new read-only ATEM check confirms HDMI 6 focus capability on Mac. It never changes focus.

1. Open **Control → Setup check** and expand **Sony controller & ATEM setup**. For a missing component, **Download & install** retrieves ATEM Switchers 10.4 or, on compatible Macs, Desktop Video 16.6 from Blackmagic. PTZ Thief checks the download and opens the vendor installer. Review all system prompts. No detected software or firmware is updated. Complete installation on clean systems is pending verification.
2. Choose **Rehearsal** to try motion offline or **Recall lab** to compare timing and tracking. Save each destination's requested time separately.
3. On a commissioned rig, save the three routes and measured lens range. Close Ronin and any previous bridge. Choose **Start built-in bridge**. Studio connects disarmed. Disconnect closes the engine.

Studio targets Sony 01-05, RS 3 Pro with RavenEye, and the Pocket 6K on ATEM Mini Extreme ISO G2 input 6. Zoom goes to the DJI motor. Electronic focus and supported one-push autofocus go to the ATEM. The app includes combined joystick motion, firm-stop tuning, preset storage, a prompter and studio clock.

**Engineering preview for supervised off-air use.** The Mac image is ad hoc signed and unnotarized. Windows Setup has no publisher signature. Operating systems may block these files. Check SHA256SUMS.txt and follow local security policy. The packaged hardware paths require commissioning. Windows uses an experimental COM focus adapter. Thunderbolt preview, snapshots and picture-based verification require a compatible Mac. Timed trajectories run in simulation only. Live recall is limited to qualified checks with the operator present. A lost link can prevent a stop reaching the rig.

See **INSTALL.md**, **CONTROLLER-ATEM.md** and **BRIDGE.md** alongside the installers.
