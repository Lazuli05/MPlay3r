import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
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
