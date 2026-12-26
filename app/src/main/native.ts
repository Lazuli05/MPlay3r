import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { app } from 'electron'

export function loadNative<T>(name: 'engine' | 'dj'): T {
  const dir = join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), '..'), name)
  const target = `.${process.platform}-${process.arch}`
  const file = existsSync(dir) && readdirSync(dir).find((f) => f.includes(target) && f.endsWith('.node'))
  if (!file) throw new Error(`No ${target.slice(1)} build in ${dir}. Run "npm run build:${name}".`)
  return createRequire(join(dir, file))(join(dir, file)) as T
}
