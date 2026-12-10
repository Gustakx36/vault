//! Tela de informações (porta do `InfoOverlay`): filme (pôster + ficha) ou série/anime
//! (hero fixo, abas de temporada, só a lista de episódios rola, fatos no rodapé).

use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

use dioxus::prelude::*;
use serde::Deserialize;

use crate::api::{self, Episode, Item};
use crate::format;
use crate::model::{self, INFO, LIBRARY, PREVIEWS, PROGRESS, RESUME_MAX_RATIO};
use crate::ui::{mark_icon, svg, BOX, CLOSE, PLAY};
use crate::{player, proxy};

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
struct EpisodeDetail {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    overview: Option<String>,
    #[serde(default)]
    still: Option<String>,
}

#[derive(Deserialize)]
struct EpisodesReply {
    #[serde(default)]
    episodes: HashMap<String, EpisodeDetail>,
}

pub fn close() {
    *INFO.write() = None;
    crate::ui::unlock_if_idle();
    // reflete o que foi marcado como visto aqui
    spawn_forever(async {
        model::load_continue_watching().await;
    });
}

fn type_label(kind: &str) -> Option<&'static str> {
    match kind {
        "filme" => Some("Filme"),
        "anime" => Some("Anime"),
        "serie" => Some("Série"),
        _ => None,
    }
}

struct Fact {
    key: &'static str,
    label: &'static str,
    value: String,
    icon: &'static str,
}

fn facts_grid(facts: &[Fact], extra: &str) -> Element {
    if facts.is_empty() {
        return rsx! {};
    }
    rsx! {
        div { class: "info-facts {extra}", id: "infoFacts",
            for f in facts.iter() {
                div { key: "{f.key}", class: "info-fact",
                    div { class: "info-fact-icon", {svg(16, "none", "currentColor", "2", f.icon)} }
                    div { class: "info-fact-text",
                        div { class: "info-fact-label", "{f.label}" }
                        div { class: "info-fact-value", "{f.value}" }
                    }
                }
            }
        }
    }
}

fn play(item: Rc<Item>, episode_url: Option<String>, position: Option<f64>) {
    *INFO.write() = None;
    player::open(item, episode_url, position);
}

