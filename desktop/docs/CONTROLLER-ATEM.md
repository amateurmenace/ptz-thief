# Set up the Sony RM-IP500 and ATEM

**Already using this rig?** Skip registration if Sony **01-05** already points to the bridge computer. Leave UPDATE MODE off. Start at [Check the picture](#check-the-picture). You can check software and rehearse with the camera off.

This Studio profile uses a DJI RS 3 Pro with RavenEye, a Pocket Cinema Camera 6K EF on an ATEM Mini Extreme ISO G2, and a DJI motor mounted on the zoom ring. Other camera assignments need a separately supported profile.

| On the desk | Where it goes | What to look for |
| --- | --- | --- |
| Group 1, camera 5 | The computer’s production Ethernet address, UDP 52381 | Button 5 turns yellow when selected |
| Joystick and PAN-TILT SPEED | RavenEye over Wi-Fi | Pan and tilt together, then a full stop |
| Zoom lever or joystick ring | DJI motor on the zoom ring | W widens the shot, T tightens it |
| FOCUS knob | ATEM over its own network route, HDMI 6 | Sharpness changes without turning the zoom ring |
| O.P.A.F. | ATEM Camera 6, if supported | A single focus attempt |

## Check an existing profile

Choose **Control → Guided setup → Check saved connections**. If macOS asks, click **Allow** for PTZ Thief. If the check stops, select **Open Local Network settings**, enable PTZ Thief, come back and recheck that step. On Mac and Windows a successful ATEM check verifies the switcher and HDMI 6 control interface. Sony and RavenEye checks verify routes only. The guide stays disarmed.

## Prepare the computer

1. Quit any other copy of PTZ Thief. Open **Control → Setup check**. Expand **Sony controller & ATEM setup** for the checklist.
2. If ATEM Switchers is missing, choose **Download & install** beside it. On a compatible Mac, repeat for Desktop Video if using Thunderbolt pictures. Finish the official installers one at a time. Follow any system approval and restart prompts. Leave switcher firmware unchanged. [Installation](INSTALL.md) covers versions and fallback links.
3. Keep the production Ethernet, RavenEye Wi-Fi and switcher network active. Look up the current addresses in network settings and ATEM Setup. Do not assign a new address to a camera or transmitter. A working production network can use a prefix other than /24.
4. In **Rig setup**, choose the rig or create one. Enter the name and the mounted lens. Use the following fields.

| Field | Value |
| --- | --- |
| Controller adapter | Computer network service that reaches the Sony |
| Sony IPv4 | Controller's own address |
| Computer IPv4 | This computer’s existing address on that adapter |
| VISCA UDP port, Group, Camera | 52381, 1, **5** |
| RavenEye adapter, RavenEye IPv4, Control UDP port | Actual Wi-Fi service, transmitter address, verified control port 9005 |
| ATEM adapter, ATEM IPv4, HDMI input | Service reaching the switcher, switcher address, **6** |

5. Select **Check routes**. Verify the source and device for each path. This check looks up routes locally. **Save profile** and check **Lens marks** against the mounted lens. If the lens or gearing changed, verify fresh marks before enabling motion. Preserve working calibration.
6. If Companion shares the VISCA port, retain a commissioned relay or follow the [Companion guide](COMPANION.md). Use one listener. Do not disable unrelated camera connections.

## Register an empty Sony slot once

Schedule downtime. UPDATE MODE interrupts normal control. The steps below follow the [RM-IP500 operating instructions](https://pro.sony/support/res/manuals/4696/c0e8f25a2e17f02ff8d68f5d11fc5489/46962571M.pdf) and [RM-IP Setup Tool guide](https://www.sony.com/electronics/support/res/manuals/5072/7ae48f4b6b6dee5ee8a619ce6070c9f4/50728311M.pdf#page=7). Check the panel firmware in **MAINTENANCE → MODEL INFO**. The commissioned controller displayed 2.20.

**Prerequisite for a new registration.** The Windows Setup Tool must see a discoverable virtual camera at the bridge computer's production address. This build starts the control listener only. The original registration used a separate, time-limited discovery responder configured for a specific setup PC. If you lack that responder or a previously registered endpoint, pause here. The MANUAL menu's CHANGE field can move an existing camera into another slot.

1. With a commissioned discovery responder active, open Sony **RM-IP Setup Tool** on the Windows setup PC. In **Camera**, click **Refresh**. Confirm the virtual camera name and computer IP. Leave the Camera tab's Apply and Auto assign alone. If missing, stop here. Discovery broadcasts can fail even when routed control works.
2. On the Sony, choose **RM MENU → MAINTENANCE → UPDATE MODE**. Turn VALUE to ON and press it. On Windows, choose **Controller → Refresh**. Check the controller address.
3. Open **Camera Table**, select this controller, and click **Refresh**. Choose **File → Export**. Save a dated backup. Check every existing assignment and find **01-05**. If it is occupied, cancel without applying. If already correct, skip to step 5.
4. Only for an empty 01-05, choose the virtual camera in that row's **Camera Name** cell. Confirm the computer IP and exactly one marked change. Click **Apply** once in Camera Table. Wait for any restart. Refresh, export again and compare the tables. All other rows must be unchanged.
5. If UPDATE MODE is still on, turn it OFF and press VALUE. Restore normal operation even if you cancelled. End temporary discovery. Do not reset the controller, clear the table or run automatic assignment.

## Check the picture

1. Keep the camera off air. Open ATEM Software Control. Connect to the switcher's address, then identify the Pocket 6K on **input 6** in the existing multiview or a dedicated monitor. Leave Program, Preview, recording and streaming alone.
2. In **Camera**, use the Camera 6 focus control for a small manual adjustment while looking at a detailed subject. Confirm image sharpness changes while the zoom ring stays still. If it fails here, check the camera identity and existing HDMI control path before arming. See [Blackmagic camera control](https://www.blackmagicdesign.com/products/atemmini/cameracontrol).
3. For live pictures on a Mac, verify **ATEM Thunderbolt Out** already shows Camera 6. Keep the existing output routing. If another source is assigned, coordinate with the switcher operator before changing anything. See the [ATEM Mini manual](https://documents.blackmagicdesign.com/UserManuals/ATEM_Mini_Manual.pdf#page=53).

## First supervised move

1. Confirm the camera is off air, the path is clear and a physical stop is within reach. Quit Ronin at handoff and close any previous bridge. Choose **Control → Connect**. Verify the destinations. Studio opens disarmed.
2. The Mac preview opens automatically. Approve the frame helper if prompted. For USB or Windows, select **Webcam / ATEM USB** and choose the video device. Verify the picture. The Windows focus adapter is experimental.
3. Center the joystick. Select group 1, camera 5. Check that **5 is yellow** and that Studio has fresh feedback. Choose **Arm controls**. Start with the speed knob low. Nudge the joystick, center it and watch for a complete stop.
4. Try W briefly and release, then T and release. Watch the zoom ring. Turn FOCUS while watching a detailed object. Confirm that only sharpness changes. Stop immediately if either control affects the wrong function.
5. Choose **Stop & disarm** or press **Esc** before selecting another camera. Verify a physical stop. **Disconnect** ends the built-in session. A failed link may prevent software from stopping motion. Use the physical stop for unexpected movement.

## If something looks wrong

| Symptom | Next check |
| --- | --- |
| 5 looks dark when another camera is selected | Sony expects blue for available cameras ([manual, p. 34](https://pro.sony/support/res/manuals/4696/c0e8f25a2e17f02ff8d68f5d11fc5489/46962571M.pdf#page=34)). Open Connections → Sony signal, check power polls after tally off, then select 5 with controls centered. Confirm yellow and incoming messages. Idle lamp compatibility remains unverified. Leave registration alone. |
| Button 5 is yellow but Studio receives nothing | Check the registered computer address, route, controller IP, UDP 52381 and Companion relay. Selection alone cannot prove packet delivery. |
| Driver shows Detected but no image or focus | Confirm the correct switcher and Camera 6. Check system permissions and any pending restart. Detection verifies local software only. |
| Zoom stops early or turns the wrong ring | Disarm. Check the mounted lens, gear engagement, direction and measured marks. Do not automatically recalibrate. |
| Traffic drops or the picture freezes | Stop physically if needed. Disconnect, restore routes and check fresh feedback before a new handoff. |

For presets, picture checks and tuning, see the [Studio guide](BRIDGE.md).
