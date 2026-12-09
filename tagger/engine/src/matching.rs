use napi_derive::napi;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::OnceLock;
use unicode_normalization::UnicodeNormalization;

fn track_prefix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^\s*(?:(?P<disc>\d{1,2})[-.](?P<track>\d{1,3})|(?P<track2>\d{1,3}))\s*(?:[-._)\]]\s*|\s+)(?P<rest>.+?)\s*$").unwrap()
    })
}

fn noise_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\s*[\(\[](?:feat\.?|ft\.?|featuring |with |remaster(?:ed)?|\d{4}\s*remaster(?:ed)?|explicit|clean|bonus track|radio edit|deluxe(?: edition)?|album version|single version|anniversary[^\)\]]*)[^\)\]]*[\)\]]").unwrap()
    })
}

fn unbracketed_noise_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:\s+(?:feat\.?|ft\.?|featuring)\s+.+$|\s+-\s+(?:\d{4}\s+)?(?:remaster(?:ed)?(?:\s+\d{4})?|radio edit|bonus track|deluxe(?: edition)?|single version|explicit|clean).*$)").unwrap()
    })
}

fn release_tags_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\s*[\(\[](?:flac|mp3|aac|opus|ogg|wav|alac|320\s*kbps|v0|web|cd|vinyl|deluxe|remastered|\d+[-\s]?bit)[^\)\]]*[\)\]]").unwrap()
    })
}

fn remaster_hint_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:remaster(?:ed)?|anniversary|reissue|expanded|super\s*deluxe|deluxe\s*edition|\b\d{2}th\b)").unwrap()
    })
}

fn disc_folder_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^(?:cd|disc|disk)\s*(\d{1,2})$").unwrap())
}

fn year_bracket_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[\(\[]((?:19|20)\d{2})[\)\]]").unwrap())
}

fn year_prefix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?P<year>(?:19|20)\d{2})\s*[-–—]\s*(?P<rest>.+)$").unwrap())
}

fn artist_year_album_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?P<artist>.+?)\s*[-–—]\s*(?P<year>(?:19|20)\d{2})\s*[-–—]\s*(?P<album>.+)$").unwrap())
}

fn non_word_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[^\p{L}\p{N}]+").unwrap())
}

fn generic_name_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?:track|audio|song|untitled|disc \d+ track)\s*\d*$").unwrap())
}

const GENERIC_PARENTS: &[&str] = &[
    "", "music", "downloads", "desktop", "albums", "flac", "mp3", "audio", "songs", "library",
    "users", "documents", "my music", "itunes", "media",
];

const MIXED_NAMES: &[&str] = &[
    "downloads", "desktop", "music", "songs", "favorites", "favourites", "playlist", "playlists",
    "random", "misc", "unsorted", "mix", "mp3", "flac", "new folder", "singles", "club",
];

pub fn is_mixed_folder_name(name: &str) -> bool {
    MIXED_NAMES.contains(&name.trim().to_lowercase().as_str())
}

pub fn has_remaster_hint(text: &str) -> bool {
    remaster_hint_re().is_match(text)
}

pub fn fold_diacritics(s: &str) -> String {
    let nfkc: String = s.nfkc().collect();
    let stripped: String = nfkc
        .nfd()
        .filter(|&c| !((c as u32) >= 0x0300 && (c as u32) <= 0x036F))
        .collect();
    stripped.nfc().collect()
}

pub fn norm(s: &str) -> String {
    if s.trim().is_empty() {
        return String::new();
    }
    let lowered = fold_diacritics(s).to_lowercase();
    let c1 = noise_re().replace_all(&lowered, "");
    let c2 = unbracketed_noise_re().replace_all(&c1, "");
    non_word_re().replace_all(&c2, " ").trim().to_string()
}

pub fn is_generic(name: &str) -> bool {
    let n = norm(name);
    n.is_empty() || n.chars().all(|c| c.is_ascii_digit()) || generic_name_re().is_match(&n)
}

