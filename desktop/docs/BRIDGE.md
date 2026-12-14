# Sony 01-05 · Studio

The bridge ships inside PTZ Thief. Use one session at a time. Keep the rig off air and stay within reach of a physical stop during checks.

## Control from the picture

1. Use the built-in bridge with Sony 01-05 selected and a live picture from ATEM Thunderbolt or your selected webcam. Check that the preview actually shows this camera. Click **On-screen controls** at the top of the picture. Confirm clearance and arm once. Leave the Sony controls centered.
2. Hold the picture and drag from your starting point. Drag up and right for a diagonal move. Distance sets speed. Return to the starting point or release to stop. To use a keyboard, tab to the drag area and hold an arrow key.
3. Hold **Zoom** toward W or T. Release to stop. Drag the focus wheel or use Shift or the arrow buttons for fine changes. Turn on **Assist** to highlight fine edges in red on this preview. Texture and noise can light up too. Check the actual subject. The overlay stays out of snapshots and the camera output. The drag hint disappears after your first pan or tilt gesture. The focus graph shows requested changes. It cannot measure distance.
4. **AF** asks for one focus adjustment. Click **WB** to choose a white balance method. See the image panel below.
5. The preview accepts one gesture at a time. A Sony movement takes over and ends the gesture. Leaving the window ends a preview gesture. **Stop & disarm** stops all controls. Check the actual stop at the rig.

## Image panel

Click **Image** on the Studio picture to inspect HDMI 6 with controls off. With the rig off air, the route clear and Sony camera 5 selected, arm controls to edit. The panel uses the built-in bridge. The drawer temporarily replaces Commands and Connections to the right of the picture. All available exposure sliders are visible. Edit a number or slider and click **Apply**. Close the drawer to see the connections again. Changes affect the camera immediately. Use Refresh for a fresh ATEM reading, especially after another operator changes the picture.

- **Exposure** shows the available iris opening, shutter and sensor gain. Iris is a normalized control. Shutter duration uses microseconds and includes common shutter buttons. When the ATEM reports only dB, use **ISO via gain**, enter the ISO actually shown on the Pocket and set a reference. Enter a target ISO and review the proposed gain. The estimate uses about 6 dB per doubling. Check the camera, particularly when crossing its native ISO ranges. The reference lasts until the panel closes.
- **Auto exposure · once** measures three frames of a verified Thunderbolt picture. It favors the center of the image, considers highlights and offers one bounded iris change for review. Check exposure again after applying. Low contrast, changing light or a missing iris can prevent a suggestion. A camera auto mode appears only when the switcher exposes it.
- **Color** includes temperature, tint, saturation, hue, contrast, pivot, luma mix and sharpening where supported. **Reset** restores one Color setting to the value before your first edit in this session. **Reset all** asks for confirmation, then restores edited Color settings in sequence. It skips values that no longer match your changes. Keep the app focused and wait for each reading to finish. If interrupted, check the camera and refresh before trying again. **Grade** adjusts red, green, blue and luma individually for lift, gamma, gain and offset.
- **White balance tools → Spot** lets you click or drag the box onto an evenly lit neutral area. **Full scene** looks for consistent neutral midtones across the picture without a card. Click **Measure** to see a proposal. Strongly colored or mixed lighting can bias the estimate. Both modes need three fresh ATEM Thunderbolt frames on Mac. **Apply WB** sends the proposed temperature and tint. The proposal expires after ten seconds.
- **Manual K** sets 3200–5600 K while keeping tint. **Camera auto** appears only for an advertised camera trigger and delegates the measurement to the camera. Moving the box changes the app sample only.

### Staying connected

Use **Connections → Bridge settings** to open Diagnostics and inspect the session, device routes and timing. The **Live log** keeps up to 1,000 events in memory across pages. Use **Issues only** or **Pause view** to inspect a failure. **Export log** writes all retained events to a text file in chronological order. Export before quitting. Review the file before sharing. It includes timestamps, warnings and raw position readings. Video, thumbnails and profiles are excluded. Click Control to return. Switching tabs during manual Studio operation preserves the bridge and leaves a visible stop button. Release a preview gesture before moving to another page. Check **Tool Suite** for Prompter and Clock. Keep the window visible and responsive. Locking the computer, losing the route or a sustained device outage can disarm controls. Stop and verify the rig before reconnecting. A reconnect never resumes a move.

## Connect and check

