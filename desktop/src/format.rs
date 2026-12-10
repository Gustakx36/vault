//! Formatação de textos: as mesmas regras de `utils/formatters.ts` e `utils/mediaTags.ts` do site.

use crate::api::{Episode, Item};

/// Número do episódio pelo nome do arquivo (S01E05, 1x05, "05 - Titulo", "05"); a posição
/// na lista não serve quando faltam episódios no começo.
fn episode_number_from_name(name: &str) -> Option<u32> {
    let b = name.as_bytes();
    let digits_at = |i: usize, min: usize, max: usize| -> Option<(u32, usize)> {
        let mut j = i;
        while j < b.len() && b[j].is_ascii_digit() && j - i < max {
            j += 1;
        }
        if j - i < min {
            return None;
        }
        Some((name[i..j].parse().ok()?, j))
    };
    // S01E05
    for i in 0..b.len() {
        if b[i] == b'S' || b[i] == b's' {
            if let Some((_, j)) = digits_at(i + 1, 1, 2) {
                if j < b.len() && (b[j] == b'E' || b[j] == b'e') {
                    if let Some((e, _)) = digits_at(j + 1, 1, 3) {
                        return Some(e);
                    }
                }
            }
        }
    }
    // 1x05
    for i in 0..b.len() {
        if b[i].is_ascii_digit() && (i == 0 || !b[i - 1].is_ascii_digit()) {
            if let Some((_, j)) = digits_at(i, 1, 2) {
                if j < b.len() && (b[j] == b'x' || b[j] == b'X') {
                    if let Some((e, _)) = digits_at(j + 1, 2, 3) {
                        return Some(e);
                    }
                }
            }
        }
    }
    // "05 - Titulo" / "05"
    if let Some((n, j)) = digits_at(0, 1, 3) {
        if j == b.len() || matches!(b[j], b' ' | b'\t' | b'-' | b'.' | b'_') {
            return Some(n);
        }
    }
    None
}

pub fn episode_number_of(episode: &Episode, fallback: usize) -> usize {
    episode_number_from_name(&episode.name).map(|n| n as usize).unwrap_or(fallback)
}

pub fn playback_time(total: f64) -> String {
    let s = if total.is_finite() && total > 0.0 { total as u64 } else { 0 };
    let (h, m, r) = (s / 3600, (s % 3600) / 60, s % 60);
    if h > 0 {
        format!("{h:02}:{m:02}:{r:02}")
    } else {
        format!("{m}:{r:02}")
    }
}

pub fn runtime(total: f64) -> String {
    let minutes = (total / 60.0).round() as u64;
    if minutes < 60 {
        return format!("{minutes}min");
    }
    let (h, rest) = (minutes / 60, minutes % 60);
    if rest > 0 {
        format!("{h}h {rest}min")
    } else {
        format!("{h}h")
    }
}

pub fn language_label(code: &str) -> String {
    let lower = code.to_lowercase();
    let known = match lower.as_str() {
        "por" | "pt" => "Português",
        "pt-br" => "Português (BR)",
        "eng" | "en" => "English",
        "spa" | "es" => "Español",
        "jpn" | "ja" => "日本語",
        "fra" | "fr" => "Français",
        _ => "",
    };
    if known.is_empty() {
        code.to_uppercase()
    } else {
        known.to_string()
    }
}

pub fn display_title(item: &Item) -> String {
    if item.use_original_title {
        if let Some(o) = item.original_title.as_ref().filter(|o| !o.is_empty()) {
            return o.clone();
        }
    }
    item.pt_title.clone().filter(|t| !t.is_empty()).unwrap_or_else(|| item.title.clone())
}

pub fn season_count(item: &Item) -> usize {
    let mut seasons: Vec<&str> = item.episodes.iter().filter_map(|e| e.season.as_deref()).filter(|s| !s.is_empty()).collect();
    seasons.sort_unstable();
    seasons.dedup();
    seasons.len()
}

pub fn episode_count_summary(item: &Item) -> String {
    let seasons = season_count(item);
    if seasons > 0 {
        format!("{seasons} temp · {} ep", item.episodes.len())
    } else {
        format!("{} episódios", item.episodes.len())
    }
}

fn season_digits(season: &str) -> String {
    let d: String = season.chars().filter(char::is_ascii_digit).collect();
    if d.is_empty() {
        season.to_string()
    } else {
        d
    }
}

/// "T1 · EP 3 · Nome" (rótulo do player e da transição).
pub fn episode_label(item: &Item, episode: &Episode) -> String {
    if item.episodes.len() <= 1 {
        let t = display_title(item);
        if !t.is_empty() {
            return t;
        }
        return episode.tmdb_name.clone().unwrap_or_else(|| episode.name.clone());
    }
    let name = episode.tmdb_name.clone().filter(|n| !n.is_empty()).unwrap_or_else(|| episode.name.clone());
    if let Some(season) = episode.season.as_deref().filter(|s| !s.is_empty()) {
        let pos = item.episodes.iter().filter(|e| e.season == episode.season).position(|e| e.url == episode.url).map(|p| p + 1).unwrap_or(1);
        let tag = format!("T{} · EP {}", season_digits(season), episode_number_of(episode, pos));
        return if name.is_empty() { tag } else { format!("{tag} · {name}") };
    }
    match item.episodes.iter().position(|e| e.url == episode.url) {
        Some(idx) => {
            let tag = format!("EP {}", episode_number_of(episode, idx + 1));
            if name.is_empty() {
                tag
            } else {
                format!("{tag} · {name}")
            }
        }
        None => name,
    }
}

