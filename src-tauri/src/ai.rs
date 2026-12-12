use crate::models::{
    AiSearchResult, AiSummaryResult, AiThemesResult, AiTopicGroup, AiUsageStats, AiVideoMatch,
    AppSettings, GeminiKeyTestResult, VideoItem,
};
use chrono::{Local, Utc};
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::Duration;
use url::Url;

pub const DEFAULT_GEMINI_MODEL: &str = "gemini-3.5-flash-lite";
pub const MIN_TRANSCRIPT_CHARS: usize = 60;
pub const MIN_CALL_GAP_SECS: i64 = 4;
pub const DEFAULT_RATE_LIMIT_COOLDOWN_SECS: i64 = 60;
pub const MAX_CATALOG_AI_ITEMS: usize = 250;

#[derive(Debug, Clone)]
pub struct CompactedTranscript {
    pub text: String,
    pub raw_chars: usize,
    pub compacted_chars: usize,
    pub saved_percent: u8,
    pub was_truncated: bool,
    pub estimated_input_tokens: u64,
}

#[derive(Debug)]
pub struct AiCallError {
    pub message: String,
    pub rate_limit_cooldown_secs: Option<i64>,
}

impl AiCallError {
    pub fn plain(msg: impl Into<String>) -> Self {
        Self {
            message: msg.into(),
            rate_limit_cooldown_secs: None,
        }
    }
}

pub fn today_date_key() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

pub fn normalize_usage_day(stats: &mut AiUsageStats) {
    let today = today_date_key();
    if stats.today_date != today {
        stats.today_date = today;
        stats.today_requests = 0;
        stats.today_input_tokens = 0;
        stats.today_output_tokens = 0;
        stats.today_thought_tokens = 0;
        stats.today_total_tokens = 0;
        stats.today_estimated_cost_usd = 0.0;
        stats.today_cache_hits = 0;
    }
}

pub fn cooldown_remaining_secs(stats: &AiUsageStats) -> u64 {
    let now = Utc::now().timestamp();
    match stats.cooldown_until_epoch {
        Some(until) if until > now => (until - now) as u64,
        _ => 0,
    }
}

pub fn resolved_gemini_model(settings: &AppSettings) -> String {
    let m = settings.gemini_model.trim();
    if m.is_empty() {
        DEFAULT_GEMINI_MODEL.to_string()
    } else {
        m.to_string()
    }
}

pub fn resolved_thinking_level(settings: &AppSettings) -> String {
    match settings.ai_thinking_level.trim().to_lowercase().as_str() {
        "low" => "low".to_string(),
        "medium" => "medium".to_string(),
        "high" => "high".to_string(),
        "default" => "default".to_string(),
        _ => "minimal".to_string(),
    }
}

pub fn resolved_max_output_tokens(settings: &AppSettings) -> u32 {
    if settings.ai_max_output_tokens == 0 {
        1024
    } else {
        settings.ai_max_output_tokens.clamp(256, 8192)
    }
}

pub fn resolved_max_transcript_chars(settings: &AppSettings) -> usize {
    if settings.ai_max_transcript_chars == 0 {
        24_000
    } else {
        settings.ai_max_transcript_chars.clamp(4_000, 120_000)
    }
}

/// Extract a canonical video cache key so watch URLs, youtu.be links, timestamps,
/// and playlist parameters all map to the exact same local cache entry.
pub fn canonical_video_key(raw_url: &str) -> String {
    let trimmed = raw_url.trim();
    if let Ok(parsed) = Url::parse(trimmed) {
        let host = parsed.host_str().unwrap_or("").to_lowercase();
        let path = parsed.path().trim_end_matches('/');
        if host == "youtu.be" {
            if let Some(seg) = path.trim_start_matches('/').split('/').next() {
                if seg.len() == 11 {
                    return format!("yt:{seg}");
                }
            }
        }
        if host == "youtube.com" || host.ends_with(".youtube.com") {
            if path == "/watch" {
                for (k, v) in parsed.query_pairs() {
                    if k == "v" && v.len() == 11 {
                        return format!("yt:{v}");
                    }
                }
            }
            for prefix in ["/shorts/", "/live/", "/embed/", "/v/"] {
                if let Some(rest) = path.strip_prefix(prefix) {
                    if let Some(seg) = rest.split('/').next() {
                        if seg.len() == 11 {
                            return format!("yt:{seg}");
                        }
                    }
                }
            }
        }
    }
    trimmed.trim_end_matches('/').to_string()
}

pub fn make_cache_key(video_key: &str, style: &str) -> String {
    format!("{}::{}", video_key, style.trim().to_lowercase())
}

/// Rough per-1M token pricing (input_usd, output_usd) for cost transparency & budget alerts.
pub fn gemini_model_rates(model: &str) -> (f64, f64) {
    let low = model.trim().to_lowercase();
    if low.contains("2.5-flash-lite") {
        (0.10, 0.40)
    } else if low.contains("3.1-flash-lite") {
        (0.25, 1.50)
    } else if low.contains("flash-lite") {
        (0.30, 2.50)
    } else if low.contains("flash") {
        (0.75, 3.75)
    } else if low.contains("hydrogen") {
        (1.50, 7.50)
    } else if low.contains("pro") || low.contains("carbon") {
        (1.50, 10.00)
    } else {
        (0.50, 3.00)
    }
}

pub fn estimate_cost_usd(
    provider: &str,
    model: &str,
    input_tokens: u64,
    output_tokens: u64,
    thought_tokens: u64,
) -> f64 {
    if !provider.eq_ignore_ascii_case("gemini") {
        return 0.0;
    }
    let (in_rate, out_rate) = gemini_model_rates(model);
    let billable_out = output_tokens.saturating_add(thought_tokens);
    (input_tokens as f64 / 1_000_000.0) * in_rate + (billable_out as f64 / 1_000_000.0) * out_rate
}

/// Conservative script-aware token estimator (~4 chars/token Latin, ~2 chars/token non-ASCII).
pub fn estimate_tokens(text: &str) -> u64 {
    let mut ascii = 0usize;
    let mut non_ascii = 0usize;
    for ch in text.chars() {
        if ch.is_ascii() {
            ascii += 1;
        } else {
            non_ascii += 1;
        }
    }
    let est = (ascii + 3) / 4 + (non_ascii + 1) / 2;
    est.max(1) as u64
}

fn slice_chars_word_safe(chars: &[char], start: usize, end: usize, trim_start: bool, trim_end: bool) -> String {
    let mut s = start.min(chars.len());
    let mut e = end.min(chars.len());
    if trim_start && s > 0 {
        let limit = (s + 24).min(e);
        if let Some(rel) = chars[s..limit].iter().position(|c| c.is_whitespace()) {
            s += rel + 1;
        }
    }
    if trim_end && e < chars.len() {
        let floor = e.saturating_sub(24).max(s);
        if let Some(rel) = chars[floor..e].iter().rposition(|c| c.is_whitespace()) {
            e = floor + rel;
        }
    }
    chars[s..e].iter().collect::<String>().trim().to_string()
}

