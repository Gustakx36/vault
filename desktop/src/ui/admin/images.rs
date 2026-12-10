//! Escolher pôster/backdrop do TMDB (porta do `ImagePickerModal`).

use dioxus::prelude::*;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::api::{self, ImageOption};
use crate::model::{self, Tone, IMG_PICKER, LIBRARY};

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
struct Images {
    #[serde(default)]
    posters: Vec<ImageOption>,
    #[serde(default)]
    backdrops: Vec<ImageOption>,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Clone, PartialEq)]
enum Load {
    Loading,
    Ready(Images),
    Failed(String),
}

#[component]
pub fn ImagePicker() -> Element {
    let picker = IMG_PICKER();
    let mut backdrop = use_signal(|| false);
    let mut data = use_signal(|| Load::Loading);
    let mut saving = use_signal(|| None::<String>);

    use_effect(move || {
        let Some((key, _)) = IMG_PICKER() else { return };
        backdrop.set(false);
        data.set(Load::Loading);
        spawn(async move {
            let result = api::get::<Images>(format!("/admin/library/images?item_key={}", api::enc(&key))).await;
            if IMG_PICKER.peek().as_ref().map(|p| &p.0) != Some(&key) {
                return;
            }
            data.set(match result {
                Ok(img) => match img.error.clone() {
                    Some(e) => Load::Failed(e),
                    None => Load::Ready(img),
                },
                Err(e) => Load::Failed(if e.status() == 0 { "Erro ao buscar imagens".into() } else { e.to_string() }),
            });
        });
    });

    let Some((key, title)) = picker else {
        return rsx! { div { class: "img-picker-overlay", id: "imgPickerOverlay" } };
    };
    let kind = if backdrop() { "backdrop" } else { "poster" };
    let list = match data() {
        Load::Ready(img) => Some(if backdrop() { img.backdrops } else { img.posters }),
        _ => None,
    };

    rsx! {
        div {
            class: "img-picker-overlay open",
            id: "imgPickerOverlay",
            onclick: |_| *IMG_PICKER.write() = None,
            div { class: "img-picker-modal", onclick: |e| e.stop_propagation(),
                div { class: "img-picker-header",
                    span { class: "img-picker-title", "{title}" }
                    button { class: "img-picker-close", onclick: |_| *IMG_PICKER.write() = None,
                        svg { width: "16", height: "16", view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "2.5",
                            line { x1: "18", y1: "6", x2: "6", y2: "18" }
                            line { x1: "6", y1: "6", x2: "18", y2: "18" }
                        }
                    }
                }
                div { class: "img-picker-tabs",
                    button { class: if !backdrop() { "img-picker-tab active" } else { "img-picker-tab" }, onclick: move |_| backdrop.set(false), "Poster" }
                    button { class: if backdrop() { "img-picker-tab active" } else { "img-picker-tab" }, onclick: move |_| backdrop.set(true), "Backdrop" }
                }
                div { class: "img-picker-body", id: "imgPickerBody",
                    match (data(), list) {
                        (Load::Failed(e), _) => rsx! { div { class: "img-picker-empty", "{e}" } },
                        (Load::Loading, _) => rsx! {
                            div { class: "img-picker-empty",
                                div { class: "spinner", style: "width: 20px; height: 20px; margin: 0 auto 0.5rem" }
                                "Buscando imagens..."
                            }
                        },
                        (_, Some(list)) if list.is_empty() => rsx! { div { class: "img-picker-empty", "Nenhuma imagem encontrada" } },
                        (_, Some(list)) => rsx! {
                            div { class: "img-picker-grid {kind}-grid",
                                for image in list.into_iter() {
                                    div {
                                        key: "{image.url}",
                                        class: "img-picker-item {kind}-item",
                                        onclick: {
                                            let (key, image) = (key.clone(), image.clone());
                                            move |_| {
                                                let (key, image) = (key.clone(), image.clone());
                                                let kind = kind.to_string();
                                                saving.set(Some(image.url.clone()));
                                                spawn(async move {
                                                    let full = if image.full.is_empty() { image.url.clone() } else { image.full.clone() };
                                                    let result = api::post::<Value>("/admin/library/set-image", json!({ "item_key": key, "kind": kind, "url": full })).await;
                                                    saving.set(None);
                                                    match result {
                                                        Ok(v) => {
                                                            let url = v.get("url").and_then(Value::as_str).map(str::to_string);
                                                            LIBRARY.write().patch(&key, |item| {
                                                                if kind == "poster" { item.poster = url.clone() } else { item.backdrop = url.clone() }
                                                            });
                                                            *IMG_PICKER.write() = None;
                                                        }
                                                        Err(e) => model::toast(format!("Erro ao salvar imagem: {e}"), Tone::Error),
                                                    }
                                                });
                                            }
                                        },
                                        img { src: "{image.url}", loading: "lazy" }
                                        if let Some(lang) = image.lang.clone() {
                                            span { class: "img-picker-lang", "{lang}" }
                                        }
                                        if saving().as_deref() == Some(image.url.as_str()) {
                                            div { class: "img-picker-saving",
                                                div { class: "spinner", style: "width: 18px; height: 18px; border-width: 2px" }
                                            }
                                        }
                                    }
                                }
                            }
                        },
                        _ => rsx! {},
                    }
                }
            }
        }
    }
}
