// Loads the Rust audio engine (../engine) and gives the rest of the main
// process one object to talk to. When the native module has not been built
// yet, a stand-in reports that, so the UI still starts.

import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { EngineCommand, EngineCommands, EngineInfo, EngineStatus } from '@shared/engine'
import { SPECTRUM_BANDS } from '@shared/engine'

/** What the napi-rs module exports (see engine/src/lib.rs). */
interface NativeEngine extends EngineCommands {
  /** Optional fields come back as undefined; normalised to null below. */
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
    state: s.state,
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

const COMMANDS: readonly EngineCommand[] = [
  'setQueue', 'setUpcoming', 'play', 'pause', 'toggle', 'stop', 'next', 'previous', 'jump', 'seek', 'setVolume'
]

export function isEngineCommand(name: unknown): name is EngineCommand {
  return typeof name === 'string' && (COMMANDS as readonly string[]).includes(name)
}

function engineDir(): string {
  // Packaged builds ship the module next to the app resources; in development
  // it is the sibling engine/ folder of app/.
  return app.isPackaged
    ? join(process.resourcesPath, 'engine')
    : join(app.getAppPath(), '..', 'engine')
}

export function loadEngine(): Engine {
  const dir = engineDir()
  const entry = join(dir, 'index.js')
  try {
    if (!existsSync(entry)) {
      throw new Error(`Engine not built: ${entry} is missing. Run "npm run build:engine".`)
    }
    const native = createRequire(entry)(entry) as NativeModule
    const inner = new native.Engine()
    const info: EngineInfo = { available: true, version: native.engineVersion(), loadError: null }
    return {
      info,
      setQueue: (paths, start) => inner.setQueue(paths, start),
      setUpcoming: (paths) => inner.setUpcoming(paths),
      play: () => inner.play(),
      pause: () => inner.pause(),
      toggle: () => inner.toggle(),
      stop: () => inner.stop(),
      next: () => inner.next(),
      previous: () => inner.previous(),
      jump: (i) => inner.jump(i),
      seek: (s) => inner.seek(s),
      setVolume: (v) => inner.setVolume(v),
      status: () => normalise(inner.status()),
      spectrum: () => Float32Array.from(inner.spectrum(SPECTRUM_BANDS)),
      shutdown: () => inner.shutdown()
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.warn('[engine]', message)
    return missingEngine(message)
  }
}

function missingEngine(loadError: string): Engine {
  const idle: EngineStatus = {
    state: 'stopped', index: -1, path: null, positionSecs: 0, durationSecs: 0,
    volume: 1, format: null, output: null, error: null
  }
  const noop = (): void => {}
  return {
    info: { available: false, version: null, loadError },
    setQueue: noop, setUpcoming: noop, play: noop, pause: noop, toggle: noop, stop: noop,
    next: noop, previous: noop, jump: noop, seek: noop, setVolume: noop,
    status: () => idle,
    spectrum: () => new Float32Array(SPECTRUM_BANDS),
    shutdown: noop
  }
}
