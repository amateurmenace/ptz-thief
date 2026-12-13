import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { checkDesk, deskState, type DeskRequest, type DeskState } from '../core/multi.ts'
import type { Adapter, Rig } from '../core/profile.ts'
import { WorkerPipe } from './embedded.ts'
import { paths } from './engine.ts'
import { sourceFor } from './service.ts'

export async function configuration(
  home: string,
  rigs: Rig[],
  focus: string | null,
  info: Adapter[] | null,
  lookup = sourceFor,
) {
  const issues = checkDesk(rigs, focus)
  if (issues.length) throw Error(issues.join(' '))
  const demo = info === null
  const devices = new Set<string>()
  const subnets: { radio: boolean; device: string; start: number; end: number; site: string }[] = []
  const inputs = []
  for (const { id: rig, plan, marks } of rigs) {
    const identity = createHash('sha256')
      .update(JSON.stringify([rig, plan.raveneye_peer, plan.wifi_label, plan.lens, marks]))
      .digest('hex')
    const storage = join(home, rig, identity)
    const useFocus = focus === rig
    const routes = info ? await paths(plan, true, info, lookup, useFocus, true) : {}
    for (const [name, path] of Object.entries(routes)) {
      const { device, source, prefix } = path as { device: string; source: string; prefix: number }
      const radio = name === 'raveneye'
      if (radio && devices.has(device))
        throw Error('Each RavenEye needs a separate physical adapter. Check ' + device + '.')
      if (radio) devices.add(device)
      const addr = source.split('.').reduce((n, k) => 256 * n + Number(k), 0)
      const size = 2 ** (32 - prefix)
      const start = Math.floor(addr / size) * size,
        end = start + size
      for (const other of subnets) {
        if (!(radio || other.radio)) continue
        if (other.device === device || (start < other.end && end > other.start))
          throw Error(
            'Overlapping routes on ' +
              other.site +
              ' and ' +
              plan.site +
              '. Isolate RavenEye adapters and subnets from each other, Sony and ATEM.',
          )
      }
      subnets.push({ device, radio, start, end, site: plan.site })
    }
    inputs.push({
      rig,
      plan,
      marks,
      identity,
      storage,
      focus: useFocus,
      routes,
      handoff: !demo,
      zoomChecked: !!marks,
    })
  }
  return { demo, handoff: !demo, rigs: inputs }
}

export class DeskPipe extends WorkerPipe {
  readonly token = randomUUID()
  private ids: string[] = []
  private demo = false
  private temp?: string
  private closing?: Promise<void>
  constructor(root: string) {
    super(root, 'multi.py')
  }
  private parse(value: unknown): DeskState {
    const state = deskState.parse(value)
    const owners = state.rigs.filter((r) => r.armed)
    if (
      state.demo !== this.demo ||
      state.rigs.length !== this.ids.length ||
      state.rigs.some((r, i) => r.rig !== this.ids[i] || (!r.armed && r.active.length)) ||
      (state.selected && !this.ids.includes(state.selected)) ||
      owners.length > 1 ||
      owners.some((r) => r.rig !== state.selected || !r.tally)
    )
      throw Error('Unexpected rig ownership. Check all rigs.')
    return { ...state, token: this.token }
  }
  async open(config: Awaited<ReturnType<typeof configuration>>) {
    this.ids = config.rigs.map((r) => r.rig)
    this.demo = config.demo
    if (config.demo) {
      this.temp = await mkdtemp(join(config.rigs[0].storage, '..', '..', 'rehearsal-'))
      for (const r of config.rigs) r.storage = join(this.temp, r.rig)
    }
    const state = this.parse(await this.ask({ ...config, action: 'open' }, 16000))
    if (state.rigs.some((r) => r.armed)) throw Error('Expected every rig disarmed.')
    return state
  }
  async send(msg: DeskRequest | { action: 'stop' }) {
    return this.parse(await this.ask(msg, 800))
  }
  override close() {
    return (this.closing ??= this.finish())
  }
  private async finish() {
    await super.close()
    if (this.temp) await rm(this.temp, { recursive: true, force: true })
    if (!this.acknowledged) throw Error('Disconnect unconfirmed. Check all rigs in person.')
  }
}
