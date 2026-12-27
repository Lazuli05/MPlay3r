import type { EngineStatus } from './engine'

const EARLY_SECS = 5

export function playCounter(count: (path: string) => void): (s: Pick<EngineStatus, 'path' | 'state' | 'positionSecs'>) => void {
  let path: string | null = null
  let counted = false
  return (s) => {
    const fresh = s.path !== path
    path = s.path
    counted &&= !fresh
    if (counted || !path || s.state !== 'playing' || !(fresh || s.positionSecs < EARLY_SECS)) return
    counted = true
    count(path)
  }
}