/// Ratcliff-Obershelp / difflib-like similarity plus token containment boost.
fn lcs_ratio(a: &str, b: &str) -> f64 {
    let ca: Vec<char> = a.chars().collect();
    let cb: Vec<char> = b.chars().collect();
    let total = ca.len() + cb.len();
    if total == 0 {
        return 0.0;
    }
    // Dynamic programming LCS length (strings here are short titles/artist names)
    let m = cb.len();
    let mut prev = vec![0usize; m + 1];
    let mut curr = vec![0usize; m + 1];
    for &ch_a in &ca {
        for (j, &ch_b) in cb.iter().enumerate() {
            curr[j + 1] = if ch_a == ch_b {
                prev[j] + 1
            } else {
                prev[j + 1].max(curr[j])
            };
        }
        std::mem::swap(&mut prev, &mut curr);
        curr.fill(0);
    }
    (2.0 * prev[m] as f64) / (total as f64)
}

pub fn sim(a: &str, b: &str) -> f64 {
    let na = norm(a);
    let nb = norm(b);
    if na.is_empty() || nb.is_empty() {
        return 0.0;
    }
    if na == nb {
        return 1.0;
    }
    let mut ratio = lcs_ratio(&na, &nb);
    let ta: HashSet<&str> = na.split_whitespace().collect();
    let tb: HashSet<&str> = nb.split_whitespace().collect();
    let min_toks = ta.len().min(tb.len());
    if min_toks > 0 && na.len().min(nb.len()) >= 4 {
        let overlap = ta.intersection(&tb).count();
        if (overlap as f64) / (min_toks as f64) >= 0.85 {
            ratio = ratio.max(0.86);
        }
    }
    ratio
}

pub fn duration_score(a: f64, b: f64) -> Option<f64> {
    if a <= 0.0 || b <= 0.0 {
        return None;
    }
    let d = (a - b).abs();
    Some(if d <= 3.0 {
        1.0
    } else if d <= 8.0 {
        0.85
    } else if d <= 15.0 {
        0.5
    } else if d <= 30.0 {
        0.2
    } else {
        0.0
    })
}

pub fn score_song(
    title: &str,
    artist: &str,
    dur: f64,
    c_title: &str,
    c_artist: &str,
    c_dur: f64,
    allow_swap: bool,
) -> f64 {
    let eval = |t: &str, a: &str| -> f64 {
        let ts = sim(t, c_title);
        if ts < 0.62 {
            return 0.0;
        }
        let eff_a = if !a.trim().is_empty() {
            let na = norm(a);
            let nct = norm(c_title);
            let a_in_title = !na.is_empty() && (nct.contains(&na) || sim(a, c_title) >= 0.7);
            let asim = sim(a, c_artist);
            if asim < 0.55 && !a_in_title {
                return 0.0;
            }
            asim.max(if a_in_title { 0.72 } else { 0.0 })
        } else {
            if ts < 0.80 {
                return 0.0;
            }
            0.60
        };
        let ds = duration_score(dur, c_dur);
        if let Some(d) = ds {
            if d == 0.0 && (ts < 0.92 || eff_a < 0.85) {
                return 0.0;
            }
        }
        ts * 0.52 + eff_a * 0.33 + ds.unwrap_or(0.6) * 0.15
    };
    let mut best = eval(title, artist);
    if allow_swap && !title.trim().is_empty() && !artist.trim().is_empty() {
        best = best.max(eval(artist, title));
    }
    best
}

pub fn score_album_track(
    title: &str,
    artist: &str,
    number: Option<u32>,
    dur: f64,
    generic: bool,
    r_title: &str,
    r_artist: &str,
    r_number: u32,
    r_dur: f64,
    disc: Option<u32>,
    r_disc: u32,
) -> f64 {
    let ts = sim(title, r_title);
    if !generic && ts < 0.55 {
        return 0.0;
    }
    if !artist.trim().is_empty() && !r_artist.trim().is_empty() {
        let na = norm(artist);
        let nra = norm(r_artist);
        let nrt = norm(r_title);
        if sim(artist, r_artist) < 0.45 && !nrt.contains(&na) && !na.contains(&nra) {
            return 0.0;
        }
    }
    let ds = duration_score(dur, r_dur).unwrap_or(0.5);
    let mut ns = match number {
        None => 0.5,
        Some(n) if n == r_number => {
            if disc.is_none() || disc == Some(r_disc) {
                1.0
            } else {
                0.2
            }
        }
        Some(_) => 0.1,
    };
    if let Some(d) = disc {
        if d != r_disc {
            ns *= 0.25;
        }
    }
    if generic {
        if ds < 0.5 {
            return 0.0;
        }
        return ds * 0.55 + ns * 0.45;
    }
    ts * 0.65 + ds * 0.20 + ns * 0.15
}

