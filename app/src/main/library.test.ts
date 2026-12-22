import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { ScanProgress } from '@shared/library'
import { Library } from './library'

test('Tagger moves preserve playlist paths and play counts even after a watcher scan', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mplay3r-library-'))
  const library = new Library(dir)
  try {
    const from = join(dir, 'loose.flac')
    const to = join(dir, 'Album', '01 - Song.flac')
    library.createPlaylist('Favourites', [from, 'other.mp3'])
    const previous = { [from]: { count: 6, last: 123 } }
    library.relocateTracks({ [from]: to }, previous)
    expect(library.snapshot().playlists[0].paths).toEqual([to, 'other.mp3'])
    expect(library.snapshot().plays).toEqual({ [to]: previous[from] })
    await library.flush()
  } finally {
    library.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('scans report changes only when something changed, and an absent folder keeps its songs and plays', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mplay3r-library-'))
  const library = new Library(join(dir, 'data'))
  const music = join(dir, 'music')
  const [good, broken] = [join(music, 'a.wav'), join(music, 'b.mp3')]
  const changes = async (): Promise<number> => {
    const seen: ScanProgress[] = []
    const listener = (p: ScanProgress): void => void seen.push(p)
    library.on('progress', listener)
    await library.scan()
    library.off('progress', listener)
    return Math.max(...seen.map((p) => p.changes))
  }
  try {
    await mkdir(music)
    await writeFile(good, 'not really audio')
    await writeFile(broken, 'not really audio')
    await library.addFolder(music)
    library.recordPlay(good)
    expect(library.snapshot().tracks).toHaveLength(2)
    expect(await changes()).toBe(0)
    await rename(music, music + '-unplugged')
    expect(await changes()).toBe(0)
    expect(library.snapshot().tracks).toHaveLength(2)
    expect(library.snapshot().plays[good].count).toBe(1)
    await rename(music + '-unplugged', music)
    await rm(good)
    expect(await changes()).toBe(1)
    expect(library.snapshot().tracks.map((t) => t.path)).toEqual([broken])
    expect(library.snapshot().plays).toEqual({})
  } finally {
    await library.flush()
    await rm(dir, { recursive: true, force: true })
  }
})
