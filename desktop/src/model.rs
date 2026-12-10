//! Estado central do app (o `vaultAppState` do site), em sinais do Dioxus: cada tela
//! lê só o que usa e re-renderiza só quando aquilo muda.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use dioxus::prelude::*;
use reqwest::Method;
use serde_json::{json, Map, Value};

use crate::api::{self, Category, CwEntry, Episode, Item, LibEvent, Prefs, Progress, ProgressUpsert};
use crate::format::{self, Preview};
use crate::{rt, storage};

pub const WATCHED_RATIO: f64 = 0.9;
pub const RESUME_MAX_RATIO: f64 = 0.95;
pub const STARTED_MIN_RATIO: f64 = 0.03;
pub const AUTO_COMPLETE_MIN_RATIO: f64 = 0.6;

#[derive(Clone, Default)]
pub struct Library {
    pub cats: Vec<Category>,
    pub items: HashMap<String, Rc<Item>>,
    /// chaves por categoria, na ordem do servidor
    pub by_type: Vec<(String, Vec<String>)>,
    pub meta_keys: HashSet<String>,
    /// categoria já revelada (depois disso não volta ao spinner)
    pub ready_types: HashSet<String>,
    pub done: bool,
}

impl Library {
    pub fn get(&self, key: &str) -> Option<Rc<Item>> {
        self.items.get(key).cloned()
    }

    pub fn of_type(&self, kind: &str) -> Vec<Rc<Item>> {
        self.by_type
            .iter()
            .find(|(k, _)| k == kind)
            .map(|(_, keys)| keys.iter().filter_map(|k| self.items.get(k).cloned()).collect())
            .unwrap_or_default()
    }

    pub fn all(&self) -> Vec<Rc<Item>> {
        self.by_type.iter().flat_map(|(_, keys)| keys.iter().filter_map(|k| self.items.get(k).cloned())).collect()
    }

    fn refresh_ready(&mut self) {
        for (kind, keys) in &self.by_type {
            if !self.ready_types.contains(kind) && (self.done || (!keys.is_empty() && keys.iter().all(|k| self.meta_keys.contains(k)))) {
                self.ready_types.insert(kind.clone());
            }
        }
    }

    /// Troca o item inteiro (imutável: os cards comparam pelo ponteiro).
    pub fn patch(&mut self, key: &str, f: impl FnOnce(&mut Item)) {
        if let Some(item) = self.items.get(key) {
            let mut next = (**item).clone();
            f(&mut next);
            self.items.insert(key.to_string(), Rc::new(next));
        }
    }

    pub fn remove(&mut self, key: &str) {
        self.items.remove(key);
        for (_, keys) in self.by_type.iter_mut() {
            keys.retain(|k| k != key);
        }
    }
}

pub static LIBRARY: GlobalSignal<Library> = Signal::global(Library::default);
pub static PROGRESS: GlobalSignal<HashMap<String, Progress>> = Signal::global(HashMap::new);
pub static CW: GlobalSignal<Vec<CwEntry>> = Signal::global(Vec::new);
pub static PREFS: GlobalSignal<Prefs> = Signal::global(|| storage::read("prefs.json").unwrap_or_default());
pub static LOGGED_IN: GlobalSignal<bool> = Signal::global(|| api::token().is_some());
pub static IS_ADMIN: GlobalSignal<bool> = Signal::global(|| false);
pub static TAB: GlobalSignal<String> = Signal::global(|| "all".to_string());
pub static SEARCH: GlobalSignal<String> = Signal::global(String::new);
pub static CATALOG_LOADING: GlobalSignal<bool> = Signal::global(|| true);
/// prévias do card/info (duração + idiomas), por item
pub static PREVIEWS: GlobalSignal<HashMap<String, Preview>> = Signal::global(HashMap::new);

// ── overlays ──────────────────────────────────────────────────────────────────
pub static INFO: GlobalSignal<Option<String>> = Signal::global(|| None);
pub static ADMIN_OPEN: GlobalSignal<bool> = Signal::global(|| false);
pub static IMG_PICKER: GlobalSignal<Option<(String, String)>> = Signal::global(|| None);

