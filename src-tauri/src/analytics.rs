use crate::models::{AnalyticsSummary, KeywordCount, VideoItem};
use regex::Regex;
use std::collections::{HashMap, HashSet};

pub fn summarize(items: &[VideoItem]) -> AnalyticsSummary {
    let stopwords: HashSet<&str> = [
        "the", "and", "for", "with", "that", "this", "from", "your", "have", "what", "how",
        "why", "who", "are", "was", "not", "but", "you", "all", "can", "les", "des", "une",
        "pour", "dans", "que", "qui", "sur", "pas", "plus", "avec", "est", "son", "ses", "aux",
        "par", "tout", "mais", "comme", "nous", "vous", "official", "video", "full",
    ]
    .into_iter()
    .collect();

    let mut views: Vec<u64> = items.iter().filter_map(|i| i.views).collect();
    let durations: Vec<u64> = items.iter().filter_map(|i| i.duration).collect();
    let word_re = Regex::new(r"[\p{L}\p{N}']+").unwrap();
    let mut counts: HashMap<String, usize> = HashMap::new();

    for item in items {
        for m in word_re.find_iter(&item.title.to_lowercase()) {
            let w = m.as_str();
            if w.chars().count() > 2 && !stopwords.contains(w) {
                *counts.entry(w.to_string()).or_insert(0) += 1;
            }
        }
    }

    let mut top_keywords: Vec<KeywordCount> = counts
        .into_iter()
        .map(|(word, count)| KeywordCount { word, count })
        .collect();
    top_keywords.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.word.cmp(&b.word)));
    top_keywords.truncate(15);

    let total_views: u64 = views.iter().sum();
    let average_views = if views.is_empty() {
        None
    } else {
        Some(total_views as f64 / views.len() as f64)
    };
    let median_views = if views.is_empty() {
        None
    } else {
        views.sort_unstable();
        let mid = views.len() / 2;
        if views.len() % 2 == 1 {
            Some(views[mid] as f64)
        } else {
            Some((views[mid - 1] + views[mid]) as f64 / 2.0)
        }
    };

    let total_watch_seconds: u64 = durations.iter().sum();
    let average_duration = if durations.is_empty() {
        None
    } else {
        Some(total_watch_seconds as f64 / durations.len() as f64)
    };

    AnalyticsSummary {
        count: items.len(),
        total_views,
        average_views,
        median_views,
        total_watch_seconds,
        average_duration,
        top_keywords,
    }
}
