# PTZ Thief · Using Companion

**Companion is optional.** Choose the path that matches who owns the Sony controller port. This preview has been exercised with a simulated host and devices. Use Rehearsal for review and keep any live camera on its commissioned system.

| Situation | What to use |
| --- | --- |
| Full Studio session on Sony 01-05 with ATEM Camera 6 | Choose **Control → Connect**. Studio uses the matching relay automatically or checks for a dedicated port. |
| No controller, or you just want to practice | Control → Advanced tools → Rehearsal. No network or hardware is needed. |
| Manual control of a commissioned RavenEye rig | Control → Advanced tools → RavenEye. Sony and Companion are optional. |
| The controller has a dedicated VISCA port on this computer | Choose Connect for Studio. For a standalone test, use Advanced tools → Sony joystick. Confirm the dedicated port is free. No module is needed, even if Companion is running for something else. |
| Companion already shares that port on this computer | Set up one PTZ Thief relay below. Wait for **Companion relay detected** before confirming the handoff. |
| The commissioned Sony 01-05 bridge runs on this computer | Choose [Control → Connect](BRIDGE.md) for performance, ATEM preview and presets. Retain its existing Companion connection. Skip the optional module below. |
| A separate bridge or another operator already runs the rig | Keep that installation in charge. Use Diagnostics → Local bridge if the bridge is on this computer. Leave its relay and controls alone. |

## One-time setup for a shared port

Use the same computer and operating system account for both apps. This module targets [Companion 5.1.2 or later with API 1.15](https://companion.free/for-developers/module-development/api-changes/v1.15/). Remote hosts and the older site-specific relay cannot register with this preview.

1. Save the rig in **Rig setup**. Verify the Sony controller's IPv4 address, this computer's receiving address and VISCA UDP port. The Sony must already point to the intended endpoint. Group and camera numbers are labels for the operator.
2. In **Control → Set up Companion**, select **Save Companion module**. Choose an empty folder. The app exports `ptz-thief-relay.tgz`. The identical file is also included alongside the installers.
3. In Companion, open [Modules](https://companion.free/user-guide/v5.1/config/modules/) and choose **Import module package**. Select the .tgz file as saved. In [Connections](https://companion.free/user-guide/v5.1/config/connections/), add **PTZ Thief → Sony relay** once.
4. Enter the **controller's** IPv4 address as the sender and match the VISCA UDP port exactly. Enable supervised control and save. The module should say **Ready for PTZ Thief**. It has not joined the port yet.
5. In PTZ Thief, open **Control → Advanced tools → Sony joystick** to inspect the port without starting a standalone test. Check for **Companion relay detected**. If you see the dedicated path instead, stop here and check the account, connection and address pair. PTZ Thief checks for this specific connection locally. It does not scan the network, edit Companion or take over an existing session.
6. Only after the previous operator has released a test rig, follow the [operator guide](INSTALL.md) for an attended handoff. Confirm the shared path in the native prompt. The engine requests access through Companion and starts disarmed. Arming is available only in PTZ Thief. Confirm the actual controller selection and physical clearance first.

## During a session

- The Companion **session** variable reads **off**, **waiting**, **linked** or **armed**. This reports software state. Observe the camera directly.
- You can assign the module's **Stop and disarm PTZ Thief** action to a button. It only affects a session linked through that connection. It cannot arm, move or stop a different rig. Keep an independent physical stop within reach. A network or software failure can prevent delivery.
- The module shares a UDP port and filters the configured Sony sender. It cannot identify the incoming adapter or distinguish two destinations sent by the same controller to one shared port. Use a trusted, isolated control network with an unambiguous controller assignment. Never enable two relays or responders for that controller.
- If the relay drops out, the engine requests neutral and ends the session. Check the camera immediately. No automatic switch to direct input, reconnect or re-arm occurs. After resolving the fault, select the input and confirm a fresh handoff.
- Only change the module or port while disconnected. To return to direct input, disable the relay connection and confirm the port is free. If another connection needs the port, leave it alone and use the shared path.

## Troubleshooting

**Port busy** means another process may already own it. Use this relay if Companion owns a shared socket. For an existing bridge use Diagnostics. For an unknown owner, leave control disconnected until the technician verifies the assignment.

**Check Companion** or a duplicate registration means the local connection needs attention. Confirm there is one enabled connection for this controller, then save it again while disconnected. Both applications need access to the same local user profile. Do not copy the relay's temporary registration to another account. If the error persists, leave the rig disarmed and contact the technician.

**Waiting for tally** means the engine has no fresh selection for this camera. Verify the Sony assignment and route. Release the joystick and zoom rocker before arming. Optical zoom requires verified motor direction, marks and fresh RavenEye readings. Electronic focus and one-push AF remain on the separately commissioned ATEM bridge.