fn strip_caption_noise(raw: &str) -> String {
    static BRACKET_NOISE: OnceLock<Regex> = OnceLock::new();
    static PAREN_NOISE: OnceLock<Regex> = OnceLock::new();
    static MUSIC_NOTES: OnceLock<Regex> = OnceLock::new();

    let bracket_re = BRACKET_NOISE.get_or_init(|| {
        Regex::new(
            r"(?i)\[\s*(?:music|applause|laughter|cheering|silence|inaudible|background\s+music|sighs?|groans?|foreign|speaking\s+[^]]+)\s*\]",
        )
        .unwrap()
    });
    let paren_re = PAREN_NOISE.get_or_init(|| {
        Regex::new(r"(?i)\(\s*(?:music|applause|laughter|cheering|silence|inaudible)\s*\)").unwrap()
    });
    let notes_re = MUSIC_NOTES.get_or_init(|| Regex::new(r"[♪♫]+").unwrap());

    let s1 = bracket_re.replace_all(raw, " ");
    let s2 = paren_re.replace_all(&s1, " ");
    notes_re.replace_all(&s2, " ").into_owned()
}

/// Strip non-speech annotations, deduplicate rolling fragments, collapse excessive newlines,
/// and apply smart head + middle + tail sampling when a transcript exceeds the char budget.
pub fn compact_transcript_for_ai(
    transcript: &str,
    max_chars: usize,
) -> Result<CompactedTranscript, String> {
    let raw_chars = transcript.chars().count();
    let cleaned = strip_caption_noise(transcript);

    let mut deduped: Vec<String> = Vec::new();
    for line in cleaned.lines() {
        let compact_line = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if compact_line.is_empty() {
            continue;
        }
        if deduped
            .iter()
            .rev()
            .take(3)
            .any(|prev| prev.eq_ignore_ascii_case(&compact_line))
        {
            continue;
        }
        if let Some(last) = deduped.last_mut() {
            let last_low = last.to_lowercase();
            let cur_low = compact_line.to_lowercase();
            if cur_low.starts_with(&last_low) {
                *last = compact_line;
                continue;
            }
            if last_low.starts_with(&cur_low) {
                continue;
            }
        }
        deduped.push(compact_line);
    }

    // Join short fragmented caption lines into flowing prose to cut newline token overhead.
    let joined = deduped.join(" ");
    let non_ws_chars = joined.chars().filter(|c| !c.is_whitespace()).count();
    if non_ws_chars < MIN_TRANSCRIPT_CHARS {
        return Err(
            "Transcript has almost no spoken content to summarize — skipped to protect your API quota."
                .to_string(),
        );
    }

    let budget = max_chars.clamp(4_000, 120_000);
    let chars: Vec<char> = joined.chars().collect();
    let (final_text, was_truncated) = if chars.len() <= budget {
        (joined, false)
    } else {
        let marker_a = "\n[... middle excerpt ...]\n";
        let marker_b = "\n[... closing excerpt ...]\n";
        let usable = budget.saturating_sub(marker_a.len() + marker_b.len());
        let head_len = (usable * 45) / 100;
        let mid_len = (usable * 30) / 100;
        let tail_len = usable.saturating_sub(head_len + mid_len);

        let mid_start = (chars.len() / 2)
            .saturating_sub(mid_len / 2)
            .max(head_len);
        let mid_end = (mid_start + mid_len).min(chars.len().saturating_sub(tail_len));
        let tail_start = chars.len().saturating_sub(tail_len).max(mid_end);

        let head = slice_chars_word_safe(&chars, 0, head_len, false, true);
        let mid = slice_chars_word_safe(&chars, mid_start, mid_end, true, true);
        let tail = slice_chars_word_safe(&chars, tail_start, chars.len(), true, false);

        (format!("{head}{marker_a}{mid}{marker_b}{tail}"), true)
    };

    let compacted_chars = final_text.chars().count();
    let saved_percent = if raw_chars > 0 && compacted_chars < raw_chars {
        (((raw_chars - compacted_chars) * 100) / raw_chars).min(99) as u8
    } else {
        0
    };
    let estimated_input_tokens = estimate_tokens(&final_text).saturating_add(45);

    Ok(CompactedTranscript {
        text: final_text,
        raw_chars,
        compacted_chars,
        saved_percent,
        was_truncated,
        estimated_input_tokens,
    })
}

fn build_prompt(compacted: &CompactedTranscript, style: &str) -> String {
    let instruction = match style {
        "study" => "Create concise structured study notes from this transcript: headings, key concepts, definitions, and takeaways. No filler intro.",
        "actions" => "Extract key insights, concrete actionable steps, tools/resources mentioned, and a brief conclusion from this transcript. No filler intro.",
        "fr" => "Résume cette transcription en français de façon concise : bref aperçu, points clés en puces, et noms/chiffres/dates importants. Sans introduction inutile.",
        "ar" => "لخص هذه الترجمة باللغة العربية بإيجاز: نظرة عامة قصيرة، أهم النقاط، وأبرز الأسماء أو الأرقام أو التواريخ. دون مقدمة مطولة.",
        _ => "Summarize this video transcript concisely: a 2-sentence overview, bullet-point key takeaways, and notable names/numbers/dates. No filler intro.",
    };
    let sample_note = if compacted.was_truncated {
        "\n(Note: Long video transcript was sampled from opening, middle, and closing sections.)"
    } else {
        ""
    };
    format!("{instruction}{sample_note}\n\n{}", compacted.text)
}

pub fn check_gemini_guards(
    settings: &AppSettings,
    stats: &AiUsageStats,
    estimated_input_tokens: u64,
) -> Result<(), String> {
    if settings.gemini_api_key.trim().is_empty() {
        return Err("Add a Gemini API key in Settings → AI Summary first.".to_string());
    }
    let rem = cooldown_remaining_secs(stats);
    if rem > 0 {
        return Err(format!(
            "Gemini cooldown active ({rem}s remaining) to protect your API quota. Please wait before retrying."
        ));
    }
    if settings.ai_daily_request_limit > 0 && stats.today_requests >= settings.ai_daily_request_limit
    {
        return Err(format!(
            "Daily Gemini request limit reached ({}/{}). Raise the cap in Settings → AI Summary or switch to Ollama.",
            stats.today_requests, settings.ai_daily_request_limit
        ));
    }
    if settings.ai_daily_token_limit > 0
        && stats.today_total_tokens.saturating_add(estimated_input_tokens)
            > settings.ai_daily_token_limit
    {
        return Err(format!(
            "Daily Gemini token budget would be exceeded ({} used + ~{} est. > {} limit). Adjust in Settings → AI Summary.",
            stats.today_total_tokens, estimated_input_tokens, settings.ai_daily_token_limit
        ));
    }
    Ok(())
}

fn sanitize_error_detail(raw_body: &str, api_key: &str) -> String {
    let extracted = serde_json::from_str::<Value>(raw_body)
        .ok()
        .and_then(|v| {
            v.get("error")
                .and_then(|e| e.get("message"))
                .and_then(|m| m.as_str())
                .map(|s| s.to_string())
                .or_else(|| v.get("message").and_then(|m| m.as_str()).map(|s| s.to_string()))
        })
        .unwrap_or_else(|| raw_body.trim().to_string());

    let redacted = if !api_key.is_empty() {
        extracted.replace(api_key, "[REDACTED]")
    } else {
        extracted
    };
    let clean = redacted.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.chars().count() > 240 {
        format!("{}…", clean.chars().take(240).collect::<String>())
    } else {
        clean
    }
}

