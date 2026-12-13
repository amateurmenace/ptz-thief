# PTZ Thief

Set up a camera rig, keep lens marks for each mounting and see what the control bridge is reporting. PTZ Thief runs on macOS and Windows. Try **Explore demo** on a computer without camera hardware.

**In development.** The first installer release is on hold while the control engine is being integrated. The current desktop source offers offline setup and monitoring of a separate local bridge.

![PTZ Thief showing the built-in demo](desktop/docs/monitor.png)

## What you can do

- Save and compare private rig profiles. Check the computer’s route to each device without sending a device command.
- Store measured and working endpoints for the external zoom motor. Export a separate technician handoff with hardware approvals disabled.
- Watch commands, raw zoom reports, ATEM focus receipts and bridge health. Check the image yourself to confirm focus.

**Live monitoring requires a compatible BIG PTZ bridge on the same computer.** The desktop app reads status only. It does not include a hardware driver or bridge, arm the rig or stop movement. Planning, profile editing and the demo work offline.

## Build from source

See [desktop development](desktop/README.md) for the toolchain, tests and bridge contract. The [packaging guide](desktop/docs/RELEASING.md) covers native builds and release checks.
