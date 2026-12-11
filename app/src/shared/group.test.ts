import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { sha1Hex } from './sha1'
import { dirOf, baseOf, groupAlbums, idFor, type IndexedTrack } from './group'

describe('sha1Hex', () => {
  it('matches Node for ASCII, accents, emoji and long input', () => {
    for (const text of ['', 'abc', 'C:\\Users\\Music\\Ænima\\1 - Stinkfist.mp3', 'tag:björk|homogenic 🎵', 'x'.repeat(1000)]) {
      expect(sha1Hex(text)).toBe(createHash('sha1').update(text).digest('hex'))
    }
  })
})

describe('paths', () => {
  it('splits either slash', () => {
    expect(dirOf('C:\\Music\\A\\x.flac')).toBe('C:\\Music\\A')
    expect(dirOf('mplay3r://abc/Music/A/x.flac')).toBe('mplay3r://abc/Music/A')
    expect(baseOf('C:\\Music\\A')).toBe('A')
    expect(baseOf('/sdcard/Music/B')).toBe('B')
  })
})

describe('groupAlbums', () => {
  const t = (path: string, album: string | null, trackNo: number): IndexedTrack => ({
    id: idFor(path), path, title: path, artist: 'X', album, albumArtist: null, trackNo,
    discNo: null, year: 2000, genre: null, duration: 100, mtime: 1, size: 1
  })
  it('keeps scopes apart', () => {
    const a = groupAlbums([t('/m/A/1.flac', 'A', 1)])
    const b = groupAlbums([t('/m/A/1.flac', 'A', 1)], 'remote:1|')
    expect(a.albums[0].id).not.toBe(b.albums[0].id)
    expect(a.albums[0].id).toBe(idFor('tag:x|a'))
  })
})
