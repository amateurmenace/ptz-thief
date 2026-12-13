# Sony 01-05 · Studio

The bridge ships inside PTZ Thief. Use one session at a time. Keep the rig off air and stay within reach of a physical stop during checks.

## Inspect without moving

1. Choose **Control → Setup check**. Follow [Sony and ATEM setup](CONTROLLER-ATEM.md) and [Installation](INSTALL.md) to save your rig and measured range. Select **Start built-in bridge** and review the handoff. Studio opens disarmed. For an already running external service, use **Connect to running bridge** instead.
2. Check **Sony 01-05**, the controller’s group and camera, RavenEye, the selected Sony input and the ATEM path. **Stop bridge** affects the connected rig. **Disconnect** shuts down the built-in engine. It leaves a separate operator’s external service running.
3. For a picture on Mac, confirm Camera 6 is routed to ATEM Thunderbolt Out. Choose **Connect picture** while disarmed with controls released. The frame helper verifies the device and output. **Disconnect picture** clears temporary references. Windows lacks this capture helper.
4. Check the **Presets** tab. Choose a thumbnail to select it locally. **Guide** asks the bridge for the difference from the saved position. Check the raw pan, tilt and zoom offsets. It does not initiate motion. For status alone, use the separate **Monitor** tab.

## Supervised control

Only take control after the current operator hands over the rig. Keep the camera path clear, watch the rig in person and keep an independent physical stop within reach. A lost network, stalled computer or previously delivered command can prevent a software stop.

- With camera 5 yellow, center all controls, wait for current feedback and choose **Arm Sony**. Read the confirmation. The physical controller drives pan, tilt and the DJI motor on the zoom ring. Electronic focus uses ATEM HDMI 6. Press **O.P.A.F. on the Sony** for one-push AF if available. An SDK acknowledgement confirms receipt only. Verify the image yourself.
- Watch the arm timer, release prompts, raw readings, zoom target and focus receipt. Stop before switching cameras. For unexpected motion use the physical stop immediately. Leave the rig disarmed until inspected.
- **Stop bridge** requests a stop and disarm. Escape, focus loss, closing the window or disconnecting also request Stop for a session started here. Switching apps during verification ends the supervised check. Always confirm the physical stop. An app crash may prevent a request reaching the bridge.
- **Response** offers independent curves and ramps. Choose **Firm stop on all three** for pan, tilt and the focus knob. Choose **Save response to bridge** while stopped. Connecting never changes saved settings.
- **Zoom** shows the measured mounting and working limits. Frame each end, let go and wait for steady feedback before setting a mark. Stop before saving. Keep the current reading in the working interval and preserve the measured direction. Optionally name a range. Saving changes bridge settings and may invalidate previous references. Check the same mounting and lens after a change. Desktop **Lens marks** stores a separate local profile.
- When a compatible saved zoom mark is available, **Manual zoom stops** sets a temporary limit for a supervised lever gesture. Follow the indicated direction and release when stopped. This is a zoom-only check.

## Save, verify and recall

1. For snapshots, connect the picture before arming. If position readings are missing, use **Checks → Request position readings** while stopped and steady if offered. Wait for pan, tilt and zoom readings.
2. Turn off DIRECT RECALL on the Sony. With controls armed, frame the shot and release the controls. Choose a number from 1 to 100, then **Store**. Confirm before overwriting. The physical Sony STORE button also works. Remain still while the bridge checks the image.
3. A saved position can exist without a snapshot. A **Snapshot** is a disk image tied to the exact shot. A **Reference** is a picture the current session can check for recall. A saved thumbnail alone cannot authorize motion. Verify the new picture and the bridge result after STORE.
4. For a supervised check of the saved pair, stop manual operation and follow the off-air procedure below. The **Checks** tab also offers separate tests of pan and tilt, short steps, zoom repeatability and position recall. These tests can move the rig automatically.
5. **Start Sony recall** is a separate action. When the bridge reports current references and valid measurements, stop manual operation and confirm clearance. With the window active, select one of the indicated reference numbers on the Sony and press **RECALL**. Watch the rig. Review picture matches, correlation and position offsets after each stop. A mismatch requires inspection. Ordinary joystick mode offers a guide only.

## Requested transition time

In **Presets**, select a saved destination. With the camera disarmed and controls idle, enter **0.1 to 120.0 seconds** in tenths and choose **Save time**. **Auto** clears that destination’s override. The value beside the shot is the requested travel time to reach that slot. Settling and frame verification take additional time.

This setting is stored separately from framing and survives another STORE. Saving never starts a recall or other motion. The bridge must explicitly support timing edits. Timed motion remains pending hardware verification. A saved request is no guarantee of elapsed time. **Control → Preset times** is a separate offline draft. The desktop never automatically applies a draft to a bridge.

## Check presets 1 and 2 off air

**This check moves the camera automatically.** Allow up to eight minutes. Confirm Camera 6 on the live picture, both saved positions, an unobstructed path and steady readings. Leave camera 5 yellow and release all Sony controls. Stay at the rig.

1. While disarmed, choose **Presets → Check presets 1 and 2**. Review the movement sequence. **Cancel** dismisses the confirmation without starting anything. Choose **Rig clear · Start** only when ready.
2. Watch **Short steps**. If the current pan and tilt response is unknown, the camera takes eight short steps. If the bridge already has measurements, the display shows **Measured** and the check goes straight to the four visits.
3. The first visits to 1 and 2 replace the temporary **References**. On the next visits, look for **Matched** beside each shot under **Verified returns**. Read the bridge result. **Checks** shows detailed offsets and picture comparisons. A single match or new thumbnail is insufficient to verify the pair.
4. **Cancel check**, **Stop bridge** or **Esc** requests a stop. Leaving Presets, hiding the app, switching windows or losing the bridge interrupts supervision. Verify the physical stop immediately. Returning to the app never resumes a check. If the check ended early, inspect the rig and review the reason before deciding whether to start again.

After a successful check, verify that both current references are still present. A previous result describes the last run. It does not establish that a new session or changed shot is ready. The check never starts a Sony recall session automatically.

## If something is missing

- **Bridge unavailable** — use Setup check and verify all three routes. Check for a conflicting bridge, stale relay or another application using the camera. Reconnect disarmed.
- **Waiting for a fresh frame** — check Camera 6 on ATEM Thunderbolt Out and the bridge’s capture helper. Older bridge versions may lack JPEG support. A missing or changed saved image clears the thumbnail. Live preview stays in memory. Saved preset thumbnails persist locally. Saved snapshot files belong to the bridge.
- **Unavailable check** — release the controls, confirm tally, verify steady readings and examine the mounted lens and prior measurement results. Do not substitute a different lens or shot pair to force a check.
- **Route fault** — check the specified network and keep Ronin closed. A bridge that offers RavenEye recovery may enable **Reconnect RavenEye** after its countdown. Confirm the original route and the physical stop before reconnecting. Never assume motion has stopped just because a picture freezes.
