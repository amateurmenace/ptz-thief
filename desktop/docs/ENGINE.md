# Engine and verification

The main process loads a saved rig, verifies the routes and requests the operator's hardware handoff. It starts a private CPython child from the installation. No shell, user Python modules, device scans, startup motion or background service are needed. The app blocks concurrent sessions. A bound, non-listening loopback socket excludes the earlier local service. The sandboxed window receives only a typed preload API.

## RavenEye interruptions

Studio checks the transport before processing Sony input. Kind 1 replies can contain a variable-length acknowledgment mask before the payload size. The decoder accepts the bounded form measured in disarmed read-only reordering tests. A valid outer envelope, size, mask, sequence window and complete inner CRC validation precede telemetry updates. New readings alone cannot clear missing outbound commands.

Studio sends a second, identical copy of each newly sequenced datagram immediately, with the original counters. It skips the copy if the first submission took two milliseconds or more. No motion queue, delayed retransmission or capture replay is involved. One transmitter returned one correlated reply per paired read request. Delivery, deduplication of motion and physical stop still need supervised checks.

The 450 ms receive limit remains. Missing outbound commands, a receive timeout or a late heartbeat disarm Studio. The original socket gets up to two seconds to clear any gap and return a new heartbeat and steady post-fault zoom measurements. The bridge discards old pose history and requires fresh Sony polling. A failed check closes the RavenEye socket and offers a user-initiated, nonblocking handshake after 15 seconds. This holds the existing Sony and ATEM connections while their own checks pass. A different route, invalid return sequence or ownership failure can still terminate the session. No recovery path arms or resumes motion.

## Studio

- The built-in session uses newline-delimited private pipes. The main process translates the same validated commands for either that child or the optional legacy loopback client. No HTTP server is exposed by the child.
- Studio requires Sony group 1 slot 5, three validated local IPv4 routes, measured zoom endpoints and a confirmed Camera 6 focus baseline. Direct mode binds the specified LAN address. The optional authenticated Companion relay shares its UDP socket across adapters. The OS source route and controller IP are checked. The shared socket cannot prove the receiving adapter.
- Saved plans have separate Sony and ATEM destinations. Camera numbers never supply the VISCA peripheral byte. RavenEye is limited to the observed UDP 9005 transport. The external motor drives optical zoom. Its raw position is mounting-specific. Never assume physical travel limits after remounting.
- Local records are grouped by rig and mounting under the application's Studio folder. The private journal holds session and command evidence. Saved shots, timing, tuning, working zoom limits and JPEG references stay local. Raw traces, credentials, live addresses, images and prior acceptance evidence are excluded from builds. A different mounting requires a fresh profile.
- Control polling, renderer heartbeats, Sony updates, drive deadlines and RavenEye replies have distinct lifetimes. Stop, loss of foreground during a supervised session and disconnect invalidate ownership. The child closes on pipe loss or stale polls. Lost routes and expired sessions require a disarmed restart. A network failure can prevent physical braking. Verify the rig in person.
- A native helper restricts the switcher to camera-control focus offsets and supported single AF triggers. It verifies the model, input, HDMI port and SDK parameter types first. Windows uses Win64 COM through the bundled SDK 10.4 IDL. macOS compiles the helper and frame checker against the included SDK header and dispatch unit. Each of the three SDK files carries its full permission notice. The installed vendor runtime and Desktop Video system driver are external dependencies.
- Mac picture checks use the exact ATEM DeckLink video source and check Thunderbolt Out for Camera 6. No audio, program switching or recording. Preview images are transient. A saved thumbnail is keyed to its camera and complete shot record. Picture loss invalidates visual verification.
- Preset positions and requested transition times are independent. Supervised checks require fresh measurements and current shot references. The faster planner stays in the offline worker. Recall lab compares 500 fixed and 500 tracked perturbation trials for moves with pan or tilt. These results are synthetic. A stored time never authorizes motion.
- The prompter and clock use separate local display windows. They contain no camera controller. Rehearsal, short RavenEye jogs and the limited Sony joystick session use the smaller worker. The optional external bridge client uses 127.0.0.1 port 8765.

## Before production

Test a first connection disarmed. Verify input ownership, both stops, camera selection, missed releases, focus isolation, lens endpoints and physical behavior on signal loss. For the visual path, check freshness, source changes, storage and framing on both return legs. No guarantee of absolute position, focus repeatability, receiver timeout or production readiness is implied.


### Built-in position recall

The controller and app enter the same preset coordinator. It checks arming, active tally, session or explicit same-mount approval, shot provenance, recorded zoom limits and fresh resting feedback. Horizontal and vertical differences are limited to 96 and 100 raw counts, 154 combined. Roll may differ by at most three. An individual measured 185 ms pulse must reduce the error. Each zoom leg spans at most 560 counts with a five-second deadline. Three counts per axis and six for zoom are numeric tolerances. A successful VISCA transaction means the request was accepted. Only a subsequent measured endpoint is reported as reached.

The foreground renderer polls status to renew an 800 ms recall deadline. A closed, hidden or stalled window cannot continue a run. Manual idle and active input timeouts remain independent. A gap never authorizes an old drive. Camera switching can only be detected when the Sony sends a visible signal such as tally off.

Webcam mode requests video only from a selected device. Locally saved thumbnails are indexed by the shot record. These pictures never enter the Thunderbolt verification pipeline. Source switching is disabled while armed.
