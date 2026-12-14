// Zero-hardcoding tag parser and sub-word tokenizer.
//
// No hand-written genre family tables or hardcoded synonym maps:
// - Splits raw genre tags cleanly (`; , / | &`)
// - Normalises case, accents and punctuation
// - Expands multi-word tags into exact tokens (weight 1.0) plus sub-word tokens
//   ("sub:<word>", weight 0.32) so e.g. "alternative metal" naturally shares
//   structure with "nu metal" or "alternative rock" without any hardcoded rules.

import { SUBWORD_WEIGHT } from './constants'

// Keep joined initials like R&B intact while still separating "rock & pop".
const SPLIT_RE = /[;,/|]|(?<!\b\p{L})&|&(?!\p{L}\b)|\s+and\s+/iu
const STOP_WORDS = new Set(['and', 'the', 'for', 'with', 'music', 'style', 'pop'])

export interface TagInfo {
  /** Deduplicated normalised exact tags, e.g. ["shoegaze", "alternative metal"]. */
  exact: string[]
  /** Exact tokens (1.0) + sub-word tokens (SUBWORD_WEIGHT) for TF-IDF & SVD. */
  tokens: Array<[string, number]>
}

/** Strips accents, lower-cases and collapses punctuation/whitespace. */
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

/** Splits a raw metadata genre field into clean, deduplicated exact tags. */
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

/** Expands exact tags into exact (1.0) + sub-word (SUBWORD_WEIGHT) weighted tokens. */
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

/** Formats a tag cleanly for UI labels (title case). */
export function displayTag(tag: string): string {
  return tag.replace(/\b\w/g, (c) => c.toUpperCase())
}
