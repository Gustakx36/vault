//! Player (porta do `PlayerModal` do site). O vídeo em si é o `<video>` do WebView2
//! (+ hls.js); aqui fica a lógica: qual episódio, de onde retomar, progresso, faixas,
//! fim de episódio, próximo episódio e o estado que vai para o controle remoto.

use std::cell::Cell;
use std::rc::Rc;

use dioxus::prelude::*;
use serde_json::{json, Value};

use crate::api::{self, Episode, Item, Progress};
use crate::bridge::{self, js_str};
use crate::format;
use crate::model::{self, INFO, PREFS, PROGRESS, RESUME_MAX_RATIO};
use crate::{proxy, remote, rt};

const PROGRESS_SAVE_MS: u64 = 10_000;
const NEXT_COUNTDOWN: u32 = 10;
pub const FIT_MODES: [(&str, &str); 3] = [("contain", "Normal"), ("cover", "Preencher"), ("fill", "Esticar")];

pub const SUBTITLE_COLORS: [(&str, &str); 6] = [
    ("#e8c84a", "Amarelo"),
    ("#ffffff", "Branco"),
    ("#4ae8d0", "Ciano"),
    ("#4ae87a", "Verde"),
    ("#e8944a", "Laranja"),
    ("#f47fff", "Rosa"),
];

