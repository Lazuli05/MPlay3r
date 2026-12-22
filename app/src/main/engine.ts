import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import {
  ENGINE_COMMANDS, engineCommands, IDLE_STATUS, SPECTRUM_BANDS,
  type EngineCommand, type EngineCommands, type EngineInfo, type EngineStatus
} from '@shared/engine'

interface NativeEngine extends EngineCommands {
  status(): NativeStatus
  spectrum(bands: number): number[]
  shutdown(): void
}

type NativeStatus = Omit<EngineStatus, 'path' | 'format' | 'output' | 'error'> & {
  path?: string
  format?: Omit<NonNullable<EngineStatus['format']>, 'bitsPerSample'> & { bitsPerSample?: number }
  output?: EngineStatus['output']
  error?: string
}

function normalise(s: NativeStatus): EngineStatus {
  return {
    ...s,
    path: s.path ?? null,
    format: s.format ? { ...s.format, bitsPerSample: s.format.bitsPerSample ?? null } : null,
    output: s.output ?? null,
    error: s.error ?? null
  }
}

interface NativeModule {
  Engine: new () => NativeEngine
  engineVersion(): string
}

export interface Engine extends EngineCommands {
  readonly info: EngineInfo
  status(): EngineStatus
  spectrum(): Float32Array
  shutdown(): void
}

export function isEngineCommand(name: unknown): name is EngineCommand {
  return (ENGINE_COMMANDS as readonly unknown[]).includes(name)
}

export function loadEngine(): Engine {
  const entry = join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), '..'), 'engine', 'index.js')
  try {
    if (!existsSync(entry)) {
      throw new Error(`Engine not built: ${entry} is missing. Run "npm run build:engine".`)
    }
    const native = createRequire(entry)(entry) as NativeModule
    const inner = new native.Engine()
    return {
      ...engineCommands((name, args) => (inner[name] as (...a: unknown[]) => void).apply(inner, args)),
      info: { available: true, version: native.engineVersion(), loadError: null },
      status: () => normalise(inner.status()),
      spectrum: () => Float32Array.from(inner.spectrum(SPECTRUM_BANDS)),
      shutdown: () => inner.shutdown()
    }
  } catch (err) {
    const loadError = err instanceof Error ? err.message : String(err)
    console.warn('[engine]', loadError)
    return {
      ...engineCommands(() => {}),
      info: { available: false, version: null, loadError },
      status: () => ({ ...IDLE_STATUS }),
      spectrum: () => new Float32Array(SPECTRUM_BANDS),
      shutdown: () => {}
    }
  }
}