/// "T1 · EP 3" do Continuar Assistindo (posição dentro da temporada, como no site).
pub fn cw_episode_tag(item: &Item, episode_url: &str) -> String {
    if item.episodes.len() <= 1 {
        return String::new();
    }
    let Some(idx) = item.episodes.iter().position(|e| e.url == episode_url) else { return String::new() };
    let episode = &item.episodes[idx];
    if let Some(season) = episode.season.as_deref().filter(|s| !s.is_empty()) {
        let pos = item.episodes.iter().filter(|e| e.season == episode.season).position(|e| e.url == episode_url).map(|p| p + 1).unwrap_or(1);
        return format!("T{} · EP {pos}", season_digits(season));
    }
    format!("EP {}", idx + 1)
}

/// Busca sem acento e sem caixa.
pub fn normalize(text: &str) -> String {
    text.chars()
        .flat_map(|c| c.to_lowercase())
        .map(|c| match c {
            'á' | 'à' | 'â' | 'ã' | 'ä' | 'å' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            'ñ' => 'n',
            other => other,
        })
        .collect()
}

// ── tags de áudio/legenda ("Dublado<audio>|Leg EN<legenda>|5.1<audiotype>") ──

#[derive(Clone, Debug, Default, PartialEq)]
pub struct MediaTags {
    pub audio: Option<String>,
    pub legendas: Vec<String>,
    pub audiotype: Option<String>,
}

pub fn parse_tags(tags: Option<&str>) -> Option<MediaTags> {
    let tags = tags?.trim();
    if tags.is_empty() {
        return None;
    }
    let mut parsed = MediaTags::default();
    for part in tags.split('|') {
        let part = part.trim();
        let Some(open) = part.rfind('<') else { continue };
        if !part.ends_with('>') {
            continue;
        }
        let label = part[..open].trim();
        let kind = part[open + 1..part.len() - 1].to_lowercase();
        if label.is_empty() {
            continue;
        }
        match kind.as_str() {
            "audio" if parsed.audio.is_none() => parsed.audio = Some(label.into()),
            "audiotype" if parsed.audiotype.is_none() => parsed.audiotype = Some(label.into()),
            "legenda" if !parsed.legendas.iter().any(|l| l == label) => parsed.legendas.push(label.into()),
            _ => {}
        }
    }
    (parsed.audio.is_some() || !parsed.legendas.is_empty() || parsed.audiotype.is_some()).then_some(parsed)
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Preview {
    pub duration: Option<f64>,
    pub audio_langs: Vec<String>,
    pub sub_langs: Vec<String>,
}

pub fn preview_tags(p: &Preview) -> Option<MediaTags> {
    let audio = if p.audio_langs.iter().any(|l| l == "pt") {
        Some("Dublado".to_string())
    } else if !p.sub_langs.is_empty() {
        Some("Legendado".to_string())
    } else {
        None
    };
    let legendas: Vec<String> = p
        .sub_langs
        .iter()
        .filter(|l| !l.is_empty())
        .map(|l| format!("Leg {}", if l == "pt" { "PT".to_string() } else if l == "en" { "EN".to_string() } else { l.to_uppercase() }))
        .collect();
    (audio.is_some() || !legendas.is_empty()).then_some(MediaTags { audio, legendas, audiotype: None })
}

pub fn normalize_lang(code: &str) -> String {
    let lower = code.to_lowercase();
    if lower.starts_with("pt") || lower == "por" {
        "pt".into()
    } else if lower.starts_with("en") || lower == "eng" {
        "en".into()
    } else {
        lower
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ep(name: &str) -> Episode {
        Episode { name: name.into(), ..Default::default() }
    }

    #[test]
    fn episode_numbers() {
        assert_eq!(episode_number_of(&ep("Show S01E05"), 1), 5);
        assert_eq!(episode_number_of(&ep("show 1x12 nome"), 1), 12);
        assert_eq!(episode_number_of(&ep("07 - Titulo"), 1), 7);
        assert_eq!(episode_number_of(&ep("3"), 9), 3);
        assert_eq!(episode_number_of(&ep("Titulo"), 4), 4);
    }

    #[test]
    fn tags() {
        let t = parse_tags(Some("Dublado<audio>|Leg EN<legenda>|Leg PT<legenda>|5.1<audiotype>")).unwrap();
        assert_eq!(t.audio.as_deref(), Some("Dublado"));
        assert_eq!(t.legendas, vec!["Leg EN", "Leg PT"]);
        assert_eq!(t.audiotype.as_deref(), Some("5.1"));
        assert!(parse_tags(Some("  ")).is_none());
    }

    #[test]
    fn times() {
        assert_eq!(playback_time(65.0), "1:05");
        assert_eq!(playback_time(3725.0), "01:02:05");
        assert_eq!(runtime(5400.0), "1h 30min");
        assert_eq!(normalize("Ação"), "acao");
    }
}
