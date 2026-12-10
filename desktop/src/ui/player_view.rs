//! Tela do player (marcação do `PlayerModal`). O `<video>` e os elementos que mudam a cada
//! frame (barra, tempo, buffer, velocidade, OSD, volume) ficam SEMPRE no DOM e com atributos
//! fixos: quem mexe neles é a ponte JS, sem re-render.

use dioxus::prelude::*;

use crate::api::Episode;
use crate::format;
use crate::model::{self, PREFS, PROGRESS};
use crate::player::{self, Menu, FIT_MODES, PLAYER, SUBTITLE_COLORS};
use crate::ui::{mark_icon, svg, CLOSE, PAUSE, PLAY};
use crate::{bridge, proxy};

const BACK10: &str = r#"<path d="M11.99 5V1l-5 5 5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6h-2c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/><text x="12" y="15.5" text-anchor="middle" font-size="4.5" font-family="sans-serif" fill="currentColor">10</text>"#;
const FWD10: &str = r#"<path d="M12.01 5V1l5 5-5 5V7c-3.31 0-6 2.69-6 6s2.69 6 6 6 6-2.69 6-6h2c0 4.42-3.58 8-8 8s-8-3.58-8-8 3.58-8 8-8z"/><text x="12" y="15.5" text-anchor="middle" font-size="4.5" font-family="sans-serif" fill="currentColor">10</text>"#;

