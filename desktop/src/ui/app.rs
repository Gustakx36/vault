//! Raiz do app: a mesma composição do `VaultApp` do site.

use dioxus::prelude::*;

use crate::model::{self, Tone, LOGGED_IN, TOAST};
use crate::ui::{admin, catalog, dialog, header, info, login, player_view};
use crate::{bridge, update};

#[component]
pub fn App() -> Element {
    use_hook(|| {
        bridge::start();
        update::start_checks();
        if *LOGGED_IN.peek() {
            model::load_app();
        }
    });
    let logged = LOGGED_IN();
    rsx! {
        if !logged {
            login::LoginOverlay {}
        }
        header::Header {}
        catalog::Catalog {}
        admin::AdminPanel {}
        admin::images::ImagePicker {}
        info::InfoOverlay {}
        player_view::PlayerView {}
        ToastHost {}
        dialog::DialogHost {}
    }
}

#[component]
fn ToastHost() -> Element {
    let Some(t) = TOAST.read().clone() else { return rsx! {} };
    let tone = match t.tone {
        Tone::Success => " toast-success",
        Tone::Error => " toast-error",
        Tone::Info => "",
    };
    let hide = if t.hiding { " toast-hide" } else { "" };
    rsx! {
        div { class: "toast{tone}{hide}", "{t.text}" }
    }
}
