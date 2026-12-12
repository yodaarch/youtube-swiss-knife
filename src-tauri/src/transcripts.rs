//! Local transcript index & full-text search ("find the exact moment").
//! 100% local: subtitles are fetched once with yt-dlp, stored on disk, and searched in-memory.
//! Never calls any AI provider, so it costs 0 API tokens.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptSegment {
    pub start: f64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptDoc {
    pub video_id: String,
    pub title: String,
    pub channel: String,
    pub url: String,
    #[serde(default)]
    pub duration: Option<u64>,
    #[serde(default)]
    pub thumbnail_url: Option<String>,
    #[serde(default)]
    pub lang: String,
    pub indexed_at: String,
    pub segments: Vec<TranscriptSegment>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptIndexEntry {
    pub video_id: String,
    pub title: String,
    pub channel: String,
    pub url: String,
    pub duration: Option<u64>,
    pub thumbnail_url: Option<String>,
    pub lang: String,
    pub indexed_at: String,
    pub segment_count: usize,
    pub word_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptHit {
    pub start: f64,
    pub snippet: String,
    pub exact: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptVideoResult {
    pub video_id: String,
    pub title: String,
    pub channel: String,
    pub url: String,
    pub duration: Option<u64>,
    pub thumbnail_url: Option<String>,
    pub lang: String,
    pub total_hits: usize,
    pub score: f64,
    pub hits: Vec<TranscriptHit>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptSearchResponse {
    pub query: String,
    pub results: Vec<TranscriptVideoResult>,
    pub total_hits: usize,
    pub searched_videos: usize,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptIndexReport {
    pub indexed: usize,
    pub skipped: usize,
    pub failed: usize,
    pub cancelled: bool,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptIndexProgress {
    pub done: usize,
    pub total: usize,
    pub indexed: usize,
    pub failed: usize,
    pub current_title: String,
}

/// In-memory searchable form of a transcript (normalized text + segment offsets).
pub struct IndexedDoc {
    pub doc: TranscriptDoc,
    norm: String,
    seg_offsets: Vec<usize>,
    norm_title: String,
}

pub type TranscriptIndex = Arc<tokio::sync::RwLock<HashMap<String, Arc<IndexedDoc>>>>;

const MAX_HITS_PER_VIDEO: usize = 40;
const MAX_RESULT_VIDEOS: usize = 200;
const PROXIMITY_WINDOW: usize = 160;

fn fold_char(c: char) -> char {
    match c {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
        'ç' => 'c',
        'è' | 'é' | 'ê' | 'ë' => 'e',
        'ì' | 'í' | 'î' | 'ï' => 'i',
        'ñ' => 'n',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
        'ù' | 'ú' | 'û' | 'ü' => 'u',
        'ý' | 'ÿ' => 'y',
        'أ' | 'إ' | 'آ' => 'ا',
        'ى' => 'ي',
        'ة' => 'ه',
        _ => c,
    }
}

fn is_skippable_mark(c: char) -> bool {
    let cp = c as u32;
    (0x0300..=0x036F).contains(&cp) // Latin combining diacritics
        || (0x064B..=0x065F).contains(&cp) // Arabic harakat
        || cp == 0x0670
        || cp == 0x0640 // Arabic tatweel
}

/// Appends a normalized (lowercase, accent-folded, punctuation→single space) version of `text`.
fn push_normalized(out: &mut String, text: &str) {
    for ch in text.chars() {
        for lc in ch.to_lowercase() {
            if is_skippable_mark(lc) {
                continue;
            }
            let f = fold_char(lc);
            if f.is_alphanumeric() {
                out.push(f);
            } else if !out.ends_with(' ') && !out.is_empty() {
                out.push(' ');
            }
        }
    }
}

pub fn normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    push_normalized(&mut out, text);
    out.trim().to_string()
}

impl IndexedDoc {
    pub fn new(doc: TranscriptDoc) -> Self {
        let mut norm = String::new();
        let mut seg_offsets = Vec::with_capacity(doc.segments.len());
        for seg in &doc.segments {
            if !norm.is_empty() && !norm.ends_with(' ') {
                norm.push(' ');
            }
            seg_offsets.push(norm.len());
            push_normalized(&mut norm, &seg.text);
        }
        let norm_title = normalize(&doc.title);
        Self {
            doc,
            norm,
            seg_offsets,
            norm_title,
        }
    }

    pub fn entry(&self) -> TranscriptIndexEntry {
        TranscriptIndexEntry {
            video_id: self.doc.video_id.clone(),
            title: self.doc.title.clone(),
            channel: self.doc.channel.clone(),
            url: self.doc.url.clone(),
            duration: self.doc.duration,
            thumbnail_url: self.doc.thumbnail_url.clone(),
            lang: self.doc.lang.clone(),
            indexed_at: self.doc.indexed_at.clone(),
            segment_count: self.doc.segments.len(),
            word_count: self.norm.split_whitespace().count(),
        }
    }

    fn segment_at(&self, byte_pos: usize) -> usize {
        match self.seg_offsets.binary_search(&byte_pos) {
            Ok(i) => i,
            Err(i) => i.saturating_sub(1),
        }
    }

    fn snippet(&self, seg_idx: usize) -> String {
        let segs = &self.doc.segments;
        if segs.is_empty() {
            return String::new();
        }
        let from = seg_idx.saturating_sub(1);
        let to = (seg_idx + 1).min(segs.len() - 1);
        let joined = segs[from..=to]
            .iter()
            .map(|s| s.text.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        if joined.chars().count() > 320 {
            let cut: String = joined.chars().take(320).collect();
            format!("{cut}…")
        } else {
            joined
        }
    }
}

fn floor_boundary(s: &str, mut i: usize) -> usize {
    if i >= s.len() {
        return s.len();
    }
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn ceil_boundary(s: &str, mut i: usize) -> usize {
    if i >= s.len() {
        return s.len();
    }
    while i < s.len() && !s.is_char_boundary(i) {
        i += 1;
    }
    i
}

/// Finds occurrences of `needle` that start at a word boundary.
fn word_start_matches(hay: &str, needle: &str) -> Vec<usize> {
    if needle.is_empty() {
        return Vec::new();
    }
    let bytes = hay.as_bytes();
    hay.match_indices(needle)
        .map(|(i, _)| i)
        .filter(|&i| i == 0 || bytes[i - 1] == b' ')
        .collect()
}

fn window_contains_word(window: &str, token: &str, starts_at_word_boundary: bool) -> bool {
    (starts_at_word_boundary && window.starts_with(token))
        || window.contains(&format!(" {token}"))
}

pub fn search_docs(docs: &[Arc<IndexedDoc>], query: &str) -> (Vec<TranscriptVideoResult>, usize) {
    let phrase = normalize(query);
    if phrase.is_empty() {
        return (Vec::new(), 0);
    }
    let tokens: Vec<&str> = phrase.split(' ').filter(|t| !t.is_empty()).collect();
    let mut results = Vec::new();
    let mut total_hits = 0usize;

    for d in docs {
        // seg index -> exact?
        let mut hit_segs: Vec<(usize, bool)> = Vec::new();
        let mut seen: HashMap<usize, usize> = HashMap::new();
        let mut exact_count = 0usize;
        let mut exact_spans: Vec<(usize, usize)> = Vec::new();

        for pos in word_start_matches(&d.norm, &phrase) {
            exact_spans.push((pos, pos + phrase.len()));
            let seg = d.segment_at(pos);
            exact_count += 1;
            if let Some(&slot) = seen.get(&seg) {
                hit_segs[slot].1 = true;
            } else {
                seen.insert(seg, hit_segs.len());
                hit_segs.push((seg, true));
            }
        }

        let mut near_count = 0usize;
        if tokens.len() > 1 {
            // Rarest-first would be ideal; the first token is a good, cheap anchor.
            let anchor = tokens
                .iter()
                .max_by_key(|t| t.chars().count())
                .copied()
                .unwrap_or(tokens[0]);
            for pos in word_start_matches(&d.norm, anchor) {
                if exact_spans.iter().any(|&(s, e)| pos >= s && pos < e) {
                    continue;
                }
                let lo = floor_boundary(&d.norm, pos.saturating_sub(PROXIMITY_WINDOW));
                let hi = ceil_boundary(&d.norm, pos + anchor.len() + PROXIMITY_WINDOW);
                let window = &d.norm[lo..hi];
                let starts_at_word_boundary =
                    lo == 0 || !d.norm[..lo].chars().next_back().is_some_and(|c| c.is_alphanumeric());
                if tokens.iter().all(|t| window_contains_word(window, t, starts_at_word_boundary)) {
                    let seg = d.segment_at(pos);
                    if !seen.contains_key(&seg) {
                        seen.insert(seg, hit_segs.len());
                        hit_segs.push((seg, false));
                        near_count += 1;
                    }
                }
            }
        }

        let title_bonus = if d.norm_title.contains(&phrase) { 4.0 } else { 0.0 };
        if hit_segs.is_empty() {
            continue;
        }

        hit_segs.sort_by_key(|(s, _)| *s);
        let count = hit_segs.len();
        total_hits += count;
        let score = exact_count as f64 * 3.0 + near_count as f64 + title_bonus;

        let hits = hit_segs
            .into_iter()
            .take(MAX_HITS_PER_VIDEO)
            .map(|(seg, exact)| TranscriptHit {
                start: d.doc.segments.get(seg).map(|s| s.start).unwrap_or(0.0),
                snippet: d.snippet(seg),
                exact,
            })
            .collect();

        results.push(TranscriptVideoResult {
            video_id: d.doc.video_id.clone(),
            title: d.doc.title.clone(),
            channel: d.doc.channel.clone(),
            url: d.doc.url.clone(),
            duration: d.doc.duration,
            thumbnail_url: d.doc.thumbnail_url.clone(),
            lang: d.doc.lang.clone(),
            total_hits: count,
            score,
            hits,
        });
    }

    results.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.total_hits.cmp(&a.total_hits))
    });
    results.truncate(MAX_RESULT_VIDEOS);
    (results, total_hits)
}

pub fn transcripts_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("transcripts")
}

fn safe_file_stem(video_id: &str) -> String {
    video_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect()
}

pub fn load_all(data_dir: &Path) -> HashMap<String, Arc<IndexedDoc>> {
    let dir = transcripts_dir(data_dir);
    let mut map = HashMap::new();
    let Ok(rd) = fs::read_dir(&dir) else {
        return map;
    };
    for entry in rd.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(doc) = serde_json::from_str::<TranscriptDoc>(&raw) {
                map.insert(doc.video_id.clone(), Arc::new(IndexedDoc::new(doc)));
            }
        }
    }
    map
}

pub fn save_doc(data_dir: &Path, doc: &TranscriptDoc) -> Result<(), String> {
    let dir = transcripts_dir(data_dir);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{}.json", safe_file_stem(&doc.video_id)));
    let tmp = dir.join(format!("{}.{}.tmp", safe_file_stem(&doc.video_id), uuid::Uuid::new_v4()));
    let raw = serde_json::to_string(doc).map_err(|e| e.to_string())?;
    fs::write(&tmp, raw).map_err(|e| e.to_string())?;
    if let Err(e) = fs::rename(&tmp, &path) {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    Ok(())
}

pub fn delete_doc(data_dir: &Path, video_id: &str) {
    let path = transcripts_dir(data_dir).join(format!("{}.json", safe_file_stem(video_id)));
    let _ = fs::remove_file(path);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(id: &str, title: &str, segs: &[(f64, &str)]) -> Arc<IndexedDoc> {
        Arc::new(IndexedDoc::new(TranscriptDoc {
            video_id: id.into(),
            title: title.into(),
            channel: "Chan".into(),
            url: format!("https://www.youtube.com/watch?v={id}"),
            duration: Some(600),
            thumbnail_url: None,
            lang: "en".into(),
            indexed_at: "now".into(),
            segments: segs
                .iter()
                .map(|(s, t)| TranscriptSegment { start: *s, text: (*t).into() })
                .collect(),
        }))
    }

    #[test]
    fn test_normalize_folds_accents_and_punctuation() {
        assert_eq!(normalize("  Héllo, WORLD!! Ça va? "), "hello world ca va");
        assert_eq!(normalize("don't-stop"), "don t stop");
        assert_eq!(normalize("İstanbul"), "istanbul");
    }

    #[test]
    fn test_phrase_across_segments_and_timestamps() {
        let d = doc(
            "abc",
            "Intro to Rust",
            &[(0.0, "Welcome to the show."), (4.5, "Today we talk about memory"), (9.0, "safety in Rust and more.")],
        );
        let (res, total) = search_docs(&[d.clone()], "memory safety");
        assert_eq!(total, 1);
        assert_eq!(res.len(), 1);
        assert!(res[0].hits[0].exact);
        assert!((res[0].hits[0].start - 4.5).abs() < 1e-9);
        assert!(res[0].hits[0].snippet.contains("memory"));

        // Proximity match (words not adjacent)
        let (res2, _) = search_docs(&[d.clone()], "welcome talk");
        assert_eq!(res2.len(), 1);
        assert!(!res2[0].hits[0].exact);

        // Word-start boundary: "emory" should not match "memory"
        let (res3, _) = search_docs(&[d], "emory");
        assert!(res3.is_empty());
    }

    #[test]
    fn test_prefix_and_accent_insensitive() {
        let d = doc("fr1", "Cuisine", &[(12.0, "On prépare une crème brûlée")]);
        let (res, _) = search_docs(&[d.clone()], "creme brulee");
        assert_eq!(res.len(), 1);
        let (res2, _) = search_docs(&[d], "prep");
        assert_eq!(res2.len(), 1);
        assert!((res2[0].hits[0].start - 12.0).abs() < 1e-9);
    }

    #[test]
    fn test_exact_phrase_span_dedup_preserves_separate_proximity_hit() {
        let filler = "This is unrelated commentary that fills plenty of space between topics in the transcript so the proximity windows do not overlap at all across sections.";
        let d = doc(
            "mix1",
            "Systems Programming",
            &[
                (0.0, "Welcome to the show."),
                (5.0, "Today we talk about memory"),
                (10.0, "safety in Rust and more."),
                (20.0, filler),
                (45.0, "Later we discuss how manual memory allocation affects safety in practice."),
            ],
        );
        let (res, total) = search_docs(&[d], "memory safety");
        assert_eq!(total, 2);
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].hits.len(), 2);
        assert!(res[0].hits[0].exact);
        assert!((res[0].hits[0].start - 5.0).abs() < 1e-9);
        assert!(!res[0].hits[1].exact);
        assert!((res[0].hits[1].start - 45.0).abs() < 1e-9);
    }

    #[test]
    fn test_proximity_lo_boundary_does_not_match_word_suffix() {
        // Construct text so `pos - PROXIMITY_WINDOW` lands directly on "memory" inside "supermemory".
        // "xx super" = 8 bytes; "memory " = 7 bytes; "a"*152 + " " = 153 bytes -> "safety" at 168.
        // pos("safety") = 168 -> lo = 8 -> window starts with "memory ..." inside "supermemory".
        let pad = "a".repeat(152);
        let text = format!("xx supermemory {pad} safety");
        let d = doc("edge1", "Boundary Test", &[(1.0, &text)]);
        let (res, total) = search_docs(&[d], "memory safety");
        assert_eq!(total, 0);
        assert!(res.is_empty());

        // When "memory" is a real word starting at lo (after a space), it MUST still match.
        // "xx super " = 9 bytes; "memory " = 7 bytes; "a"*152 + " " = 153 bytes -> "safety" at 169, lo = 9.
        let text_valid = format!("xx super memory {pad} safety");
        let d_valid = doc("edge2", "Boundary Valid", &[(2.0, &text_valid)]);
        let (res_valid, total_valid) = search_docs(&[d_valid], "memory safety");
        assert_eq!(total_valid, 1);
        assert_eq!(res_valid.len(), 1);
        assert!(!res_valid[0].hits[0].exact);
    }
}
