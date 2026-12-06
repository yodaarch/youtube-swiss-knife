use crate::models::AppSettings;
use serde_json::{json, Value};
use std::time::Duration;

fn build_prompt(transcript: &str, style: &str) -> String {
    let instruction = match style {
        "study" => "Turn this video transcript into structured study notes with clear headings, key concepts, definitions, and takeaways.",
        "actions" => "Extract the key insights, actionable steps, tools/resources mentioned, and a brief conclusion from this transcript.",
        "fr" => "Résume cette transcription vidéo en français : donne un bref aperçu, les points clés et les noms ou dates importants.",
        "ar" => "لخص نص هذا الفيديو باللغة العربية: قدم نظرة عامة قصيرة، والنقاط الرئيسية، وأهم الأسماء أو التواريخ المذكورة.",
        _ => "Summarize this video transcript concisely. Give a short overview, bullet-point key takeaways, and any notable names, numbers, or dates.",
    };
    let clipped: String = transcript.chars().take(120_000).collect();
    format!("{instruction}\n\n{clipped}")
}

pub async fn summarize_transcript(
    transcript: &str,
    settings: &AppSettings,
    style: &str,
) -> Result<String, String> {
    let trimmed = transcript.trim();
    if trimmed.is_empty() {
        return Err("There is no transcript text to summarize.".to_string());
    }
    let prompt = build_prompt(trimmed, style);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    match settings.ai_provider.to_lowercase().as_str() {
        "gemini" => {
            let key = settings.gemini_api_key.trim();
            if key.is_empty() {
                return Err("Add a Gemini API key in Settings → AI Summary first.".to_string());
            }
            let model = if settings.gemini_model.trim().is_empty() {
                "gemini-3.8-flash"
            } else {
                settings.gemini_model.trim()
            };
            let body = json!({
                "model": model,
                "input": prompt,
            });
            let resp = client
                .post("https://generativelanguage.googleapis.com/v1beta/interactions")
                .header("Content-Type", "application/json")
                .header("x-goog-api-key", key)
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("Could not reach Gemini: {e}"))?;

            if !resp.status().is_success() {
                return Err(format!(
                    "Gemini request failed (HTTP {}). Check your API key, model name, and access.",
                    resp.status().as_u16()
                ));
            }
            let payload: Value = resp.json().await.map_err(|e| e.to_string())?;
            if let Some(text) = payload.get("output_text").and_then(|v| v.as_str()) {
                if !text.trim().is_empty() {
                    return Ok(text.trim().to_string());
                }
            }
            let steps = payload
                .get("steps")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let model_steps: Vec<&Value> = steps
                .iter()
                .filter(|s| s.get("type").and_then(|t| t.as_str()) == Some("model_output"))
                .collect();
            let chosen: Vec<&Value> = if model_steps.is_empty() {
                steps.iter().collect()
            } else {
                model_steps
            };
            let mut parts = Vec::new();
            for step in chosen {
                if let Some(contents) = step.get("content").and_then(|c| c.as_array()) {
                    for part in contents {
                        if part.get("type").and_then(|t| t.as_str()) == Some("text") {
                            if let Some(txt) = part.get("text").and_then(|t| t.as_str()) {
                                parts.push(txt);
                            }
                        }
                    }
                }
            }
            let joined = parts.join("\n").trim().to_string();
            if joined.is_empty() {
                Err("Gemini returned no summary text.".to_string())
            } else {
                Ok(joined)
            }
        }
        "ollama" => {
            let base = if settings.ollama_url.trim().is_empty() {
                "http://localhost:11434"
            } else {
                settings.ollama_url.trim().trim_end_matches('/')
            };
            let model = if settings.ollama_model.trim().is_empty() {
                "llama3.2"
            } else {
                settings.ollama_model.trim()
            };
            let body = json!({
                "model": model,
                "messages": [{"role": "user", "content": prompt}],
                "stream": false
            });
            let resp = client
                .post(format!("{base}/api/chat"))
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("Could not reach Ollama at {base}: {e}"))?;

            if !resp.status().is_success() {
                return Err(format!(
                    "Ollama request failed (HTTP {}). Check that Ollama is running and the model is installed.",
                    resp.status().as_u16()
                ));
            }
            let payload: Value = resp.json().await.map_err(|e| e.to_string())?;
            let text = payload
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(|c| c.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if text.is_empty() {
                Err("Ollama returned no summary text.".to_string())
            } else {
                Ok(text)
            }
        }
        _ => Err("Choose Gemini or Ollama in Settings → AI Summary first.".to_string()),
    }
}
