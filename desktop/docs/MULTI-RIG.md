# PTZ Thief · Multi-rig

Choose **Multi-rig** in PTZ Thief 0.9.0. Keep two to four DJI gimbal sessions connected and grant one Sony RM-IP500 destination control at a time. Every connection starts disarmed. Switching stops all rigs and requires a new arm.

**Only synthetic devices have been tested.** Keep the camera equipment off for rehearsal. A software stop cannot guarantee physical braking or undo a zoom target or focus offset already delivered. For future commissioning, keep every rig off air, supervised and within reach of an independent physical stop.

## Try the desk now

1. Open **PTZ Thief**. The desk shares the saved profile library. End single-rig control before connecting the desk.
2. Choose **Multi-rig → Try two virtual rigs**. The example uses two simulated Sony destinations. No profile, driver, camera, network interface or service is needed.
3. On Stage left, wait for steady zoom readings and choose **Arm simulation**. Tap **Pan**, **Zoom** and **Focus**. Only the owning rig responds. Once steady, choose **Store** for preset 1.
4. Choose **Sony 01-06** to simulate changing the Sony selection. Both rigs disarm. Arm Stage right. Check that focus is unavailable, preset 1 is empty, and zoom counts travel in the opposite direction on this example mounting.
5. Choose **Stop & select** on Stage left. The desk changes selection and waits for the Sony tally to match. Choose **Sony 01-05**, then **Guide** to inspect the stored position. A guide never initiates motion. Try **Stop all**, Escape, changing windows and **Disconnect all**.
6. After saving your own profiles, **Rehearse selected** exercises their mappings with virtual endpoints. Simulation uses temporary records that are removed at disconnect. It cannot verify OS routing, device behavior or a physical stop.

![Offline rehearsal with Stage left selected, one saved preset and Stage right on standby](multi-rig.png)

## Plan the connections

The following addresses are documentation examples only. The two /25 networks are separate. Use the actual local addresses and adapter names for your installation.

| Path | Stage left · existing camera role | Stage right · example second rig |
| --- | --- | --- |
| Sony group and camera | 01-05 | 01-06 |
| RM-IP500 source | 192.0.2.20 | 192.0.2.20 |
| Computer VISCA destination | 192.0.2.5 UDP 52381 | 192.0.2.6 UDP 52381 |
| RavenEye adapter and local address | Radio A · 198.51.100.11/25 | Radio B · 198.51.100.139/25 |
| RavenEye peer | 198.51.100.12 UDP 9005 | 198.51.100.140 UDP 9005 |
| Gimbal and zoom | RS 3 Pro · DJI motor on zoom ring | Separate compatible rig · independent marks |
| Electronic lens focus | Pocket 6K · ATEM Mini Extreme ISO G2 at 203.0.113.4 · HDMI 6 | Off |

- **Sony.** Register each camera against a unique local IPv4 and UDP port pair. The local IP must already belong to the computer. Two IPs on the same controller LAN may use the same port. An alias must be on the adapter chosen by the OS for that Sony and directly connected to its subnet. Different ports on one IP require controller support. A group and camera label alone cannot separate packets arriving on the same socket. Multi-rig uses direct VISCA only. Avoid any port owned by Companion or another process.
- **RavenEye.** Each transmitter requires its own physical adapter, distinct source address, distinct reachable peer and non-overlapping directly connected IPv4 subnet. Keep these adapters and networks separate from Sony and ATEM. UDP 9005 stays dedicated to RavenEye. Two Wi-Fi adapters alone do not solve identical default addresses or overlapping routes. If the radios cannot present distinct networks, use separate bridge hosts with separate ownership or run one rig at a time. This preview does not configure networking, translate addresses or aggregate remote hosts.
- **Focus.** Leave both ATEM text fields empty on other rigs. A default HDMI number alone enables nothing. The only available opt-in is for the verified Pocket 6K assigned to 01-05 with ATEM HDMI 6. Confirm the camera physically, since the software cannot identify the body from its Sony label. Other HDMI numbers are inactive. A repeated switcher IP and input pair is rejected. Sony camera 6 never implies HDMI 6. The existing native helper handles electronic offsets and supported one-push AF. SDK acceptance alone cannot confirm image sharpness.

## Save and review a set

1. In **Rig setup**, create a separate saved profile per mounting. Enter a unique name, mounted lens, adapter labels, peer addresses, Sony destination, group and camera. Save each one. The preview never creates network aliases.
2. Select the matching rig and use **Lens marks** to enter independently verified measured ends and working marks in their original direction. Choose **Save local marks**. Without marks the desk leaves motor zoom and position storage disabled. Use a new profile after remounting, even with the same lens model.
3. In **Multi-rig**, check two to four profiles. Resolve conflicts and review the displayed destinations. Enable **Pocket 6K focus** only for the verified mapping. Rehearse first. Adapter and subnet checks run on the hardware connection path. The single-rig route checker expects the primary Sony source and may flag an alias that Multi-rig can bind.
4. **Connect hardware** is for a future attended handoff. Close Ronin and release previous bridge ownership first. Verify all routes, mounts and focus baselines in the confirmation. If any route, listener, handshake or requested focus session fails, the desk closes the set. It does not retry or arm automatically.

## Operate and recover

- Inspect each row for Sony traffic and tally, RavenEye link, raw pan and tilt, zoom feedback, focus capability, saved positions and release prompts. A link indicator reports communication only. Missing axis data appears as a dash.
- Match the physical Sony selection to the highlighted row. A fresh unique tally can select a rig. External GPI tally may differ from the camera selection. A desk click changes the local selection only. Multiple tallies, missing traffic, held axes or an unsettled measured zoom block arming. Check the physical controller before **Arm Sony**. A healthy selected session renews while the desk receives regular status updates.
- Release every control before switching. If a release was missed, return to the indicated destination while disarmed and release the control there. Another camera's release cannot clear it. Recheck the physical stop. A new selection, stop or lost session invalidates queued arm requests. No prior movement is replayed.
- Choose **Store** only with steady feedback and controls released. The physical Sony STORE command can replace a slot. Preset numbers 1–100 are local to each mounting. **Guide** and Sony RECALL provide manual guidance only. Deltas require the same valid session and lens revision. Use the separate [single-rig Studio](BRIDGE.md) for picture checks, response tuning and supervised automatic recall.
- **Stop all**, Escape or window focus loss requests a stop and disarms every rig. **Disconnect all** also releases both sides of every link. A route fault, failed stop, lost desk heartbeat or closed window shuts down the set. If delivery is uncertain, use physical stops immediately and verify every rig before reconnecting. Reconnection always starts disarmed.

## Local records and checks

On macOS the app uses `~/Library/Application Support/PTZ Thief/`. Its profile library is `rigs-v2.json`. Multi-rig lens records, position presets and local journals live under `Multi/<rig UUID>/<mount hash>/`, separate from Studio. Treat profiles and journals as private. There is no automatic migration from the released app.

Run `npm test` and `npm run e2e` in `desktop` with the development dependencies and runtime available. The direct-device test substitutes in-memory endpoints at the socket and focus boundaries. It exercises two real RavenSession handshakes, VISCA parsing, independent measured ranges, wrong-source and stale input rejection, selection changes, missed releases, fault stops and closure. The packaged self-check uses only synthetic sessions. These tests leave physical compatibility, radio behavior, controller tally configuration, actual lens travel and stopping distances unverified.

## Local Network on Mac

Allow **PTZ Thief** under **System Settings → Privacy & Security → Local Network** when macOS asks. Recheck each route after granting permission. Rehearsal needs no permission.