/// Kuhn-Munkres / Hungarian O(K^3) optimal one-to-one maximum-weight assignment over edges >= floor.
pub fn hungarian_assign(scores: &[Vec<f64>], floor: f64) -> HashMap<usize, (usize, f64)> {
    let rows = scores.len();
    let cols = scores.iter().map(|r| r.len()).max().unwrap_or(0);
    if rows == 0 || cols == 0 {
        return HashMap::new();
    }
    let k = rows.max(cols);
    let max_w = 1.01_f64;
    let mut cost = vec![vec![max_w; k + 1]; k + 1];
    for (i, row) in scores.iter().enumerate() {
        for (j, &s) in row.iter().enumerate() {
            if s >= floor {
                cost[i + 1][j + 1] = max_w - (s + 1e-4);
            }
        }
    }

    let mut u = vec![0.0_f64; k + 1];
    let mut v = vec![0.0_f64; k + 1];
    let mut p = vec![0usize; k + 1];
    let mut way = vec![0usize; k + 1];

    for i in 1..=k {
        p[0] = i;
        let mut j0 = 0usize;
        let mut minv = vec![f64::INFINITY; k + 1];
        let mut used = vec![false; k + 1];
        loop {
            used[j0] = true;
            let i0 = p[j0];
            let mut delta = f64::INFINITY;
            let mut j1 = 0usize;
            for j in 1..=k {
                if !used[j] {
                    let cur = cost[i0][j] - u[i0] - v[j];
                    if cur < minv[j] {
                        minv[j] = cur;
                        way[j] = j0;
                    }
                    if minv[j] < delta {
                        delta = minv[j];
                        j1 = j;
                    }
                }
            }
            for j in 0..=k {
                if used[j] {
                    u[p[j]] += delta;
                    v[j] -= delta;
                } else {
                    minv[j] -= delta;
                }
            }
            j0 = j1;
            if p[j0] == 0 {
                break;
            }
        }
        loop {
            let j1 = way[j0];
            p[j0] = p[j1];
            j0 = j1;
            if j0 == 0 {
                break;
            }
        }
    }

    let mut out = HashMap::new();
    for j in 1..=k {
        let i = p[j];
        if i >= 1 && i <= rows && j >= 1 && j <= cols {
            let s = scores[i - 1][j - 1];
            if s >= floor {
                out.insert(i - 1, (j - 1, s));
            }
        }
    }
    out
}

#[napi(object)]
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FileHints {
    pub disc: Option<u32>,
    pub track: Option<u32>,
    pub artist: String,
    pub title: String,
}

#[napi(object)]
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FolderHints {
    pub artist: String,
    pub album: String,
    pub year: String,
    pub looks_remaster: bool,
}

pub fn extract_file_hints(path: &Path) -> FileHints {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim();
    let mut disc: Option<u32> = None;
    let mut track: Option<u32> = None;
    let mut rest = stem.to_string();

    if let Some(caps) = track_prefix_re().captures(stem) {
        if let (Some(d), Some(t)) = (caps.name("disc"), caps.name("track")) {
            disc = d.as_str().parse().ok();
            track = t.as_str().parse().ok();
        } else if let Some(t2) = caps.name("track2") {
            track = t2.as_str().parse().ok();
        }
        if let Some(r) = caps.name("rest") {
            rest = r.as_str().trim().to_string();
        }
    }
    if disc.is_none() {
        if let Some(parent_name) = path.parent().and_then(|p| p.file_name()).and_then(|s| s.to_str()) {
            if let Some(caps) = disc_folder_re().captures(parent_name.trim()) {
                disc = caps.get(1).and_then(|m| m.as_str().parse().ok());
            }
        }
    }
    if let Some((left, right)) = rest.split_once(" - ") {
        let l = left.trim();
        let r = right.trim();
        if !l.is_empty() && !r.is_empty() {
            return FileHints {
                disc,
                track,
                artist: l.to_string(),
                title: r.to_string(),
            };
        }
    }
    FileHints {
        disc,
        track,
        artist: String::new(),
        title: if rest.is_empty() { stem.to_string() } else { rest },
    }
}

