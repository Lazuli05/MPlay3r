# MPlay3r DJ module: spec

The DJ keeps the music going with songs from the user's own library that sound like what just played. It judges "sounds like" from two things: the tags already in the files (genre, artist, year), and DSP features measured from the audio itself (tempo, key, loudness, timbre). The analysis results are stored in `music.db`.

This document says what to build, where it goes, and how it plugs into the existing app. Where something is marked **must**, the rest of the app depends on it. Tuning numbers (weights, thresholds) are starting points: keep them in one constants file so they can be adjusted.

---

## 1. What the user gets

### 1.1 Ways to start the DJ

| How | What happens |
|---|---|
| **DJ toggle on**, then play an album or playlist (or any queue) | The queue plays as normal. When its last track starts, the DJ adds songs similar to *that queue as a whole* (for an album: the album's sound and genre) and keeps going. |
| **Hover the DJ button → shuffle icon** | Picks a random song from the library, plays it now, and builds the DJ queue off it. Turns the toggle on. |
| **Hover the DJ button → play icon** | Keeps the current song playing and replaces everything after it with DJ picks seeded from that song. Turns the toggle on. Disabled when nothing is loaded. |
| **Right-click a song → "Start DJ here"** | Plays that song now and builds the DJ queue off it. Turns the toggle on. |
| **Hover the DJ button → change genre icon** (only shown while the DJ is picking) | Throws away the upcoming DJ picks, jumps to a different genre, and carries on from there. See §5.6. |

Turning the toggle **off** removes the not-yet-played DJ picks from the queue. The current song keeps playing, and anything the user queued themselves stays.

### 1.2 Two states

- **Armed**: the toggle is on, but the DJ hasn't added anything yet (an album is still playing). The button is lit.
- **Picking**: there are DJ picks in the queue. The button is lit and glowing, the change genre icon appears, and the queue shows the picks marked as DJ picks (§7.3).

If the user replaces the queue themselves (plays an album, plays a song from a list), the DJ session ends and the DJ goes back to armed when the toggle is on. It continues from the *new* queue when that one ends.

---

## 2. Where the code goes

```
MPlay3r/
  dj/                          NEW  Rust napi-rs crate "mplay3r-dj": DSP analysis + music.db
    Cargo.toml
    package.json               same shape as engine/package.json (napi build scripts)
    src/lib.rs                 napi exports (§4)
    src/db.rs                  schema, migrations, reads/writes (§3)
    src/decode.rs              symphonia decode → mono f32 at 22050 Hz
    src/features/*.rs          tempo, key, loudness, spectral, mfcc, chroma
  app/src/shared/dj.ts         NEW  types shared by main, preload and UI (§6.1)
  app/src/main/dj/             NEW  main-process side
    native.ts                  loads the .node like main/engine.ts does, with a stand-in when it isn't built
    analysis.ts                keeps music.db in step with the library, runs and prioritises analysis
    recommend.ts               PURE scoring and picking (no Electron, no IO), unit-testable (§5)
    genres.ts                  genre normalising, families, relations (§5.3)
    constants.ts               every weight and threshold
    index.ts                   DjService: wires the above to IPC
  app/src/renderer/src/lib/state/dj.svelte.ts      NEW  the DJ session in the UI (§6.3)
  app/src/renderer/src/lib/modules/console/DjButton.svelte   NEW (§7.1)
```

**Why a separate crate, not inside `engine/`:** the audio engine must stay small and real-time safe. Analysis is heavy batch work with a database. Keep them apart: `dj/` never touches playback, and `engine/` never touches the database.

**Must:** the app still starts and plays when `dj/` hasn't been built. `native.ts` returns a stand-in that reports `available: false`, and the DJ falls back to tags-only picks (§5.5). Copy the pattern in `app/src/main/engine.ts`.

### 2.1 Build and packaging

- `dj/` builds with `npm run build` like `engine/` (napi-rs, MSVC toolchain, never GNU; see the build notes).
- Generalise `app/scripts/engine-if-changed.mjs` so it checks and rebuilds both `engine/` and `dj/` when their sources are newer than the `.node`.
- `app/package.json` → `build.extraResources`: add `{ "from": "../dj", "to": "dj", "filter": ["index.js", "*.node"] }`.
- Add a root `.gitignore` entry only if needed: `target/`, `node_modules/` and `*.node` are already ignored.
- Dependencies: `symphonia` (same features as the engine), `rustfft`, `rusqlite` with the `bundled` feature, `rayon`, `napi`/`napi-derive` 3. No Python, no ONNX, no network.

---

## 3. music.db

**Location:** `%APPDATA%\MPlay3r\music.db` (`app.getPath('userData')`). It honours `MUQ_DATA_DIR` the same way the rest of the data folder does.

**Open mode:** WAL journal, `busy_timeout` 10 s, `foreign_keys = ON`. The tagger may write to the same file while the player is open (it updates `tracks` tags and paths), so every write is a short transaction.

**Versioning:** `PRAGMA user_version`. Migrations run in `open_db` and go up one version at a time.

### 3.1 Schema v1

`libraries` and `tracks` keep the column names the tagger already reads and writes (`tagger/engine/src/db.rs`), so the tagger's "sync into music.db" works on this file unchanged.

```sql
CREATE TABLE IF NOT EXISTS libraries (
  id    INTEGER PRIMARY KEY,
  root  TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS tracks (
  id            INTEGER PRIMARY KEY,
  path          TEXT NOT NULL UNIQUE,      -- absolute path as the player's library has it
  title         TEXT,
  artist        TEXT,
  album         TEXT,
  album_artist  TEXT,
  genre         TEXT,                      -- raw tag; normalising happens in genres.ts
  year          INTEGER,
  track_no      INTEGER,
  disc_no       INTEGER,
  duration      REAL,                      -- seconds
  file_size     INTEGER,
  file_mtime    REAL                       -- seconds since epoch (the tagger writes seconds)
);

CREATE TABLE IF NOT EXISTS dj_features (
  track_id        INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
  version         INTEGER NOT NULL,        -- ANALYSIS_VERSION that produced this row
  analysed_at     REAL NOT NULL,
  file_size       INTEGER NOT NULL,        -- the file as it was when analysed
  file_mtime      REAL NOT NULL,
  error           TEXT,                    -- set when decoding failed; the other columns are NULL
  bpm             REAL,
  bpm_confidence  REAL,                    -- 0..1
  key             INTEGER,                 -- pitch class 0 = C .. 11 = B
  mode            INTEGER,                 -- 1 major, 0 minor
  key_confidence  REAL,                    -- 0..1
  loudness        REAL,                    -- integrated, LUFS (EBU R128 gating)
  loudness_range  REAL,                    -- LU
  energy          REAL,                    -- 0..1
  danceability    REAL,                    -- 0..1
  vector          BLOB                     -- f32 little-endian, layout in §3.2
);

CREATE TABLE IF NOT EXISTS dj_history (
  id         INTEGER PRIMARY KEY,
  track_id   INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  played_at  REAL NOT NULL,                -- seconds since epoch
  source     TEXT NOT NULL,                -- 'dj' | 'user'
  skipped    INTEGER NOT NULL DEFAULT 0,   -- 1 if skipped before 30 s or 40 %
  seed       TEXT                          -- seed label, for debugging
);
CREATE INDEX IF NOT EXISTS dj_history_played ON dj_history(played_at);
```

A track **needs analysis** when it has no `dj_features` row, or `version < ANALYSIS_VERSION`, or the row's `file_size`/`file_mtime` differ from `tracks`.

Path comparison: on Windows, compare paths case-insensitively with `\` separators, as the tagger's `norm_path` does. Store paths exactly as the library gives them.

### 3.2 Feature vector, ANALYSIS_VERSION 1

The vector has a fixed layout. Its length and order are a constant in Rust and mirrored in `app/src/shared/dj.ts` as `DJ_VECTOR_LAYOUT`. Changing either means bumping `ANALYSIS_VERSION`, which re-analyses everything.

| Slice | Count | What |
|---|---|---|
| 0–12 | 13 | MFCC means (40 mel bands, 2048 FFT, 512 hop) |
| 13–25 | 13 | MFCC standard deviations |
| 26–37 | 12 | Chroma means, rotated so index 0 is the detected key (key-invariant) |
| 38–44 | 7 | Spectral contrast means (6 octave bands + valley) |
| 45 | 1 | Spectral centroid mean (Hz / 11025) |
| 46 | 1 | Spectral centroid std (same scale) |
| 47 | 1 | Spectral rolloff 85 % mean (same scale) |
| 48 | 1 | Spectral flatness mean |
| 49 | 1 | Zero-crossing rate mean |
| 50 | 1 | Onset rate (onsets per second) |
| 51 | 1 | RMS mean (linear) |
| 52 | 1 | RMS std |
| 53 | 1 | Low-band energy ratio (< 150 Hz / total) |

54 floats in total. The scalar columns (`bpm`, `key`, `loudness`...) are kept outside the vector because scoring treats them specially.

### 3.3 Keeping `tracks` in step

The player's library (`app/src/main/library.ts`, JSON) stays the source of truth for the UI. The DJ mirrors it:

- On `library.on('changed')`, `analysis.ts` calls `syncTracks` with every track: an upsert by path of the tag columns, size and mtime, plus deleting rows whose path is gone. It also syncs `libraries` from `library.folders`.
- This must be one transaction and fast: under 1 s for 20,000 tracks.

---

## 4. Native API (`dj/src/lib.rs`)

The Rust side owns all decoding, DSP and SQL. Everything slow is async or runs on its own threads: **nothing may block the Electron main thread for more than about 5 ms.**

```ts
// What the module exports, as seen from TypeScript (napi-rs generates index.d.ts).

export const ANALYSIS_VERSION: number
export const VECTOR_LEN: number                  // 54

export function djVersion(): string

/** Creates or migrates the database. Call once at startup. */
export function openDb(dbPath: string): void

export interface TrackRow {
  path: string; title: string; artist?: string; album?: string; albumArtist?: string
  genre?: string; year?: number; trackNo?: number; discNo?: number
  duration: number; fileSize: number; fileMtime: number   // fileMtime in SECONDS
}
/** Upserts by path, deletes missing paths, replaces libraries. Async (runs off-thread). */
export function syncTracks(dbPath: string, tracks: TrackRow[], roots: string[]): Promise<void>

/** Paths that need analysis (§3.1), in library order. */
export function pendingAnalysis(dbPath: string): Promise<string[]>

export interface FeatureRow {
  path: string
  bpm?: number; bpmConfidence?: number
  key?: number; mode?: number; keyConfidence?: number
  loudness?: number; loudnessRange?: number
  energy?: number; danceability?: number
  vector?: Float32Array                           // VECTOR_LEN long
  error?: string
}
/** Every analysed row at the current version. One call at startup and after analysis batches. */
export function loadFeatures(dbPath: string): Promise<FeatureRow[]>

/** Analyses one file without touching the db (tests and debugging). */
export function analyseFile(path: string): Promise<FeatureRow>

export interface AnalysisProgress {
  done: number; total: number; failed: number
  current?: string                                // file being analysed
  finished: boolean
}

export class Analyzer {
  /** threads: worker count; 0 = max(1, cores / 2). */
  constructor(dbPath: string, threads: number)
  /** Queues paths (deduplicated) and starts if idle. Results are written to the db as they finish. */
  add(paths: string[]): void
  /** Moves these paths to the front of the queue (the current album, a DJ seed). */
  prioritise(paths: string[]): void
  pause(): void
  resume(): void
  /** Stops after the files in progress; keeps what's done. */
  cancel(): void
  /** Called at most every 250 ms, and once with finished: true. */
  onProgress(cb: (p: AnalysisProgress) => void): void
  /** Called with paths whose rows were just written, batched (≤ 1 per second). */
  onAnalysed(cb: (paths: string[]) => void): void
}

/** Records a play in dj_history. */
export function recordPlay(dbPath: string, path: string, source: 'dj' | 'user', skipped: boolean, seed?: string): void
/** Paths played since `sinceSecs` (epoch seconds), newest first. */
export function recentPlays(dbPath: string, sinceSecs: number): Promise<string[]>
```

### 4.1 Analysis rules

- **Decode**: symphonia → downmix to mono → resample to 22,050 Hz (rubato or a simple windowed-sinc; it's analysis, not playback).
- **Excerpt, not whole file:** analyse three 30 s windows at 20 %, 50 % and 75 % of the duration. If the track is shorter than 100 s, analyse all of it. Average the per-window features, weighted by window length. Tempo and key use all windows together.
- **Speed target:** under 0.6 s per track per thread on a mid-range CPU for a 4-minute FLAC. Seek with symphonia rather than decoding from the start.
- **Threads:** a rayon pool of `threads` workers, below normal priority (on Windows, `THREAD_PRIORITY_BELOW_NORMAL`). Playback must never stutter while analysis runs; test this.
- **Writes:** batch results and commit every 25 tracks or every 2 s, whichever comes first.
- **Failures:** a file that fails to decode gets a row with `error` set and the current version, so it isn't retried every launch. It's retried when its mtime changes or the version bumps.

### 4.2 Feature algorithms

Keep each algorithm in its own file with a short comment saying what it measures.

- **Tempo (`bpm`, `bpm_confidence`)**:
  1. Spectral-flux onset envelope (log-magnitude, half-wave rectified, 512 hop).
  2. Autocorrelation over 60–200 BPM, with a log-Gaussian tempo prior centred at 120.
  3. Pick the peak; check the ½× and 2× candidates and prefer the one in 80–160 when its strength is at least 0.7× the peak.
  4. Confidence = peak height over mean autocorrelation, squashed to 0..1.
- **Key (`key`, `mode`, `key_confidence`)**:
  1. Chroma from an FFT of 4096 at 22,050 Hz. Map bins 55 Hz–5 kHz to pitch classes with a triangular weight per semitone, and log-compress.
  2. Correlate the mean chroma with the Krumhansl–Schmuckler major and minor profiles in all 12 rotations.
  3. Confidence = best minus second-best correlation, scaled to 0..1.
- **Loudness**: EBU R128 integrated loudness (K-weighting, 400 ms blocks, absolute −70 LUFS gate, relative −10 LU gate), measured on the excerpts. `loudness_range` = the 10th–95th percentile spread of short-term loudness.
- **Energy**: `clamp01((loudness + 30) / 25) * 0.5 + onset_rate_norm * 0.25 + spectral_flux_mean_norm * 0.25`. Normalise against fixed constants, not per library.
- **Danceability**: beat-strength regularity. It is the autocorrelation peak strength at the detected tempo times `bpm_confidence`, times a factor that is 1.0 in the 90–135 BPM range and falls off outside it. Clamped to 0..1.
- **Vector**: §3.2.

**Must:** the same file gives the same features on every run (deterministic; no random init).

---

## 5. Recommending (`app/src/main/dj/recommend.ts`)

Recommending runs in TypeScript in the main process: 20,000 tracks × 54 floats is a few milliseconds to score, and TypeScript is much quicker to tune. The module is **pure**: inputs in, picks out, no IO. That way it can be tested with a fake library.

### 5.1 Inputs it works from

On startup (after `loadFeatures`) and after each `onAnalysed` batch, `DjService` builds an in-memory **catalogue**:

```ts
interface CatalogueTrack {
  path: string
  albumId: string; artistKey: string        // normalise(albumArtist ?? artist)
  genres: GenreInfo                          // §5.3
  year: number | null
  duration: number
  f: FeatureRow | null                       // null = not analysed yet
  z: Float32Array | null                     // vector standardised per dimension across the library (z-scores)
}
```

Keep the per-dimension mean and std for the z-scores in the catalogue. Recompute them when more than 5 % of the library has changed since the last time.

### 5.2 The seed profile

The DJ doesn't compare candidates with one song. It compares them with a **profile**, which is a weighted blend:

| Part | Weight | Built from |
|---|---|---|
| Seed | 0.55 | The seed tracks. For an album or playlist, the mean of their `z` vectors and scalars. For a song, that song. |
| Recent | 0.45 | The last 3 played tracks in this session, weighted 0.5 / 0.3 / 0.2, newest first. |

The profile carries:
- `z` (the blended vector);
- `bpm`, `key`/`mode`, `energy`, `loudness` (blended; key from the strongest part);
- a **genre set** (union of the seed's and recent genres, each with a weight);
- `years` (weighted median year);
- `artists` (set).

This lets the DJ drift slowly with what's playing instead of staying stuck on the seed or wandering off. **Skipped** tracks are not added to Recent. Instead, a skipped track's `z` is kept in an **avoid list** for the session (last 10 skips) and costs candidates that sound like it (§5.4).

### 5.3 Genres (`genres.ts`)

- **Normalise**: lower-case, strip accents, then split on `; , / | &` and " and ". Map spelling variants to one form ("hip-hop", "hiphop" and "hip hop" → `hip hop`; "r&b" and "rnb" → `r&b`; "drum n bass" → `drum and bass`).
- **Families**: a hand-written table mapping genres to about 20 families (rock, metal, punk, pop, electronic, house, techno, drum and bass, ambient, hip hop, r&b/soul, jazz, blues, classical, folk/acoustic, country, reggae/dub, latin, world, soundtrack). Match whole words first, then substrings ("melodic death metal" → metal). Unknown genres get their own family.
- **Related families**: a small symmetric table of neighbours with a strength 0..1 (house–techno 0.7, rock–punk 0.6, r&b/soul–hip hop 0.6, ambient–electronic 0.5...).
- **Genre similarity** between a candidate and the profile's genre set:
  - 1.0 for the same genre;
  - 0.75 for the same family;
  - `0.6 × related strength` for related families;
  - 0 otherwise;
  - **0.5 (neutral)** when either side has no genre.

  Take the best match, weighted by the profile genre's weight.

### 5.4 Scoring a candidate

`score = Σ wᵢ · simᵢ − penalties`, each `simᵢ` in 0..1.

| Part | Weight | Similarity |
|---|---|---|
| Timbre | 0.34 | Cosine of `z` vectors mapped to 0..1, using MFCC, contrast and spectral slices |
| Genre | 0.22 | §5.3 |
| Tempo | 0.12 | `exp(-(d/8)²)` where `d` is the BPM difference, also trying the candidate at ½× and 2× and keeping the best. Scaled down by low `bpm_confidence` towards 0.5 |
| Energy | 0.10 | `1 − |Δenergy|`, with loudness as a tiebreak |
| Key | 0.07 | Camelot wheel: same key 1.0, adjacent number or relative major/minor 0.8, two steps 0.4, else 0.1. Scaled towards 0.5 by low `key_confidence` |
| Era | 0.08 | `exp(-(Δyears/12)²)`; 0.5 when either year is unknown |
| Artist | 0.07 | 1.0 when the artist is in the profile's artists but **not** the last played track's artist; 0.5 otherwise |

When a candidate or the profile has no features yet, drop the DSP parts and renormalise the remaining weights (§5.5).

**Hard filters** (never pick):
- already in the queue, or in the seed album or playlist;
- played in the last `djNoRepeatHours` (default 6), from `dj_history` and the library's `plays`;
- shorter than 60 s or longer than 20 min (interludes, sets), unless the seed is like that too;
- `error` rows count as "no features", not as excluded.

**Penalties** (subtracted):
- same artist as either of the last 2 tracks: 0.25;
- same album as any of the last 8 tracks: 0.3;
- more than 2 tracks by the same artist in the last 10: 0.2;
- similar to a skipped track (cosine > 0.9 to any in the avoid list): 0.2;
- **genre strictness** (setting): with `strict`, candidates with genre similarity < 0.5 are filtered out; with `loose`, the genre weight is halved.

### 5.5 Picking

1. Score every candidate that passes the filters.
2. Take the top `K = 24`.
3. Pick one by softmax over scores with temperature `T = 0.04 + 0.16 × djVariety` (variety 0..1, default 0.35). This keeps it from being the same every time without picking bad matches.
4. Add the pick to the virtual Recent, rebuild the profile, and repeat for the next pick. This way multi-pick batches flow from one song to the next instead of all clustering around the seed.

**Tags-only fallback:** when the native module is missing or less than 20 % of the library is analysed, use genre + era + artist only. Report `mode: 'tags'` so the UI can say so (§7.4).

**Every pick carries reasons**: the top 2 parts that scored highest, as short phrases, e.g. `["Same genre: shoegaze", "Similar tempo (124 BPM)"]`.

### 5.6 Change genre

`changeGenre(context)`:
1. Find the current family: the family of the profile's heaviest genre.
2. Candidate families are those with at least 15 tracks in the library, excluding the current family and the families of the last 2 genre changes.
3. Pick a family, weighted towards related families (strength + 0.2) so the jump isn't jarring. With variety above 0.7, all families are weighted equally.
4. Within that family, pick the track that best matches the current tempo and energy only (no timbre or genre), from the top 8 by softmax.
5. That track becomes the new seed (kind `genre`). Recent is cleared, and picking continues from it.

### 5.7 Random start

`randomSeed()`: a random track that:
- is longer than 90 s;
- wasn't played in the last 24 h;
- is preferably analysed (an analysed track is 3× as likely when ≥ 20 % of the library is analysed).

Weighted lightly towards less-played tracks: `1 / (1 + playCount)^0.3`.

---

## 6. Plugging into the app

### 6.1 Shared types (`app/src/shared/dj.ts`)

```ts
export type DjSeedKind = 'queue' | 'track' | 'random' | 'genre'

export interface DjSeed {
  kind: DjSeedKind
  paths: string[]             // the album or playlist tracks, or one song
  label: string               // "Blonde", "Nights", "Random: Nights", "Jazz"
}

export interface DjRequest {
  seed: DjSeed
  recent: string[]            // played in this session, newest first (not skipped ones)
  skipped: string[]           // skipped in this session, newest first
  exclude: string[]           // everything currently in the queue
  count: number               // how many picks to return (usually 3)
}

export interface DjPick {
  path: string
  score: number
  reasons: string[]
}

export interface DjResult {
  picks: DjPick[]
  mode: 'full' | 'tags'       // tags = DSP not available or < 20 % analysed
  seed: DjSeed                // echoed back; for changeGenre, the NEW seed
}

export interface DjStatus {
  available: boolean          // native module loaded
  analysed: number
  total: number
  failed: number
  running: boolean
  paused: boolean
  current: string | null
}
```

### 6.2 IPC and preload

Add a `dj` group to `app/src/preload/index.ts`, and the matching `ipcMain.handle`s in `main/dj/index.ts` with the same argument checks the other handlers use (`isString`, `isStringArray`; reject malformed input):

| Channel | Signature |
|---|---|
| `dj:recommend` | `(req: DjRequest) => Promise<DjResult>` |
| `dj:change-genre` | `(req: DjRequest) => Promise<DjResult>` |
| `dj:random-seed` | `() => Promise<string \| null>` |
| `dj:record-play` | `(path, source: 'dj' \| 'user', skipped: boolean, seed?: string) => void` |
| `dj:status` | `() => Promise<DjStatus>` |
| `dj:analyse` | `(force?: boolean) => Promise<void>` (force = clear features and re-analyse everything) |
| `dj:pause-analysis` / `dj:resume-analysis` | `() => void` |
| event `dj:status` | pushed on progress (≤ 4 per second) |

Add these to the `Bridge` interface in `lib/engine/bridge.ts`.

**Must: the demo bridge** (`lib/engine/demo.ts`, used by `npm run dev:web`) gets a fake DJ. It returns random picks from the demo library with made-up reasons, after a 150 ms delay, and a status that counts up. The UI has to be workable in the browser preview.

### 6.3 The DJ session in the UI (`lib/state/dj.svelte.ts`)

A `Dj` class next to `player`, the single owner of DJ behaviour in the renderer:

```ts
class Dj {
  status = $state<DjStatus | null>(null)
  seed = $state<DjSeed | null>(null)
  mode = $state<'full' | 'tags'>('full')
  /** Paths the DJ put in the queue that haven't played yet. */
  picks = $state<Set<string>>(new Set())
  reasons = $state<Record<string, string[]>>({})
  picking = $derived(this.picks.size > 0 || this.seed !== null)

  toggle(): void                         // settings.dj on/off; off = removeDjPicks()
  startFromCurrent(): Promise<void>      // play icon
  startRandom(): Promise<void>           // shuffle icon
  startFrom(path: string): Promise<void> // "Start DJ here"
  changeGenre(): Promise<void>
}
export const dj = new Dj()
```

Behaviour:
- **Lookahead:** while picking, keep **3** DJ picks queued after the current track. Top up when the count drops below 3. This keeps the engine's gapless preload fed and shows the user what's coming. Add picks with `player.enqueue` and replace them with `player.setUpcoming`-style calls through `player`. **Never call the bridge's queue commands directly from `dj`; go through `player`** so `player.queue`/`source` stay correct.
- **Armed → picking:** watch `player.status.index`. When toggle is on, no DJ seed is set, and the last queue track starts playing, set `seed = { kind: 'queue', paths: <the queue's source>, label: <album/playlist title or first track title> }` and top up. Request at the *start* of the last track, not its end, so the next song is gapless.
- **User takes over:** when `player.playPaths` replaces the queue with something the DJ didn't start, end the session (clear seed, picks and reasons). The toggle stays as it is. Add a small hook in `player` for this (e.g. a `queueReplaced` callback or counter); don't make `player` import `dj`.
- **Skip detection:** a DJ pick that changes away before 30 s *and* before 40 % of its length, through next/jump (not the end of the track), counts as **skipped**. Record it with `dj:record-play(path, 'dj', true)`. Tracks that finish are recorded with `skipped: false`. Record user-queued tracks too, with source `'user'`.
- **Shuffle setting:** it has no effect on DJ picks (they're already chosen in order) and the DJ ignores it.
- **Toggle off:** remove every path in `picks` from the upcoming queue, keep the rest, clear the session.
- **Restore:** save `seed`, `picks` and `reasons` alongside the player's session (`muq.session.v1`, or a `muq.dj.v1` key written at the same `pagehide`), and restore them, so a restart mid-session keeps the DJ marks and continues.
- **Errors:** if `dj:recommend` returns no picks (tiny library, everything filtered), relax the filters in this order: shorter no-repeat window, then genre strictness off, then allow seed-album tracks. If there's still nothing, stop with a quiet notice "DJ ran out of songs to pick".

### 6.4 Settings (`settings.svelte.ts`, `muq.settings.v1`)

| Key | Type | Default | Meaning |
|---|---|---|---|
| `dj` | boolean | `false` | The toggle (armed) |
| `djVariety` | number 0..1 | `0.35` | Focused ↔ adventurous (softmax temperature, change-genre spread) |
| `djNoRepeatHours` | 1 \| 6 \| 24 \| 72 | `6` | Don't repeat songs played within this time |
| `djGenre` | `'loose' \| 'normal' \| 'strict'` | `'normal'` | How hard to stick to the genre |

Wire them into the request in the main process (pass them in `DjRequest` as an `options` field), not into the Rust side.

---

## 7. UI

Follow the existing look: Svelte 5 runes, the theme CSS variables, and the `key key-toggle` classes the shuffle button uses, so both themes (Liquid Glass and Tuner) style it without extra work. Check it in **both** themes, wide and narrow (< 1000 px) control bars.

### 7.1 DJ button (`DjButton.svelte`)

- Goes in `Transport.svelte`, **left of the Previous button**. Order: `[DJ] [Prev] [Play] [Next] [Shuffle]`.
- Plain state: a round toggle button like Shuffle, with a new `dj` icon (a record / turntable glyph, in the same stroke style as the other icons in `ui/Icon.svelte`). `class:on={settings.dj}`, `aria-pressed`, title "DJ: keep playing similar songs".
- **Picking** state: the same button with a soft pulsing glow in the accent colour, about 2 s per pulse. Turn the pulse off under `prefers-reduced-motion`.
- **Hover slide-out:** hovering the button, or focusing it with the keyboard, slides out a small pill **to its left** with the extra actions, right to left from the button:
  1. **Play-from-here** (play icon in a ring): "Start DJ from this song". Disabled when nothing is loaded.
  2. **Shuffle-start** (shuffle icon): "Start DJ from a random song".
  3. **Change genre** (a "skip genre" icon, e.g. two chevrons over a tag shape): "Change genre". **Only rendered while picking.**
- **Slide-out mechanics:**
  - It is absolutely positioned and overlays whatever is to its left (song info), on the console's glass/chrome surface with its own background, so **the transport buttons never move**.
  - Open: 180 ms ease-out, width and opacity. Close: after the pointer has been away from both the button and the pill for 350 ms.
  - The pill is part of the hover area, so moving the mouse onto it keeps it open.
  - Buttons inside are 30 px (the main keys are larger), with tooltips.
  - With touch input (no hover), a long-press of 400 ms on the DJ button opens it.
- In the narrow console layout, the same thing applies. Check that the pill doesn't run off the left edge of the bar; if it would, it opens upwards instead.

### 7.2 Context menus

- In `lib/browse/trackMenu.ts`, add an item **"Start DJ here"** for single tracks. It shows wherever a single song's menu appears (album track list, playlist track list, all songs, the queue). Put it after "Play next" / "Add to queue".
- For album and playlist cards and headers (multi-track menus), add **"Start DJ from this album"** / **"…this playlist"**. These play the album and set `settings.dj = true`, so the DJ carries on when it ends. (This was not requested; drop it if unwanted.)

### 7.3 Queue

- DJ picks in the queue list get a small **"DJ"** chip in the accent colour, at the end of the row.
- A thin divider labelled **"DJ · from <seed label>"** sits above the first DJ pick.
- Hovering a DJ pick shows its reasons as the row's tooltip (`title`).
- After a change genre, the divider label updates to the new seed.

### 7.4 Notices and Settings

- When the DJ starts in `tags` mode, show a one-line notice in the console area or as a toast, for 4 s: "DJ is using tags only until the library is analysed (34 %)". Show it once per session.
- **Settings → DJ** section (in `views/Settings.svelte`, styled like the other sections):
  - Analysis status: "Analysed 3,412 of 5,020 songs", a thin progress bar, Pause/Resume, and "Re-analyse library" (with a confirm, because it takes a while).
  - Failed count, with a "Show" disclosure listing the failed files.
  - Variety slider: "Focused ↔ Adventurous".
  - "Don't repeat songs played in the last": pills 1 h / 6 h / 24 h / 3 days.
  - "Stick to the genre": pills Loose / Normal / Strict.
  - When the native module isn't available: "DJ analysis isn't installed in this build; picks use tags only".

---

## 8. When analysis runs

- **At startup:** after the library loads, `openDb` → `syncTracks` → `pendingAnalysis` → `Analyzer.add`. Begin 10 s after the window shows, so startup stays quick.
- **After a rescan:** sync, then add the new pending paths.
- **Priority:** call `prioritise` with:
  - the current queue whenever it changes;
  - any track used as a seed;
  - the seed album's tracks.

  This way the DJ has real features for what matters right now.
- **Pausing:** Settings has Pause/Resume. Also pause automatically while a rescan is running, and resume after.
- **Quit:** `cancel()` on `before-quit`. Results already written stay. The next launch picks up where it stopped.

---

## 9. Tests and done criteria

**Rust (`cargo test` in `dj/`):**
- Tempo on generated click tracks at 90, 120, 128 and 174 BPM: within ±1 BPM, no octave errors on these.
- Key on generated chord progressions (C major, A minor, F# major): correct key and mode.
- Loudness on a −23 LUFS reference sine (1 kHz) within ±0.5 LU.
- The same file analysed twice gives identical rows.
- Schema migration from an empty file, and from a file the tagger made (only `libraries` + `tracks` with its columns), keeps the existing rows.

**TypeScript (`recommend.ts`, with a fake catalogue; add a small test runner such as `vitest` as a dev dependency):**
- Never returns a track in `exclude`, the seed album, or played within the no-repeat window.
- No artist twice in a row across a 20-pick run on a mixed library.
- Same-genre, similar-tempo tracks outrank different-genre ones for a given seed.
- Tags-only mode works with zero features.
- `changeGenre` always returns a different family when one exists.
- Scoring 20,000 tracks takes under 30 ms.

**By hand in the real app (`npm run dist:fast`):**
- With the DJ toggle on, play a short album: when the last song starts, 3 DJ picks appear marked in the queue, and playback after the album is gapless.
- Hover the DJ button: the pill slides out left without moving Prev/Play/Next, and it works in both themes and the narrow bar.
- The play icon keeps the current song and replaces what's next. The shuffle icon starts a random song.
- "Start DJ here" from a track list works.
- Skipping a pick early, then letting picks play, records skips and finishes in `dj_history`.
- Turning the toggle off removes only DJ picks.
- Analysis runs while music plays with no audible glitches. Quitting mid-analysis and relaunching continues it.
- `npm run check` passes. The app starts and plays with `dj/` unbuilt (tags-only).

---

## 10. Out of scope for now

- Beat-matched crossfades or mixing (the engine is gapless only).
- Learning from history across sessions beyond the no-repeat window. `dj_history` is recorded so this can come later.
- Embeddings from ML models.
- Changing the library's JSON storage. Only the DJ uses music.db for now.
