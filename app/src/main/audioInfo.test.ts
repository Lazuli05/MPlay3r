import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { Library } from './library'
import { DjAnalysis } from './dj/analysis'
import type { NativeDj } from './dj/native'
import { readAudio } from './audioInfo'

function flac(payload: number) {
  const bytes = Buffer.alloc(42 + payload)
  bytes.write('fLaC')
  bytes[4] = 128
  bytes[7] = 34
  bytes.writeUInt16BE(4096, 8)
  bytes.writeUInt16BE(4096, 10)
  bytes.writeUIntBE(500, 12, 3)
  bytes.writeBigUInt64BE((44100n << 44n) | (1n << 41n) | (15n << 36n) | 44100n, 18)
  return bytes
}

test('scan skips empty and provably short audio, then picks up replacements without losing plays', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mplay-scan-'))
  const lib = new Library(join(dir, 'data'))
  const music = join(dir, 'music')
  await mkdir(music)
  const empty = join(music, 'empty.mp3')
  const partial = join(music, 'partial.flac')
  const song = join(music, 'song.flac')
  try {
    await writeFile(empty, '')
    await writeFile(partial, flac(100))
    await writeFile(song, flac(16000))
    lib.recordPlay(partial)
    await lib.addFolder(music)
    expect(lib.snapshot().skipped?.length).toBe(2)
    expect(lib.snapshot().tracks.map(t => t.path)).toEqual([song])
    expect(lib.snapshot().tracks[0].bitrateKbps).toBe(128)
    const add = vi.fn()
    const native = {
      available: true, openDb: vi.fn(), syncTracks: vi.fn(),
      pendingAnalysis: async () => [partial, empty, song],
      loadFeatures: async () => [{ path: empty, error: 'probe failed' }],
      createAnalyzer: () => ({ add, onProgress: vi.fn(), onAnalysed: vi.fn(), resume: vi.fn(), pause: vi.fn() })
    } as unknown as NativeDj
    const dj = new DjAnalysis(native, 'unused', lib)
    await dj.init()
    await dj.analyse()
    expect(add).toHaveBeenCalledWith([song])
    await writeFile(partial, flac(32000))
    await lib.scan()
    expect(lib.snapshot().tracks).toHaveLength(2)
    expect(lib.snapshot().plays[partial].count).toBe(1)
    expect((await readAudio(partial, true)).bitrateKbps).toBe(256)
  } finally {
    await lib.flush()
    await rm(dir, { recursive: true, force: true })
  }
})