pub fn extract_folder_hints(folder: &Path) -> FolderHints {
    let mut cur = folder;
    if let Some(name) = cur.file_name().and_then(|s| s.to_str()) {
        if disc_folder_re().is_match(name.trim()) {
            if let Some(parent) = cur.parent() {
                cur = parent;
            }
        }
    }
    let raw_name = cur
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim();
    let looks_remaster = has_remaster_hint(raw_name);

    let mut year = String::new();
    let mut name = raw_name.to_string();
    if let Some(caps) = year_bracket_re().captures(&name) {
        year = caps.get(1).map(|m| m.as_str()).unwrap_or("").to_string();
        name = year_bracket_re().replace_all(&name, " ").trim().to_string();
    }
    name = release_tags_re()
        .replace_all(&name, "")
        .trim_matches(|c: char| c.is_whitespace() || c == '-' || c == '_')
        .to_string();

    if let Some(caps) = artist_year_album_re().captures(&name) {
        let a = caps.name("artist").map(|m| m.as_str().trim()).unwrap_or("");
        let y = caps.name("year").map(|m| m.as_str()).unwrap_or("");
        let alb = caps.name("album").map(|m| m.as_str().trim()).unwrap_or("");
        return FolderHints {
            artist: a.to_string(),
            album: alb.to_string(),
            year: if year.is_empty() { y.to_string() } else { year },
            looks_remaster,
        };
    }

    if let Some(caps) = year_prefix_re().captures(&name) {
        let y = caps.name("year").map(|m| m.as_str()).unwrap_or("");
        let rest = caps.name("rest").map(|m| m.as_str().trim()).unwrap_or("");
        let final_year = if year.is_empty() { y.to_string() } else { year };
        if let Some((a, alb)) = rest.split_once(" - ") {
            return FolderHints {
                artist: a.trim().to_string(),
                album: alb.trim().to_string(),
                year: final_year,
                looks_remaster,
            };
        }
        let parent = cur
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .trim();
        let p_artist = if GENERIC_PARENTS.contains(&parent.to_lowercase().as_str()) {
            String::new()
        } else {
            parent.to_string()
        };
        return FolderHints {
            artist: p_artist,
            album: rest.to_string(),
            year: final_year,
            looks_remaster,
        };
    }

    if let Some((a, alb)) = name.split_once(" - ") {
        return FolderHints {
            artist: a.trim().to_string(),
            album: alb.trim().to_string(),
            year,
            looks_remaster,
        };
    }

    let parent = cur
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim();
    let p_artist = if GENERIC_PARENTS.contains(&parent.to_lowercase().as_str()) {
        String::new()
    } else {
        parent.to_string()
    };
    FolderHints {
        artist: p_artist,
        album: name,
        year,
        looks_remaster,
    }
}

pub fn sanitize_path_component(raw: &str) -> String {
    let mut s = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => s.push('_'),
            c if (c as u32) < 0x20 => {}
            c => s.push(c),
        }
    }
    let cleaned = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == ' ');
    let upper = trimmed.to_uppercase();
    let reserved = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if reserved.contains(&upper.as_str()) {
        format!("{trimmed}_")
    } else {
        trimmed.to_string()
    }
}

