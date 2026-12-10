//! Mídia (porta do `AdminMediaPane` + `AdminEpisodeTree`): o que está no NotRead
//! ("Não processados") e o que já está na biblioteca.

use std::collections::BTreeMap;

use dioxus::prelude::*;
use reqwest::Method;
use serde_json::{json, Value};

use crate::api::{self, AdminEpisode, AdminLibEntry, Unprocessed};
use crate::model::{self, Tone, IMG_PICKER, LIBRARY};
use crate::proxy;
use crate::ui::dialog;

fn reload_library() {
    spawn_forever(async { model::load_library().await });
}

#[component]
pub fn MediaPane() -> Element {
    let mut entries = use_signal(|| None::<Result<Vec<AdminLibEntry>, ()>>);
    let mut pending = use_signal(|| None::<Vec<Unprocessed>>);
    let mut query = use_signal(String::new);
    let mut processing = use_signal(|| None::<String>);

    let mut load_pending = move || {
        pending.set(None);
        spawn(async move {
            pending.set(Some(api::get::<Vec<Unprocessed>>("/admin/library/unprocessed").await.unwrap_or_default()));
        });
    };
    use_hook(move || {
        load_pending();
        spawn(async move {
            entries.set(Some(api::get::<Vec<AdminLibEntry>>("/admin/library").await.map_err(|_| ())));
        });
    });

    let labels: Vec<(String, String)> = LIBRARY.read().cats.iter().map(|c| (c.kind.clone(), c.label.clone())).collect();
    let label_of = move |kind: &str| labels.iter().find(|(k, _)| k == kind).map(|(_, l)| l.clone()).unwrap_or_else(|| kind.to_string());

    let list = match entries() {
        None => return rsx! { div { class: "admin-pane", div { class: "admin-empty", "Carregando..." } } },
        Some(Err(())) => return rsx! { div { class: "admin-pane", div { class: "admin-empty", "Erro ao carregar" } } },
        Some(Ok(list)) => list,
    };
    let q = query().to_lowercase();
    let matches = |pt: Option<&str>, title: &str| q.is_empty() || pt.unwrap_or(title).to_lowercase().contains(&q) || title.to_lowercase().contains(&q);
    let pend: Vec<Unprocessed> = pending().unwrap_or_default().into_iter().filter(|p| matches(None, &p.title)).collect();
    let lib: Vec<AdminLibEntry> = list.into_iter().filter(|e| matches(e.pt_title.as_deref(), &e.title)).collect();

    let process = move |p: Unprocessed| {
        processing.set(Some(p.source.clone()));
        spawn(async move {
            let result = api::post::<Value>("/admin/library/process", json!({ "source": p.source })).await;
            processing.set(None);
            match result {
                Ok(v) => {
                    if let Some(list) = pending.write().as_mut() {
                        list.retain(|x| x.source != p.source);
                    }
                    let count = v.get("episode_count").and_then(Value::as_i64).unwrap_or(0);
                    if let Some(Ok(list)) = entries.write().as_mut() {
                        if v.get("merged").and_then(Value::as_bool).unwrap_or(false) {
                            if let Some(e) = list.iter_mut().find(|e| e.item_key == p.item_key) {
                                e.episode_count = count;
                            }
                        } else {
                            let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
                            list.push(AdminLibEntry {
                                item_key: s("item_key").unwrap_or_default(),
                                title: s("title").unwrap_or_default(),
                                pt_title: s("pt_title"),
                                original_title: None,
                                kind: s("type").unwrap_or_default(),
                                poster: s("poster"),
                                year: v.get("year").map(|y| y.to_string().trim_matches('"').to_string()).filter(|y| y != "null"),
                                episode_count: count,
                                use_original_title: false,
                                tmdb_id: None,
                                tags: None,
                            });
                        }
                    }
                    reload_library();
                }
                Err(e) => {
                    dialog::alert("Nada foi processado", e.to_string()).await;
                    if e.status() == 404 {
                        load_pending();
                    }
                }
            }
        });
    };

    rsx! {
        div { class: "admin-pane", id: "adminPaneMedia",
            div { class: "admin-create",
                input { r#type: "text", placeholder: "Filtrar títulos...", spellcheck: "false", value: "{query}", oninput: move |e| query.set(e.value()) }
            }
            div { id: "adminMediaList",
                if pending().is_none() {
                    div { class: "info-ep-season-label", "Não processados" }
                    div { class: "admin-empty", style: "display: flex; align-items: center; gap: 0.5rem; padding: 0.6rem 0.55rem",
                        div { class: "spinner", style: "width: 14px; height: 14px; border-width: 2px" }
                        " Verificando arquivos..."
                    }
                }
                if !pend.is_empty() {
                    div { class: "info-ep-season-label", "Não processados ({pend.len()})" }
                    for p in pend.iter() {
                        {
                            let note = if p.in_library {
                                if p.new_episodes > 0 { format!("{} ep novo{}", p.new_episodes, if p.new_episodes > 1 { "s" } else { "" }) } else { "já na biblioteca".into() }
                            } else if p.total_episodes > 1 {
                                format!("{} ep", p.total_episodes)
                            } else {
                                "filme".into()
                            };
                            let busy = processing().as_deref() == Some(p.source.as_str());
                            let button = if busy {
                                "...".to_string()
                            } else if p.in_library && p.new_episodes > 0 {
                                format!("Processar {} novo{}", p.new_episodes, if p.new_episodes > 1 { "s" } else { "" })
                            } else {
                                "Processar".into()
                            };
                            let mut process = process;
                            let item = p.clone();
                            rsx! {
                                div { key: "{p.source}", class: "admin-media-item", title: "NotRead/{p.source}",
                                    div { class: "admin-media-poster" }
                                    div { class: "admin-media-info",
                                        b { "{p.title}" }
                                        small { "{label_of(&p.kind)} · {note}" }
                                    }
                                    div { class: "admin-media-btns",
                                        button { class: "admin-vid-btn", disabled: busy, onclick: move |_| process(item.clone()), "{button}" }
                                    }
                                }
                            }
                        }
                    }
                }
                if !lib.is_empty() {
                    div { class: "info-ep-season-label", "Na biblioteca ({lib.len()})" }
                    for e in lib.iter() {
                        LibraryRow {
                            key: "{e.item_key}",
                            entry: e.clone(),
                            type_label: label_of(&e.kind),
                            on_change: move |next: AdminLibEntry| {
                                if let Some(Ok(list)) = entries.write().as_mut() {
                                    if let Some(x) = list.iter_mut().find(|x| x.item_key == next.item_key) {
                                        *x = next;
                                    }
                                }
                            },
                            on_delete: move |key: String| {
                                if let Some(Ok(list)) = entries.write().as_mut() {
                                    list.retain(|x| x.item_key != key);
                                }
                                load_pending();
                            },
                            on_inbox: move |_| load_pending(),
                        }
                    }
                }
                if pending().is_some() && pend.is_empty() && lib.is_empty() {
                    div { class: "admin-empty", "Nada encontrado" }
                }
            }
        }
    }
}

#[component]
fn LibraryRow(entry: AdminLibEntry, type_label: String, on_change: EventHandler<AdminLibEntry>, on_delete: EventHandler<String>, on_inbox: EventHandler<()>) -> Element {
    let mut tree = use_signal(|| false);
    let mut refreshing = use_signal(|| false);
    let mut tags_open = use_signal(|| false);
    let mut tags = use_signal(|| entry.tags.clone().unwrap_or_default());
    let mut tags_saving = use_signal(|| false);
    let series = entry.episode_count > 1;
    let original = entry.use_original_title;

    let e1 = entry.clone();
    let toggle_title = move |_| {
        let mut next = e1.clone();
        next.use_original_title = !original;
        on_change.call(next.clone());
        spawn(async move {
            let _ = api::send_ok(Method::PATCH, "/admin/library/title-mode", Some(json!({ "item_key": next.item_key, "use_original_title": next.use_original_title }))).await;
            LIBRARY.write().patch(&next.item_key, |i| i.use_original_title = next.use_original_title);
        });
    };
    let e2 = entry.clone();
    let mut save_tags = move || {
        let e = e2.clone();
        tags_saving.set(true);
        spawn(async move {
            let value = tags.peek().trim().to_string();
            let result = api::send_ok(Method::PATCH, "/admin/library/tags", Some(json!({ "item_key": e.item_key, "tags": value }))).await;
            tags_saving.set(false);
            match result {
                Ok(()) => {
                    let t = if value.is_empty() { None } else { Some(value) };
                    on_change.call(AdminLibEntry { tags: t.clone(), ..e.clone() });
                    LIBRARY.write().patch(&e.item_key, |i| i.tags = t);
                    tags_open.set(false);
                }
                Err(_) => model::toast("Falha ao salvar tags", Tone::Error),
            }
        });
    };
    let e3 = entry.clone();
    let refresh = move |_| {
        let e = e3.clone();
        refreshing.set(true);
        spawn(async move {
            let result = api::post::<Value>("/admin/library/refresh", json!({ "item_key": e.item_key })).await;
            refreshing.set(false);
            match result {
                Ok(v) => {
                    let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
                    let next = AdminLibEntry {
                        pt_title: s("pt_title").or(e.pt_title.clone()),
                        poster: s("poster").or(e.poster.clone()),
                        year: v.get("year").and_then(|y| if y.is_null() { None } else { Some(y.to_string().trim_matches('"').to_string()) }).or(e.year.clone()),
                        ..e.clone()
                    };
                    on_change.call(next.clone());
                    LIBRARY.write().patch(&e.item_key, |i| {
                        i.pt_title = next.pt_title.clone();
                        i.poster = next.poster.clone();
                        i.year = next.year.clone();
                    });
                }
                Err(err) => dialog::alert("Falha ao reprocessar", err.to_string()).await,
            }
        });
    };
    let e4 = entry.clone();
    let delete = move |_| {
        let e = e4.clone();
        spawn(async move {
            let title = e.pt_title.clone().unwrap_or_else(|| e.title.clone());
            if !dialog::confirm(format!("Excluir \"{title}\" da biblioteca?"), "A pasta volta para o NotRead e aparece em \"Não processados\".", "Excluir", true).await {
                return;
            }
            match api::send_ok(Method::DELETE, "/admin/library", Some(json!({ "item_key": e.item_key }))).await {
                Ok(()) => {
                    LIBRARY.write().remove(&e.item_key);
                    on_delete.call(e.item_key.clone());
                }
                Err(err) => dialog::alert("Nada foi excluído", err.to_string()).await,
            }
        });
    };

    let display = entry.pt_title.clone().unwrap_or_else(|| entry.title.clone());
    let mut sub = type_label.clone();
    if let Some(y) = &entry.year {
        sub.push_str(&format!(" · {y}"));
    }
    if entry.episode_count > 1 {
        sub.push_str(&format!(" · {} ep", entry.episode_count));
    }
    let poster = proxy::img(&entry.poster);
    let picker = (entry.item_key.clone(), display.clone());
    rsx! {
        div {
            div { class: "admin-media-item",
                if let Some(p) = poster {
                    img { class: "admin-media-poster", src: "{p}" }
                } else {
                    div { class: "admin-media-poster" }
                }
                div { class: "admin-media-info",
                    div { style: "white-space: nowrap; overflow: hidden; text-overflow: ellipsis",
                        b { "{display}" }
                        if entry.pt_title.is_some() {
                            small { style: "color: var(--muted)", " | {entry.original_title.clone().unwrap_or_default()} |" }
                        }
                    }
                    small { "{sub}" }
                }
                div { class: "admin-media-btns",
                    if entry.pt_title.is_some() || entry.original_title.is_some() {
                        div { class: "title-toggle", title: "Alternar título exibido", onclick: toggle_title,
                            span { class: if !original { "title-toggle-opt active" } else { "title-toggle-opt" }, "PT" }
                            span { class: if original { "title-toggle-opt active" } else { "title-toggle-opt" }, "Original" }
                        }
                    }
                    if series {
                        button { class: "admin-vid-btn", onclick: move |_| tree.set(!tree()), "Episódios" }
                    }
                    if entry.tmdb_id.is_some() {
                        button { class: "admin-vid-btn", onclick: move |_| *IMG_PICKER.write() = Some(picker.clone()), "Imagens" }
                    }
                    button {
                        class: "admin-vid-btn",
                        style: if entry.tags.is_some() { "color: var(--accent)" } else { "" },
                        onclick: move |_| tags_open.set(!tags_open()),
                        "Tags"
                    }
                    button { class: "admin-vid-btn", disabled: refreshing(), onclick: refresh, if refreshing() { "..." } else { "Reprocessar" } }
                    button { class: "admin-del", onclick: delete, "Excluir" }
                }
            }
            if tags_open() {
                div { class: "admin-tags-editor",
                    input {
                        r#type: "text",
                        value: "{tags}",
                        spellcheck: "false",
                        placeholder: "Dublado<audio>|Leg EN<legenda>|Leg PT<legenda>",
                        oninput: move |e| tags.set(e.value()),
                        onkeydown: {
                            let mut save_tags = save_tags.clone();
                            move |e: KeyboardEvent| if e.key() == Key::Enter { save_tags() }
                        },
                    }
                    button { class: "admin-vid-btn", disabled: tags_saving(), onclick: move |_| save_tags(), if tags_saving() { "..." } else { "Salvar" } }
                }
            }
            if series && tree() {
                EpisodeTree { item_key: entry.item_key.clone(), on_changed: move |_| { reload_library(); on_inbox.call(()); } }
            }
        }
    }
}

#[component]
fn EpisodeTree(item_key: String, on_changed: EventHandler<()>) -> Element {
    let mut episodes = use_signal(|| None::<Result<Vec<AdminEpisode>, ()>>);
    let mut busy_url = use_signal(|| None::<String>);
    let mut busy_season = use_signal(|| None::<String>);
    let key = item_key.clone();
    use_hook(move || {
        spawn(async move {
            episodes.set(Some(api::get::<Vec<AdminEpisode>>(format!("/admin/library/episodes?item_key={}", api::enc(&key))).await.map_err(|_| ())));
        });
    });

    let list = match episodes() {
        None => return rsx! { div { class: "admin-ep-tree", div { class: "admin-empty", "Carregando..." } } },
        Some(Err(())) => return rsx! { div { class: "admin-ep-tree", div { class: "admin-empty", "Erro ao carregar" } } },
        Some(Ok(list)) if list.is_empty() => return rsx! { div { class: "admin-ep-tree", div { class: "admin-empty", "Nenhum episódio" } } },
        Some(Ok(list)) => list,
    };
    let mut groups: BTreeMap<String, Vec<AdminEpisode>> = BTreeMap::new();
    for ep in list {
        groups.entry(ep.season.clone().unwrap_or_default()).or_default().push(ep);
    }

    let refresh_ep = {
        let key = item_key.clone();
        move |ep: AdminEpisode| {
            let key = key.clone();
            busy_url.set(Some(ep.url.clone()));
            spawn(async move {
                let result = api::post::<Value>("/admin/library/episode/refresh", json!({ "item_key": key, "episode_url": ep.url })).await;
                busy_url.set(None);
                match result {
                    Ok(v) => {
                        if let Some(Ok(list)) = episodes.write().as_mut() {
                            if let Some(x) = list.iter_mut().find(|x| x.url == ep.url) {
                                if let Some(n) = v.get("tmdb_name").and_then(Value::as_str) {
                                    x.tmdb_name = Some(n.to_string());
                                }
                            }
                        }
                    }
                    Err(e) => dialog::alert("Falha ao reprocessar", e.to_string()).await,
                }
            });
        }
    };
    let delete_ep = {
        let key = item_key.clone();
        move |ep: AdminEpisode| {
            let key = key.clone();
            spawn(async move {
                let name = ep.tmdb_name.clone().unwrap_or_else(|| ep.name.clone());
                if !dialog::confirm(format!("Excluir o episódio \"{name}\"?"), "O arquivo volta para o NotRead e aparece em \"Não processados\".", "Excluir", true).await {
                    return;
                }
                match api::send_ok(Method::DELETE, "/admin/library/episode", Some(json!({ "item_key": key, "episode_url": ep.url }))).await {
                    Ok(()) => {
                        if let Some(Ok(list)) = episodes.write().as_mut() {
                            list.retain(|x| x.url != ep.url);
                        }
                        on_changed.call(());
                    }
                    Err(e) => dialog::alert("Nada foi excluído", e.to_string()).await,
                }
            });
        }
    };
    let delete_season = {
        let key = item_key.clone();
        move |season: String, eps: Vec<AdminEpisode>| {
            let key = key.clone();
            spawn(async move {
                if !dialog::confirm(format!("Excluir todos os episódios de \"{season}\"?"), "Os arquivos voltam para o NotRead e aparecem em \"Não processados\".", "Excluir temporada", true).await {
                    return;
                }
                busy_season.set(Some(season.clone()));
                let mut removed = Vec::new();
                let mut failure = None;
                for ep in eps {
                    match api::send_ok(Method::DELETE, "/admin/library/episode", Some(json!({ "item_key": key, "episode_url": ep.url }))).await {
                        Ok(()) => removed.push(ep.url.clone()),
                        Err(e) => {
                            // para no primeiro problema — o resto fica como está
                            failure = Some(format!("{}\n\n{}", ep.tmdb_name.clone().unwrap_or(ep.name.clone()), e));
                            break;
                        }
                    }
                }
                busy_season.set(None);
                if let Some(Ok(list)) = episodes.write().as_mut() {
                    list.retain(|x| !removed.contains(&x.url));
                }
                if !removed.is_empty() {
                    on_changed.call(());
                }
                if let Some(f) = failure {
                    dialog::alert("Parou no episódio", f).await;
                }
            });
        }
    };

    rsx! {
        div { class: "admin-ep-tree",
            for (season , eps) in groups.into_iter() {
                div { key: "{season}",
                    if !season.is_empty() {
                        div { class: "admin-ep-season", style: "display: flex; align-items: center; justify-content: space-between; gap: 0.5rem",
                            span { "{season}" }
                            button {
                                class: "admin-del",
                                style: "font-size: 0.7rem",
                                disabled: busy_season().as_deref() == Some(season.as_str()),
                                onclick: {
                                    let (s, e, f) = (season.clone(), eps.clone(), delete_season.clone());
                                    move |_| f(s.clone(), e.clone())
                                },
                                if busy_season().as_deref() == Some(season.as_str()) { "..." } else { "Excluir temporada" }
                            }
                        }
                    }
                    for ep in eps.iter() {
                        div { key: "{ep.url}", class: "admin-ep-row",
                            div { class: "admin-ep-name",
                                {ep.tmdb_name.clone().unwrap_or_else(|| ep.name.clone())}
                                if ep.tmdb_name.is_none() {
                                    small { " sem nome TMDB" }
                                }
                            }
                            button {
                                class: "admin-vid-btn",
                                disabled: busy_url().as_deref() == Some(ep.url.as_str()),
                                onclick: {
                                    let (e, mut f) = (ep.clone(), refresh_ep.clone());
                                    move |_| f(e.clone())
                                },
                                if busy_url().as_deref() == Some(ep.url.as_str()) { "..." } else { "Reprocessar" }
                            }
                            button {
                                class: "admin-del",
                                onclick: {
                                    let (e, f) = (ep.clone(), delete_ep.clone());
                                    move |_| f(e.clone())
                                },
                                "Excluir"
                            }
                        }
                    }
                }
            }
        }
    }
}
