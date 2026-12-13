# PTZ Thief desktop

The 0.8.0 preview adds synchronized preset travel, preview drag, zoom and focus sliders and capability-checked camera triggers. See the [operator recovery steps](docs/BRIDGE.md#if-something-is-missing).

[Installation](docs/INSTALL.md) · [Sony and ATEM setup](docs/CONTROLLER-ATEM.md) · [Studio](docs/BRIDGE.md) · [Companion](docs/COMPANION.md) · [Engine](docs/ENGINE.md) · [Build and test](docs/RELEASING.md)

**Control → Connect** joins a compatible local bridge or starts the included engine disarmed. Check the live picture, Sony and ATEM in Connections. A saved thumbnail selects a shot with controls off and moves the rig once armed. Only one session can own the rig.

**Control → Guided setup** walks through the rig, software and network permissions, Sony, RavenEye, zoom limits, ATEM, picture and final review. **Check saved connections** verifies local paths and checks the switcher on Mac. It never moves a camera. [Read the setup walkthrough](docs/INSTALL.md#guided-setup).

![Guided Sony connection check with synthetic addresses](docs/guide-sony.png)

The hardware profile targets Sony group 1 slot 5, RavenEye and HDMI 6 on an ATEM Mini Extreme ISO G2. The Sony speed inputs drive combined pan and tilt. The DJI motor turns the zoom ring. The focus knob and supported O.P.A.F. requests use the switcher's electronic camera-control interface. Each path checks the configured route. Simple RavenEye and short Sony sessions remain available for other profiles.

**Control → Setup check** offers a guided Blackmagic download for missing software. Existing installations stay in place. Review the official installer before authorizing any system changes.

![Offline checks on a Mac with vendor components installed](docs/setup-check.png)

Use **Recall lab** to compare a simulated fixed move with a tracked one. Enter raw deltas, try different ramp profiles and a requested travel time, and compare simultaneous with sequential zoom. Timing drafts can supply the requested duration. Live motion uses the commissioned verification path. A simulated result does not qualify a shot.

![Synthetic preset transition in Recall lab](docs/recall-lab.png)

[Studio operator guide](docs/BRIDGE.md) covers the preview, presets, stop and supervised recall checks. The third-party notices are included in packaged builds. The SDK sources retain their original Blackmagic licenses.