#[derive(Clone, Debug, PartialEq)]
pub struct Track {
    pub lang: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AudioTrack {
    pub index: usize,
    pub lang: String,
    pub label: String,
    pub active: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Level {
    pub index: i64,
    pub label: String,
    pub active: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Menu {
    None,
    Sub,
    Audio,
    Quality,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Transition {
    pub label: String,
    pub done: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct EpEnd {
    pub next: Option<Episode>,
    pub countdown: u32,
    pub movie: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Player {
    pub item: Rc<Item>,
    pub active: Option<String>,
    /// lista de episódios aberta ao lado (player encolhe)
    pub selector: bool,
    pub list_open: bool,
    /// "Selecione um episódio" (série aberta sem episódio escolhido)
    pub placeholder: bool,
    pub ctrl_hidden: bool,
    pub paused: bool,
    pub muted: bool,
    pub loader: bool,
    pub transition: Option<Transition>,
    pub ep_end: Option<EpEnd>,
    pub subs: Vec<Track>,
    pub sub_pref: String,
    pub audios: Vec<AudioTrack>,
    pub levels: Vec<Level>,
    pub menu: Menu,
    pub fit: usize,
    pub fullscreen: bool,
    pub gen: u64,
}

pub static PLAYER: GlobalSignal<Option<Player>> = Signal::global(|| None);

/// Posição atual (atualizada ~1x/s pela página); fora dos sinais para não re-renderizar.
#[derive(Clone, Copy, Default)]
struct Live {
    gen: u64,
    pos: f64,
    dur: f64,
    playing: bool,
    last_emit: f64,
}

thread_local! {
    static LIVE: Cell<Live> = Cell::new(Live::default());
    static GEN: Cell<u64> = const { Cell::new(0) };
    static END_TOKEN: Cell<u64> = const { Cell::new(0) };
}

fn live() -> Live {
    LIVE.with(Cell::get)
}

fn set_live(f: impl FnOnce(&mut Live)) {
    LIVE.with(|l| {
        let mut v = l.get();
        f(&mut v);
        l.set(v);
    });
}

fn next_gen() -> u64 {
    GEN.with(|g| {
        g.set(g.get() + 1);
        g.get()
    })
}

fn current_gen() -> u64 {
    GEN.with(Cell::get)
}

/// MP4/MKV direto do servidor (o `<video>` não manda cabeçalho: o token vai na URL, como no site).
pub fn direct_stream_url(path: &str) -> String {
    format!("{}?token={}", api::url(path), api::enc(&api::token().unwrap_or_default()))
}

fn hls_master(path: &str) -> String {
    proxy::local(&format!("/hls{}", path.strip_prefix("/stream").unwrap_or(path)))
}

pub fn is_open() -> bool {
    PLAYER.peek().is_some()
}

fn with_player(f: impl FnOnce(&mut Player)) {
    if let Some(p) = PLAYER.write().as_mut() {
        f(p);
    }
}

fn episode_of(p: &Player) -> Option<Episode> {
    let url = p.active.as_ref()?;
    p.item.episodes.iter().find(|e| &e.url == url).cloned()
}

// ── abrir / fechar ────────────────────────────────────────────────────────────

/// `episode_url` presente = veio do Continuar Assistindo (ou do controle remoto).
pub fn open(item: Rc<Item>, episode_url: Option<String>, position: Option<f64>) {
    if item.episodes.is_empty() {
        return;
    }
    let multi = item.episodes.len() > 1;
    let from_cw = episode_url.is_some();
    let mut start_url = episode_url;
    let mut start_pos = position.unwrap_or(0.0);
    if !from_cw && multi {
        let progress = PROGRESS.peek();
        if let Some(best) = model::best_progress_of(&item, &progress) {
            start_url = Some(best.episode.url);
            start_pos = best.position;
        } else if let Some(ep) = model::first_unwatched(&item, &progress) {
            start_url = Some(ep.url);
        }
    }
    bridge::lock_scroll(true);
    let pick = if !multi { Some(item.episodes[0].clone()) } else { start_url.as_ref().and_then(|u| item.episodes.iter().find(|e| &e.url == u).cloned()) };
    let pick = if multi && start_url.is_some() && pick.is_none() { Some(item.episodes[0].clone()) } else { pick };
    *PLAYER.write() = Some(Player {
        item: item.clone(),
        active: pick.as_ref().map(|e| e.url.clone()),
        selector: pick.is_none(),
        list_open: pick.is_none(),
        placeholder: pick.is_none(),
        ctrl_hidden: false,
        paused: true,
        muted: false,
        loader: false,
        transition: None,
        ep_end: None,
        subs: Vec::new(),
        sub_pref: "off".into(),
        audios: Vec::new(),
        levels: Vec::new(),
        menu: Menu::None,
        fit: 0,
        fullscreen: false,
        gen: current_gen(),
    });
    *INFO.write() = None;
    apply_cue_style();
    if let Some(ep) = pick {
        play_episode(ep, start_pos);
    }
    emit_state();
}

/// Episódio escolhido na lista lateral.
pub fn play_from_list(episode: Episode) {
    let Some(item) = PLAYER.peek().as_ref().map(|p| p.item.clone()) else { return };
    with_player(|p| {
        if p.placeholder {
            p.placeholder = false;
            p.selector = p.list_open;
        }
    });
    let start = PROGRESS
        .peek()
        .get(&episode.url)
        .filter(|s| s.duration > 0.0 && s.position / s.duration < RESUME_MAX_RATIO)
        .map(|s| s.position)
        .unwrap_or(0.0);
    model::auto_complete_previous(&episode, &item);
    play_episode(episode, start);
}

fn play_episode(episode: Episode, start: f64) {
    if live().dur > 0.0 {
        save_progress(true);
    }
    let gen = next_gen();
    let Some(item) = PLAYER.peek().as_ref().map(|p| p.item.clone()) else { return };
    let prefs_sub = PREFS.peek().sub_lang.clone();
    let hls = item.is_hls();
    let (subs, sub_pref) = if hls {
        (Vec::new(), "off".to_string())
    } else {
        let subs: Vec<Track> = episode.subtitles.iter().map(|s| Track { lang: s.lang.clone(), name: String::new() }).collect();
        // usa a legenda preferida só se este vídeo tiver; senão desligada (sem mexer na preferência)
        let effective = if prefs_sub != "off" && subs.iter().any(|t| t.lang == prefs_sub) { prefs_sub } else { "off".into() };
        (subs, effective)
    };
    with_player(|p| {
        p.gen = gen;
        p.active = Some(episode.url.clone());
        p.ep_end = None;
        p.transition = Some(Transition { label: format::episode_label(&item, &episode), done: false });
        p.subs = subs;
        p.sub_pref = sub_pref.clone();
        p.audios.clear();
        p.levels.clear();
        p.menu = Menu::None;
        p.loader = false;
        p.paused = true;
    });
    LIVE.with(|l| l.set(Live { gen, pos: start, dur: 0.0, playing: false, last_emit: 0.0 }));

    let sidecar: Vec<Value> = if hls {
        Vec::new()
    } else {
        episode
            .subtitles
            .iter()
            .map(|s| json!({ "lang": s.lang, "label": format::language_label(&s.lang), "url": proxy::local(&s.url) }))
            .collect()
    };
    let load = json!({
        "g": gen,
        "kind": if hls { "hls" } else { "mp4" },
        "url": if hls { hls_master(&episode.url) } else { direct_stream_url(&episode.url) },
        "start": start,
        "subs": sidecar,
        "sub": sub_pref,
    });
    bridge::call(&format!("load({load})"));

    if !hls {
        let path = episode.url.clone();
        spawn_forever(async move {
            if let Some(total) = api::stream_size(path).await {
                if current_gen() == gen {
                    bridge::call(&format!("total({gen}, {total})"));
                }
            }
        });
    }
    // progresso a cada 10s enquanto este episódio estiver aberto
    spawn_forever(async move {
        loop {
            rt::sleep(PROGRESS_SAVE_MS).await;
            if current_gen() != gen || !is_open() {
                break;
            }
            save_progress(false);
        }
    });
    // rede de segurança: a transição nunca fica presa
    spawn_forever(async move {
        rt::sleep(30_000).await;
        if current_gen() == gen {
            with_player(|p| p.transition = None);
        }
    });
}

/// Fecha o player. `open_info`: abre a info já (botão X); `skip_info`: volta direto ao
/// catálogo (fechado pelo controle remoto). Sem nenhum dos dois, a info abre depois de
/// recarregar o progresso (igual ao site).
pub fn close(open_info: bool, skip_info: bool) {
    let Some(p) = PLAYER.peek().clone() else { return };
    save_progress(true);
    stop_video(p.fullscreen);
    *PLAYER.write() = None;
    let key = p.item.key.clone();
    if !skip_info && open_info {
        *INFO.write() = Some(key.clone());
        bridge::lock_scroll(true);
    }
    spawn_forever(async move {
        futures_util::join!(model::load_progress(), model::load_continue_watching());
        if !skip_info && !open_info && PLAYER.peek().is_none() {
            *INFO.write() = Some(key);
            bridge::lock_scroll(true);
        }
    });
    emit_state();
}

/// Sai sem salvar nada (logout).
pub fn close_now() {
    if let Some(p) = PLAYER.peek().clone() {
        stop_video(p.fullscreen);
    }
    *PLAYER.write() = None;
}

fn stop_video(fullscreen: bool) {
    next_gen();
    LIVE.with(|l| l.set(Live::default()));
    bridge::call("stop()");
    bridge::lock_scroll(false);
    if fullscreen {
        dioxus::desktop::window().set_fullscreen(false);
    }
}

// ── progresso ─────────────────────────────────────────────────────────────────

fn save_progress(force: bool) {
    let Some(p) = PLAYER.peek().clone() else { return };
    let Some(episode) = episode_of(&p) else { return };
    let l = live();
    if l.gen != p.gen || l.dur <= 0.0 || !l.dur.is_finite() {
        return;
    }
    if !force && (l.pos < 5.0 || l.pos > l.dur - 5.0) {
        return;
    }
    PROGRESS.write().insert(episode.url.clone(), Progress { position: l.pos, duration: l.dur });
    api::save_progress_bg(model::upsert_for(&p.item, &episode, l.pos, l.dur));
}

fn mark_current_watched() {
    let Some(p) = PLAYER.peek().clone() else { return };
    let Some(episode) = episode_of(&p) else { return };
    let l = live();
    let duration = if l.dur > 0.0 { l.dur } else { PROGRESS.peek().get(&episode.url).map(|x| x.duration).filter(|d| *d > 0.0).unwrap_or(1.0) };
    PROGRESS.write().insert(episode.url.clone(), Progress { position: duration, duration });
    api::save_progress_bg(model::upsert_for(&p.item, &episode, duration, duration));
}

// ── fim de episódio ───────────────────────────────────────────────────────────

fn show_end() {
    let Some(p) = PLAYER.peek().clone() else { return };
    let next = p
        .active
        .as_ref()
        .and_then(|url| p.item.episodes.iter().position(|e| &e.url == url))
        .and_then(|i| p.item.episodes.get(i + 1).cloned());
    let gen = p.gen;
    let token = END_TOKEN.with(|t| {
        t.set(t.get() + 1);
        t.get()
    });
    let has_next = next.is_some();
    with_player(|p| {
        p.ctrl_hidden = true;
        p.menu = Menu::None;
        p.ep_end = Some(EpEnd { next, countdown: NEXT_COUNTDOWN, movie: p.item.episodes.len() <= 1 });
    });
    if has_next {
        spawn_forever(async move {
            loop {
                rt::sleep(1000).await;
                if current_gen() != gen || END_TOKEN.with(Cell::get) != token {
                    return;
                }
                let left = {
                    let mut w = PLAYER.write();
                    let Some(end) = w.as_mut().and_then(|p| p.ep_end.as_mut()) else { return };
                    end.countdown = end.countdown.saturating_sub(1);
                    end.countdown
                };
                if left == 0 {
                    go_next();
                    return;
                }
            }
        });
    }
}

pub fn go_next() {
    cancel_countdown();
    let next = PLAYER.peek().as_ref().and_then(|p| p.ep_end.as_ref()).and_then(|e| e.next.clone());
    mark_current_watched();
    with_player(|p| p.ep_end = None);
    if let Some(next) = next {
        play_episode(next, 0.0);
    }
}

/// Reiniciar NÃO marca como visto: zera o progresso.
pub fn restart() {
    let Some(p) = PLAYER.peek().clone() else { return };
    if let Some(episode) = episode_of(&p) {
        let duration = if live().dur > 0.0 { live().dur } else { 1.0 };
        PROGRESS.write().insert(episode.url.clone(), Progress { position: 0.0, duration });
        api::save_progress_bg(model::upsert_for(&p.item, &episode, 0.0, duration));
    }
    cancel_countdown();
    with_player(|p| p.ep_end = None);
    bridge::call("seek(0)");
    bridge::call("play()");
}

/// Cancela a contagem do próximo episódio sem trocar de vídeo.
fn cancel_countdown() {
    END_TOKEN.with(|t| t.set(t.get() + 1));
}

pub fn home() {
    cancel_countdown();
    mark_current_watched();
    with_player(|p| p.ep_end = None);
    close(false, false);
}

// ── eventos da página ─────────────────────────────────────────────────────────

pub fn on_event(kind: &str, msg: &Value) {
    if !is_open() {
        return;
    }
    let gen = msg.get("g").and_then(Value::as_u64);
    let current = PLAYER.peek().as_ref().map(|p| p.gen).unwrap_or(0);
    // evento de um vídeo anterior (troca de episódio no meio)
    if gen.is_some_and(|g| g != current && !matches!(kind, "play" | "pause" | "time")) {
        return;
    }
    let f = |k: &str| msg.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    match kind {
        "ctrl" => {
            let hidden = msg.get("hidden").and_then(Value::as_bool).unwrap_or(false);
            if PLAYER.peek().as_ref().is_some_and(|p| p.ctrl_hidden != hidden || (hidden && p.menu != Menu::None)) {
                with_player(|p| {
                    p.ctrl_hidden = hidden;
                    if hidden {
                        p.menu = Menu::None;
                    }
                });
            }
        }
        "loader" => {
            let v = msg.get("v").and_then(Value::as_bool).unwrap_or(false);
            if PLAYER.peek().as_ref().is_some_and(|p| p.loader != v) {
                with_player(|p| p.loader = v);
                emit_state();
            }
        }
        "started" => {
            with_player(|p| {
                if let Some(t) = p.transition.as_mut() {
                    t.done = true;
                }
            });
            spawn_forever(async move {
                rt::sleep(350).await;
                if PLAYER.peek().as_ref().is_some_and(|p| p.gen == current) {
                    with_player(|p| p.transition = None);
                }
            });
        }
        "time" => {
            if gen != Some(current) {
                return;
            }
            let (pos, dur) = (f("pos"), f("dur"));
            let playing = msg.get("playing").and_then(Value::as_bool).unwrap_or(false);
            set_live(|l| {
                l.gen = current;
                l.pos = pos;
                if dur.is_finite() && dur > 0.0 {
                    l.dur = dur;
                }
                l.playing = playing;
            });
            if (pos.floor() - live().last_emit).abs() >= 3.0 {
                set_live(|l| l.last_emit = pos.floor());
                emit_state();
            }
        }
        "play" | "pause" => {
            if gen != Some(current) {
                return;
            }
            let paused = kind == "pause";
            set_live(|l| {
                l.pos = f("pos");
                if f("dur") > 0.0 {
                    l.dur = f("dur");
                }
                l.playing = !paused;
            });
            with_player(|p| p.paused = paused);
            if paused {
                save_progress(true);
            }
            emit_state();
        }
        "ended" => {
            set_live(|l| {
                if f("dur") > 0.0 {
                    l.dur = f("dur");
                    l.pos = l.dur;
                }
                l.playing = false;
            });
            show_end();
            emit_state();
        }
        "subs" => {
            let tracks: Vec<Track> = msg
                .get("tracks")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .map(|t| Track {
                            lang: t.get("lang").and_then(Value::as_str).unwrap_or("").into(),
                            name: t.get("name").and_then(Value::as_str).unwrap_or("").into(),
                        })
                        .collect()
                })
                .unwrap_or_default();
            let preferred = PREFS.peek().sub_lang.clone();
            let effective = if preferred != "off" && tracks.iter().any(|t| t.lang == preferred) { preferred } else { "off".to_string() };
            bridge::call(&format!("sub({})", js_str(&effective)));
            with_player(|p| {
                p.subs = tracks;
                p.sub_pref = effective;
            });
            emit_state();
        }
        "audios" => {
            let raw = msg.get("tracks").and_then(Value::as_array).cloned().unwrap_or_default();
            let tracks: Vec<AudioTrack> = raw
                .iter()
                .enumerate()
                .map(|(i, t)| {
                    let lang = t.get("lang").and_then(Value::as_str).unwrap_or("").to_string();
                    let name = t.get("name").and_then(Value::as_str).unwrap_or("").to_string();
                    // NAME do ffmpeg é genérico (audio_1): rotula pelo idioma. NAME de verdade
                    // (ex.: "Português (Dublado)", de uma versão do filme) aparece como está.
                    let generic = name.is_empty() || (name.starts_with("audio_") && name[6..].chars().all(|c| c.is_ascii_digit()));
                    let label = if !generic { name } else if !lang.is_empty() { format::language_label(&lang) } else if !name.is_empty() { name } else { format!("Faixa {}", i + 1) };
                    AudioTrack { index: i, lang, label, active: t.get("active").and_then(Value::as_bool).unwrap_or(false) }
                })
                .collect();
            if tracks.len() <= 1 {
                with_player(|p| {
                    p.audios.clear();
                    if p.menu == Menu::Audio {
                        p.menu = Menu::None;
                    }
                });
                return;
            }
            let preferred = PREFS.peek().audio_lang.clone();
            // com versões do filme o mesmo idioma pode aparecer 2x: só troca se a faixa
            // tocando ainda não for do idioma preferido
            if !preferred.is_empty() && !tracks.iter().any(|t| t.active && t.lang == preferred) {
                if let Some(t) = tracks.iter().find(|t| t.lang == preferred) {
                    if !t.active {
                        bridge::call(&format!("audio({})", t.index));
                    }
                }
            }
            with_player(|p| p.audios = tracks);
            emit_state();
        }
        "levels" => {
            let levels = msg.get("levels").and_then(Value::as_array).cloned().unwrap_or_default();
            let auto = msg.get("auto").and_then(Value::as_bool).unwrap_or(true);
            let cur = msg.get("current").and_then(Value::as_i64).unwrap_or(-1);
            let list: Vec<Level> = if levels.len() <= 1 {
                Vec::new()
            } else {
                std::iter::once(Level { index: -1, label: "Auto".into(), active: auto })
                    .chain(levels.iter().map(|l| {
                        let index = l.get("index").and_then(Value::as_i64).unwrap_or(0);
                        Level { index, label: l.get("label").and_then(Value::as_str).unwrap_or("").into(), active: !auto && cur == index }
                    }))
                    .collect()
            };
            with_player(|p| {
                if list.is_empty() && p.menu == Menu::Quality {
                    p.menu = Menu::None;
                }
                p.levels = list;
            });
        }
        "muted" => {
            let v = msg.get("v").and_then(Value::as_bool).unwrap_or(false);
            if PLAYER.peek().as_ref().is_some_and(|p| p.muted != v) {
                with_player(|p| p.muted = v);
            }
        }
        "closemenus" => with_player(|p| p.menu = Menu::None),
        "fs_toggle" => toggle_fullscreen(),
        "fatal" => model::toast("Não foi possível carregar o vídeo", model::Tone::Error),
        _ => {}
    }
}

// ── comandos (botões, teclado, controle remoto) ───────────────────────────────

pub fn toggle_menu(menu: Menu) {
    with_player(|p| p.menu = if p.menu == menu { Menu::None } else { menu });
}

pub fn toggle_list() {
    with_player(|p| {
        if p.list_open {
            p.list_open = false;
            if !p.placeholder {
                p.selector = false;
            }
        } else {
            p.list_open = true;
            p.selector = true;
        }
    });
}

pub fn cycle_fit() {
    with_player(|p| p.fit = (p.fit + 1) % FIT_MODES.len());
}

pub fn set_fullscreen(on: bool) {
    if PLAYER.peek().as_ref().is_some_and(|p| p.fullscreen != on) {
        dioxus::desktop::window().set_fullscreen(on);
        with_player(|p| p.fullscreen = on);
        emit_state();
    }
}

pub fn toggle_fullscreen() {
    let on = PLAYER.peek().as_ref().is_some_and(|p| !p.fullscreen);
    set_fullscreen(on);
}

pub fn set_sub(lang: &str) {
    with_player(|p| {
        p.sub_pref = lang.to_string();
        p.menu = Menu::None;
    });
    model::save_prefs(json!({ "subLang": lang }));
    bridge::call(&format!("sub({})", js_str(lang)));
    emit_state();
}

pub fn set_audio(index: usize) {
    let lang = PLAYER.peek().as_ref().and_then(|p| p.audios.iter().find(|a| a.index == index).map(|a| a.lang.clone()));
    bridge::call(&format!("audio({index})"));
    if let Some(lang) = lang {
        model::save_prefs(json!({ "audioLang": lang }));
    }
    with_player(|p| p.menu = Menu::None);
    emit_state();
}

pub fn set_audio_lang(lang: &str) {
    let index = PLAYER.peek().as_ref().and_then(|p| p.audios.iter().find(|a| a.lang == lang).map(|a| a.index));
    if let Some(i) = index {
        set_audio(i);
    }
}

pub fn set_level(index: i64) {
    bridge::call(&format!("level({index})"));
    with_player(|p| p.menu = Menu::None);
}

/// Prévia ao arrastar o slider (não salva); `commit` grava a preferência.
pub fn preview_cue(size: Option<f64>, pos: Option<f64>) {
    let prefs = PREFS.peek().clone();
    bridge::call(&format!("cue({}, {}, {})", js_str(&prefs.sub_color), size.unwrap_or(prefs.sub_size), pos.unwrap_or(prefs.sub_pos)));
}

pub fn commit_cue(color: Option<String>, size: Option<f64>, pos: Option<f64>) {
    let mut patch = serde_json::Map::new();
    if let Some(c) = color {
        patch.insert("subColor".into(), json!(c));
    }
    if let Some(s) = size {
        patch.insert("subSize".into(), json!(s));
    }
    if let Some(p) = pos {
        patch.insert("subPos".into(), json!(p));
    }
    model::save_prefs(Value::Object(patch));
    apply_cue_style();
    emit_state();
}

pub fn apply_cue_style() {
    let prefs = PREFS.peek().clone();
    bridge::call(&format!("cue({}, {}, {})", js_str(&prefs.sub_color), prefs.sub_size, prefs.sub_pos));
}

pub fn seek(pos: f64) {
    bridge::call(&format!("seek({pos})"));
    set_live(|l| l.pos = pos);
    emit_state();
}

// ── controle remoto ───────────────────────────────────────────────────────────

pub fn host_state() -> Value {
    let p = PLAYER.peek().clone();
    let l = live();
    let prefs = PREFS.peek().clone();
    let episode = p.as_ref().and_then(episode_of);
    json!({
        "playing": p.is_some() && l.playing,
        "position": if p.is_some() { l.pos } else { 0.0 },
        "duration": if p.is_some() { l.dur } else { 0.0 },
        "subtitle": p.as_ref().map(|p| p.sub_pref.clone()).unwrap_or_else(|| "off".into()),
        "audio": p.as_ref().and_then(|p| p.audios.iter().find(|a| a.active).map(|a| a.lang.clone())).unwrap_or_default(),
        "item_key": p.as_ref().map(|p| p.item.key.clone()),
        "item_poster": p.as_ref().and_then(|p| p.item.poster.clone()),
        "episode_url": episode.as_ref().map(|e| e.url.clone()),
        "episode_name": episode.as_ref().map(|e| e.name.clone()).or_else(|| p.as_ref().map(|p| format::display_title(&p.item))),
        "availableSubs": p.as_ref().map(|p| p.subs.iter().map(|t| json!({ "lang": t.lang, "label": if t.name.is_empty() { format::language_label(&t.lang) } else { t.name.clone() } })).collect::<Vec<_>>()).unwrap_or_default(),
        "availableAudios": p.as_ref().map(|p| p.audios.iter().map(|a| json!({ "lang": a.lang, "label": a.label })).collect::<Vec<_>>()).unwrap_or_default(),
        "fullscreen": p.as_ref().is_some_and(|p| p.fullscreen),
        "loading": p.as_ref().is_some_and(|p| p.loader || p.transition.is_some()),
        "subColor": prefs.sub_color,
        "subSize": prefs.sub_size,
        "subPos": prefs.sub_pos,
    })
}

pub fn emit_state() {
    remote::send_state(host_state());
}

pub fn on_remote(cmd: &str, payload: &Value) {
    match cmd {
        "play" => bridge::call("play()"),
        "pause" => bridge::call("pause()"),
        "seek" => {
            if let Some(pos) = payload.get("position").and_then(Value::as_f64).filter(|p| p.is_finite()) {
                seek(pos);
            }
        }
        "set_subtitle" => set_sub(payload.get("lang").and_then(Value::as_str).unwrap_or("off")),
        "set_audio" => set_audio_lang(payload.get("lang").and_then(Value::as_str).unwrap_or("")),
        "open_item" => {
            let key = payload.get("item_key").and_then(Value::as_str).unwrap_or("").to_string();
            let Some(item) = model::LIBRARY.peek().get(&key) else { return };
            let episode_url = payload.get("episode_url").and_then(Value::as_str).map(str::to_string);
            let mut position = payload.get("position").and_then(Value::as_f64).filter(|p| p.is_finite());
            if position.is_none() {
                if let Some(url) = &episode_url {
                    position = PROGRESS
                        .peek()
                        .get(url)
                        .filter(|s| s.duration > 0.0 && s.position / s.duration < RESUME_MAX_RATIO)
                        .map(|s| s.position);
                }
            }
            spawn_forever(async move {
                // legenda/áudio preferidos podem ter mudado em outro aparelho
                model::load_prefs_from_server().await;
                if is_open() {
                    close_now();
                }
                *INFO.write() = None;
                match episode_url {
                    Some(url) => open(item, Some(url), position),
                    None => open(item, None, None),
                }
            });
        }
        "close_player" => {
            if is_open() {
                close(false, true);
            }
        }
        "get_state" => emit_state(),
        "set_volume" => {
            let v = payload.get("volume").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.0, 1.0);
            bridge::call(&format!("volume({v})"));
        }
        "fullscreen" => set_fullscreen(true),
        "exit_fullscreen" => set_fullscreen(false),
        "set_sub_config" => commit_cue(
            payload.get("subColor").and_then(Value::as_str).map(str::to_string),
            payload.get("subSize").and_then(Value::as_f64),
            payload.get("subPos").and_then(Value::as_f64),
        ),
        _ => {}
    }
}