#[component]
pub fn InfoOverlay() -> Element {
    let key = INFO();
    let mut details = use_signal(HashMap::<String, EpisodeDetail>::new);
    let mut active_season = use_signal(|| None::<String>);

    // abriu outro item: limpa e busca os detalhes dos episódios (nomes, sinopses, stills)
    use_effect(move || {
        let key = INFO();
        details.set(HashMap::new());
        active_season.set(None);
        let Some(item) = key.and_then(|k| LIBRARY.peek().get(&k)) else { return };
        model::load_preview(item.clone());
        if item.episodes.len() > 1 {
            let k = item.key.clone();
            spawn(async move {
                if let Ok(reply) = api::get::<EpisodesReply>(format!("/api/episodes?key={}", api::enc(&k))).await {
                    if INFO.peek().as_deref() == Some(k.as_str()) {
                        details.set(reply.episodes);
                    }
                }
            });
        }
    });

    let item = key.as_ref().and_then(|k| LIBRARY.read().get(k));

    let Some(item) = item else {
        return rsx! { div { class: "info-overlay", id: "infoOverlay" } };
    };
    let progress = PROGRESS.read();
    let preview = PREVIEWS.read().get(&item.key).cloned();

    let title = format::display_title(&item);
    let original = item.original_title.clone().filter(|o| !o.is_empty()).unwrap_or_else(|| item.title.clone());
    let show_original = !item.use_original_title && item.pt_title.as_ref().is_some_and(|pt| pt.to_lowercase() != original.to_lowercase());
    let background = proxy::img(&item.backdrop).or_else(|| proxy::img(&item.poster));
    let best = model::best_progress_of(&item, &progress);
    let unwatched = model::first_unwatched(&item, &progress);
    let multi = item.episodes.len() > 1;

    let tags = format::parse_tags(item.tags.as_deref()).or_else(|| preview.as_ref().and_then(format::preview_tags));

    // ── meta (ano · nota · tipo · episódios) ──
    let mut meta: Vec<(String, &'static str)> = Vec::new();
    if let Some(y) = item.year.clone() {
        meta.push((y, "info-meta-text"));
    }
    if let Some(r) = item.rating {
        meta.push((format!("⭐ {r}"), "info-rating"));
    }
    if let Some(t) = type_label(&item.kind) {
        meta.push((t.to_string(), "info-meta-text"));
    }
    if multi {
        meta.push((format::episode_count_summary(&item), "info-meta-text"));
    }
    let meta_el = rsx! {
        for (i, (text, class)) in meta.iter().enumerate() {
            if i > 0 {
                span { class: "info-meta-dot", "·" }
            }
            span { class: "{class}", "{text}" }
        }
        for g in item.genres.iter() {
            span { key: "{g}", class: "info-chip", "{g}" }
        }
    };

    // ── fatos (legendas · gênero · duração · áudio) ──
    let mut facts = Vec::new();
    if let Some(t) = tags.as_ref().filter(|t| !t.legendas.is_empty()) {
        let mut names: Vec<String> = t
            .legendas
            .iter()
            .map(|l| {
                let lower = l.to_lowercase();
                match lower.strip_prefix("leg ") {
                    Some(code) => format::language_label(code.trim()),
                    None => l.clone(),
                }
            })
            .collect();
        names.dedup();
        facts.push(Fact { key: "subs", label: "Legendas", value: names.join(", "), icon: r#"<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 15h5M14 15h4"/>"# });
    }
    if !item.genres.is_empty() {
        facts.push(Fact {
            key: "genre",
            label: "Gênero",
            value: item.genres.join(", "),
            icon: r#"<rect x="2" y="2" width="20" height="20" rx="2"/><path d="M7 2v20M17 2v20M2 12h20M2 7h5M2 17h5M17 7h5M17 17h5"/>"#,
        });
    }
    let saved_duration = item.episodes.first().and_then(|e| progress.get(&e.url)).map(|p| p.duration).filter(|d| *d > 0.0);
    if let Some(d) = preview.as_ref().and_then(|p| p.duration).or(saved_duration) {
        facts.push(Fact {
            key: "duration",
            label: "Duração",
            value: format!("{}{}", format::runtime(d), if multi { " /ep" } else { "" }),
            icon: r#"<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>"#,
        });
    }
    if let Some(a) = tags.as_ref().and_then(|t| t.audiotype.clone()) {
        facts.push(Fact { key: "audio", label: "Áudio", value: a, icon: r#"<path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>"# });
    }

    let close_btn = rsx! {
        button { class: "info-close-btn", id: "infoCloseBtn", onclick: |_| close(), {svg(16, "none", "currentColor", "2.5", CLOSE)} }
    };
    let resume_btn = best.as_ref().map(|b| {
        let (it, url, pos) = (item.clone(), b.episode.url.clone(), b.position);
        rsx! {
            button { class: "info-btn info-btn-resume", onclick: move |_| play(it.clone(), Some(url.clone()), Some(pos)),
                {svg(13, "currentColor", "none", "0", PLAY)} " Continuar"
            }
        }
    });

    if multi {
        // ── SÉRIE / ANIME ──
        let mut seasons: BTreeMap<String, Vec<Episode>> = BTreeMap::new();
        for ep in &item.episodes {
            seasons.entry(ep.season.clone().unwrap_or_default()).or_default().push(ep.clone());
        }
        let keys: Vec<String> = seasons.keys().cloned().collect();
        let multi_season = keys.len() > 1 || (keys.len() == 1 && !keys[0].is_empty());
        let current = active_season().filter(|s| seasons.contains_key(s)).unwrap_or_else(|| keys.first().cloned().unwrap_or_default());
        let season_eps = seasons.get(&current).cloned().unwrap_or_default();
        let all_done = !season_eps.is_empty() && season_eps.iter().all(|e| model::is_watched(&progress, &e.url));
        let noun = if multi_season && !current.is_empty() { "temporada" } else { "série" };

        let play_label = if best.is_some() {
            "Começar do início".to_string()
        } else {
            match unwatched.as_ref() {
                Some(u) if u.url != item.episodes[0].url => format!("Ep {}", item.episodes.iter().position(|e| e.url == u.url).unwrap_or(0) + 1),
                _ => "Assistir".to_string(),
            }
        };
        let target = if best.is_none() { unwatched.clone().unwrap_or_else(|| item.episodes[0].clone()) } else { item.episodes[0].clone() };
        let play_item = item.clone();
        let mark_item = item.clone();
        let mark_eps = season_eps.clone();
        let det = details();

        return rsx! {
            div {
                class: "info-overlay open",
                id: "infoOverlay",
                onclick: |_| close(),
                div { class: "sr-modal", onclick: |e| e.stop_propagation(),
                    div { class: "sr-hero",
                        if let Some(bg) = background.clone() {
                            img { class: "sr-hero-img", src: "{bg}" }
                        }
                        div { class: "sr-hero-fade" }
                        {close_btn}
                        div { class: "sr-hero-titles",
                            h2 { class: "sr-title", "{title}" }
                            if show_original {
                                div { class: "sr-orig", "{original}" }
                            }
                        }
                    }
                    div { class: "sr-head",
                        div { class: "info-meta", {meta_el} }
                        if let Some(o) = item.overview.clone() {
                            p { class: "sr-overview", "{o}" }
                        }
                        div { class: "info-actions", id: "infoActions",
                            {resume_btn}
                            button {
                                class: "info-btn info-btn-play",
                                onclick: move |_| play(play_item.clone(), Some(target.url.clone()), Some(0.0)),
                                {svg(13, "currentColor", "none", "0", PLAY)} " {play_label}"
                            }
                        }
                    }
                    div { class: "sr-seasons",
                        if multi_season {
                            for k in keys.iter() {
                                button {
                                    key: "{k}",
                                    class: if *k == current { "sr-season active" } else { "sr-season" },
                                    onclick: {
                                        let k = k.clone();
                                        move |_| active_season.set(Some(k.clone()))
                                    },
                                    if k.is_empty() { "Sem temporada" } else { "{k}" }
                                }
                            }
                        } else {
                            span { class: "sr-season-label", "Episódios" }
                        }
                        button {
                            class: "ep-mark season-mark",
                            title: if all_done { format!("Marcar {noun} como não vista") } else { format!("Marcar {noun} como vista") },
                            onclick: move |e| {
                                e.stop_propagation();
                                let (it, eps) = (mark_item.clone(), mark_eps.clone());
                                spawn(async move { model::set_watched(it, eps, !all_done).await });
                            },
                            {mark_icon(all_done, 15)}
                        }
                    }
                    div { class: "sr-eps",
                        for (i, ep) in season_eps.iter().enumerate() {
                            SeriesEpisode {
                                key: "{ep.url}",
                                item: crate::ui::catalog::Shared(item.clone()),
                                episode: ep.clone(),
                                index: i,
                                detail: det.get(&ep.url).cloned(),
                                ratio: progress.get(&ep.url).filter(|p| p.duration > 0.0).map(|p| (p.position / p.duration).min(1.0)).unwrap_or(0.0),
                                done: model::is_watched(&progress, &ep.url),
                            }
                        }
                    }
                    {facts_grid(&facts, "sr-facts")}
                }
            }
        };
    }

    // ── FILME ──
    let episode = item.episodes.first().cloned();
    let movie_done = episode.as_ref().is_some_and(|e| model::is_watched(&progress, &e.url));
    let poster = proxy::img(&item.poster);
    let play_item = item.clone();
    let mark_item = item.clone();
    rsx! {
        div {
            class: "info-overlay open",
            id: "infoOverlay",
            onclick: |_| close(),
            div { class: "info-modal", onclick: |e| e.stop_propagation(),
                div { class: "info-bg",
                    if let Some(bg) = background.clone() {
                        img { id: "infoBgImg", class: "info-bg-img", src: "{bg}" }
                    }
                    div { class: "info-bg-fade" }
                }
                {close_btn}
                div { class: "info-main",
                    div { class: "info-body",
                        div { class: "info-img",
                            if let Some(p) = poster {
                                img { id: "infoPosterImg", class: "info-poster", src: "{p}" }
                            } else {
                                div { id: "infoPosterPh", class: "info-poster-ph", {svg(36, "none", "currentColor", "1.5", BOX)} }
                            }
                        }
                        div { class: "info-content",
                            div { class: "info-pt-title", id: "infoPtTitle",
                                "{title}"
                                if let Some(ep) = episode.clone() {
                                    button {
                                        class: "ep-mark info-title-mark",
                                        title: if movie_done { "Marcar como não visto" } else { "Marcar como visto" },
                                        onclick: move |e| {
                                            e.stop_propagation();
                                            let (it, ep) = (mark_item.clone(), ep.clone());
                                            spawn(async move { model::toggle_watched(it, ep).await });
                                        },
                                        {mark_icon(movie_done, 17)}
                                    }
                                }
                            }
                            if show_original {
                                div { class: "info-orig-title", id: "infoOrigTitle", "Título original: " strong { "{original}" } }
                            }
                            div { class: "info-meta", id: "infoMeta", {meta_el} }
                            if let Some(o) = item.overview.clone() {
                                div { class: "info-overview", id: "infoOverview", "{o}" }
                            }
                            div { class: "info-actions", id: "infoActions",
                                {resume_btn}
                                button {
                                    class: "info-btn info-btn-play",
                                    onclick: move |_| play(play_item.clone(), None, None),
                                    {svg(13, "currentColor", "none", "0", PLAY)}
                                    if best.is_some() { " Assistir do início" } else { " Assistir" }
                                }
                            }
                        }
                    }
                    {facts_grid(&facts, "")}
                }
            }
        }
    }
}

#[component]
fn SeriesEpisode(item: crate::ui::catalog::Shared, episode: Episode, index: usize, detail: Option<EpisodeDetail>, ratio: f64, done: bool) -> Element {
    let item = item.0;
    let name = detail
        .as_ref()
        .and_then(|d| d.name.clone())
        .filter(|n| !n.is_empty())
        .or_else(|| episode.tmdb_name.clone().filter(|n| !n.is_empty()))
        .unwrap_or_else(|| episode.name.clone());
    let still = detail.as_ref().and_then(|d| proxy::img(&d.still));
    let overview = detail.as_ref().and_then(|d| d.overview.clone()).filter(|o| !o.is_empty());
    let number = format::episode_number_of(&episode, index + 1);
    let (play_item, play_ep) = (item.clone(), episode.clone());
    let (mark_item, mark_ep) = (item.clone(), episode.clone());
    let pct = format!("width: {}%", (ratio * 100.0).round());
    rsx! {
        div {
            class: if done { "sr-ep watched" } else { "sr-ep" },
            onclick: move |_| {
                let saved = PROGRESS.peek().get(&play_ep.url).copied();
                let start = saved.filter(|s| s.duration > 0.0 && s.position / s.duration < RESUME_MAX_RATIO).map(|s| s.position).unwrap_or(0.0);
                model::auto_complete_previous(&play_ep, &play_item);
                play(play_item.clone(), Some(play_ep.url.clone()), Some(start));
            },
            if let Some(s) = still {
                img { class: "sr-ep-thumb", src: "{s}", loading: "lazy", decoding: "async" }
            } else {
                div { class: "sr-ep-thumb sr-ep-thumb-ph" }
            }
            div { class: "sr-ep-body",
                div { class: "sr-ep-title",
                    span { class: "sr-ep-num", "{number}" }
                    span { class: "sr-ep-name", "{name}" }
                }
                if let Some(o) = overview {
                    div { class: "sr-ep-ov", "{o}" }
                }
                if ratio > 0.0 {
                    div { class: "sr-ep-prog", div { class: "sr-ep-prog-fill", style: "{pct}" } }
                }
            }
            button {
                class: "ep-mark",
                title: if done { "Marcar como não visto" } else { "Marcar como visto" },
                onclick: move |e| {
                    e.stop_propagation();
                    let (it, ep) = (mark_item.clone(), mark_ep.clone());
                    spawn(async move { model::toggle_watched(it, ep).await });
                },
                {mark_icon(done, 14)}
            }
            svg { class: "sr-ep-play", width: "20", height: "20", view_box: "0 0 24 24", fill: "currentColor", path { d: "M8 5v14l11-7z" } }
        }
    }
}