#[component]
pub fn PlayerView() -> Element {
    let state = PLAYER.read().clone();
    let open = state.is_some();
    let prefs = PREFS.read().clone();

    let (title, ep_label, multi, menu, wrap_class) = match &state {
        Some(p) => {
            let active = p.active.as_ref().and_then(|u| p.item.episodes.iter().find(|e| &e.url == u));
            let mut class = String::from("player-wrap");
            if p.ctrl_hidden {
                class.push_str(" ctrl-hidden");
            }
            if p.selector || p.list_open {
                class.push_str(" selector-mode");
            }
            if p.fullscreen {
                class.push_str(" native-fs");
            }
            (
                format::display_title(&p.item),
                active.map(|e| format::episode_label(&p.item, e)).unwrap_or_default(),
                p.item.episodes.len() > 1,
                p.menu,
                class,
            )
        }
        None => (String::new(), String::new(), false, Menu::None, "player-wrap".to_string()),
    };
    let p = state.clone();
    let paused = p.as_ref().is_none_or(|p| p.paused);
    let muted = p.as_ref().is_some_and(|p| p.muted);
    let fit = p.as_ref().map(|p| p.fit).unwrap_or(0);
    let placeholder = p.as_ref().is_some_and(|p| p.placeholder);
    let list_open = p.as_ref().is_some_and(|p| p.list_open);
    let loader = p.as_ref().is_some_and(|p| p.loader);
    let transition = p.as_ref().and_then(|p| p.transition.clone());
    let ep_end = p.as_ref().and_then(|p| p.ep_end.clone());
    let subs = p.as_ref().map(|p| p.subs.clone()).unwrap_or_default();
    let sub_pref = p.as_ref().map(|p| p.sub_pref.clone()).unwrap_or_else(|| "off".into());
    let audios = p.as_ref().map(|p| p.audios.clone()).unwrap_or_default();
    let levels = p.as_ref().map(|p| p.levels.clone()).unwrap_or_default();
    let poster = p.as_ref().and_then(|p| proxy::img(&p.item.poster));
    let block = transition.is_some() || ep_end.is_some();
    let (fit_id, fit_label) = FIT_MODES[fit];

    rsx! {
        div { class: if open { "modal-overlay open" } else { "modal-overlay" }, id: "modalOverlay",
            div { class: "modal",
                div { class: "modal-header",
                    span { class: "modal-title", id: "modalTitle", "{title}" }
                    button { class: "modal-close", id: "modalClose", onclick: |_| player::close(false, false), {svg(18, "none", "currentColor", "2", CLOSE)} }
                }
                div {
                    class: "{wrap_class}",
                    id: "playerWrap",
                    "data-menu": if menu != Menu::None { "1" } else { "0" },
                    "data-block": if block { "1" } else { "0" },
                    "data-end": if ep_end.is_some() { "1" } else { "0" },
                    video { id: "player", preload: "metadata", playsinline: true, style: "object-fit: {fit_id}" }

                    // seletor de episódio (séries/animes)
                    div { class: if placeholder { "player-placeholder" } else { "player-placeholder hidden" }, id: "playerPlaceholder",
                        if let Some(src) = poster {
                            img { class: "placeholder-bg", id: "placeholderBg", src: "{src}" }
                        }
                        div { class: "placeholder-msg",
                            div { class: "placeholder-icon", {svg(28, "currentColor", "none", "0", PLAY)} }
                            "Selecione um episódio"
                        }
                    }

                    // OSD de volume/seek (texto e visibilidade pela ponte)
                    div { class: "player-osd", id: "playerOSD" }

                    div { class: if loader { "player-loader visible" } else { "player-loader" }, id: "playerLoader",
                        div { class: "player-loader-bar" }
                    }

                    div {
                        class: match &transition {
                            Some(t) if t.done => "ep-transition visible done",
                            Some(_) => "ep-transition visible",
                            None => "ep-transition",
                        },
                        id: "epTransition",
                        div { class: "ep-transition-name", id: "epTransitionName", {transition.as_ref().map(|t| t.label.clone()).unwrap_or_default()} }
                        div { class: "ep-transition-track", div { class: "ep-transition-fill", id: "epTransitionFill" } }
                    }

                    // fim do episódio: próximo / reiniciar / tela inicial
                    div { class: if ep_end.is_some() { "ep-end visible" } else { "ep-end" }, id: "epEnd",
                        if let Some(end) = ep_end.clone() {
                            div { class: "ep-end-title", id: "epEndTitle", if end.movie { "Filme finalizado" } else { "Episódio finalizado" } }
                            div { class: "ep-end-btns",
                                if end.next.is_some() {
                                    button {
                                        class: "info-btn info-btn-play",
                                        id: "epEndNext",
                                        onclick: |e| {
                                            e.stop_propagation();
                                            player::go_next();
                                        },
                                        "Próximo episódio ({end.countdown})"
                                    }
                                }
                                button {
                                    class: "info-btn info-btn-resume",
                                    id: "epEndRestart",
                                    onclick: |e| {
                                        e.stop_propagation();
                                        player::restart();
                                    },
                                    if end.movie { "Reiniciar filme" } else { "Reiniciar episódio" }
                                }
                                button {
                                    class: "info-btn info-btn-resume",
                                    id: "epEndHome",
                                    onclick: |e| {
                                        e.stop_propagation();
                                        player::home();
                                    },
                                    "Tela inicial"
                                }
                            }
                        }
                    }

                    // controles centrais (janela estreita)
                    div { class: "mobile-center-ctrl", id: "mobileCenterCtrl",
                        button { class: "mob-seek-btn", onclick: |_| bridge::call("seekBy(-10)"), {svg(26, "currentColor", "none", "0", BACK10)} }
                        button { class: "mob-pp-btn", onclick: |_| bridge::call("toggle()"),
                            if paused { {svg(28, "currentColor", "none", "0", PLAY)} } else { {svg(28, "currentColor", "none", "0", PAUSE)} }
                        }
                        button { class: "mob-seek-btn", onclick: |_| bridge::call("seekBy(10)"), {svg(26, "currentColor", "none", "0", FWD10)} }
                    }

                    div { class: "player-top-btns",
                        button {
                            class: "player-fit-btn",
                            id: "btnPlayerFit",
                            title: "{fit_label}",
                            onclick: |e| {
                                e.stop_propagation();
                                player::cycle_fit();
                            },
                            {svg(18, "none", "currentColor", "1.8", r#"<rect x="2" y="5" width="20" height="14" rx="1.5"/>"#)}
                        }
                        button { class: "player-close-btn", id: "btnPlayerClose", title: "Fechar", onclick: |_| player::close(true, false),
                            {svg(16, "none", "currentColor", "2.5", CLOSE)}
                        }
                    }

                    div { class: "player-controls", id: "playerControls",
                        div { class: "player-prog-wrap",
                            div { class: "player-buffered", id: "progBuffered", style: "transform: scaleX(0)" }
                            div { class: "player-played", id: "progPlayed", style: "transform: scaleX(0)" }
                            input { r#type: "range", class: "player-seek", id: "playerSeek", min: "0", max: "1000", step: "1", value: "0" }
                        }
                        div { class: "player-row",
                            button { class: "pbtn", id: "btnPlay", onclick: |_| bridge::call("toggle()"),
                                if paused { {svg(22, "currentColor", "none", "0", PLAY)} } else { {svg(22, "currentColor", "none", "0", PAUSE)} }
                            }
                            button { class: "pbtn", id: "btnBack", onclick: |_| bridge::call("seekBy(-10)"), {svg(20, "currentColor", "none", "0", BACK10)} }
                            button { class: "pbtn", id: "btnFwd", onclick: |_| bridge::call("seekBy(10)"), {svg(20, "currentColor", "none", "0", FWD10)} }
                            span { class: "player-time", id: "playerTime", "0:00 / 0:00" }
                            div { class: "player-center",
                                div { class: "player-center-row",
                                    span { class: "player-ep-name", id: "playerEpName", "{ep_label}" }
                                    span { class: "player-buf-dot", id: "playerBufInfo" }
                                }
                                div { class: "player-dl-speed", id: "playerDlSpeed" }
                            }

                            // episódios (só séries/animes)
                            button {
                                class: format!("pbtn{}{}", if multi { "" } else { " hidden" }, if list_open { " active" } else { "" }),
                                id: "btnEpList",
                                title: "Episódios",
                                onclick: |_| player::toggle_list(),
                                {svg(18, "currentColor", "none", "0", r#"<path d="M3 5h2V3c-1.1 0-2 .9-2 2zm0 8h2v-2H3v2zm4 8h2v-2H7v2zm-4-4h2v-2H3v2zm10-16H7v2h6V1zm6 0v2h2c0-1.1-.9-2-2-2zM3 1v2h2V1H3zm6 8h2v2h2v-2h2V9h-2V7h-2v2H9zm0 8h8v-2H9v2zm8-4h2v-2h-2v2zm0 8c1.1 0 2-.9 2-2h-2v2zm0-12h2V9h-2v2zm-4 12h2v-2h-2v2zm-8 0h2v-2H7v2z"/>"#)}
                            }

                            // qualidade (só com mais de um nível)
                            div { class: "sub-wrap", id: "qualityWrap",
                                div { class: if menu == Menu::Quality { "sub-menu" } else { "sub-menu hidden" }, id: "qualityMenu",
                                    div { class: "sub-section-hdr", "Qualidade" }
                                    for l in levels.iter() {
                                        div {
                                            key: "{l.index}",
                                            class: if l.active { "sub-opt active" } else { "sub-opt" },
                                            onclick: {
                                                let i = l.index;
                                                move |_| player::set_level(i)
                                            },
                                            "{l.label}"
                                        }
                                    }
                                }
                                button {
                                    class: if levels.len() > 1 { "pbtn" } else { "pbtn hidden" },
                                    id: "btnQuality",
                                    title: "Qualidade",
                                    onclick: |e| {
                                        e.stop_propagation();
                                        player::toggle_menu(Menu::Quality);
                                    },
                                    {svg(18, "currentColor", "none", "0", r#"<path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm8.94 3a7.94 7.94 0 0 0-1.2-2.9l1.42-1.42-1.84-1.84-1.42 1.42A7.94 7.94 0 0 0 15 5.06V3H9v2.06a7.94 7.94 0 0 0-2.9 1.2L4.68 4.84 2.84 6.68 4.26 8.1A7.94 7.94 0 0 0 3.06 11H1v6h2.06a7.94 7.94 0 0 0 1.2 2.9l-1.42 1.42 1.84 1.84 1.42-1.42a7.94 7.94 0 0 0 2.9 1.2V23h6v-2.06a7.94 7.94 0 0 0 2.9-1.2l1.42 1.42 1.84-1.84-1.42-1.42a7.94 7.94 0 0 0 1.2-2.9H23v-6h-2.06z"/>"#)}
                                }
                            }

                            // áudio
                            div { class: "sub-wrap", id: "audioWrap",
                                div { class: if menu == Menu::Audio { "sub-menu" } else { "sub-menu hidden" }, id: "audioMenu",
                                    div { class: "sub-section-hdr", "Áudio" }
                                    for a in audios.iter() {
                                        div {
                                            key: "{a.index}",
                                            class: if a.active { "sub-opt active" } else { "sub-opt" },
                                            onclick: {
                                                let i = a.index;
                                                move |_| player::set_audio(i)
                                            },
                                            "{a.label}"
                                        }
                                    }
                                }
                                button {
                                    class: if audios.len() > 1 { "pbtn" } else { "pbtn hidden" },
                                    id: "btnAudio",
                                    title: "Faixa de áudio",
                                    onclick: |e| {
                                        e.stop_propagation();
                                        player::toggle_menu(Menu::Audio);
                                    },
                                    {svg(18, "currentColor", "none", "0", r#"<path d="M12 3a9 9 0 1 0 0 18A9 9 0 0 0 12 3zm0 16a7 7 0 1 1 0-14 7 7 0 0 1 0 14zm-1-9h2v5h-2zm0-3h2v2h-2z"/>"#)}
                                }
                            }

                            // legenda
                            div { class: "sub-wrap",
                                div { class: if menu == Menu::Sub { "sub-menu" } else { "sub-menu hidden" }, id: "subMenu",
                                    div { class: "sub-section-hdr", "Legenda" }
                                    div { class: if sub_pref == "off" { "sub-opt active" } else { "sub-opt" }, onclick: |_| player::set_sub("off"), "Desligado" }
                                    if subs.is_empty() {
                                        div { style: "padding: 0.3rem 0.9rem 0.5rem; font-size: 0.72rem; color: var(--muted)", "Nenhuma legenda" }
                                    }
                                    for t in subs.iter() {
                                        div {
                                            key: "{t.lang}",
                                            class: if sub_pref == t.lang { "sub-opt active" } else { "sub-opt" },
                                            onclick: {
                                                let lang = t.lang.clone();
                                                move |_| player::set_sub(&lang)
                                            },
                                            if t.name.is_empty() { "{format::language_label(&t.lang)}" } else { "{t.name}" }
                                        }
                                    }
                                    div { class: "sub-divider" }
                                    div { class: "sub-section-hdr", "Configurações" }
                                    div { class: "sub-srow",
                                        span { class: "sub-slabel", "Cor" }
                                        div { class: "color-picks",
                                            for (value , label) in SUBTITLE_COLORS.iter() {
                                                button {
                                                    key: "{value}",
                                                    class: if prefs.sub_color == *value { "color-pick active" } else { "color-pick" },
                                                    style: "background: {value}",
                                                    title: "{label}",
                                                    onclick: move |e| {
                                                        e.stop_propagation();
                                                        player::commit_cue(Some(value.to_string()), None, None);
                                                    },
                                                }
                                            }
                                        }
                                    }
                                    div { class: "sub-srow",
                                        span { class: "sub-slabel", "Tamanho " span { {format!("{:.1}x", prefs.sub_size)} } }
                                        input {
                                            r#type: "range",
                                            class: "sub-slider",
                                            min: "0.8",
                                            max: "3.5",
                                            step: "0.1",
                                            value: "{prefs.sub_size}",
                                            onclick: |e| e.stop_propagation(),
                                            oninput: |e| player::preview_cue(e.value().parse().ok(), None),
                                            onchange: |e| player::commit_cue(None, e.value().parse().ok(), None),
                                        }
                                    }
                                    div { class: "sub-srow",
                                        span { class: "sub-slabel",
                                            "Posição "
                                            small { style: "font-size: 0.62rem; color: var(--muted)", "↑ cima · baixo ↓" }
                                        }
                                        input {
                                            r#type: "range",
                                            class: "sub-slider",
                                            min: "10",
                                            max: "92",
                                            step: "2",
                                            value: "{prefs.sub_pos}",
                                            onclick: |e| e.stop_propagation(),
                                            oninput: |e| player::preview_cue(None, e.value().parse().ok()),
                                            onchange: |e| player::commit_cue(None, None, e.value().parse().ok()),
                                        }
                                    }
                                }
                                button {
                                    class: format!(
                                        "pbtn{}{}",
                                        if subs.is_empty() { " hidden" } else { "" },
                                        if sub_pref != "off" && !subs.is_empty() { " sub-on" } else { "" },
                                    ),
                                    id: "btnCC",
                                    title: "Legendas",
                                    onclick: |e| {
                                        e.stop_propagation();
                                        player::toggle_menu(Menu::Sub);
                                    },
                                    {svg(20, "currentColor", "none", "0", r#"<path d="M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm-9 8H9.5v-.5h-2v3h2V14H11v1c0 .55-.45 1-1 1H7c-.55 0-1-.45-1-1v-4c0-.55.45-1 1-1h3c.55 0 1 .45 1 1v1zm7 0h-1.5v-.5h-2v3h2V14H18v1c0 .55-.45 1-1 1h-3c-.55 0-1-.45-1-1v-4c0-.55.45-1 1-1h3c.55 0 1 .45 1 1v1z"/>"#)}
                                }
                            }

                            // volume
                            div { class: "vol-wrap",
                                button { class: "pbtn", id: "btnMute", onclick: |_| bridge::call("mute()"),
                                    if muted {
                                        {svg(18, "currentColor", "none", "0", r#"<path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/>"#)}
                                    } else {
                                        {svg(18, "currentColor", "none", "0", r#"<path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z"/>"#)}
                                    }
                                }
                                input { r#type: "range", class: "vol-slider", id: "volSlider", min: "0", max: "1", step: "0.05", value: "1" }
                            }

                            // tela cheia (da janela)
                            button { class: "pbtn", id: "btnFull", onclick: |_| player::toggle_fullscreen(),
                                {svg(18, "currentColor", "none", "0", r#"<path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/>"#)}
                            }
                        }
                    }
                }

                EpisodeList {}
            }
        }
    }
}

/// Lista lateral de episódios (temporadas na ordem em que aparecem).
#[component]
fn EpisodeList() -> Element {
    let state = PLAYER.read().clone();
    let progress = PROGRESS.read();
    let Some(p) = state else {
        return rsx! { div { class: "episode-list hidden", id: "episodeList" } };
    };
    let mut groups: Vec<(Option<String>, Vec<Episode>)> = Vec::new();
    for ep in &p.item.episodes {
        let season = ep.season.clone().filter(|s| !s.is_empty());
        match groups.iter_mut().find(|(s, _)| *s == season) {
            Some((_, list)) => list.push(ep.clone()),
            None => groups.push((season, vec![ep.clone()])),
        }
    }
    let blocked = p.transition.is_some() || p.ep_end.is_some();
    rsx! {
        div {
            class: if p.list_open { "episode-list" } else { "episode-list hidden" },
            id: "episodeList",
            style: if blocked { "pointer-events: none" } else { "" },
            for (season , eps) in groups.into_iter() {
                div { key: "{season.clone().unwrap_or_default()}",
                    if let Some(s) = season.clone() {
                        div { class: "season-header", "{s}" }
                    }
                    for ep in eps.into_iter() {
                        {
                            let saved = progress.get(&ep.url).copied();
                            let ratio = saved.map(|s| model::ratio(&s)).unwrap_or(0.0);
                            let done = ratio >= 0.95;
                            let partial = ratio > 0.03 && !done;
                            let remaining = saved.map(|s| format::playback_time(s.duration - s.position)).unwrap_or_default();
                            let active = p.active.as_deref() == Some(ep.url.as_str());
                            let name = ep.tmdb_name.clone().filter(|n| !n.is_empty()).unwrap_or_else(|| ep.name.clone());
                            let (play_ep, mark_ep, mark_item) = (ep.clone(), ep.clone(), p.item.clone());
                            let width = format!("width: {:.1}%", ratio * 100.0);
                            rsx! {
                                div {
                                    key: "{ep.url}",
                                    class: if active { "episode-item active" } else { "episode-item" },
                                    onclick: move |_| player::play_from_list(play_ep.clone()),
                                    {svg(12, "currentColor", "none", "0", PLAY)}
                                    div { class: "ep-info",
                                        div { class: "ep-name", "{name}" }
                                        if partial {
                                            div { class: "ep-prog-bar", div { class: "ep-prog-fill", style: "{width}" } }
                                            div { class: "ep-time", "{remaining} restantes" }
                                        }
                                    }
                                    if done {
                                        svg { class: "ep-done", width: "12", height: "12", view_box: "0 0 24 24", fill: "currentColor",
                                            path { d: "M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" }
                                        }
                                    }
                                    button {
                                        class: "ep-mark",
                                        title: if done { "Marcar como não visto" } else { "Marcar como visto" },
                                        onclick: move |e| {
                                            e.stop_propagation();
                                            let (it, ep) = (mark_item.clone(), mark_ep.clone());
                                            spawn(async move { model::set_watched(it, vec![ep], !done).await });
                                        },
                                        {mark_icon(done, 13)}
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