pub fn cap_name(parent: &Path, name: &str, is_dir: bool) -> String {
    let parent_len = parent.to_string_lossy().chars().count() + 1;
    let budget = 240usize.saturating_sub(parent_len).clamp(24, 160);
    if name.chars().count() <= budget {
        return name.to_string();
    }
    if is_dir {
        name.chars().take(budget).collect::<String>().trim_end_matches(|c| c == '.' || c == ' ').to_string()
    } else {
        let p = Path::new(name);
        let ext = p.extension().and_then(|e| e.to_str()).map(|e| format!(".{e}")).unwrap_or_default();
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
        let max_stem = budget.saturating_sub(ext.chars().count()).max(8);
        let cut: String = stem.chars().take(max_stem).collect();
        format!("{}{}", cut.trim_end_matches(|c| c == '.' || c == ' '), ext)
    }
}

pub fn render_file_template(
    template: &str,
    title: &str,
    artist: &str,
    album: &str,
    album_artist: &str,
    track: &str,
    disc: &str,
    disc_total: &str,
    year: &str,
    genre: &str,
) -> String {
    let track_num: Option<u32> = track.split('/').next().and_then(|s| s.trim().parse().ok());
    let disc_num: Option<u32> = disc.split('/').next().and_then(|s| s.trim().parse().ok());
    let disc_tot: u32 = disc_total.split('/').next().and_then(|s| s.trim().parse().ok()).unwrap_or(1);
    let pad2 = match track_num {
        Some(n) if disc_tot > 1 && disc_num.is_some() => format!("{}-{:02}", disc_num.unwrap(), n),
        Some(n) => format!("{n:02}"),
        None => String::new(),
    };
    let track_plain = track_num.map(|n| n.to_string()).unwrap_or_default();
    let disc_plain = disc_num.map(|n| n.to_string()).unwrap_or_default();
    let eff_artist = if artist.trim().is_empty() { album_artist } else { artist };
    let y4: String = year.chars().take(4).collect();
    let primary_genre = genre.split(';').next().unwrap_or("").trim();

    let mut out = template.to_string();
    // Support both modern {tokens} and legacy "## - Song" style tokens
    let replacements = [
        ("{track:02}", pad2.as_str()),
        ("{track}", track_plain.as_str()),
        ("{disc}", disc_plain.as_str()),
        ("{title}", title.trim()),
        ("{artist}", eff_artist.trim()),
        ("{album}", album.trim()),
        ("{albumartist}", album_artist.trim()),
        ("{year}", y4.as_str()),
        ("{genre}", primary_genre),
        ("##", pad2.as_str()),
        ("Song", title.trim()),
        ("Artist", eff_artist.trim()),
        ("Album", album.trim()),
        ("Year", y4.as_str()),
    ];
    for (k, v) in replacements {
        out = out.replace(k, v);
    }
    // Clean dangling separators when a token was empty (e.g. " - Song" when track missing)
    let cleaned = out
        .trim()
        .trim_start_matches(|c: char| c == '-' || c == '–' || c == '.' || c.is_whitespace())
        .replace("()", "")
        .replace("[]", "")
        .replace(" -  - ", " - ");
    sanitize_path_component(&cleaned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_norm_and_sim() {
        assert_eq!(norm("Outshined (Remastered 2016)"), "outshined");
        assert_eq!(norm("Björk - Army of Me (feat. Someone)"), "bjork army of me");
        assert!(sim("Smells Like Teen Spirit", "Smells Like Teen Spirit (2021 Remaster)") > 0.99);
        assert!(has_remaster_hint("Badmotorfinger (25th Anniversary Remaster)"));
    }

    #[test]
    fn test_hungarian_assign() {
        let scores = vec![
            vec![0.95, 0.20, 0.10],
            vec![0.10, 0.92, 0.88],
            vec![0.10, 0.89, 0.94],
        ];
        let pairs = hungarian_assign(&scores, 0.65);
        assert_eq!(pairs.len(), 3);
        assert_eq!(pairs[&0].0, 0);
        assert_eq!(pairs[&1].0, 1);
        assert_eq!(pairs[&2].0, 2);
    }

    #[test]
    fn test_template_render() {
        let name = render_file_template(
            "{track:02} - {title}",
            "Outshined",
            "Soundgarden",
            "Badmotorfinger",
            "Soundgarden",
            "2",
            "1",
            "1",
            "1991",
            "Grunge; Alternative Rock",
        );
        assert_eq!(name, "02 - Outshined");
    }
}
