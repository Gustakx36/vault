//! Catálogo (porta do `CatalogSections`, `MediaCard` e `ContinueWatchingRow`).

use std::rc::Rc;

use dioxus::prelude::*;

use crate::api::{CwEntry, Item};
use crate::format::{self, Preview};
use crate::model::{self, CATALOG_LOADING, CW, INFO, LIBRARY, LOGGED_IN, PREVIEWS, PROGRESS, SEARCH, TAB};
use crate::ui::{dialog, svg, BOX, EYE};
use crate::{bridge, player, proxy, rt};

const HOLD_TO_DELETE_MS: u64 = 500;

/// Item como prop: compara pelo ponteiro (barato), não pelo conteúdo.
#[derive(Clone)]
pub struct Shared(pub Rc<Item>);

impl PartialEq for Shared {
    fn eq(&self, other: &Self) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }
}

pub fn open_info(key: &str) {
    *INFO.write() = Some(key.to_string());
    bridge::lock_scroll(true);
}

fn loading(label: &str) -> Element {
    rsx! {
        if !label.is_empty() {
            div { class: "section-title", "{label}" }
        }
        div { class: "loading", div { class: "spinner" } }
    }
}

#[component]
pub fn Catalog() -> Element {
    let logged = LOGGED_IN();
    let lib = LIBRARY.read();
    let progress = PROGRESS.read();
    let cw = CW.read();
    let previews = PREVIEWS.read();
    let tab = TAB();
    let search = SEARCH();
    let busy = CATALOG_LOADING();

    if !logged || (busy && lib.items.is_empty() && cw.is_empty()) {
        return rsx! {
            main { id: "main",
                div { class: "loading", div { class: "spinner" } "Carregando..." }
            }
        };
    }

    let query = format::normalize(&search);
    let search_lower = search.to_lowercase();
    let mut seen = std::collections::HashSet::new();
    let cw_entries: Vec<CwEntry> = cw
        .iter()
        .filter(|e| (tab == "all" || e.item_type == tab) && (query.is_empty() || e.item_title.to_lowercase().contains(&search_lower)))
        .filter(|e| seen.insert(e.item_key.clone()))
        .cloned()
        .collect();
    let cw_ready = cw_entries.iter().all(|e| lib.get(&e.item_key).is_some_and(|i| i.backdrop.is_some() || i.poster.is_some()));

    struct Section {
        kind: String,
        label: String,
        ready: bool,
        unwatched: Vec<Rc<Item>>,
        watched: Vec<Rc<Item>>,
        total: usize,
    }
    let mut sections = Vec::new();
    for cat in &lib.cats {
        if tab != "all" && tab != cat.kind {
            continue;
        }
        let all = lib.of_type(&cat.kind);
        if all.is_empty() {
            continue;
        }
        let label = cat.label.to_uppercase();
        if !lib.ready_types.contains(&cat.kind) {
            sections.push(Section { kind: cat.kind.clone(), label, ready: false, unwatched: vec![], watched: vec![], total: 0 });
            continue;
        }
        let mut items: Vec<(String, Rc<Item>)> = all
            .into_iter()
            .filter(|i| query.is_empty() || format::normalize(&i.title).contains(&query) || format::normalize(i.pt_title.as_deref().unwrap_or("")).contains(&query))
            .map(|i| (format::normalize(&format::display_title(&i)), i))
            .collect();
        if items.is_empty() {
            continue;
        }
        items.sort_by(|a, b| a.0.cmp(&b.0));
        let total = items.len();
        let (watched, unwatched): (Vec<Rc<Item>>, Vec<Rc<Item>>) = items.into_iter().map(|(_, i)| i).partition(|i| model::fully_watched(i, &progress));
        sections.push(Section { kind: cat.kind.clone(), label, ready: true, unwatched, watched, total });
    }

    let card = |item: &Rc<Item>| {
        let best = model::best_progress_of(item, &progress);
        let watched_count = if item.episodes.len() > 1 { item.episodes.iter().filter(|e| model::is_watched(&progress, &e.url)).count() } else { 0 };
        rsx! {
            MediaCard {
                key: "{item.key}",
                item: Shared(item.clone()),
                progress: best.map(|b| (b.position / b.duration).min(1.0)).unwrap_or(0.0),
                watched: model::fully_watched(item, &progress),
                watched_count,
                preview: previews.get(&item.key).cloned(),
            }
        }
    };

    let nothing = sections.is_empty() && cw_entries.is_empty();
    rsx! {
        main { id: "main",
            if !cw_entries.is_empty() {
                div { class: "section-title", "CONTINUAR ASSISTINDO" }
                if cw_ready {
                    div { class: "cw-row-wrap",
                        div { class: "cw-row", id: "cwRow",
                            for e in cw_entries.iter() {
                                CwCard { key: "{e.episode_url}", entry: e.clone(), item: lib.get(&e.item_key).map(Shared) }
                            }
                        }
                    }
                } else {
                    {loading("")}
                }
            }
            for s in sections.iter() {
                if !s.ready {
                    div { key: "{s.kind}", {loading(&s.label)} }
                } else {
                    div { key: "{s.kind}",
                        div { class: "section-title", "{s.label} — {s.total}" }
                        div { class: "grid",
                            for i in s.unwatched.iter() {
                                {card(i)}
                            }
                            if !s.unwatched.is_empty() && !s.watched.is_empty() {
                                div { class: "watched-divider", "Assistidos" }
                            }
                            for i in s.watched.iter() {
                                {card(i)}
                            }
                        }
                    }
                }
            }
            if nothing {
                div { class: "loading", "Nenhum resultado encontrado." }
            }
        }
    }
}

