import type { HandoffState } from '@shared/handoff'

const SYNC_KEYS = ['muq.settings.v1', 'muq.browse.v1', 'muq.daylists.v1'] as const

export function applyHandoffStorage(storage?: Record<string, string | null>): void {
  if (!storage) return
  for (const key of SYNC_KEYS) {
    const val = storage[key]
    if (typeof val === 'string') {
      try {
        localStorage.setItem(key, val)
      } catch {
      }
    }
  }
}

export function collectHandoff(
  queue: string[],
  source: readonly string[],
  view?: HandoffState['view'],
  detail?: HandoffState['detail'],
  origin?: HandoffState['origin']
): HandoffState {
  const storage: Record<string, string | null> = {}
  for (const key of SYNC_KEYS) {
    try {
      storage[key] = localStorage.getItem(key)
    } catch {
      storage[key] = null
    }
  }
  return {
    queue: [...queue],
    source: [...source],
    origin: origin ?? null,
    view,
    detail,
    storage
  }
}

function readMetaHandoff(): HandoffState | null {
  if (typeof document === 'undefined') return null
  const el = document.querySelector<HTMLMetaElement>('meta[name="muq-handoff"]')
  const raw = el?.content?.trim()
  if (!raw) return null
  try {
    const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as HandoffState
    applyHandoffStorage(parsed.storage)
    return parsed
  } catch {
    return null
  }
}

export const initialHandoff: HandoffState | null = readMetaHandoff()

let appHandoffPromise: Promise<HandoffState | null> | null = null

export function takeAppHandoff(fetcher: () => Promise<HandoffState | null>): Promise<HandoffState | null> {
  appHandoffPromise ??= fetcher().catch(() => null)
  return appHandoffPromise
}
