// Rebuilds the Rust engine only when its sources are newer than the built
// .node file, so app-only builds skip the slow optimised Rust link.
// Run: node scripts/engine-if-changed.mjs

import { execSync } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const engine = fileURLToPath(new URL('../../engine/', import.meta.url))

function newest(dir) {
  let t = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    t = Math.max(t, entry.isDirectory() ? newest(p) : statSync(p).mtimeMs)
  }
  return t
}

const built = readdirSync(engine)
  .filter((f) => f.endsWith('.node'))
  .map((f) => statSync(join(engine, f)).mtimeMs)
const builtAt = built.length ? Math.max(...built) : 0
const sourcesAt = Math.max(
  newest(join(engine, 'src')),
  statSync(join(engine, 'Cargo.toml')).mtimeMs,
  statSync(join(engine, 'Cargo.lock')).mtimeMs
)

if (sourcesAt > builtAt) {
  console.log('engine sources changed: rebuilding the engine')
  execSync('npm run build', { cwd: engine, stdio: 'inherit' })
} else {
  console.log('engine unchanged: skipping its build')
}