// ── avisos ────────────────────────────────────────────────────────────────────
#[derive(Clone, Copy, Debug, PartialEq)]
#[allow(dead_code)]
pub enum Tone {
    Info,
    Success,
    Error,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Toast {
    pub id: u64,
    pub text: String,
    pub tone: Tone,
    pub hiding: bool,
}

pub static TOAST: GlobalSignal<Option<Toast>> = Signal::global(|| None);

pub fn toast(text: impl Into<String>, tone: Tone) {
    let id = fastrand::u64(..);
    *TOAST.write() = Some(Toast { id, text: text.into(), tone, hiding: false });
    spawn_forever(async move {
        rt::sleep(3200).await;
        if let Some(t) = TOAST.write().as_mut().filter(|t| t.id == id) {
            t.hiding = true;
        }
        rt::sleep(450).await;
        if TOAST.peek().as_ref().is_some_and(|t| t.id == id) {
            *TOAST.write() = None;
        }
    });
}

// ── sessão ────────────────────────────────────────────────────────────────────

/// Depois de entrar (ou ao abrir já logado): carrega tudo, na ordem do site.
pub fn load_app() {
    *CATALOG_LOADING.write() = true;
    spawn_forever(async {
        check_admin().await;
    });
    spawn_forever(async {
        // CW e progresso primeiro (rápidos): aparece "Continuar assistindo" antes da biblioteca
        let progress = async { load_progress().await };
        let cw = async { load_continue_watching().await };
        let prefs = async { load_prefs_from_server().await };
        futures_util::join!(progress, cw, prefs);
        load_library().await;
        *CATALOG_LOADING.write() = false;
        crate::remote::connect();
    });
}

pub fn logged_in() {
    *LOGGED_IN.write() = true;
    load_app();
}

pub fn logout() {
    api::set_token(None);
    crate::remote::disconnect();
    crate::player::close_now();
    *LOGGED_IN.write() = false;
    *IS_ADMIN.write() = false;
    *INFO.write() = None;
    *ADMIN_OPEN.write() = false;
    *LIBRARY.write() = Library::default();
    PROGRESS.write().clear();
    CW.write().clear();
}

pub fn on_unauthorized() {
    if *LOGGED_IN.peek() {
        logout();
    }
}

async fn check_admin() {
    // mesma detecção do site: /admin/users só responde para admin
    let ok = api::get::<Value>("/admin/users").await.is_ok();
    if *IS_ADMIN.peek() != ok {
        *IS_ADMIN.write() = ok;
    }
}

// ── biblioteca ────────────────────────────────────────────────────────────────

pub async fn load_library() {
    *LIBRARY.write() = Library::default();
    let mut rx = api::library_stream();
    while let Some(event) = rx.recv().await {
        match event {
            LibEvent::Cats(cats) => LIBRARY.write().cats = cats,
            LibEvent::Basic(list) => {
                let mut lib = LIBRARY.write();
                lib.items.clear();
                lib.by_type.clear();
                for (kind, items) in list {
                    let keys = items.iter().map(|i| i.key.clone()).collect();
                    for item in items {
                        lib.items.insert(item.key.clone(), Rc::new(item));
                    }
                    lib.by_type.push((kind, keys));
                }
                // ordem das categorias = ordem do "cats"
                let order: Vec<String> = lib.cats.iter().map(|c| c.kind.clone()).collect();
                lib.by_type.sort_by_key(|(k, _)| order.iter().position(|o| o == k).unwrap_or(usize::MAX));
            }
            LibEvent::Meta(batch) => {
                let mut lib = LIBRARY.write();
                for (key, meta) in batch {
                    lib.meta_keys.insert(key.clone());
                    lib.patch(&key, |item| {
                        item.poster = meta.poster;
                        item.backdrop = meta.backdrop;
                        item.pt_title = meta.pt_title;
                        item.original_title = meta.original_title;
                        item.use_original_title = meta.use_original_title;
                        item.overview = meta.overview;
                        item.rating = meta.rating;
                        item.year = meta.year;
                        item.genres = meta.genres;
                        item.tags = meta.tags;
                        if let Some(names) = meta.ep_names {
                            for ep in item.episodes.iter_mut() {
                                if let Some(n) = names.get(&ep.url) {
                                    ep.tmdb_name = Some(n.clone());
                                }
                            }
                        }
                    });
                }
                lib.refresh_ready();
            }
            LibEvent::Done => {
                let mut lib = LIBRARY.write();
                lib.done = true;
                lib.refresh_ready();
                break;
            }
        }
    }
}

pub async fn load_progress() {
    if let Ok(map) = api::get::<HashMap<String, Progress>>("/api/progress").await {
        *PROGRESS.write() = map;
    }
}

pub async fn load_continue_watching() {
    if let Ok(list) = api::get::<Vec<CwEntry>>("/api/continue-watching").await {
        *CW.write() = list;
    }
}

/// F5 / Ctrl+R / "↺ Cache": busca tudo de novo (a página em si nunca recarrega).
pub fn refresh_all() {
    if !*LOGGED_IN.peek() {
        return;
    }
    spawn_forever(async {
        futures_util::join!(load_progress(), load_continue_watching(), load_prefs_from_server());
        load_library().await;
    });
}

// ── progresso (porta do progressController/libraryController) ─────────────────

pub fn ratio(p: &Progress) -> f64 {
    if p.duration > 0.0 {
        p.position / p.duration
    } else {
        0.0
    }
}

pub fn is_watched(progress: &HashMap<String, Progress>, url: &str) -> bool {
    progress.get(url).is_some_and(|p| p.duration > 0.0 && ratio(p) > WATCHED_RATIO)
}

pub struct Best {
    pub position: f64,
    pub duration: f64,
    pub episode: Episode,
}

pub fn best_progress_of(item: &Item, progress: &HashMap<String, Progress>) -> Option<Best> {
    let mut best: Option<Best> = None;
    for ep in &item.episodes {
        if let Some(p) = progress.get(&ep.url) {
            let r = ratio(p);
            if p.duration > 0.0 && r > STARTED_MIN_RATIO && r < RESUME_MAX_RATIO && best.as_ref().is_none_or(|b| p.position > b.position) {
                best = Some(Best { position: p.position, duration: p.duration, episode: ep.clone() });
            }
        }
    }
    best
}

pub fn first_unwatched(item: &Item, progress: &HashMap<String, Progress>) -> Option<Episode> {
    item.episodes
        .iter()
        .find(|ep| match progress.get(&ep.url) {
            Some(p) if p.duration > 0.0 => ratio(p) < STARTED_MIN_RATIO,
            _ => true,
        })
        .cloned()
}

pub fn fully_watched(item: &Item, progress: &HashMap<String, Progress>) -> bool {
    !item.episodes.is_empty() && item.episodes.iter().all(|ep| is_watched(progress, &ep.url))
}

pub fn upsert_for(item: &Item, episode: &Episode, position: f64, duration: f64) -> ProgressUpsert {
    ProgressUpsert {
        item_key: item.key.clone(),
        item_title: format::display_title(item),
        item_type: item.kind.clone(),
        item_poster: item.poster.clone(),
        episode_url: episode.url.clone(),
        episode_name: episode.tmdb_name.clone().filter(|n| !n.is_empty()).unwrap_or_else(|| episode.name.clone()),
        position,
        duration,
    }
}

pub async fn toggle_watched(item: Rc<Item>, episode: Episode) {
    let (position, duration) = {
        let progress = PROGRESS.peek();
        let duration = progress.get(&episode.url).map(|p| p.duration).filter(|d| *d > 0.0).unwrap_or(1.0);
        (if is_watched(&progress, &episode.url) { 0.0 } else { duration }, duration)
    };
    if api::save_progress(upsert_for(&item, &episode, position, duration)).await.is_ok() {
        PROGRESS.write().insert(episode.url.clone(), Progress { position, duration });
    }
}

/// Marca/desmarca vários de uma vez (temporada inteira ou série).
pub async fn set_watched(item: Rc<Item>, episodes: Vec<Episode>, watched: bool) {
    let entries: Vec<ProgressUpsert> = {
        let progress = PROGRESS.peek();
        episodes
            .iter()
            .map(|ep| {
                let duration = progress.get(&ep.url).map(|p| p.duration).filter(|d| *d > 0.0).unwrap_or(1.0);
                upsert_for(&item, ep, if watched { duration } else { 0.0 }, duration)
            })
            .collect()
    };
    if api::send_ok(Method::POST, "/api/progress/batch", Some(json!({ "items": entries }))).await.is_ok() {
        let mut progress = PROGRESS.write();
        for e in entries {
            progress.insert(e.episode_url, Progress { position: e.position, duration: e.duration });
        }
    }
}

/// Pulou direto para um episódio: se o anterior passou de 60%, marca os anteriores como vistos.
pub fn auto_complete_previous(episode: &Episode, item: &Rc<Item>) {
    let Some(index) = item.episodes.iter().position(|e| e.url == episode.url) else { return };
    if index == 0 {
        return;
    }
    let previous = &item.episodes[index - 1];
    let ok = PROGRESS.peek().get(&previous.url).is_some_and(|p| p.duration > 0.0 && ratio(p) >= AUTO_COMPLETE_MIN_RATIO);
    if !ok {
        return;
    }
    let mut progress = PROGRESS.write();
    for ep in &item.episodes[..index] {
        let duration = progress.get(&ep.url).map(|p| p.duration).filter(|d| *d > 0.0).unwrap_or(1.0);
        progress.insert(ep.url.clone(), Progress { position: duration, duration });
        api::save_progress_bg(upsert_for(item, ep, duration, duration));
    }
}

pub async fn remove_from_cw(item_key: String, episode_url: String) -> bool {
    let ok = api::send_ok(Method::DELETE, "/api/progress", Some(json!({ "item_key": item_key, "episode_url": episode_url })))
        .await
        .is_ok();
    if ok {
        CW.write().retain(|e| e.episode_url != episode_url);
        PROGRESS.write().remove(&episode_url);
    }
    ok
}

// ── preferências (legenda/áudio): local = cache, servidor = entre aparelhos ─────

thread_local! {
    static PENDING: RefCell<Map<String, Value>> = RefCell::new(Map::new());
    static IN_FLIGHT: RefCell<Map<String, Value>> = RefCell::new(Map::new());
    static PREFS_GEN: RefCell<u64> = const { RefCell::new(0) };
}

pub fn save_prefs(patch: Value) {
    let Value::Object(patch) = patch else { return };
    let merged = {
        let mut current = serde_json::to_value(&*PREFS.peek()).unwrap_or_default();
        if let Value::Object(map) = &mut current {
            for (k, v) in &patch {
                map.insert(k.clone(), v.clone());
            }
        }
        serde_json::from_value::<Prefs>(current).unwrap_or_default()
    };
    storage::write("prefs.json", &merged);
    *PREFS.write() = merged;
    PENDING.with(|p| p.borrow_mut().extend(patch));
    let generation = PREFS_GEN.with(|g| {
        *g.borrow_mut() += 1;
        *g.borrow()
    });
    spawn_forever(async move {
        rt::sleep(400).await;
        if PREFS_GEN.with(|g| *g.borrow()) != generation {
            return;
        }
        let to_send = PENDING.with(|p| std::mem::take(&mut *p.borrow_mut()));
        IN_FLIGHT.with(|f| f.borrow_mut().extend(to_send.clone()));
        let keys: Vec<String> = to_send.keys().cloned().collect();
        let _ = api::send_ok(Method::PUT, "/api/prefs", Some(Value::Object(to_send))).await;
        IN_FLIGHT.with(|f| {
            let pending = PENDING.with(|p| p.borrow().clone());
            for k in keys {
                if !pending.contains_key(&k) {
                    f.borrow_mut().remove(&k);
                }
            }
        });
    });
}

pub async fn load_prefs_from_server() {
    let Ok(Value::Object(server)) = api::get::<Value>("/api/prefs").await else { return };
    let mut current = match serde_json::to_value(&*PREFS.peek()) {
        Ok(Value::Object(m)) => m,
        _ => Map::new(),
    };
    current.extend(server);
    // escolha local ainda não confirmada SEMPRE vence o GET
    IN_FLIGHT.with(|f| current.extend(f.borrow().clone()));
    PENDING.with(|p| current.extend(p.borrow().clone()));
    let prefs: Prefs = serde_json::from_value(Value::Object(current)).unwrap_or_default();
    storage::write("prefs.json", &prefs);
    *PREFS.write() = prefs;
    crate::player::apply_cue_style();
}

// ── prévia (duração + idiomas) ────────────────────────────────────────────────

thread_local! {
    static PREVIEW_LOADING: RefCell<HashSet<String>> = RefCell::new(HashSet::new());
}

fn attr(line: &str, name: &str) -> String {
    let needle = format!("{name}=\"");
    line.find(&needle)
        .and_then(|i| {
            let rest = &line[i + needle.len()..];
            rest.find('"').map(|j| rest[..j].to_string())
        })
        .unwrap_or_default()
}

/// Sonda o 1º episódio sob demanda (hover no card / abrir a info), com cache por item.
pub fn load_preview(item: Rc<Item>) {
    if PREVIEWS.peek().contains_key(&item.key) || PREVIEW_LOADING.with(|l| !l.borrow_mut().insert(item.key.clone())) {
        return;
    }
    spawn_forever(async move {
        let Some(episode) = item.episodes.first().cloned() else { return };
        let mut preview = Preview::default();
        let mut ok = true;
        if item.is_hls() {
            let master_path = format!("/hls{}", episode.url.strip_prefix("/stream").unwrap_or(&episode.url));
            match api::get_text(master_path.clone()).await {
                Ok(master) => {
                    let mut variant = None;
                    let lines: Vec<&str> = master.lines().map(str::trim).collect();
                    for (i, line) in lines.iter().enumerate() {
                        if line.starts_with("#EXT-X-MEDIA:") {
                            let lang = attr(line, "LANGUAGE");
                            let lang = format::normalize_lang(&if lang.is_empty() { attr(line, "NAME") } else { lang });
                            if lang.is_empty() {
                                continue;
                            }
                            if line.contains("TYPE=AUDIO") && !preview.audio_langs.contains(&lang) {
                                preview.audio_langs.push(lang.clone());
                            }
                            if line.contains("TYPE=SUBTITLES") && !preview.sub_langs.contains(&lang) {
                                preview.sub_langs.push(lang);
                            }
                        } else if line.starts_with("#EXT-X-STREAM-INF") && variant.is_none() {
                            if let Some(next) = lines.get(i + 1).filter(|n| !n.starts_with('#') && !n.is_empty()) {
                                variant = Some(next.to_string());
                            }
                        }
                    }
                    let media = match variant {
                        Some(v) => {
                            let v = v.split('?').next().unwrap_or(&v).to_string();
                            let base = master_path.rsplit_once('/').map(|(b, _)| b.to_string()).unwrap_or_default();
                            api::get_text(if v.starts_with('/') { v } else { format!("{base}/{v}") }).await.unwrap_or_default()
                        }
                        None => master,
                    };
                    let total: f64 = media.lines().filter_map(|l| l.strip_prefix("#EXTINF:")).filter_map(|l| l.split(',').next()?.trim().parse::<f64>().ok()).sum();
                    if total > 0.0 {
                        preview.duration = Some(total);
                    }
                }
                Err(_) => ok = false,
            }
            for s in &episode.subtitles {
                let lang = format::normalize_lang(&s.lang);
                if !lang.is_empty() && !preview.sub_langs.contains(&lang) {
                    preview.sub_langs.push(lang);
                }
            }
        } else {
            preview.duration = crate::bridge::probe_duration(crate::player::direct_stream_url(&episode.url)).await;
            for s in &episode.subtitles {
                let lang = format::normalize_lang(&s.lang);
                if !lang.is_empty() && !preview.sub_langs.contains(&lang) {
                    preview.sub_langs.push(lang);
                }
            }
        }
        PREVIEW_LOADING.with(|l| l.borrow_mut().remove(&item.key));
        if ok {
            PREVIEWS.write().insert(item.key.clone(), preview);
        }
    });
}