fn extract_gemini_text(payload: &Value) -> String {
    if let Some(text) = payload.get("output_text").and_then(|v| v.as_str()) {
        if !text.trim().is_empty() {
            return text.trim().to_string();
        }
    }

    let collect_from_array = |arr: &[Value]| -> String {
        let model_items: Vec<&Value> = arr
            .iter()
            .filter(|s| s.get("type").and_then(|t| t.as_str()) == Some("model_output"))
            .collect();
        let chosen: Vec<&Value> = if model_items.is_empty() {
            arr.iter().collect()
        } else {
            model_items
        };
        let mut parts = Vec::new();
        for item in chosen {
            if item.get("type").and_then(|t| t.as_str()) == Some("text") {
                if let Some(txt) = item.get("text").and_then(|t| t.as_str()) {
                    parts.push(txt);
                }
            }
            if let Some(contents) = item.get("content").and_then(|c| c.as_array()) {
                for part in contents {
                    if part.get("type").and_then(|t| t.as_str()) == Some("text")
                        || part.get("type").is_none()
                    {
                        if let Some(txt) = part.get("text").and_then(|t| t.as_str()) {
                            parts.push(txt);
                        }
                    }
                }
            }
        }
        parts.join("\n").trim().to_string()
    };

    if let Some(steps) = payload.get("steps").and_then(|v| v.as_array()) {
        let text = collect_from_array(steps);
        if !text.is_empty() {
            return text;
        }
    }
    if let Some(outputs) = payload.get("outputs").and_then(|v| v.as_array()) {
        let text = collect_from_array(outputs);
        if !text.is_empty() {
            return text;
        }
    }
    String::new()
}

