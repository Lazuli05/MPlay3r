import { expect, it } from 'vitest'
import { playCounter } from './plays'

const run = (...steps: Array<[string | null, 'playing' | 'paused' | 'stopped', number]>): string[] => {
  const counted: string[] = []
  const see = playCounter((p) => counted.push(p))
  for (const [path, state, positionSecs] of steps) see({ path, state, positionSecs })
  return counted
}

it('counts each track once as it starts', () => {
  expect(run(['a', 'playing', 0], ['a', 'playing', 1], ['a', 'paused', 2], ['a', 'playing', 2], ['b', 'playing', 0])).toEqual(['a', 'b'])
})

it('counts a track that was selected while paused once it plays', () => {
  expect(run(['a', 'paused', 0], ['b', 'paused', 0], ['b', 'playing', 0.1], ['b', 'playing', 1])).toEqual(['b'])
})

it('does not count a session restored part way through again', () => {
  expect(run(['a', 'paused', 0], ['a', 'paused', 90], ['a', 'playing', 90])).toEqual([])
})

it('counts a track again after a stop', () => {
  expect(run(['a', 'playing', 0], [null, 'stopped', 0], ['a', 'playing', 0])).toEqual(['a', 'a'])
})
