// Runs the DJ's audio analysis (Rust, compiled to WebAssembly: mobile/djwasm)
// off the main thread. Receives a whole audio file, answers with its features.

import { DJ_VECTOR_LEN as D } from '@shared/dj'

interface Exports {
  memory: WebAssembly.Memory
  alloc(len: number): number
  analyse(ptr: number, len: number, ext: number): number
  result_ptr(): number
  error_ptr(): number
}

const EXTENSIONS = ['', 'flac', 'mp3', 'm4a', 'ogg', 'opus', 'wav', 'aiff', 'mka', 'aac']

let wasm: Promise<Exports> | null = null

function load(url: string): Promise<Exports> {
  wasm ??= WebAssembly.instantiateStreaming(fetch(url), {}).then((r) => r.instance.exports as unknown as Exports)
  return wasm
}

export interface AnalyseRequest {
  id: number
  wasmUrl: string
  bytes: ArrayBuffer
  ext: string
}

export interface AnalyseResponse {
  id: number
  ok: boolean
  vector?: number[]
  loudness?: number
  loudnessRange?: number
  energy?: number
  error?: string
}

self.onmessage = async (e: MessageEvent<AnalyseRequest>) => {
  const { id, wasmUrl, bytes, ext } = e.data
  try {
    const w = await load(wasmUrl)
    const p = w.alloc(bytes.byteLength)
    new Uint8Array(w.memory.buffer, p, bytes.byteLength).set(new Uint8Array(bytes))
    const ok = w.analyse(p, bytes.byteLength, Math.max(0, EXTENSIONS.indexOf(ext)))
    let res: AnalyseResponse
    if (ok) {
      const r = new Float64Array(w.memory.buffer, w.result_ptr(), D + 3)
      res = { id, ok: true, vector: Array.from(r.subarray(0, D)), loudness: r[D], loudnessRange: r[D+1], energy: r[D+2] }
    } else {
      const raw = new Uint8Array(w.memory.buffer, w.error_ptr(), 256)
      const end = raw.indexOf(0)
      res = { id, ok: false, error: new TextDecoder().decode(raw.subarray(0, end < 0 ? 256 : end)) }
    }
    ;(self as unknown as Worker).postMessage(res)
  } catch (err) {
    ;(self as unknown as Worker).postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}
