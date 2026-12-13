# PTZ Thief 0.7.1 · RavenEye connection recovery

Download **PTZ-Thief-0.7.1-macOS-universal.dmg** for Apple silicon or Intel Macs on macOS 14+, or **PTZ-Thief-0.7.1-Windows-x64-Setup.exe** for Windows 10/11 x64. The desktop installers include the engine, private Python runtime, ATEM SDK interface files and optional Companion module.

The built-in bridge recognizes extended replies after out-of-order traffic. A brief loss now starts a disarmed check of the current session. A persistent loss offers a RavenEye-only reconnect. Inspect the camera and release the controls before re-arming. The Mac setup check also retries a temporary Local Network delay and can reveal the exact running copy.

1. Use **Control → Guided setup** for a new rig. Otherwise close Ronin and choose **Connect**. It looks for a compatible local bridge first. New sessions start with controls off.
2. Check **Connections** and the preview. The built-in Mac session opens ATEM Thunderbolt automatically. For a webcam, select **Webcam / ATEM USB** and the device. Check the actual image. Webcam snapshots are local thumbnails.
3. With the camera off air, 5 yellow, the lens and gimbal reference unchanged and the full path clear, select **Arm controls**. Watch pan, tilt, zoom and focus traces beside the picture.
4. Store a shot with DIRECT RECALL off. Let feedback settle. Choose a saved number with DIRECT RECALL on or click a thumbnail while armed to move to that shot. The engine checks position between steps and verifies numeric arrival. The response controls and other settings sit below the shot strip.
5. Press **Esc** or **Stop & disarm** before switching away. Idle pauses are handled separately from lost motion feedback. If camera 5 stays dark when deselected, expand the Sony signal details. Blue lamp behavior remains unverified.

**Engineering preview for supervised off-air use.** The Mac image is ad hoc signed and unnotarized. Windows Setup has no publisher signature. Operating systems may block these files. Check SHA256SUMS.txt and follow local security policy. The packaged hardware paths require commissioning. Windows uses an experimental COM focus adapter. Thunderbolt preview and picture-based verification require a compatible Mac. Timed trajectories run in simulation only. Direct recall has passed simulated feedback tests. Verify both input paths on the commissioned rig before use. A lost link can prevent a stop reaching the rig.

See **INSTALL.md**, **CONTROLLER-ATEM.md** and **BRIDGE.md** alongside the installers.
