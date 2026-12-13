# PTZ Thief · Sony relay

Use one connection for the dedicated joystick of an operator on this computer. Requires Companion 5.1.2+ with the v1 module API. Enter the Sony controller IPv4 and VISCA UDP port from PTZ Thief. Enable supervised control and save. Leave other camera connections alone. Never run two relays for the same controller at once.

PTZ Thief automatically offers this connection under Control → Sony joystick. Connection and arming happen only in PTZ Thief. The Stop and disarm action affects only this module’s active session. The session variable shows off, waiting, linked or armed.

This module joins Companion’s shared IPv4 socket only for an approved session. It filters by sender. It cannot identify the incoming local interface. Use a dedicated trusted network and confirm physical stops at the rig. On disconnect the app requires a new connection and arm action. No automatic direct fallback.
