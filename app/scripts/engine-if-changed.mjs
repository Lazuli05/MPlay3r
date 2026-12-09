// Rebuilds each Rust native crate (engine/, dj/) only when its sources are
// newer than the built .node file, so app-only builds skip slow Rust links.
// Run: node scripts/engine-if-changed.mjs

import { execSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CRATES = ['engine', 'dj']

function newest(dir) {
  let t = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    t = Math.max(t, entry.isDirectory() ? newest(p) : statSync(p).mtimeMs)
  }
  return t
}

for (const name of CRATES) {
  const dir = fileURLToPath(new URL(`../../${name}/`, import.meta.url))
  if (!existsSync(join(dir, 'Cargo.toml'))) continue

  const built = readdirSync(dir)
    .filter((f) => f.endsWith('.node'))
    .map((f) => statSync(join(dir, f)).mtimeMs)
  const builtAt = built.length ? Math.max(...built) : 0

  const lockFile = join(dir, 'Cargo.lock')
  const sourcesAt = Math.max(
    newest(join(dir, 'src')),
    statSync(join(dir, 'Cargo.toml')).mtimeMs,
    existsSync(lockFile) ? statSync(lockFile).mtimeMs : 0
  )

  if (sourcesAt > builtAt) {
    console.log(`${name} sources changed: rebuilding ${name}`)
    execSync('npm run build', { cwd: dir, stdio: 'inherit' })
  } else {
    console.log(`${name} unchanged: skipping its build`)
  }
}
