//! Interface: as mesmas telas e o mesmo CSS do site (classes iguais), em Dioxus.

pub mod admin;
pub mod app;
pub mod catalog;
pub mod dialog;
pub mod header;
pub mod info;
pub mod login;
pub mod player_view;

use dioxus::prelude::*;

use crate::model::{ADMIN_OPEN, IMG_PICKER, INFO};
use crate::{bridge, player, proxy};

const CSS: &str = include_str!("../../assets/style.css");

/// Página base: o CSS do site + hls.js embutidos; o Dioxus monta tudo em #vault-root (o
/// `<main id="main">` do catálogo é do site e não pode colidir com a raiz).
pub fn index() -> String {
    format!(
        "<!DOCTYPE html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><meta name=\"color-scheme\" content=\"dark\">\
         <title>Vault</title><style>{}</style><script src=\"{}/assets/hls.min.js\"></script></head>\
         <body><div id=\"vault-root\"></div></body></html>",
        CSS.replace("{BASE}", proxy::BASE),
        proxy::BASE
    )
}

/// Ícone SVG (mesmo desenho do site). `inner` = os elementos de dentro do <svg>.
pub fn svg(size: u32, fill: &'static str, stroke: &'static str, stroke_width: &'static str, inner: &'static str) -> Element {
    rsx! {
        svg {
            width: "{size}",
            height: "{size}",
            view_box: "0 0 24 24",
            fill,
            stroke,
            stroke_width,
            dangerous_inner_html: inner,
        }
    }
}

pub const PLAY: &str = r#"<path d="M8 5v14l11-7z"/>"#;
pub const PAUSE: &str = r#"<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>"#;
pub const CLOSE: &str = r#"<path d="M18 6 6 18M6 6l12 12"/>"#;
pub const EYE: &str = r#"<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>"#;
pub const BOX: &str = r#"<rect x="2" y="2" width="20" height="20" rx="2"/>"#;
pub const MARK_DONE: &str = r#"<circle cx="12" cy="12" r="9"/><path d="M15 9l-6 6M9 9l6 6"/>"#;
pub const MARK_TODO: &str = r#"<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>"#;

pub fn mark_icon(done: bool, size: u32) -> Element {
    svg(size, "none", "currentColor", "2", if done { MARK_DONE } else { MARK_TODO })
}

/// Esc / botão "voltar" do mouse: fecha o que estiver por cima.
pub fn back() {
    if dialog::DIALOG.peek().is_some() {
        dialog::answer(None);
        return;
    }
    if IMG_PICKER.peek().is_some() {
        *IMG_PICKER.write() = None;
        return;
    }
    if *ADMIN_OPEN.peek() {
        admin::close();
        return;
    }
    // cópia ANTES do `if let`: na edição 2021 o guard do peek() viveria até o fim do bloco
    // e o set_fullscreen/toggle_menu/close lá dentro escrevem no PLAYER → pânico (o app
    // fechava ao apertar Esc em tela cheia, logo depois de sair dela)
    let current = player::PLAYER.peek().clone();
    if let Some(p) = current {
        if p.fullscreen {
            player::set_fullscreen(false);
        } else if p.menu != player::Menu::None {
            player::toggle_menu(p.menu);
        } else {
            player::close(false, false);
        }
        return;
    }
    if INFO.peek().is_some() {
        info::close();
    }
}

/// Fecha qualquer overlay e destrava a rolagem.
pub fn unlock_if_idle() {
    if INFO.peek().is_none() && !*ADMIN_OPEN.peek() && player::PLAYER.peek().is_none() {
        bridge::lock_scroll(false);
    }
}
