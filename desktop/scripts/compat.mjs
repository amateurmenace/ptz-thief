import { demo } from '../src/core/demo.ts'
import { fromStatus } from '../src/core/status.ts'
import { handoff } from '../src/core/handoff.ts'
import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
const example = fromStatus(demo(5))
example.lens = 'Sample 24–105 mm "A"'
await mkdir('.tmp', { recursive: true })
execFileSync(process.argv[2] ?? 'python3', ['-B', 'test/engine-compat.py'], {
  input: JSON.stringify(handoff(example)),
  stdio: ['pipe', 'inherit', 'inherit'],
})
