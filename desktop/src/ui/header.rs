//! Cabeçalho (porta do `AppHeader`): logo, busca, abas, ações.

use dioxus::prelude::*;
use serde_json::Value;

use crate::model::{self, Tone, ADMIN_OPEN, IS_ADMIN, LIBRARY, LOGGED_IN, SEARCH, TAB};
use crate::update::{self, Phase, UPDATE, VERSION};
use crate::{api, bridge, rt, storage};

const SEARCH_DEBOUNCE_MS: u64 = 250;

#[component]
pub fn Header() -> Element {
    let mut text = use_signal(String::new);
    let mut generation = use_signal(|| 0u64);
    let mut select_open = use_signal(|| false);
    let cats = LIBRARY.read().cats.clone();
    let tab = TAB();
    let logged = LOGGED_IN();
    let admin = IS_ADMIN();
    let upd = UPDATE();

    let tab_label = if tab == "all" { "Todos".to_string() } else { cats.iter().find(|c| c.kind == tab).map(|c| c.label.clone()).unwrap_or_else(|| "Todos".into()) };

    let mut select_tab = move |kind: String| {
        select_open.set(false);
        *TAB.write() = kind;
    };

    rsx! {
        header {
            div { class: "logo",
                "VAULT"
                span { class: "logo-version",
                    span { id: "appVersion", "v.{VERSION}" }
                }
            }
            div { class: "search-wrap",
                svg { width: "14", height: "14", view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "2",
                    circle { cx: "11", cy: "11", r: "8" }
                    path { d: "m21 21-4.35-4.35" }
                }
                input {
                    r#type: "text",
                    id: "search",
                    placeholder: "Buscar...",
                    spellcheck: "false",
                    value: "{text}",
                    oninput: move |e| {
                        let value = e.value();
                        text.set(value.clone());
                        let g = *generation.peek() + 1;
                        generation.set(g);
                        spawn(async move {
                            rt::sleep(SEARCH_DEBOUNCE_MS).await;
                            if *generation.peek() == g {
                                *SEARCH.write() = value;
                            }
                        });
                    },
                }
            }
            div { class: "header-right",
                div { class: "tabs", id: "tabs",
                    button { class: if tab == "all" { "tab active" } else { "tab" }, onclick: move |_| select_tab("all".into()), "Todos" }
                    for c in cats.clone() {
                        button {
                            key: "{c.kind}",
                            class: if tab == c.kind { "tab active" } else { "tab" },
                            onclick: {
                                let kind = c.kind.clone();
                                move |_| select_tab(kind.clone())
                            },
                            "{c.label}"
                        }
                    }
                }
                div { class: if select_open() { "tabs-select open" } else { "tabs-select" }, id: "tabsSelect",
                    div { class: "tabs-select-trigger", onclick: move |_| select_open.set(!select_open()),
                        span { "{tab_label}" }
                        svg { class: "tabs-select-chevron", width: "10", height: "6", view_box: "0 0 10 6", fill: "currentColor",
                            path { d: "M0 0l5 6 5-6z" }
                        }
                    }
                    ul { class: "tabs-select-menu",
                        li { class: if tab == "all" { "tabs-select-item selected" } else { "tabs-select-item" }, onclick: move |_| select_tab("all".into()), "Todos" }
                        for c in cats.clone() {
                            li {
                                key: "{c.kind}",
                                class: if tab == c.kind { "tabs-select-item selected" } else { "tabs-select-item" },
                                onclick: {
                                    let kind = c.kind.clone();
                                    move |_| select_tab(kind.clone())
                                },
                                "{c.label}"
                            }
                        }
                    }
                }
                div { class: "header-actions",
                    if upd.available.is_some() {
                        button {
                            class: "btn-update",
                            disabled: upd.phase != Phase::Idle,
                            title: "Nova versão do Vault para Windows",
                            onclick: |_| update::start(),
                            {
                                match upd.phase {
                                    Phase::Idle => format!("Atualizar para {}", upd.available.clone().unwrap_or_default()),
                                    Phase::Downloading => match upd.progress {
                                        Some(p) => format!("Baixando {}%", (p * 100.0).round()),
                                        None => "Baixando...".into(),
                                    },
                                    Phase::Restarting => "Reabrindo...".into(),
                                }
                            }
                        }
                    }
                    if logged && admin {
                        button {
                            class: "btn-logout",
                            id: "btnAdmin",
                            onclick: |_| {
                                *ADMIN_OPEN.write() = true;
                                bridge::lock_scroll(true);
                            },
                            "Painel"
                        }
                        button {
                            class: "btn-logout",
                            id: "btnStorage",
                            title: "Arquivos no SFTPGo (Home > Vault)",
                            onclick: |_| {
                                spawn(async {
                                    match api::post::<Value>("/admin/storage/console-access", Value::Null).await {
                                        Ok(v) => {
                                            if let Some(gate) = v.get("gate_url").and_then(Value::as_str) {
                                                let _ = open::that(api::url(gate));
                                            }
                                        }
                                        Err(e) => model::toast(e.to_string(), Tone::Error),
                                    }
                                });
                            },
                            "Storage"
                        }
                    }
                    if logged {
                        button {
                            class: "btn-logout",
                            id: "btnClearCache",
                            title: "Limpar cache do app",
                            onclick: |_| {
                                storage::clear_images();
                                model::refresh_all();
                                model::toast("Cache limpo", Tone::Success);
                            },
                            "↺ Cache"
                        }
                        button { class: "btn-logout", id: "btnLogout", onclick: |_| model::logout(), "Sair" }
                    }
                }
            }
        }
        if select_open() {
            // clique fora fecha o seletor de categoria
            div { style: "position:fixed;inset:0;z-index:99", onclick: move |_| select_open.set(false) }
        }
    }
}
