import { expect, it } from 'vitest'
import { DJ_VECTOR_LEN as D, DJ_VECTOR_LAYOUT } from '../dj'
import { buildCatalogue, sessionWeights } from './recommend'
import { soundLink } from './sounds'

import { parseTags } from './genres'

it('keeps joined initials in compound tags', () => {
  expect(parseTags('R&B; Alternative R&B; Rock & Pop')).toEqual(['r&b','alternative r&b','rock','pop'])
})

function fixture() {
  const tags = ['aaa','aaa','aaa','bbb','bbb','bbb','ccc','ccc','ccc','broad','broad','solo','solo']
  const tracks = tags.map((genre,i) => ({
    path: String(i), albumId: genre === 'solo' ? 'one' : String(i),
    artist: null, albumArtist: null, title: String(i), genre, album: null, duration: 180, year: null
  }))
  const features = tracks.map(({path},i) => ({
    path, vector: Array(D).fill(i < 6 || i === 9 ? 1 : -1)
  }))
  return {tracks,features}
}

it('learns acoustic links without shared tags and distinguishes opposing sounds', () => {
  const {tracks,features} = fixture()
  const {genreSounds:g} = buildCatalogue(tracks, features)
  const a = g.get('aaa')!, b = g.get('bbb')!, c = g.get('ccc')!
  expect(soundLink(a,b,.5)).toBeGreaterThan(.75)
  expect(soundLink(a,c,.5)).toBeLessThan(.25)
  expect(g.get('broad')!.weight).toBeLessThan(a.weight)
  expect(g.get('solo')!.confidence).toBe(0)
  expect(soundLink(a,g.get('solo')!,.2)).toBe(.2)
})

it('ignores obsolete analysis and learns again after retagging without decoding', () => {
  const {tracks,features} = fixture()
  expect(DJ_VECTOR_LAYOUT).toHaveLength(D)
  features[0].vector = Array(22).fill(1)
  const cat = buildCatalogue(tracks,features)
  expect(cat.genreSounds.get('aaa')!.songs).toBe(2)
  tracks[1].genre = 'bbb'
  expect(buildCatalogue(tracks,features).genreSounds.get('bbb')!.songs).toBe(4)
  expect(buildCatalogue(tracks,[]).genreSounds.get('bbb')!.weight).toBe(1)
})

it('halves seed influence every four heard songs and normalizes album seeds', () => {
  const weights = sessionWeights([0,1], [9,8,7,6,5,4,3,2])
  expect(weights[0].w).toBeGreaterThan(weights[1].w)
  expect(weights[8].w + weights[9].w).toBeCloseTo(.25)
  expect(weights.reduce((total,item) => total + item.w,0)).toBeCloseTo(1)
})

it('reduces links across different intensities even with identical pulse and timbre', () => {
  const {tracks,features} = fixture()
  const g = buildCatalogue(tracks,features.map((f,i)=>({...f,energy:i<3 ? .1 : .9}))).genreSounds
  const a = g.get('aaa')!, b = g.get('bbb')!
  expect(soundLink(a,b,.5)).toBeLessThan(soundLink(a,{...b,motion:a.motion},.5))
  expect(soundLink(a,{...b,motion:{intensity:3,contrast:2}},.5)).toBeLessThan(.5)
})
