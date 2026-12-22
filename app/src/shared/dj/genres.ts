import { SUBWORD_WEIGHT } from './constants'

const SPLIT_RE = /[;,/|]|(?<!\b\p{L})&|&(?!\p{L}\b)|\s+and\s+/iu
const STOP_WORDS = new Set(['and', 'the', 'for', 'with', 'music', 'style', 'pop'])

export interface TagInfo {
  exact: string[]
  tokens: Array<[string, number]>
}

export function normaliseTag(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^\p{L}\p{N}&\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function parseTags(raw: string | null | undefined): string[] {
  if (!raw) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const part of raw.split(SPLIT_RE)) {
    const clean = normaliseTag(part)
    if (clean.length < 2) continue
    if (!seen.has(clean)) {
      seen.add(clean)
      out.push(clean)
    }
  }
  return out
}

export function buildTagInfo(raw: string | null | undefined): TagInfo {
  const exact = parseTags(raw)
  if (exact.length === 0) return { exact: [], tokens: [] }

  const weights = new Map<string, number>()
  for (const tag of exact) {
    weights.set(tag, 1.0)
    const words = tag.split(' ')
    if (words.length >= 2) {
      for (const w of words) {
        if (w.length < 3 || STOP_WORDS.has(w)) continue
        const key = 'sub:' + w
        const prev = weights.get(key) ?? 0
        if (SUBWORD_WEIGHT > prev) weights.set(key, SUBWORD_WEIGHT)
      }
    }
  }
  return { exact, tokens: [...weights.entries()] }
}

export function displayTag(tag: string): string {
  return tag.replace(/\b\w/g, (c) => c.toUpperCase())
}
