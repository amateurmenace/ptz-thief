'use strict'
const { InstanceBase, InstanceStatus, runEntrypoint } = require('@companion-module/base')
const { homedir } = require('node:os')
const { serve } = require('./transport.cjs')
class ThiefRelay extends InstanceBase {
  getConfigFields() {
    return [
      {
        type: 'textinput',
        id: 'controller',
        label: 'Sony controller IPv4 (match PTZ Thief)',
        width: 8,
        default: '',
      },
      {
        type: 'number',
        id: 'port',
        label: 'VISCA UDP port',
        width: 4,
        default: 52381,
        min: 1,
        max: 65535,
      },
      {
        type: 'checkbox',
        id: 'enabled',
        label: 'Allow supervised Sony control through PTZ Thief on this computer',
        default: false,
        width: 12,
      },
    ]
  }
  async init(config) {
    this.setActionDefinitions({
      stop: { name: 'Stop and disarm PTZ Thief', options: [], callback: () => this.relay?.stop() },
    })
    this.setVariableDefinitions([{ variableId: 'session', name: 'Control session' }])
    await this.configUpdated(config)
  }
  async configUpdated(config) {
    await this.destroy()
    if (config?.enabled !== true) {
      this.updateStatus(InstanceStatus.Disconnected, 'Disabled')
      return
    }
    try {
      this.relay = await serve({
        home: homedir(),
        peer: config.controller?.trim(),
        port: Number(config.port),
        shared: (cb) => this.createSharedUdpSocket('udp4', cb),
        update: (state) => {
          this.setVariableValues({ session: state })
          this.updateStatus(
            InstanceStatus.Ok,
            {
              waiting: 'Ready for PTZ Thief',
              linked: 'Connected · Disarmed',
              armed: 'Connected · Armed',
            }[state],
          )
        },
      })
    } catch (e) {
      this.updateStatus(
        InstanceStatus.BadConfig,
        e.code === 'EEXIST'
          ? 'Duplicate relay or stale registration. Check PTZ Thief setup.'
          : 'Check controller IPv4, UDP port and account permissions.',
      )
    }
  }
  async destroy() {
    const old = this.relay
    this.relay = null
    if (old) await old.close()
    this.setVariableValues({ session: 'off' })
  }
}
runEntrypoint(ThiefRelay, [])
