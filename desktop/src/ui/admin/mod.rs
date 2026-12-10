//! Painel admin (porta do `AdminPanel`): Usuários e Mídia. O app (APK/EXE) é publicado na
//! loja app.cutwise.site, não aqui.

pub mod images;
pub mod media;
pub mod users;

use dioxus::prelude::*;

use crate::model::ADMIN_OPEN;

#[derive(Clone, Copy, PartialEq)]
enum Tab {
    Users,
    Media,
}

pub fn close() {
    *ADMIN_OPEN.write() = false;
    crate::ui::unlock_if_idle();
}

#[component]
pub fn AdminPanel() -> Element {
    let open = ADMIN_OPEN();
    let mut tab = use_signal(|| Tab::Users);
    // abriu de novo: começa em Usuários (como no site)
    use_effect(move || {
        if ADMIN_OPEN() {
            tab.set(Tab::Users);
        }
    });
    let class = |t: Tab| if tab() == t { "admin-tab active" } else { "admin-tab" };
    rsx! {
        div {
            class: if open { "admin-overlay open" } else { "admin-overlay" },
            id: "adminOverlay",
            onclick: |_| close(),
            div { class: "admin-modal", onclick: |e| e.stop_propagation(),
                div { class: "admin-title",
                    "Painel "
                    button { class: "admin-close", id: "adminClose", onclick: |_| close(), "✕" }
                }
                div { class: "admin-tabs",
                    button { class: class(Tab::Users), onclick: move |_| tab.set(Tab::Users), "Usuários" }
                    button { class: class(Tab::Media), onclick: move |_| tab.set(Tab::Media), "Mídia" }
                }
                div { class: "admin-tab-body",
                    if open && tab() == Tab::Users {
                        users::UsersPane {}
                    }
                    if open && tab() == Tab::Media {
                        media::MediaPane {}
                    }
                }
            }
        }
    }
}
