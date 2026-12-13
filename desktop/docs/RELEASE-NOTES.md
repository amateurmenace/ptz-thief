# PTZ Thief 0.9.0 · Live workspace, focus and camera image controls

Download **PTZ-Thief-0.9.0-macOS-universal.dmg** for Apple silicon or Intel Macs on macOS 14+, or **PTZ-Thief-0.9.0-Windows-x64-Setup.exe** for Windows 10/11 x64. The desktop installers include the engine, private Python runtime, ATEM SDK interface files and optional Companion module.

Open Image on the Camera 6 preview to read exposure and color settings. Choose Wheel, Slider or Steps to pull focus. Thunderbolt offers one-shot exposure, movable spot and full-scene white balance estimation. HDMI 6 capability checks determine the controls shown.

Use the bridge health bar to inspect Diagnostics. Control now includes live commands and lens meters. Tool Suite groups the prompter and clock. The experimental Multi-rig desk takes two to four distinct directly addressed rigs and permits one owner. Start with its virtual pair. The single-rig Studio keeps the Companion relay.

Studio now checks for missing commands and can repair a short gap without replaying old movement. Sony operation and direct recall can stay active while you use another app. Keep the window visible and the rig attended. Hiding, minimizing or losing supervision stops the session. Verification tests still require keyboard focus.

Choose **Smooth recall** to coordinate pan, tilt and zoom with the saved destination time. **Step recall** keeps the older behavior. Both require supervised verification on the mounted rig. Use **On-screen controls** over the preview to drag the picture, hold a zoom or focus slider, or request AF and auto white balance where available. On macOS with only temperature and tint available, the Thunderbolt preview can estimate a correction from a white card. Review the estimate and choose Apply WB to send it.

1. Use **Control → Guided setup** for a new rig. Otherwise close Ronin and choose **Connect**. It looks for a compatible local bridge first. New sessions start with controls off.
2. Check **Connections** and the preview. The built-in Mac session opens ATEM Thunderbolt automatically. For a webcam, select **Webcam / ATEM USB** and the device. Check the actual image. Webcam snapshots are local thumbnails.
3. With the camera off air, 5 yellow, the lens and gimbal reference unchanged and the full path clear, select **Arm controls**. Watch pan, tilt, zoom and focus traces beside the picture.
4. Store a shot with DIRECT RECALL off. Let feedback settle. Choose a saved number with DIRECT RECALL on or click a thumbnail while armed to move to that shot. The engine checks the measured position during travel and verifies the destination after braking. The response controls and other settings sit below the shot strip.
5. Change pages during manual control while the window stays visible. Press **Esc** or **Stop & disarm** before leaving the rig. Idle pauses are handled separately from lost motion feedback. If camera 5 stays dark when deselected, expand the Sony signal details. Blue lamp behavior remains unverified.

**Engineering preview for supervised off-air use.** The Mac image is ad hoc signed and unnotarized. Windows Setup has no publisher signature. Operating systems may block these files. Check SHA256SUMS.txt and follow local security policy. The packaged hardware paths require commissioning. Windows uses an experimental COM focus adapter. Thunderbolt preview and picture-based verification require a compatible Mac. Live timed recall is experimental. The recall lab remains a separate simulation. Direct recall has passed simulated feedback tests. Verify both input paths on the commissioned rig before use. A lost link can prevent a stop reaching the rig.

See **INSTALL.md**, **CONTROLLER-ATEM.md** and **BRIDGE.md** alongside the installers.