fn chips(tags: Option<&str>, episodes: usize, preview: Option<&Preview>) -> Element {
    let tagged = format::parse_tags(tags).or_else(|| preview.and_then(format::preview_tags));
    let duration = preview.and_then(|p| p.duration);
    if duration.is_none() && tagged.is_none() {
        return rsx! {};
    }
    let tagged = tagged.unwrap_or_default();
    rsx! {
        div { class: "card-expand-chips",
            if let Some(d) = duration {
                span { class: "chip chip-accent", "{format::runtime(d)}" if episodes > 1 { " /ep" } }
            }
            if let Some(a) = tagged.audio.clone() {
                span { class: "chip", "{a}" }
            }
            for l in tagged.legendas.iter() {
                span { key: "{l}", class: "chip chip-sub", "{l}" }
            }
        }
    }
}

#[component]
fn MediaCard(item: Shared, progress: f64, watched: bool, watched_count: usize, preview: Option<Preview>) -> Element {
    let item = item.0;
    let mut failed = use_signal(|| false);
    let title = format::display_title(&item);
    let poster = proxy::img(&item.poster).filter(|_| !failed());
    let episodes = item.episodes.len();
    let key = item.key.clone();
    let hover_item = item.clone();
    rsx! {
        div {
            class: if watched { "card watched" } else { "card" },
            tabindex: "0",
            onclick: move |_| open_info(&key),
            onmouseenter: move |_| model::load_preview(hover_item.clone()),
            div { class: "card-poster-wrap",
                if let Some(src) = poster.clone() {
                    img { class: "card-poster", src: "{src}", alt: "{title}", loading: "lazy", decoding: "async", onerror: move |_| failed.set(true) }
                }
                div { class: "card-poster-placeholder", style: if poster.is_some() { "display:none" } else { "" },
                    {svg(32, "none", "currentColor", "1.5", BOX)}
                    span { "{title}" }
                }
                if watched {
                    div { class: "card-watched", title: "Assistido", {svg(13, "none", "currentColor", "2", EYE)} }
                }
                if progress > 0.0 {
                    div { class: "card-prog",
                        div { class: "card-prog-fill", style: format!("width: {:.1}%", progress * 100.0) }
                    }
                }
            }
            div { class: "badge", "{item.kind.to_uppercase()}" }
            div { class: "card-expand",
                div { class: "card-expand-title", "{title}" }
                {chips(item.tags.as_deref(), episodes, preview.as_ref())}
                if let Some(o) = item.overview.clone() {
                    div { class: "card-expand-synopsis", "{o}" }
                }
            }
            div { class: "card-info",
                div { class: "card-title",
                    span { class: if item.is_hls() { "fmt-dot fmt-hls" } else { "fmt-dot fmt-mp4" }, title: if item.is_hls() { "HLS" } else { "MP4" } }
                    span { class: "card-title-text", "{title}" }
                }
                if episodes > 1 && watched_count != episodes {
                    div { class: "card-meta",
                        "{format::episode_count_summary(&item)} "
                        if watched_count > 0 {
                            span { class: "card-meta-eye", {svg(10, "none", "currentColor", "2.5", EYE)} "{watched_count}/{episodes}" }
                        }
                    }
                }
            }
        }
    }
}