1. For a new computer, use **Control → Guided setup**. Follow [Sony and ATEM setup](CONTROLLER-ATEM.md) and [Installation](INSTALL.md) to save the rig and measured range. Keep Sony 01-05 independent of ATEM HDMI 6.
2. Close Ronin at handoff. Choose **Control → Connect**. The app checks the local service, joins a matching bridge or starts its own with controls off. A busy or incompatible port blocks startup. An existing operator keeps control.
3. In **Connections**, check Sony, the relay or direct port, RavenEye, zoom, ATEM focus and picture separately. Select group 1, camera 5 and confirm yellow. The Sony signal disclosure shows route details, elapsed time, idle power polls and rejected inquiries. A reply sent locally cannot establish which lamp lit on the controller.
4. On Mac the built-in bridge tries **ATEM Thunderbolt** automatically. Confirm the ATEM output shows Camera 6. Otherwise select **Webcam / ATEM USB** above the picture, then your video device. Allow camera access when prompted. The app remembers this choice. Verify the actual picture yourself. Webcam images cannot qualify a camera route or visual check.
5. Connecting never arms. **Stop & disarm** affects the connected rig. **Disconnect** shuts down the built-in engine and leaves a separately managed bridge running. For status alone choose **Diagnostics**.

## Supervised control

Only take control after the current operator hands over the rig. Keep the camera path clear, watch the rig in person and keep an independent physical stop within reach. A lost network, stalled computer or previously delivered command can prevent a software stop.

- With camera 5 yellow, center all controls, wait for current feedback and choose **Arm controls**. Read the confirmation. The physical controller drives pan, tilt and the DJI motor on the zoom ring. Electronic focus uses ATEM HDMI 6. Press **O.P.A.F. on the Sony** for one-push AF if available. An SDK acknowledgement confirms receipt only. Verify the image yourself.
- Watch the arm timer, release prompts, raw readings, zoom target and focus receipt. Stop before switching cameras. For unexpected motion use the physical stop immediately. Leave the rig disarmed until inspected.
- **Stop & disarm** requests a stop and disarm. Escape in PTZ Thief, hiding, minimizing, closing the window or disconnecting also request Stop for a session started here. Switching apps during verification ends the supervised check. Always confirm the physical stop. An app crash may prevent a request reaching the bridge.
- **Response** offers independent curves and ramps. Choose **Firm stop on all three** for pan, tilt and the focus knob. Choose **Save response to bridge** while stopped. Connecting never changes saved settings.
- **Zoom** shows the measured mounting and working limits. Frame each end, let go and wait for steady feedback before setting a mark. Stop before saving. Keep the current reading in the working interval and preserve the measured direction. Optionally name a range. Saving changes bridge settings and may invalidate previous references. Check the same mounting and lens after a change. Desktop **Lens marks** stores a separate local profile.
- When a compatible saved zoom mark is available, **Manual zoom stops** sets a temporary limit for a supervised lever gesture. Follow the indicated direction and release when stopped. This is a zoom-only check.

## Store and recall a shot

1. With **Arm controls** confirmed, leave DIRECT RECALL off. Frame, release and wait for the position to settle. Enter a preset number on the Sony and hold STORE, or choose **Presets** under the shot strip, enter 1–100 and choose **Store**. **Replace** overwrites a shot after confirmation.
2. With controls off a thumbnail selects a shot for editing. **Guide** shows manual offsets. With controls armed a thumbnail **moves the camera**. Alternatively turn DIRECT RECALL on and press a saved number on the Sony. A separate picture training run is unnecessary for the built-in bridge. A legacy bridge may offer only a guide or require its own verified picture session.
3. Choose **Smooth recall** before arming to move pan, tilt and zoom on a shared eased curve. Both the app and Sony use the chosen mode. Allow for additional time after motion for three steady axis reports and, if needed, a small correction. **Step recall** keeps the previous staged sequence. Longer moves use fresh position checks throughout. Check the whole path off air first. A roll mismatch, missing feedback, or excessive distance still blocks a move. Both modes require the same lens, gimbal base, saved position reference and a clear path. The smooth mode needs supervised off-air commissioning.
4. Use **Stop & disarm** or Esc to cancel. Another shot does not queue. A different Sony RECALL cancels the current shot. Wait for steady readings and press the new number again. Loss of supervision or a position error stops recall. Verify the physical stop. Never leave the rig unattended.
5. The built-in session stays armed while its window is visible and responsive and the selected controller and devices stay connected. You can switch apps during manual control or direct recall. Keep the rig attended. Hide or minimize PTZ Thief to disarm. Escape works when PTZ Thief has keyboard focus. When idle, the bridge tolerates a quiet Sony for up to 60 seconds. After a two-second pause it needs a new status inquiry before a drive can start. A held drive, recall or lost hardware link has separate short deadlines. The bridge records stop reasons locally. Automated verification checks still require the foreground.

A stable Thunderbolt frame can supply a local thumbnail. Webcam snapshots stay in the app profile and cannot authorize motion. If there is no image, the saved position remains useful. A shot from an older session requires your confirmation at arm that the same reference still holds. Save shots again if in doubt.

## Requested transition time

In **Presets**, select a saved destination. With the camera disarmed and controls idle, enter **0.1 to 120.0 seconds** in tenths and choose **Save time**. **Auto** clears that destination’s override. The value beside the shot is the requested travel time to reach that slot. Settling and frame verification take additional time.

