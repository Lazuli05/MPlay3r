// Every tuning weight and threshold for the zero-hardcoding MPlay3r DJ algorithm.
// Zero hardcoded genre tables: combines Exact + Sub-word TF-IDF, learned Tag-SVD,
// Z-scored 22-D DSP timbre/energy features, and release year proximity.

export const SCORE_WEIGHTS = {
  /** Exact + sub-word tag TF-IDF cosine similarity. */
  tfidf: 0.42,
  /** Latent Tag-SVD co-occurrence similarity (bridges zero-overlap tag pairs). */
  svd: 0.23,
  /** Z-scored 22-D DSP cosine similarity (splits albums by actual sound & energy). */
  dsp: 0.30,
  /** Release year / era proximity. */
  era: 0.05
} as const

/** Relative weight of sub-word tokens ("sub:metal") vs exact tags ("alternative metal"). */
export const SUBWORD_WEIGHT = 0.32

/** Latent Tag-SVD settings (deterministic randomized SVD on sparse TF-IDF). */
export const SVD_DIM = 40
export const SVD_OVERSAMPLE = 10
export const SVD_POWER_ITERS = 2

/** Session profile blending: seed vs. recently played non-skipped tracks. */
export const SEED_WEIGHT = 0.55
export const RECENT_WEIGHT = 0.45
export const RECENT_DECAY = [0.5, 0.3, 0.2] as const

/** Release year decay width in years: exp(-(Δyear / ERA_SIGMA)^2). */
export const ERA_SIGMA_YEARS = 15

/** Hard duration bounds (seconds), bypassed if the seed itself is outside them. */
export const MIN_DURATION_SECS = 60
export const MAX_DURATION_SECS = 20 * 60
/** Tracks shorter than this (if seed is normal length) take a skit/interlude penalty. */
export const SKIT_DURATION_SECS = 75

/** Subtracted score penalties. */
export const PENALTIES = {
  /** Same artist as either of the last 2 tracks. */
  artistLast2: 0.25,
  /** Same album as any of the last 8 tracks. */
  albumLast8: 0.30,
  /** More than 2 tracks by the same artist in the last 10. */
  artistFreqLast10: 0.20,
  /** Similar to any of the last 10 skipped tracks (cosine > SKIP_SIM_THRESHOLD). */
  skipRepulsion: 0.25,
  /** Short track (< 75 s) when seed is full-length. */
  skit: 0.18
} as const

export const SKIP_AVOID_LIMIT = 10
export const SKIP_SIM_THRESHOLD = 0.85

/** Genre strictness thresholds (no hardcoded families — uses pure TF-IDF + SVD tag sim). */
export const STRICT_TAG_SIM_MIN = 0.16
export const LOOSE_TAG_WEIGHT_SCALE = 0.5

/** Softmax sampling from top K candidates. */
export const TOP_K = 24
export const TEMP_BASE = 0.04
export const TEMP_VARIETY_SCALE = 0.16

/** Fraction of library that must be analysed before entering 'full' (tags + DSP) mode. */
export const MIN_ANALYSED_FRAC = 0.20

/** Catalogue rebuild threshold when incremental analysis updates arrive. */
export const CATALOGUE_REBUILD_FRAC = 0.05

/** Change-genre: minimum tracks carrying a tag to be eligible as a jump target. */
export const MIN_GENRE_CHANGE_TRACKS = 15
export const GENRE_CHANGE_TOP_K = 8

/** Random seed rules. */
export const RANDOM_MIN_DURATION_SECS = 90
export const RANDOM_NO_REPEAT_HOURS = 24
export const RANDOM_ANALYSED_BOOST = 3.0
export const RANDOM_PLAY_EXPONENT = 0.3
