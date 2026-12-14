# PTZ Thief · Operator guide

**0.9.2 engineering preview.** Begin in Rehearsal. Hardware sessions require an attended rig, clear travel and a separate handoff.

## Install

The Mac build uses an ad hoc signature and has no notarization. Windows Setup is unsigned. The OS may block installation. Follow local security policy. Compare the downloaded file with SHA256SUMS.txt before installation.

| Computer | Download | Installation |
| --- | --- | --- |
| Mac with Apple silicon or Intel, macOS 14 or later | macOS-universal.dmg | Open the disk image. Drag PTZ Thief into Applications. Eject the disk image and open PTZ Thief from Applications. |
| 64-bit Windows 10 or 11 on x64 hardware | Windows-x64-Setup.exe | Run Setup as your normal user. Open PTZ Thief from Start. |

The Universal Mac app includes native Apple silicon code. If you have a previous Intel-only test copy, quit it and replace that copy with the Universal app. In Finder, select the app and choose File → Get Info. Check for **Application (Universal)** and leave **Open using Rosetta** unchecked if shown. [Apple explains the Intel app warning](https://support.apple.com/en-us/102527).

## Guided setup

Quit older copies of PTZ Thief first. In **Control → Guided setup**, review the selected rig or choose **New rig**. The guide stays disarmed. If you have a complete profile, choose **Check saved connections**. It checks three local routes and, on Mac, opens a read-only ATEM connection to inspect the model and HDMI 6 camera controls. The checks never send a joystick, zoom, focus, autofocus or routing command.

1. **Your rig** — Give this lens mounting a unique name. Your existing profile stays selected until you save a new one. Changes made in the guide save to a separate rig. Presets and Companion pairing stay with the original.
2. **Software & access** — Check installed components. If macOS asks for local network access, choose **Allow** for PTZ Thief. If you declined, use **System Settings → Privacy & Security → Local Network** to enable it and repeat the check. If multiple PTZ Thief entries are already enabled, leave them alone. Use **Your rig → Check saved connections** to verify the running copy. If it still fails, use **Show this copy in Finder** to locate it, quit the idle app and reopen that copy. Run the check again. This diagnostic checks network paths and reads the ATEM's camera-control capabilities. The Sony and RavenEye still need live verification after Connect.
3. **Sony controller** — Enter the RM-IP500's own address and choose the production Ethernet adapter. Check the destination beside the cable icon against group 1, camera 5. Check the table before registering any new slot. A route match alone cannot confirm registration. See [Controller and ATEM](CONTROLLER-ATEM.md).
4. **RavenEye** — Choose the Wi-Fi adapter and the transmitter address. Check the route. Verify motion in Ronin off air if needed, then quit Ronin before handing over. Only a live bridge session checks the RavenEye heartbeat.
5. **Zoom range** — Review the mounted lens and measured motor counts. Keep working stops inside the measured ends. Leave unknown values blank and return later through **Lens marks**. A rig without marks can be saved for later setup.
6. **ATEM focus** — Enter the switcher's network address and choose its adapter. On Mac, **Check HDMI 6** reads the switcher model and focus capabilities. Use ATEM Software Control separately to confirm a visible focus change without zoom. Windows checks the route only.
7. **Live picture** — On a compatible Mac, confirm Camera 6 at Thunderbolt Out. Leave Program and Preview untouched. Choose **Connect picture** after connecting Studio disarmed.
8. **Review** — Revisit incomplete rows. Checkmarks summarize this walkthrough and your own confirmations. They do not authorize motion. Return to Control or save your new rig. Select **Connect** only after handoff. Wait for live readings before arming separately.

With a working profile, leave camera registration, Companion and motor calibration in place. If a connection fails, click **Review setup** in the error message. No driver reinstall is needed for a Local Network permission error.

## Blackmagic setup

Open **Control → Setup check**. Checking is local. Detected components are left alone. The SDK interfaces, helpers and bridge ship with PTZ Thief. A missing built-in engine or SDK requires a fresh copy of PTZ Thief.

| Component | Use | Download | Suggested free space |
| --- | --- | --- | --- |
| [ATEM Switchers 10.4](https://www.blackmagicdesign.com/support/family/atem-live-production-switchers) | Studio electronic focus | Mac 5.19 GB or Windows x64 4.96 GB | 16 GB |
| [Desktop Video 16.6](https://www.blackmagicdesign.com/support/family/capture-and-playback) | Thunderbolt picture, snapshots and frame checks on a compatible Mac | Mac 1.05 GB | 7 GB |

1. Schedule downtime, save edits and disconnect all bridge sessions. Keep internet access for the download. Choose **Download & install** beside a missing component, review the version and size, then confirm.
2. PTZ Thief uses Blackmagic's public **Download Only** action for that platform. It checks available space, the download host, archive name, exact byte count, expected contents and installer publisher. You can cancel before the installer opens.
3. Review the official installer. You control license acceptance, system authorization, extension approval and restart. Leave any switcher firmware update for a separate maintenance decision. Close the installer when done. Reopen PTZ Thief after any requested restart and select **Check again**.
4. If the vendor changes its downloads, the system blocks an installer or your hardware requires a different release, use the **Blackmagic** button to review the vendor's requirements. A detection check finds the runtime file or Windows registration. Confirm actual device operation in [Sony and ATEM setup](CONTROLLER-ATEM.md).

These specific versions match the commissioning environment. The app never updates detected software, changes switcher firmware or submits a registration form. The guided installation feature still needs a full clean-machine test on each platform.

## Prompter and Clock

Quit any older copy before installing. Open **PTZ Thief** and look for the lime camera mask in the header. The operator guide shows version 0.9.2. Open **Tool Suite** for **Prompter** and **Clock**. Both work without the BIG Studio launcher, a camera, a bridge or Companion.

1. Choose **Prompter**. Clear the sample, paste your own script or choose **Import .txt**. Use plain text up to 60,000 characters. Edits pause the prompter and return to the start. **Save .txt** exports a copy. To move a script from BIG Studio, save it there and import the file here.
2. Adjust text size, reading line, speed and mirror settings. Use **Play** and **Pause**. Outside the editor, press Space to toggle playback, up or down to change speed and left or right to move between paragraphs. Word speed is an estimate. Check text orientation on the glass.
3. Choose **Clock**. For a countdown, pick a preset or enter minutes and seconds and choose **Set time**. Press **Start**. The last 30 seconds turn amber. Red indicates overtime. **+1 min** extends the countdown. Changing modes or setting a new duration resets the timer. **Stopwatch** counts up and **Time of day** follows the computer clock.
4. Choose **Open display** in either tab. Move its new window to an extended monitor. Press **F** for full screen and **Esc** to exit. Open the other tab and repeat to run both outputs. Each window keeps its own tool when the operator changes tabs. A presenter cue appears on both outputs until you choose **Clear cue**.
5. Close PTZ Thief to close both windows. The script and settings stay on the computer. Playback and cues reset on launch. Open and arrange displays before arming hardware. You can change tabs during manual operation. Keep the app visible.

## Offline preset times

Choose **Control → Preset times**. Enter the camera ID, choose a destination from 1 through 100, set its requested travel time in tenths of a second and choose **Save time**. **Auto** removes the override. The app keeps one local draft. Export saved values to a new JSON file before importing another draft. This editor cannot send commands or change a running bridge. Timed motion remains unverified.

## Start the built-in bridge

1. Choose **Control → Setup check**. Both installers include the private runtime, the Blackmagic ATEM Switchers SDK 10.4 interfaces and PTZ Thief helpers. No development kit or Terminal session is needed.
2. For missing components, use [Blackmagic setup](#blackmagic-setup). Follow [Sony and ATEM setup](CONTROLLER-ATEM.md) to check registration and electronic focus.
3. Save the Sony, RavenEye and ATEM routes in **Rig setup** and the measured range under **Lens marks**. Verify each path on this machine. Confirm Sony group 1 camera 5 and ATEM input 6 independently. Use **Rehearsal** if you are offline.
4. With the rig off air and clear, close Ronin and the previous control service. Choose **Control → Connect**. Review the destinations and confirm only after verifying the current lens mounting and electronic focus baseline. Connecting starts disarmed. **Disconnect** closes the engine. Use **Escape** to request a stop and disarm.
5. Check the automatic Mac Thunderbolt picture or choose **Webcam / ATEM USB** while stopped. Verify Camera 6. Allow camera access for the frame helper if prompted. The app never switches ATEM outputs. Windows x64 includes the experimental COM focus path. Thunderbolt pictures and picture-based verification are Mac only.

Use the [Studio guide](BRIDGE.md) for supervised checks. **Connect** automatically checks for a matching running service first. Use just one owner.

## Recall lab

Choose **Control → Advanced tools → Recall lab**. Enter the change in raw pan, tilt and zoom counts and select a profile. Use a saved offline preset time or leave the time blank for automatic planning. Compare **Together** with **Separate**. The curve shows relative zoom speed. Run simulation never sends camera commands. Live timed travel remains unverified.

## First five minutes

1. **Try Control → Advanced tools → Rehearsal.** Start the rehearsal, arm it, choose a direction, then press Escape. Check that the display returns to Disarmed. Disconnect. In Diagnostics, choose the source. Local bridge is the default. Offline means the app has no usable status from this computer. Choose **Demo** for generated signals. Return using the source button at the top right.
2. **Open Rig setup.** Choose New rig, Import for a .bigptz.json file, or Read from bridge to prepare a new draft from reported fields. Give each mounting a unique rig name. Check the selected physical lens yourself.
3. **Identify each network.** For RavenEye alone, leave Sony and ATEM text fields blank. Choose the existing local adapter for each used path or enter its service label manually. Enter the RavenEye peer and control port. For Sony, add the computer’s receiving address, the controller IPv4, group and camera. For a separate ATEM bridge plan, add the switcher and actual HDMI input. The suggested ports are 52381 and 9005. Confirm both locally. The bridge does not report its RavenEye port.
4. **Check routes.** The app asks the OS which source address it would use. If a route differs, check that adapter and its assigned network with your technician. A match says nothing about port ownership, firewall rules, device responses or controller registration. The app changes no OS settings.
5. **Save profile.** The saved selection determines the rig offered in Control. Saving cannot start a session. Go to Lens marks for mounting measurements. Bridge export requires all three routes.

## Built-in controls for supervised testing

Only a technician with an independently commissioned rig should test hardware. Use an isolated local network. Keep the camera clear and a physical stop within reach. Never depend on a computer or network command to prevent injury or damage. Use Diagnostics if a separate bridge already owns the equipment.

- **RavenEye** uses the selected adapter and peer on UDP 9005. A fresh session requires confirmation of the handoff, previous pan, tilt and stop tests, and a separate physical clearance check. It starts disarmed. The arm window lasts up to 30 seconds and each step lasts up to 150 ms. Optional physical zoom requires verified lens marks for this mounting and fresh, steady raw readings inside the interval. Recheck after any remount.
- **Sony joystick** uses a dedicated VISCA port by default. When a matching PTZ Thief relay is enabled, the app offers the shared path automatically. See [Companion setup](COMPANION.md) for the one-time import. Verify the displayed input before handoff. An existing studio bridge stays in charge until the operator releases it.
- **Joystick operation** requires camera tally, fresh controller messages and centered controls. Verify the controller selection in person. Arm for up to 60 seconds. Pan and tilt gestures last at most 930 ms each. Release before the next gesture. With zoom explicitly enabled, the rocker requests one bounded zoom step per press. Return it to center to request another. If the shared link drops, verify physical stop and reconnect deliberately.
- **Electronic focus, one-push AF and presets** are available in Studio. The limited Sony joystick session is for short pan, tilt and zoom checks.
- **Stop & disarm** or Escape requests a stop for this app’s engine. Switching apps disarms it. A delivered zoom step may finish. Loss of the connection can prevent a stop from arriving. Verify the rig in person. If the display goes stale, motion continues, or the app exits unexpectedly, use the physical stop. Leave the rig disarmed until inspected.
- **Disconnect** before changing views. Check Rig setup if a route fails. Confirm the current operator has released control, the device networks are attached and Ronin is closed. A blocked port may belong to another operator. Never force a handoff. Reopen the session yourself after correcting a fault.

## Read the monitor

- The large number is the assigned camera slot. The group is above the mounted lens. Assignment alone does not confirm that the controller selected that camera. Check virtual tally and last-seen age in Diagnostics.
- The diagram shows bridge channel availability. Its pose is illustrative. Traces are signed command samples, nominally two per second. Brief steps can occur between samples. A blank indicates missing or disabled data. Idle indicates no command in a sample. Neither confirms a physical stop.
- Optical zoom is driven by the external DJI motor. The green reading is a raw candidate reported through RavenEye. The blue triangle is the last zoom target when available. Values are neither millimeters nor mechanical limits. Readings older than one second disappear.
- Electronic lens focus travels through ATEM. The offset is a relative request. An accepted receipt confirms SDK acceptance only. Inspect the image for focus. The reference combined setup uses HDMI 6. One-push AF requires explicit bridge support. There is no continuous AF or measured physical pan, tilt or focus position.
- The footer time is local receipt time. Milliseconds measure the status request, not camera latency. If the bridge disappears while armed, release the controls, check the rig in person and stop using the bridge. Never depend on this monitor for stopping.

## Record marks

Save a separate rig for each mounting. Enter independently measured wide and tele ends in raw units, then enter working marks within those ends. Increasing and decreasing directions both work. Use full range copies the measured pair into the working pair.

With a matching hardware bridge, Copy bridge range and marks fills the local draft from the reported mounting. Use reading requires a stable, fresh, mark-ready report, matching measured ends and released controls. If the revision changes, copy fresh measurements or discard edits. Save local marks makes the values available for an explicitly confirmed built-in zoom session. The separate bridge manages its own limits.

Clear the mounting after a remount, even with the same lens. Changing the saved lens name or RavenEye path clears its measurements after confirmation. Duplicating a profile starts without marks.

## Share, update and recover

Use **Export profile** to reopen the plan elsewhere. **Technician handoff** adds settings templates for a separate bridge installation. Choose a private folder. A new file or folder is created each time. Neither export carries marks, approval flags set to true, passwords or live history. Do not enter secrets in labels.

For a backup including mounting notes, quit the app and keep a private copy of rigs-v2.json and the Studio folder from the PTZ Thief data folder. On macOS use Finder → Go → Go to Folder and enter ~/Library/Application Support/PTZ Thief. On Windows enter %APPDATA%\PTZ Thief in File Explorer. If no v2 file exists, the app can load the previous rigs-v1.json library. Saving writes a new v2 file and preserves v1. Profiles are stored in plain text under your account. If saving is disabled after a read error, quit, move the damaged file to a backup folder and restore a known-good copy. Reopen with no file to start fresh.

Quit before replacing the Mac app or rerunning Windows Setup. Uninstall by removing the app from Applications or using Installed apps in Windows. Local profiles remain. To roll back, reinstall a trusted earlier build and restore its compatible backup. Recheck routes and any measurements before use.
