# PTZ Thief

A desktop control room for a Sony RM-IP500, DJI RS 3 Pro with RavenEye and a Blackmagic Pocket Cinema Camera 6K. One app contains the bridge, saved rigs, operator controls, a teleprompter and a studio clock.

[Download the macOS or Windows preview](https://github.com/amateurmenace/ptz-thief/releases/tag/v0.6.0) · [Installation](desktop/docs/INSTALL.md) · [Sony and ATEM setup](desktop/docs/CONTROLLER-ATEM.md) · [Studio operator guide](desktop/docs/BRIDGE.md) · [Companion](desktop/docs/COMPANION.md)

![PTZ Thief control room](desktop/docs/control.png)

## First run

The 0.9.3 source preview adds the [Multi-rig desk](desktop/docs/MULTI-RIG.md), red focus assist, a side drawer for camera settings and an exportable diagnostics log. Start with the [Studio guide](desktop/docs/BRIDGE.md). The public download may be an earlier version.

Open **Control → Setup check** to see which components the computer has. **Rehearsal** and **Recall lab** work offline. For a commissioned rig, save the routes and measured lens marks, then choose **Connect**. It connects disarmed. There is no separate Python or server installation.

| Function | macOS 14+ universal | Windows x64 |
| --- | --- | --- |
| Rig editor, rehearsal, prompter, clock and recall simulation | Included | Included |
| Direct Sony input or optional local Companion relay | Included | Included |
| RavenEye pan, tilt and motor zoom | Experimental | Experimental |
| ATEM HDMI 6 electronic focus and one-push AF | Requires ATEM Switchers | Requires ATEM Switchers, experimental COM adapter |
| Webcam preview and numeric recall | Experimental | Experimental |
| Thunderbolt preview, snapshots and picture-qualified recall | Requires Desktop Video and compatible Thunderbolt hardware | Unavailable |

**0.6.0 is an unsigned engineering preview.** Keep hardware tests attended and off air. Use the physical controls to verify stopping. Real-device acceptance of these packaged builds is pending. The latest source includes experimental synchronized recall and preview controls. Verify them off air.

See [the engine notes](desktop/docs/ENGINE.md) and [build instructions](desktop/docs/RELEASING.md). Keep camera settings, local logs and snapshots private.

## Credit and license

Designed and developed by [Stephen Walter](https://weirdmachine.org/) with AI in 2026 at [Brookline Interactive Group](https://brooklineinteractive.org/).

The [PTZ Thief Public Fork License](LICENSE) permits use and modification at no charge. Keep the original credit and make all hosted forks and mirrors public. Private local work and personal backups are allowed. Include the corresponding source when distributing builds. PTZ Thief is source-available. Third-party licenses remain in effect.