This setting is stored separately from framing and survives another STORE. Saving never starts a recall or other motion. The bridge must explicitly support timing edits. Smooth recall reads the destination time when you recall it. Auto chooses a duration based on distance. The engine extends times that would exceed its speed limits. Step recall ignores the requested time. A saved request is no guarantee of elapsed time. **Control → Preset times** is a separate offline draft. The desktop never automatically applies a draft to a bridge.

## Check presets 1 and 2 off air

**This check moves the camera automatically.** Allow up to eight minutes. Confirm Camera 6 on the live picture, both saved positions, an unobstructed path and steady readings. Leave camera 5 yellow and release all Sony controls. Stay at the rig.

1. While disarmed, choose **Checks → Check presets 1 and 2** when offered. Review the movement sequence. **Cancel** dismisses the confirmation without starting anything. Choose **Rig clear · Start** only when ready.
2. Watch **Short steps**. If the current pan and tilt response is unknown, the camera takes eight short steps. If the bridge already has measurements, the display shows **Measured** and the check goes straight to the four visits.
3. The first visits to 1 and 2 replace the temporary **References**. On the next visits, look for **Matched** beside each shot under **Verified returns**. Read the bridge result. **Checks** shows detailed offsets and picture comparisons. A single match or new thumbnail is insufficient to verify the pair.
4. **Cancel check**, **Stop & disarm** or **Esc** requests a stop. Changing settings tabs, hiding the app, switching windows or losing the bridge interrupts supervision. Verify the physical stop immediately. Returning to the app never resumes a check. If the check ended early, inspect the rig and review the reason before deciding whether to start again.

After a successful check, verify that both current references are still present. A previous result describes the last run. It does not establish that a new session or changed shot is ready. The check never starts a Sony recall session automatically.

## If something is missing

- **Brief packet gaps** — Studio can fill a reported gap with a read request or stop while the current command remains valid. It never queues old motion for a reconnect. A persistent fault still takes priority over arming.
- **RavenEye interruption** — release the joystick, zoom and focus. Check the actual rig for any continuing movement. The built-in bridge disarms and checks for a new heartbeat and stable readings for up to two seconds. If it says **RavenEye restored**, wait for fresh Sony traffic, verify camera 5 and the clear path, then choose **Arm controls**. A stopped recall stays stopped.
- **Reconnect RavenEye** — if the check fails and the routes are unchanged, keep Ronin closed, check the Wi-Fi and wait for the 15-second countdown. Press **Reconnect RavenEye** once. Wait for fresh readings and check the preview before arming. If the adapter or IP changed, disconnect and run **Setup check** instead.
- **Bridge unavailable** — use Setup check and verify all three routes. Check for a conflicting bridge, stale relay or another application using the camera. Reconnect disarmed.
- **Waiting for a fresh frame** — check Camera 6 on ATEM Thunderbolt Out and the bridge’s capture helper. Older bridge versions may lack JPEG support. A missing or changed saved image clears the thumbnail. Live preview stays in memory. Saved preset thumbnails persist locally. Saved snapshot files belong to the bridge.
- **Unavailable check** — release the controls, confirm tally, verify steady readings and examine the mounted lens and prior measurement results. Do not substitute a different lens or shot pair to force a check.
- **Route fault** — check the specified network and keep Ronin closed. A bridge that offers RavenEye recovery may enable **Reconnect RavenEye** after its countdown. Confirm the original route and the physical stop before reconnecting. Never assume motion has stopped just because a picture freezes.

## Check a shift and preset accuracy

Hardware watch runs automatically in single-rig Studio. Open Diagnostics to see observed and armed time, the longest continuous interval and the number of breaks. Rehearsal, stale telemetry, a closed session or gaps over 1.5 seconds earn no time. A break in observation does not by itself diagnose Wi-Fi loss. The summary lasts for this app launch and survives rotation of the event list.

For a repeatability check, keep the rig off air and attended. Confirm the path and lens, select the correct controller slot and route that camera to the Thunderbolt preview. Select smooth recall, then arm. Recall a saved shot from another framing. Allow it to settle before returning. Cancel with Stop or Esc. Review Last recall under the picture and use Diagnostics → Export log before quitting.

P/T/R/Z are signed differences from target in raw pan, tilt, roll and zoom counts. The verification time includes waiting for feedback and settling. A verified endpoint does not guarantee the right picture. With Control visible the app compares three fresh Thunderbolt frames to the local snapshot in memory. It measures luma correlation and translation on a 128 × 72 grid. Similar means at least 90% correlation without alignment and no more than one small-grid pixel of estimated displacement on each axis. Changing subjects, low detail, repeated patterns, lighting changes and an incorrect feed can make the comparison inconclusive or misleading. Inspect the shot. The comparison cannot move the rig, change a preset or switch ATEM inputs.
