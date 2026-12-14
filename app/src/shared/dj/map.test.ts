import { test, expect } from 'vitest'
import { musicMap, mapTracks, type MapTrack } from './map'
import { buildCatalogue } from './recommend'
import { DJ_VECTOR_LEN } from '../dj'

function song(path: string, tags: string[], x: number, y: number): MapTrack {
  return {path, tags, albumId: path[0], sound: [x,y,...Array(DJ_VECTOR_LEN-2).fill(0)]}
}

test('genre labels and albums share song coordinates and count each song once', () => {
  const rows = [song('a1',['house','house','dance'],1,0),song('a2',['house'],0,1),song('b1',[],-1,0),
    {path:'b2',tags:['dance','house','unmapped'],albumId:'b',sound:null}]
  const map = musicMap(rows)
  const house = map.Genres.find(g => g.id === 'house')!
  expect(house.tracks).toHaveLength(3)
  expect(house.mapped).toBe(2)
  expect(house.point).toEqual(map.Albums.find(a => a.id === 'a')!.point)
  for (const key of ['x','y'] as const) {
    expect(house.point![key]).toBeCloseTo((map.Songs[0].point![key]+map.Songs[1].point![key])/2)
  }
  expect(map.Genres.find(g => g.id === 'unmapped')!.point).toBeNull()
  expect(map.Genres.find(g => g.id === 'dance')!.point).toEqual(map.Songs[0].point)
  expect(map.Songs[3].point).toBeNull()
  expect(musicMap(rows.map(t => ({...t, tags:[]}))).Songs.map(t=>t.point)).toEqual(map.Songs.map(t=>t.point))
})

test('one-dimensional and identical acoustic profiles have stable finite coordinates', () => {
  const a = song('a',[],1,0)
  expect(musicMap([a]).Songs[0].point).toEqual({x:.5,y:.5})
  const map = musicMap([a,song('b',[],-1,0)])
  expect(map.Songs.map(t=>t.point)).toEqual([{x:1,y:.5},{x:0,y:.5}])
  expect(musicMap([]).Genres).toEqual([])
})

test('DJ catalogue retains album identity and normalized, deduplicated tags', () => {
  const tracks = ['House; Deep House; House', 'House', 'Ambient', null].map((genre, i) => ({
    path: String(i), genre, title: 'Test', albumId: 'album', artist: null, album: null,
    albumArtist: null, duration: 120, year: null
  }))
  const rows = mapTracks(buildCatalogue(tracks, [0,2,3].map(i => ({
    path: String(i), vector: Array(DJ_VECTOR_LEN).fill(i)
  }))))
  expect(rows[0].tags).toEqual(['house','deep house'])
  expect(rows[0].albumId).toBe('album')
  expect(rows[1].sound).toBeNull()
  expect(musicMap(rows).Albums[0].mapped).toBe(3)
})
