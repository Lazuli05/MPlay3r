import { test, expect } from 'vitest'
import { musicMap, mapTracks, type MapTrack } from './map'
import { buildCatalogue } from './recommend'
import { DJ_VECTOR_LEN } from '../dj'

function song(path: string, tags: string[], x: number, y: number): MapTrack {
  return {path, tags, albumId: path[0], sound: [x,y,...Array(DJ_VECTOR_LEN-2).fill(0)]}
}

function vec(...head: number[]) {
  return [...head, ...Array(DJ_VECTOR_LEN - head.length).fill(0)]
}

test('genres sit at the mean of their songs and unanalysed songs only count', () => {
  const rows = [song('a1',['house','house','dance'],1,0),song('a2',['house'],0,1),song('b1',[],-1,0),
    {path:'b2',tags:['dance','house','unmapped'],albumId:'b',sound:null}]
  const map = musicMap(rows)
  const house = map.Genres.find(g => g.id === 'house')!
  expect(house.tracks).toHaveLength(3)
  expect(house.mapped).toBe(2)
  for (const key of ['x','y'] as const) {
    expect(house.point![key]).toBeCloseTo((map.Songs[0].point![key]+map.Songs[1].point![key])/2)
  }
  expect(map.Genres.find(g => g.id === 'unmapped')!.point).toBeNull()
  expect(map.Genres.find(g => g.id === 'dance')!.point).toEqual(map.Songs[0].point)
  expect(map.Songs[3].point).toBeNull()
  expect(musicMap(rows.map(t => ({...t, tags:[]}))).Songs.map(t=>t.point)).toEqual(map.Songs.map(t=>t.point))
})

test('a single album or none has stable finite coordinates', () => {
  expect(musicMap([song('a',[],1,0)]).Songs[0].point).toEqual({x:.5,y:.5})
  expect(musicMap([]).Genres).toEqual([])
})

test('albums that sound alike end up nearer than albums that do not', () => {
  // Three families of albums; each family shares a direction in sound space.
  const rows: MapTrack[] = []
  const families = [vec(1, 0, 0, 0), vec(0, 0, 1, 0), vec(0, 0, 0, 0, 1)]
  families.forEach((base, f) => {
    for (let a = 0; a < 5; a++) {
      const v = base.map((x, i) => x + (i === 10 + a ? 0.25 : 0) + (i === 20 + f ? 0.1 : 0))
      rows.push({ path: `${f}-${a}`, albumId: `${f}-${a}`, tags: [], sound: v })
    }
  })
  const albums = new Map(musicMap(rows).Albums.map(a => [a.id, a.point!]))
  const dist = (p: string, q: string) => Math.hypot(albums.get(p)!.x - albums.get(q)!.x, albums.get(p)!.y - albums.get(q)!.y)
  for (let f = 0; f < 3; f++) {
    const inside = dist(`${f}-0`, `${f}-1`)
    for (let g = 0; g < 3; g++) if (g !== f) expect(inside).toBeLessThan(dist(`${f}-0`, `${g}-0`))
  }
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
