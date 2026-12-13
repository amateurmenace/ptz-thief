# PTZ Thief · Operator guide

PTZ Thief stores camera plans and monitors a compatible bridge running on the same computer. You can prepare a rig and try the demo without any hardware or account. The app cannot arm, move or stop equipment. Closing it leaves a running bridge alone.

## Install

Version 0.1.0 is an early preview without publisher signatures or Apple notarization. If your computer blocks it, leave platform protections enabled and wait for a signed build.

| Computer | Download | Installation |
| --- | --- | --- |
| Mac with Apple silicon or Intel, macOS 13 or later | macOS-universal.dmg | Open the disk image. Drag PTZ Thief into Applications. Eject the disk image and open PTZ Thief from Applications. |
| 64-bit Windows 10 or 11 on x64 hardware | Windows-x64-Setup.exe | Run Setup as your normal user. Open PTZ Thief from Start. |

The Universal Mac app includes native Apple silicon code. If you have a previous Intel-only test copy, quit it and replace that copy with the Universal app. In Finder, select the app and choose File → Get Info. Check for **Application (Universal)** and leave **Open using Rosetta** unchecked if shown. [Apple explains the Intel app warning](https://support.apple.com/en-us/102527).

## First five minutes

1. **Choose the source.** Local bridge is the default. Offline means the app has no usable status from this computer. Choose **Explore demo** for generated signals. Return using the source button at the top right.
2. **Open Rig setup.** Choose New rig, Import for a .bigptz.json file, or Read from bridge to prepare a new draft from reported fields. Give each mounting a unique rig name. Check the selected physical lens yourself.
3. **Identify each network.** Choose the existing local adapter for each path or enter its service label manually. Enter the computer’s controller-facing IPv4 address, controller IPv4, group and camera. Enter the RavenEye peer, control port, switcher peer and actual HDMI input. The suggested ports are 52381 and 9005. Confirm both locally. The bridge does not report its RavenEye port.
4. **Check routes.** The app asks the OS which source address it would use. If a route differs, check that adapter and its assigned network with your technician. A match says nothing about port ownership, firewall rules, device responses or controller registration. The app changes no OS settings.
5. **Save profile.** Your selection affects only local planning. Go to Lens marks for mounting notes, or Export to review a private handoff.

## Read the monitor

- The large number is the assigned camera slot. The group is above the mounted lens. Assignment alone does not confirm that the controller selected that camera. Check virtual tally and last-seen age in Diagnostics.
- The diagram shows bridge channel availability. Its pose is illustrative. Traces are signed command samples, nominally two per second. Brief steps can occur between samples. A blank indicates missing or disabled data. Idle indicates no command in a sample. Neither confirms a physical stop.
- Optical zoom is driven by the external DJI motor. The green reading is a raw candidate reported through RavenEye. The blue triangle is the last zoom target when available. Values are neither millimeters nor mechanical limits. Readings older than one second disappear.
- Electronic lens focus travels through ATEM. The offset is a relative request. An accepted receipt confirms SDK acceptance only. Inspect the image for focus. The reference combined setup uses HDMI 6. One-push AF requires explicit bridge support. There is no continuous AF or measured physical pan, tilt or focus position.
- The footer time is local receipt time. Milliseconds measure the status request, not camera latency. If the bridge disappears while armed, release the controls, check the rig in person and stop using the bridge. Never depend on this monitor for stopping.

## Record marks

Save a separate rig for each mounting. Enter independently measured wide and tele ends in raw units, then enter working marks within those ends. Increasing and decreasing directions both work. Use full range copies the measured pair into the working pair.

With a matching hardware bridge, Copy bridge range and marks fills the local draft from the reported mounting. Use reading requires a stable, fresh, mark-ready report, matching measured ends and released controls. If the revision changes, copy fresh measurements or discard edits. Save local marks stores a note only. The separate bridge controls manage actual limits.

Clear the mounting after a remount, even with the same lens. Changing the saved lens name or RavenEye path clears its measurements after confirmation. Duplicating a profile starts without marks.

## Share, update and recover

Use **Export profile** to reopen the plan elsewhere. **Technician handoff** adds settings templates for a separate bridge installation. Choose a private folder. A new file or folder is created each time. Neither export carries marks, approval flags set to true, passwords or live history. Do not enter secrets in labels.

For a backup including mounting notes, quit the app and keep a private copy of rigs-v1.json from the PTZ Thief data folder. On macOS use Finder → Go → Go to Folder and enter ~/Library/Application Support/PTZ Thief. On Windows enter %APPDATA%\PTZ Thief in File Explorer. Profiles are stored in plain text under your account. If saving is disabled after a read error, quit, move the damaged file to a backup folder and restore a known-good copy. Reopen with no file to start fresh.

Quit before replacing the Mac app or rerunning Windows Setup. Uninstall by removing the app from Applications or using Installed apps in Windows. Local profiles remain. To roll back, reinstall a trusted earlier build and restore its compatible backup. Recheck routes and any measurements before use.