fn parse_gemini_usage(payload: &Value, fallback_input: u64, summary_text: &str) -> (u64, u64, u64, u64) {
    let usage = payload.get("usage");
    let input = usage
        .and_then(|u| u.get("total_input_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(fallback_input);
    let output = usage
        .and_then(|u| u.get("total_output_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or_else(|| estimate_tokens(summary_text));
    let thought = usage
        .and_then(|u| u.get("total_thought_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let cached = usage
        .and_then(|u| u.get("total_cached_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    (input, output, thought, cached)
}

struct RawLlmResponse {
    text: String,
    provider: String,
    model: String,
    input_tokens: u64,
    output_tokens: u64,
    thought_tokens: u64,
    cached_input_tokens: u64,
    estimated_cost_usd: f64,
}

async fn call_llm_raw(
    prompt: &str,
    settings: &AppSettings,
    max_output_override: Option<u32>,
    fallback_input_tokens: u64,
) -> Result<RawLlmResponse, AiCallError> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| AiCallError::plain(e.to_string()))?;

    let max_output = max_output_override
        .unwrap_or_else(|| resolved_max_output_tokens(settings))
        .clamp(256, 8192);

    match settings.ai_provider.to_lowercase().as_str() {
        "gemini" => {
            let key = settings.gemini_api_key.trim();
            if key.is_empty() {
                return Err(AiCallError::plain(
                    "Add a Gemini API key in Settings → AI Summary first.",
                ));
            }
            let model = resolved_gemini_model(settings);
            let thinking = resolved_thinking_level(settings);

            let build_body = |include_thinking: bool| -> Value {
                let mut gen_cfg = json!({
                    "temperature": 0.2,
                    "max_output_tokens": max_output,
                });
                if include_thinking && thinking != "default" {
                    gen_cfg["thinking_level"] = json!(thinking);
                }
                json!({
                    "model": model,
                    "input": prompt,
                    "store": false,
                    "generation_config": gen_cfg,
                })
            };

            let mut include_thinking = thinking != "default";
            let mut retried_without_thinking = false;

            let payload: Value = loop {
                let resp = client
                    .post("https://generativelanguage.googleapis.com/v1beta/interactions")
                    .header("Content-Type", "application/json")
                    .header("x-goog-api-key", key)
                    .json(&build_body(include_thinking))
                    .send()
                    .await
                    .map_err(|e| AiCallError::plain(format!("Could not reach Gemini: {e}")))?;

                let status = resp.status();
                let retry_after = resp
                    .headers()
                    .get("retry-after")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.trim().parse::<i64>().ok())
                    .map(|s| s.clamp(15, 300));

                if status.is_success() {
                    break resp
                        .json::<Value>()
                        .await
                        .map_err(|e| AiCallError::plain(format!("Invalid Gemini JSON: {e}")))?;
                }

                let raw_err = resp.text().await.unwrap_or_default();
                let detail = sanitize_error_detail(&raw_err, key);

                // A 400 validation error bills 0 tokens; retry once only if thinking_level isn't supported by a custom/older model.
                if status.as_u16() == 400
                    && include_thinking
                    && !retried_without_thinking
                    && detail.to_lowercase().contains("thinking")
                {
                    include_thinking = false;
                    retried_without_thinking = true;
                    continue;
                }

                if status.as_u16() == 429 {
                    let cd = retry_after.unwrap_or(DEFAULT_RATE_LIMIT_COOLDOWN_SECS);
                    return Err(AiCallError {
                        message: format!(
                            "Gemini quota / rate limit reached (HTTP 429). Cooldown enabled for {cd}s so your key isn't hammered.{}",
                            if detail.is_empty() { String::new() } else { format!(" ({detail})") }
                        ),
                        rate_limit_cooldown_secs: Some(cd),
                    });
                }

                let hint = match status.as_u16() {
                    401 | 403 => "Check that your Gemini API key is valid and enabled.",
                    404 => "Model not found — pick a preset like gemini-3.5-flash-lite in Settings.",
                    _ => "Check your API key, model name, and quota.",
                };
                return Err(AiCallError::plain(format!(
                    "Gemini request failed (HTTP {}). {}{}",
                    status.as_u16(),
                    hint,
                    if detail.is_empty() { String::new() } else { format!(" Details: {detail}") }
                )));
            };

            let text = extract_gemini_text(&payload);
            if text.is_empty() {
                return Err(AiCallError::plain(
                    "Gemini returned empty text (try increasing Max Output Tokens or lowering Thinking Level).",
                ));
            }

            let (in_tok, out_tok, thought_tok, cached_tok) =
                parse_gemini_usage(&payload, fallback_input_tokens, &text);
            let cost = estimate_cost_usd("gemini", &model, in_tok, out_tok, thought_tok);

            Ok(RawLlmResponse {
                text,
                provider: "gemini".to_string(),
                model,
                input_tokens: in_tok,
                output_tokens: out_tok,
                thought_tokens: thought_tok,
                cached_input_tokens: cached_tok,
                estimated_cost_usd: cost,
            })
        }
        "ollama" => {
            let base = if settings.ollama_url.trim().is_empty() {
                "http://localhost:11434"
            } else {
                settings.ollama_url.trim().trim_end_matches('/')
            };
            let model = if settings.ollama_model.trim().is_empty() {
                "llama3.2".to_string()
            } else {
                settings.ollama_model.trim().to_string()
            };
            let body = json!({
                "model": model,
                "messages": [{"role": "user", "content": prompt}],
                "stream": false,
                "options": {
                    "temperature": 0.2,
                    "num_predict": max_output
                }
            });
            let resp = client
                .post(format!("{base}/api/chat"))
                .json(&body)
                .send()
                .await
                .map_err(|e| AiCallError::plain(format!("Could not reach Ollama at {base}: {e}")))?;

            if !resp.status().is_success() {
                return Err(AiCallError::plain(format!(
                    "Ollama request failed (HTTP {}). Check that Ollama is running and the model is installed.",
                    resp.status().as_u16()
                )));
            }
            let payload: Value = resp
                .json()
                .await
                .map_err(|e| AiCallError::plain(e.to_string()))?;
            let text = payload
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(|c| c.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if text.is_empty() {
                return Err(AiCallError::plain("Ollama returned empty text."));
            }
            let in_tok = payload
                .get("prompt_eval_count")
                .and_then(|v| v.as_u64())
                .unwrap_or(fallback_input_tokens);
            let out_tok = payload
                .get("eval_count")
                .and_then(|v| v.as_u64())
                .unwrap_or_else(|| estimate_tokens(&text));

            Ok(RawLlmResponse {
                text,
                provider: "ollama".to_string(),
                model,
                input_tokens: in_tok,
                output_tokens: out_tok,
                thought_tokens: 0,
                cached_input_tokens: 0,
                estimated_cost_usd: 0.0,
            })
        }
        _ => Err(AiCallError::plain(
            "Choose Gemini or Ollama in Settings → AI Summary first.",
        )),
    }
}

pub async fn summarize_compacted(
    compacted: &CompactedTranscript,
    settings: &AppSettings,
    style: &str,
) -> Result<AiSummaryResult, AiCallError> {
    let prompt = build_prompt(compacted, style);
    let raw = call_llm_raw(&prompt, settings, None, compacted.estimated_input_tokens).await?;
    Ok(AiSummaryResult {
        summary: raw.text,
        cached: false,
        provider: raw.provider,
        model: raw.model,
        input_tokens: raw.input_tokens,
        output_tokens: raw.output_tokens,
        thought_tokens: raw.thought_tokens,
        cached_input_tokens: raw.cached_input_tokens,
        estimated_cost_usd: raw.estimated_cost_usd,
        raw_chars: compacted.raw_chars,
        compacted_chars: compacted.compacted_chars,
        saved_percent: compacted.saved_percent,
        was_truncated: compacted.was_truncated,
        created_at: Utc::now().to_rfc3339(),
    })
}

// --------------------------------------------------------------- Batched Catalog Search & Theme Discovery

fn fnv1a64(bytes: &[u8], mut hash: u64) -> u64 {
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

pub fn catalog_fingerprint(items: &[VideoItem]) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for item in items.iter().take(MAX_CATALOG_AI_ITEMS) {
        h = fnv1a64(item.video_id.as_bytes(), h);
        h = fnv1a64(b"|", h);
        h = fnv1a64(item.title.as_bytes(), h);
        h = fnv1a64(b"\n", h);
    }
    format!("{:016x}:{}", h, items.len().min(MAX_CATALOG_AI_ITEMS))
}

pub fn make_search_cache_key(fingerprint: &str, query: &str, provider: &str, model: &str) -> String {
    let norm_q = query
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    format!("{fingerprint}::{provider}::{model}::{norm_q}")
}

pub fn make_theme_cache_key(fingerprint: &str, provider: &str, model: &str) -> String {
    format!("{fingerprint}::{provider}::{model}")
}

/// Derives a clean YouTube keyword query from a natural-language theme request at 0 API tokens,
/// stripping duration/exclusion filters that Gemini will apply semantically after fetching candidates.
pub fn derive_youtube_search_query(raw: &str) -> String {
    static LEAD_RE: OnceLock<Regex> = OnceLock::new();
    static DUR_RE: OnceLock<Regex> = OnceLock::new();
    static EXCL_RE: OnceLock<Regex> = OnceLock::new();
    static MINUS_RE: OnceLock<Regex> = OnceLock::new();

    let lead = LEAD_RE.get_or_init(|| {
        Regex::new(
            r"(?i)^\s*(?:please\s+)?(?:find(?:\s+me)?|search(?:\s+for)?|show(?:\s+me)?|select|get(?:\s+me)?|give(?:\s+me)?|filter)?\s*(?:all\s+)?(?:youtube\s+)?(?:videos?|clips?)?\s*(?:about|on|for|matching|related\s+to)?\s*",
        )
        .unwrap()
    });
    let dur = DUR_RE.get_or_init(|| {
        Regex::new(
            r"(?i)\b(?:under|below|less\s+than|shorter\s+than|over|above|more\s+than|longer\s+than|<|>)\s*\d+\s*(?:h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs)\b",
        )
        .unwrap()
    });
    let excl = EXCL_RE.get_or_init(|| {
        Regex::new(r"(?i)(?:,|\band\b)?\s*\b(?:no|without|exclude|excluding|except|not)\s+[a-z0-9_-]+(?:\s+[a-z0-9_-]+)?").unwrap()
    });
    let minus = MINUS_RE.get_or_init(|| Regex::new(r"(?:^|\s)-\S+").unwrap());

    let s1 = lead.replace(raw.trim(), "");
    let s2 = dur.replace_all(&s1, " ");
    let s3 = excl.replace_all(&s2, " ");
    let s4 = minus.replace_all(&s3, " ");
    let cleaned = s4
        .replace([',', ';'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");

    if cleaned.len() >= 2 {
        cleaned
    } else {
        raw.trim().to_string()
    }
}

fn fmt_compact_dur(sec: Option<u64>) -> String {
    match sec {
        Some(s) if s >= 3600 => format!("{}:{:02}:{:02}", s / 3600, (s % 3600) / 60, s % 60),
        Some(s) => format!("{}:{:02}", s / 60, s % 60),
        None => "-".to_string(),
    }
}

fn fmt_compact_views(views: Option<u64>) -> String {
    match views {
        Some(v) if v >= 1_000_000 => format!("{:.1}M", v as f64 / 1_000_000.0),
        Some(v) if v >= 1_000 => format!("{}K", v / 1_000),
        Some(v) => v.to_string(),
        None => "-".to_string(),
    }
}

fn clean_cell(raw: &str, max_chars: usize) -> String {
    let one_line = raw
        .replace(['|', '\n', '\r'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if one_line.chars().count() > max_chars {
        format!("{}…", one_line.chars().take(max_chars.saturating_sub(1)).collect::<String>())
    } else {
        one_line
    }
}

pub fn format_compact_catalog(items: &[VideoItem]) -> (String, usize) {
    let slice = &items[..items.len().min(MAX_CATALOG_AI_ITEMS)];
    let mut lines = Vec::with_capacity(slice.len());
    for (idx, it) in slice.iter().enumerate() {
        let kind = if it.media_type.eq_ignore_ascii_case("stream") {
            "|live"
        } else {
            ""
        };
        let desc = it
            .description
            .as_deref()
            .map(|d| clean_cell(d, 85))
            .filter(|d| !d.is_empty())
            .map(|d| format!("|{d}"))
            .unwrap_or_default();
        lines.push(format!(
            "{}|{}|{}|{}|{}{}{}",
            idx + 1,
            clean_cell(&it.title, 95),
            clean_cell(&it.channel, 28),
            fmt_compact_dur(it.duration),
            fmt_compact_views(it.views),
            kind,
            desc
        ));
    }
    (lines.join("\n"), slice.len())
}

pub fn build_catalog_search_prompt(items: &[VideoItem], query: &str) -> (String, usize, u64) {
    let (catalog, evaluated) = format_compact_catalog(items);
    let prompt = format!(
        "You are a semantic YouTube search engine. Select ONLY videos from the catalog below that genuinely match the user's subject, theme, intent, duration, exclusions, or type (understand meaning, not just exact keywords).\n\
Catalog format: id|title|channel|duration|views[|live][|snippet]\n\
Return ONLY valid JSON with no markdown or extra text:\n\
{{\"matches\":[{{\"i\":1,\"s\":95,\"r\":\"4-8 word reason why it fits\"}}],\"themes\":[{{\"name\":\"Sub-topic\",\"desc\":\"Short scope\",\"ids\":[1,3]}}]}}\n\
Rules: i=integer id from catalog; s=relevance score 50-100; r=concise reason (max 55 chars). Sort matches by s descending. Group matched ids into 2-5 concise sub-topic themes (or [] if fewer than 4 matches). Return {{\"matches\":[],\"themes\":[]}} if nothing matches.\n\
User query: {}\n\
Catalog:\n{}",
        query.trim(),
        catalog
    );
    let est = estimate_tokens(&prompt);
    (prompt, evaluated, est)
}

pub fn build_catalog_themes_prompt(items: &[VideoItem]) -> (String, usize, u64) {
    let (catalog, evaluated) = format_compact_catalog(items);
    let prompt = format!(
        "Group the YouTube videos below into 3 to 7 clear thematic topics (fewer if the list is tiny).\n\
Catalog format: id|title|channel|duration|views[|live]\n\
Return ONLY valid JSON with no markdown or extra text:\n\
{{\"themes\":[{{\"name\":\"Short Theme\",\"desc\":\"4-8 word scope\",\"ids\":[1,3,5]}}]}}\n\
Rules: Every id must exist in the catalog. Order themes from most videos to fewest. Keep theme names concise (under 26 chars).\n\
Catalog:\n{}",
        catalog
    );
    let est = estimate_tokens(&prompt);
    (prompt, evaluated, est)
}

fn extract_json_object(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        if v.is_object() {
            return Some(v);
        }
    }
    // Strip markdown code fences if present, then locate first balanced JSON object.
    let unfenced = trimmed
        .trim_start_matches("```json")
        .trim_start_matches("```JSON")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    if let Ok(v) = serde_json::from_str::<Value>(unfenced) {
        if v.is_object() {
            return Some(v);
        }
    }

    let bytes = unfenced.as_bytes();
    let start = unfenced.find('{')?;
    let mut depth = 0i32;
    let mut in_str = false;
    let mut escaped = false;
    for (offset, &b) in bytes[start..].iter().enumerate() {
        if in_str {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_str = false;
            }
            continue;
        }
        match b {
            b'"' => in_str = true,
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    let candidate = &unfenced[start..=start + offset];
                    if let Ok(v) = serde_json::from_str::<Value>(candidate) {
                        if v.is_object() {
                            return Some(v);
                        }
                    }
                    break;
                }
            }
            _ => {}
        }
    }
    None
}

fn parse_topic_groups_from_value(val: &Value, items: &[VideoItem]) -> Vec<AiTopicGroup> {
    let Some(arr) = val
        .get("themes")
        .or_else(|| val.get("topics"))
        .and_then(|m| m.as_array())
    else {
        return Vec::new();
    };
    let slice = &items[..items.len().min(MAX_CATALOG_AI_ITEMS)];
    let mut groups = Vec::new();
    for entry in arr {
        let name = entry
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .chars()
            .take(36)
            .collect::<String>();
        if name.is_empty() {
            continue;
        }
        let description = entry
            .get("desc")
            .or_else(|| entry.get("description"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .chars()
            .take(90)
            .collect::<String>();
        let mut seen = HashSet::new();
        let mut video_ids = Vec::new();
        if let Some(ids) = entry.get("ids").and_then(|v| v.as_array()) {
            for id_val in ids {
                if let Some(one_based) = id_val.as_u64().and_then(|n| usize::try_from(n).ok()) {
                    if one_based >= 1 && one_based <= slice.len() {
                        let vid = slice[one_based - 1].video_id.clone();
                        if !vid.is_empty() && seen.insert(vid.clone()) {
                            video_ids.push(vid);
                        }
                    }
                }
            }
        }
        if !video_ids.is_empty() {
            groups.push(AiTopicGroup {
                name,
                description,
                video_ids,
            });
        }
    }
    groups.sort_by(|a, b| b.video_ids.len().cmp(&a.video_ids.len()));
    groups
}

fn parse_ai_search_json(
    raw: &str,
    items: &[VideoItem],
) -> Result<(Vec<AiVideoMatch>, Vec<AiTopicGroup>), String> {
    let val = extract_json_object(raw)
        .ok_or_else(|| "AI returned a non-JSON search response. Try again or use a Flash model.".to_string())?;
    let arr = val
        .get("matches")
        .and_then(|m| m.as_array())
        .ok_or_else(|| "AI search JSON did not include a 'matches' array.".to_string())?;

    let slice = &items[..items.len().min(MAX_CATALOG_AI_ITEMS)];
    let mut seen = HashSet::new();
    let mut matches = Vec::new();
    for entry in arr {
        let idx = entry
            .get("i")
            .or_else(|| entry.get("id"))
            .or_else(|| entry.get("index"))
            .and_then(|v| v.as_u64())
            .and_then(|n| usize::try_from(n).ok());
        let Some(one_based) = idx else {
            continue;
        };
        if one_based == 0 || one_based > slice.len() {
            continue;
        }
        let vid = slice[one_based - 1].video_id.clone();
        if vid.is_empty() || !seen.insert(vid.clone()) {
            continue;
        }
        let score = entry
            .get("s")
            .or_else(|| entry.get("score"))
            .and_then(|v| v.as_u64())
            .unwrap_or(75)
            .clamp(1, 100) as u8;
        let reason = entry
            .get("r")
            .or_else(|| entry.get("reason"))
            .and_then(|v| v.as_str())
            .unwrap_or("Matches theme")
            .trim()
            .chars()
            .take(65)
            .collect::<String>();
        matches.push(AiVideoMatch {
            video_id: vid,
            score,
            reason: if reason.is_empty() {
                "Matches theme".to_string()
            } else {
                reason
            },
        });
    }
    matches.sort_by(|a, b| b.score.cmp(&a.score));
    let themes = parse_topic_groups_from_value(&val, items);
    Ok((matches, themes))
}

fn parse_ai_themes_json(raw: &str, items: &[VideoItem]) -> Result<Vec<AiTopicGroup>, String> {
    let val = extract_json_object(raw)
        .ok_or_else(|| "AI returned a non-JSON theme response. Try again or use a Flash model.".to_string())?;
    if val.get("themes").or_else(|| val.get("topics")).and_then(|m| m.as_array()).is_none() {
        return Err("AI themes JSON did not include a 'themes' array.".to_string());
    }
    Ok(parse_topic_groups_from_value(&val, items))
}

fn parse_query_expansion_json(raw: &str, fallback: &str) -> Vec<String> {
    let mut queries = Vec::new();
    if let Some(val) = extract_json_object(raw) {
        if let Some(arr) = val.get("queries").and_then(|v| v.as_array()) {
            for q in arr {
                if let Some(s) = q.as_str() {
                    let clean = s.split_whitespace().collect::<Vec<_>>().join(" ");
                    if clean.len() >= 2 && !queries.iter().any(|x: &String| x.eq_ignore_ascii_case(&clean)) {
                        queries.push(clean);
                    }
                }
            }
        }
    }
    if queries.is_empty() {
        queries.push(derive_youtube_search_query(fallback));
    }
    queries.truncate(3);
    queries
}

pub async fn ai_expand_youtube_queries(
    raw_query: &str,
    settings: &AppSettings,
) -> Result<(Vec<String>, u64, u64, u64, f64), AiCallError> {
    let prompt = format!(
        "Convert this YouTube discovery request into 2 or 3 diverse, high-signal YouTube search queries (no duration/exclusion words).\n\
Return ONLY valid JSON: {{\"queries\":[\"query 1\",\"query 2\"]}}\n\
Request: {}",
        raw_query.trim()
    );
    let est = estimate_tokens(&prompt);
    let raw = call_llm_raw(&prompt, settings, Some(256), est).await?;
    let queries = parse_query_expansion_json(&raw.text, raw_query);
    Ok((
        queries,
        raw.input_tokens,
        raw.output_tokens,
        raw.thought_tokens,
        raw.estimated_cost_usd,
    ))
}

/// Instant 0-token local smart matcher used when no AI provider is enabled.
/// Supports keywords, `-exclude` terms, `no livestreams`, `under N min`, `over N min`.
pub fn local_smart_search(items: &[VideoItem], query: &str, scope: &str) -> AiSearchResult {
    static UNDER_RE: OnceLock<Regex> = OnceLock::new();
    static OVER_RE: OnceLock<Regex> = OnceLock::new();
    let under_re = UNDER_RE.get_or_init(|| {
        Regex::new(r"(?i)\b(?:under|below|less\s+than|<)\s*(\d+)\s*(h|hr|hour|hours|m|min|mins|minute|minutes)?\b").unwrap()
    });
    let over_re = OVER_RE.get_or_init(|| {
        Regex::new(r"(?i)\b(?:over|above|more\s+than|longer\s+than|>)\s*(\d+)\s*(h|hr|hour|hours|m|min|mins|minute|minutes)?\b").unwrap()
    });

    let to_secs = |cap: &regex::Captures<'_>| -> u64 {
        let n = cap.get(1).and_then(|m| m.as_str().parse::<u64>().ok()).unwrap_or(0);
        let unit = cap.get(2).map(|m| m.as_str().to_lowercase()).unwrap_or_default();
        if unit.starts_with('h') { n * 3600 } else { n * 60 }
    };
    let max_dur = under_re.captures(query).map(|c| to_secs(&c));
    let min_dur = over_re.captures(query).map(|c| to_secs(&c));
    let low_q = query.to_lowercase();
    let exclude_live = low_q.contains("no live") || low_q.contains("no stream") || low_q.contains("without live") || low_q.contains("-live");

    let mut excludes: Vec<String> = Vec::new();
    for tok in query.split_whitespace() {
        if let Some(rest) = tok.strip_prefix('-') {
            let clean = rest.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
            if clean.len() >= 2 {
                excludes.push(clean);
            }
        }
    }

    let cleaned_pos = derive_youtube_search_query(query).to_lowercase();
    let stop: HashSet<&str> = [
        "the", "and", "for", "with", "about", "from", "into", "this", "that", "videos", "video",
        "best", "only", "all",
    ]
    .into_iter()
    .collect();
    let terms: Vec<String> = cleaned_pos
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 2 && !stop.contains(w))
        .map(|s| s.to_string())
        .collect();

    let mut matches = Vec::new();
    for item in items {
        if exclude_live && item.media_type.eq_ignore_ascii_case("stream") {
            continue;
        }
        if let Some(max_s) = max_dur {
            if item.duration.map(|d| d > max_s).unwrap_or(false) {
                continue;
            }
        }
        if let Some(min_s) = min_dur {
            if item.duration.map(|d| d < min_s).unwrap_or(false) {
                continue;
            }
        }
        let hay = format!(
            "{} {} {}",
            item.title,
            item.channel,
            item.description.as_deref().unwrap_or("")
        )
        .to_lowercase();
        if excludes.iter().any(|ex| hay.contains(ex)) {
            continue;
        }
        if terms.is_empty() {
            matches.push(AiVideoMatch {
                video_id: item.video_id.clone(),
                score: 80,
                reason: "Matches filter criteria".to_string(),
            });
            continue;
        }
        let hit_terms: Vec<&String> = terms.iter().filter(|t| hay.contains(t.as_str())).collect();
        if !hit_terms.is_empty() {
            let ratio = (hit_terms.len() as f64) / (terms.len() as f64);
            let score = (55.0 + ratio * 43.0).round().clamp(50.0, 99.0) as u8;
            let preview = hit_terms
                .iter()
                .take(3)
                .map(|s| s.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            matches.push(AiVideoMatch {
                video_id: item.video_id.clone(),
                score,
                reason: format!("Local match: {preview}"),
            });
        }
    }
    matches.sort_by(|a, b| b.score.cmp(&a.score));

    let matched_ids: HashSet<&str> = matches.iter().map(|m| m.video_id.as_str()).collect();
    let matched_items: Vec<VideoItem> = items
        .iter()
        .filter(|it| matched_ids.contains(it.video_id.as_str()))
        .cloned()
        .collect();
    let local_themes = if matched_items.len() >= 4 {
        local_discover_themes(&matched_items).themes
    } else {
        Vec::new()
    };

    AiSearchResult {
        query: query.trim().to_string(),
        scope: scope.to_string(),
        matches,
        themes: local_themes,
        evaluated_count: items.len(),
        cached: false,
        provider: "local".to_string(),
        model: "local-matcher".to_string(),
        input_tokens: 0,
        output_tokens: 0,
        thought_tokens: 0,
        estimated_cost_usd: 0.0,
        created_at: Utc::now().to_rfc3339(),
    }
}

/// Instant 0-token local keyword topic grouper used when no AI provider is enabled.
pub fn local_discover_themes(items: &[VideoItem]) -> AiThemesResult {
    let stop: HashSet<&str> = [
        "the", "and", "for", "with", "how", "why", "what", "when", "your", "this", "that", "from",
        "into", "about", "you", "are", "was", "were", "have", "has", "not", "but", "all", "new",
        "best", "top", "full", "video", "official", "episode", "part", "live", "2024", "2025", "2026",
    ]
    .into_iter()
    .collect();

    let mut word_to_ids: HashMap<String, Vec<String>> = HashMap::new();
    for item in items {
        let mut per_video = HashSet::new();
        for tok in item.title.split(|c: char| !c.is_alphanumeric()) {
            let low = tok.to_lowercase();
            if low.chars().count() >= 4 && !stop.contains(low.as_str()) && per_video.insert(low.clone()) {
                word_to_ids.entry(low).or_default().push(item.video_id.clone());
            }
        }
    }

    let mut ranked: Vec<(String, Vec<String>)> = word_to_ids
        .into_iter()
        .filter(|(_, ids)| ids.len() >= 2)
        .collect();
    ranked.sort_by(|a, b| b.1.len().cmp(&a.1.len()).then_with(|| a.0.cmp(&b.0)));

    let themes: Vec<AiTopicGroup> = ranked
        .into_iter()
        .take(7)
        .map(|(word, video_ids)| {
            let mut chars = word.chars();
            let title_case = match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                None => word.clone(),
            };
            AiTopicGroup {
                name: title_case,
                description: format!("Local keyword group for '{word}'"),
                video_ids,
            }
        })
        .collect();

    AiThemesResult {
        themes,
        evaluated_count: items.len(),
        cached: false,
        provider: "local".to_string(),
        model: "local-keywords".to_string(),
        input_tokens: 0,
        output_tokens: 0,
        thought_tokens: 0,
        estimated_cost_usd: 0.0,
        created_at: Utc::now().to_rfc3339(),
    }
}

pub async fn ai_catalog_search(
    items: &[VideoItem],
    query: &str,
    scope: &str,
    settings: &AppSettings,
) -> Result<AiSearchResult, AiCallError> {
    if items.is_empty() {
        return Err(AiCallError::plain("Load videos first before running AI theme search."));
    }
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(AiCallError::plain("Enter a theme, subject, or criteria to search for."));
    }
    let prov = settings.ai_provider.trim().to_lowercase();
    if prov != "gemini" && prov != "ollama" {
        return Ok(local_smart_search(items, trimmed, scope));
    }

    let (prompt, evaluated, est_in) = build_catalog_search_prompt(items, trimmed);
    let out_cap = resolved_max_output_tokens(settings).max(1280);
    let raw = call_llm_raw(&prompt, settings, Some(out_cap), est_in).await?;
    let (matches, themes) = parse_ai_search_json(&raw.text, items).map_err(AiCallError::plain)?;

    Ok(AiSearchResult {
        query: trimmed.to_string(),
        scope: scope.to_string(),
        matches,
        themes,
        evaluated_count: evaluated,
        cached: false,
        provider: raw.provider,
        model: raw.model,
        input_tokens: raw.input_tokens,
        output_tokens: raw.output_tokens,
        thought_tokens: raw.thought_tokens,
        estimated_cost_usd: raw.estimated_cost_usd,
        created_at: Utc::now().to_rfc3339(),
    })
}

pub async fn ai_discover_themes(
    items: &[VideoItem],
    settings: &AppSettings,
) -> Result<AiThemesResult, AiCallError> {
    if items.len() < 2 {
        return Err(AiCallError::plain("Load at least 2 videos to discover themes."));
    }
    let prov = settings.ai_provider.trim().to_lowercase();
    if prov != "gemini" && prov != "ollama" {
        return Ok(local_discover_themes(items));
    }

    let (prompt, evaluated, est_in) = build_catalog_themes_prompt(items);
    let out_cap = resolved_max_output_tokens(settings).max(1024);
    let raw = call_llm_raw(&prompt, settings, Some(out_cap), est_in).await?;
    let themes = parse_ai_themes_json(&raw.text, items).map_err(AiCallError::plain)?;

    Ok(AiThemesResult {
        themes,
        evaluated_count: evaluated,
        cached: false,
        provider: raw.provider,
        model: raw.model,
        input_tokens: raw.input_tokens,
        output_tokens: raw.output_tokens,
        thought_tokens: raw.thought_tokens,
        estimated_cost_usd: raw.estimated_cost_usd,
        created_at: Utc::now().to_rfc3339(),
    })
}

/// Validates a Gemini API key and checks model availability using metadata GET endpoints (0 tokens billed).
pub async fn test_gemini_key(api_key: &str, model: &str) -> Result<GeminiKeyTestResult, String> {
    let key = api_key.trim();
    if key.is_empty() {
        return Ok(GeminiKeyTestResult {
            valid: false,
            message: "Paste your Gemini API key first.".to_string(),
            model_available: false,
            available_models: Vec::new(),
        });
    }
    let target_model = if model.trim().is_empty() {
        DEFAULT_GEMINI_MODEL
    } else {
        model.trim()
    };

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=30")
        .header("x-goog-api-key", key)
        .send()
        .await
        .map_err(|e| format!("Could not reach Gemini API: {e}"))?;

    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let raw = resp.text().await.unwrap_or_default();
        let detail = sanitize_error_detail(&raw, key);
        return Ok(GeminiKeyTestResult {
            valid: false,
            message: format!(
                "Key check failed (HTTP {code}).{}",
                if detail.is_empty() { String::new() } else { format!(" {detail}") }
            ),
            model_available: false,
            available_models: Vec::new(),
        });
    }

    let payload: Value = resp.json().await.map_err(|e| e.to_string())?;
    let available: Vec<String> = payload
        .get("models")
        .and_then(|m| m.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.get("name").and_then(|n| n.as_str()))
                .map(|n| n.trim_start_matches("models/").to_string())
                .filter(|n| n.contains("gemini"))
                .collect()
        })
        .unwrap_or_default();

    let mut model_ok = available.iter().any(|m| m == target_model);
    if !model_ok {
        // Check exact model metadata endpoint (still 0 tokens) in case it wasn't on page 1.
        let safe_model = target_model.trim_start_matches("models/");
        if let Ok(mresp) = client
            .get(format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{safe_model}"
            ))
            .header("x-goog-api-key", key)
            .send()
            .await
        {
            model_ok = mresp.status().is_success();
        }
    }

    let message = if model_ok {
        format!("Key valid (0 tokens used) — model '{target_model}' is accessible.")
    } else {
        format!(
            "Key valid (0 tokens used), but model '{target_model}' was not listed. Pick an available Flash-Lite model."
        )
    };

    Ok(GeminiKeyTestResult {
        valid: true,
        message,
        model_available: model_ok,
        available_models: available.into_iter().take(12).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_key_unifies_youtube_url_variants() {
        let k1 = canonical_video_key("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=PL123");
        let k2 = canonical_video_key("https://youtu.be/dQw4w9WgXcQ?si=abcdef");
        let k3 = canonical_video_key("https://youtube.com/shorts/dQw4w9WgXcQ/");
        assert_eq!(k1, "yt:dQw4w9WgXcQ");
        assert_eq!(k2, "yt:dQw4w9WgXcQ");
        assert_eq!(k3, "yt:dQw4w9WgXcQ");
    }

    #[test]
    fn compaction_removes_noise_and_rolling_duplicates() {
        let raw = "\
[Music]
Welcome back
Welcome back to the channel
Welcome back to the channel
[Applause]
Today we are optimizing Gemini API calls so we never waste tokens on duplicate captions.
[Laughter]
Today we are optimizing Gemini API calls so we never waste tokens on duplicate captions.
♪ ♪
";
        let res = compact_transcript_for_ai(raw, 24_000).unwrap();
        assert!(!res.was_truncated);
        assert!(!res.text.contains("[Music]"));
        assert!(!res.text.contains("[Applause]"));
        assert_eq!(res.text.matches("Welcome back to the channel").count(), 1);
        assert_eq!(res.text.matches("optimizing Gemini API calls").count(), 1);
        assert!(res.saved_percent >= 25);
    }

    #[test]
    fn compaction_rejects_empty_or_music_only_transcripts() {
        let raw = "[Music]\n[Applause]\n♪ yeah ♪\n[Music]";
        let err = compact_transcript_for_ai(raw, 24_000).unwrap_err();
        assert!(err.contains("skipped to protect your API quota"));
    }

    #[test]
    fn compaction_samples_head_middle_tail_for_huge_transcripts() {
        let mut big = String::from("OPENING_MARKER ");
        for i in 0..4000 {
            big.push_str(&format!("word{i} "));
        }
        big.push_str("CLOSING_MARKER");
        let res = compact_transcript_for_ai(&big, 4_000).unwrap();
        assert!(res.was_truncated);
        assert!(res.compacted_chars <= 4_000);
        assert!(res.text.contains("OPENING_MARKER"));
        assert!(res.text.contains("CLOSING_MARKER"));
        assert!(res.text.contains("[... middle excerpt ...]"));
    }

    #[test]
    fn daily_guards_enforce_limits_and_cooldown() {
        let mut settings = AppSettings::default();
        settings.gemini_api_key = "test-key".to_string();
        settings.ai_daily_request_limit = 5;
        settings.ai_daily_token_limit = 10_000;

        let mut stats = AiUsageStats::default();
        normalize_usage_day(&mut stats);
        assert!(check_gemini_guards(&settings, &stats, 2_000).is_ok());

        stats.today_requests = 5;
        let req_err = check_gemini_guards(&settings, &stats, 2_000).unwrap_err();
        assert!(req_err.contains("request limit"));

        stats.today_requests = 1;
        stats.today_total_tokens = 9_000;
        let tok_err = check_gemini_guards(&settings, &stats, 2_000).unwrap_err();
        assert!(tok_err.contains("token budget"));

        stats.today_total_tokens = 1_000;
        stats.cooldown_until_epoch = Some(Utc::now().timestamp() + 45);
        let cd_err = check_gemini_guards(&settings, &stats, 2_000).unwrap_err();
        assert!(cd_err.contains("cooldown"));
    }

    #[test]
    fn error_sanitizer_redacts_api_key() {
        let err = sanitize_error_detail(
            r#"{"error":{"message":"Invalid key AIzaSecret123456 for model"}}"#,
            "AIzaSecret123456",
        );
        assert!(!err.contains("AIzaSecret123456"));
        assert!(err.contains("[REDACTED]"));
    }

    #[test]
    fn gemini_response_parser_extracts_steps_and_usage() {
        let payload = json!({
            "steps": [
                {"type": "thought", "signature": "abc"},
                {"type": "model_output", "content": [{"type": "text", "text": "- Bullet 1\n- Bullet 2"}]}
            ],
            "usage": {
                "total_input_tokens": 1200,
                "total_output_tokens": 180,
                "total_thought_tokens": 0,
                "total_cached_tokens": 0
            }
        });
        let txt = extract_gemini_text(&payload);
        assert_eq!(txt, "- Bullet 1\n- Bullet 2");
        let (in_t, out_t, th_t, c_t) = parse_gemini_usage(&payload, 999, &txt);
        assert_eq!((in_t, out_t, th_t, c_t), (1200, 180, 0, 0));
    }

    fn sample_items() -> Vec<VideoItem> {
        vec![
            VideoItem {
                index: 1,
                video_id: "vid11111111".to_string(),
                title: "Rust Async Tokio Tutorial for Beginners".to_string(),
                url: "https://www.youtube.com/watch?v=vid11111111".to_string(),
                channel: "RustDev".to_string(),
                views: Some(150_000),
                likes: None,
                duration: Some(900),
                upload_date: None,
                filesize_approx: None,
                thumbnail_url: None,
                description: Some("Hands-on introduction to async/await and Tokio runtime in Rust.".to_string()),
                media_type: "video".to_string(),
            },
            VideoItem {
                index: 2,
                video_id: "vid22222222".to_string(),
                title: "Rust Q&A Livestream Hangout".to_string(),
                url: "https://www.youtube.com/watch?v=vid22222222".to_string(),
                channel: "RustDev".to_string(),
                views: Some(20_000),
                likes: None,
                duration: Some(3600),
                upload_date: None,
                filesize_approx: None,
                thumbnail_url: None,
                description: None,
                media_type: "stream".to_string(),
            },
            VideoItem {
                index: 3,
                video_id: "vid33333333".to_string(),
                title: "Homemade Pasta Recipe in 10 Minutes".to_string(),
                url: "https://www.youtube.com/watch?v=vid33333333".to_string(),
                channel: "ChefLab".to_string(),
                views: Some(500_000),
                likes: None,
                duration: Some(600),
                upload_date: None,
                filesize_approx: None,
                thumbnail_url: None,
                description: Some("Quick weeknight Italian pasta from scratch.".to_string()),
                media_type: "video".to_string(),
            },
        ]
    }

    #[test]
    fn youtube_query_derivation_strips_filters() {
        let q = derive_youtube_search_query(
            "find me beginner rust async tutorials under 20 minutes, no livestreams -shorts",
        );
        assert!(q.to_lowercase().contains("beginner rust async tutorials"));
        assert!(!q.to_lowercase().contains("under 20"));
        assert!(!q.to_lowercase().contains("livestreams"));
        assert!(!q.to_lowercase().contains("-shorts"));
    }

    #[test]
    fn json_parsers_handle_fenced_output_and_map_indices() {
        let items = sample_items();
        let raw_search = "```json\n{\"matches\":[{\"i\":1,\"s\":96,\"r\":\"Async Rust guide\"},{\"i\":99,\"s\":50,\"r\":\"Out of range\"}],\"themes\":[{\"name\":\"Async Rust\",\"desc\":\"Tokio tutorials\",\"ids\":[1]}]}\n```";
        let (matches, sub_themes) = parse_ai_search_json(raw_search, &items).unwrap();
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].video_id, "vid11111111");
        assert_eq!(matches[0].score, 96);
        assert_eq!(sub_themes.len(), 1);
        assert_eq!(sub_themes[0].name, "Async Rust");

        let raw_themes = "Here is the grouping: {\"themes\":[{\"name\":\"Rust Programming\",\"desc\":\"Tutorials and live Q&A\",\"ids\":[1,2]},{\"name\":\"Cooking\",\"desc\":\"Quick recipes\",\"ids\":[3]}]}";
        let themes = parse_ai_themes_json(raw_themes, &items).unwrap();
        assert_eq!(themes.len(), 2);
        assert_eq!(themes[0].name, "Rust Programming");
        assert_eq!(themes[0].video_ids.len(), 2);

        let expanded = parse_query_expansion_json("{\"queries\":[\"roman concrete engineering\",\"ancient roman architecture documentary\"]}", "fallback");
        assert_eq!(expanded.len(), 2);
        assert_eq!(expanded[0], "roman concrete engineering");
    }

    #[test]
    fn local_smart_search_filters_duration_and_livestreams() {
        let items = sample_items();
        let res = local_smart_search(&items, "rust under 20 min no livestreams", "loaded");
        assert_eq!(res.provider, "local");
        assert_eq!(res.matches.len(), 1);
        assert_eq!(res.matches[0].video_id, "vid11111111");

        // Also matches description snippets even when the keyword isn't in the title.
        let desc_hit = local_smart_search(&items, "italian weeknight", "loaded");
        assert_eq!(desc_hit.matches.len(), 1);
        assert_eq!(desc_hit.matches[0].video_id, "vid33333333");
    }
}