#[component]
fn CwCard(entry: CwEntry, item: Option<Shared>) -> Element {
    let mut removing = use_signal(|| false);
    let mut hold = use_signal(|| 0u64);
    let mut held = use_signal(|| false);
    let item = item.map(|s| s.0);
    let position = entry.position.unwrap_or(0.0);
    let duration = entry.duration.unwrap_or(0.0);
    let ratio = if duration > 0.0 { (position / duration).min(1.0) } else { 0.0 };
    let backdrop = item.as_ref().and_then(|i| proxy::img(&i.backdrop));
    let poster = item.as_ref().and_then(|i| proxy::img(&i.poster)).or_else(|| proxy::img(&entry.item_poster));
    let image = backdrop.clone().or(poster.clone());
    let title = item.as_ref().map(|i| format::display_title(i)).unwrap_or_else(|| entry.item_title.clone());
    let tag = item.as_ref().map(|i| format::cw_episode_tag(i, &entry.episode_url)).unwrap_or_default();
    let ep_name = item
        .as_ref()
        .filter(|i| i.episodes.len() > 1)
        .map(|i| {
            i.episodes
                .iter()
                .find(|e| e.url == entry.episode_url)
                .map(|e| e.tmdb_name.clone().filter(|n| !n.is_empty()).unwrap_or_else(|| e.name.clone()))
                .unwrap_or_else(|| entry.episode_name.clone())
        })
        .unwrap_or_default();
    let remaining = format::playback_time(duration - position);

    let delete = {
        let entry = entry.clone();
        move || {
            let (key, url) = (entry.item_key.clone(), entry.episode_url.clone());
            spawn(async move {
                removing.set(true);
                rt::sleep(250).await;
                if !model::remove_from_cw(key, url).await {
                    removing.set(false);
                }
            });
        }
    };
    let confirm_delete = {
        let title = title.clone();
        let delete = delete.clone();
        move || {
            let title = title.clone();
            let delete = delete.clone();
            spawn(async move {
                if dialog::confirm("Remover de Continuar Assistindo?", title, "Remover", true).await {
                    delete();
                }
            });
        }
    };
    let open = {
        let entry = entry.clone();
        let item = item.clone();
        move || {
            if let Some(item) = item.clone() {
                player::open(item, Some(entry.episode_url.clone()), Some(position));
            }
        }
    };
    let mut fallback = use_signal(|| false);
    let shown = if fallback() { poster.clone() } else { image.clone() };

    rsx! {
        div {
            class: if removing() { "cw-card cw-removing" } else { "cw-card" },
            onpointerdown: {
                let confirm_delete = confirm_delete.clone();
                move |_| {
                    held.set(false);
                    let g = *hold.peek() + 1;
                    hold.set(g);
                    let confirm_delete = confirm_delete.clone();
                    spawn(async move {
                        rt::sleep(HOLD_TO_DELETE_MS).await;
                        if *hold.peek() == g {
                            held.set(true);
                            confirm_delete();
                        }
                    });
                }
            },
            onpointerup: move |_| {
                let n = *hold.peek() + 1;
                hold.set(n);
            },
            onpointerleave: move |_| {
                let n = *hold.peek() + 1;
                hold.set(n);
            },
            onclick: {
                let open = open.clone();
                move |_| {
                    if *held.peek() {
                        held.set(false);
                        return;
                    }
                    open();
                }
            },
            div { class: "cw-poster-wrap",
                if let Some(src) = shown {
                    img {
                        class: "cw-poster",
                        src: "{src}",
                        alt: "{entry.item_title}",
                        loading: "lazy",
                        onerror: move |_| fallback.set(true),
                    }
                } else {
                    div { class: "cw-poster", style: "display:flex;align-items:center;justify-content:center;color:var(--muted)",
                        {svg(28, "none", "currentColor", "1.5", BOX)}
                    }
                }
                button {
                    class: "cw-del",
                    title: "Remover e limpar progresso",
                    onpointerdown: move |e| e.stop_propagation(),
                    onclick: {
                        let delete = delete.clone();
                        move |e: MouseEvent| {
                            e.stop_propagation();
                            delete();
                        }
                    },
                    {svg(13, "none", "currentColor", "2", r#"<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6h14z"/>"#)}
                }
                div { class: "cw-prog",
                    div { class: "cw-prog-fill", style: format!("width: {:.1}%", ratio * 100.0) }
                }
            }
            div { class: "cw-info",
                div { class: "cw-title", "{title}" }
                if !tag.is_empty() {
                    div { class: "cw-ep-tag", "{tag}" }
                }
                if !ep_name.is_empty() {
                    div { class: "cw-ep-name", "{ep_name}" }
                }
                div { class: "cw-time", "{remaining} restantes" }
            }
        }
    }
}
