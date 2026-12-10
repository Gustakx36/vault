//! Usuários (porta do `AdminUsersPane`): criar, trocar senha, acesso por pasta ou por
//! vídeo, excluir.

use std::rc::Rc;

use dioxus::prelude::*;
use reqwest::Method;
use serde_json::{json, Value};

use crate::api::{self, AdminUser, Item};
use crate::model::{self, Tone, LIBRARY};
use crate::ui::dialog;

#[derive(Clone, PartialEq)]
enum Load {
    Loading,
    Ready(Vec<AdminUser>),
    Failed,
}

#[component]
pub fn UsersPane() -> Element {
    let mut users = use_signal(|| Load::Loading);
    let mut new_user = use_signal(String::new);
    let mut new_pass = use_signal(String::new);

    let reload = move || {
        spawn(async move {
            users.set(match api::get::<Vec<AdminUser>>("/admin/users").await {
                Ok(list) => Load::Ready(list),
                Err(_) => Load::Failed,
            });
        });
    };
    use_hook(move || reload());

    let create = move || {
        let (name, pass) = (new_user.peek().trim().to_string(), new_pass.peek().clone());
        if name.is_empty() || pass.is_empty() {
            spawn(async { dialog::alert("Preencha nome e senha", "").await });
            return;
        }
        spawn(async move {
            match api::register(name, pass).await {
                Ok(()) => {
                    new_user.set(String::new());
                    new_pass.set(String::new());
                    reload();
                }
                Err(e) => dialog::alert("Erro ao criar usuário", e.to_string()).await,
            }
        });
    };

    rsx! {
        div { class: "admin-pane", id: "adminPaneUsers",
            div { class: "admin-create",
                input { r#type: "text", placeholder: "Nome do usuário", spellcheck: "false", value: "{new_user}", oninput: move |e| new_user.set(e.value()) }
                input {
                    r#type: "password",
                    placeholder: "Senha",
                    value: "{new_pass}",
                    oninput: move |e| new_pass.set(e.value()),
                    onkeydown: move |e| if e.key() == Key::Enter { create() },
                }
                button { onclick: move |_| create(), "Criar" }
            }
            div { id: "adminUserList",
                match users() {
                    Load::Failed => rsx! { div { class: "admin-empty", "Erro ao carregar" } },
                    Load::Loading => rsx! { div { class: "admin-empty", "Carregando..." } },
                    Load::Ready(list) if list.is_empty() => rsx! { div { class: "admin-empty", "Nenhum usuário" } },
                    Load::Ready(list) => rsx! {
                        for u in list.into_iter() {
                            UserRow {
                                key: "{u.id}",
                                user: u.clone(),
                                on_change: move |updated: AdminUser| {
                                    if let Load::Ready(list) = &mut *users.write() {
                                        if let Some(x) = list.iter_mut().find(|x| x.id == updated.id) {
                                            *x = updated;
                                        }
                                    }
                                },
                                on_delete: move |id: i64| {
                                    if let Load::Ready(list) = &mut *users.write() {
                                        list.retain(|x| x.id != id);
                                    }
                                },
                            }
                        }
                    },
                }
            }
        }
    }
}

#[component]
fn UserRow(user: AdminUser, on_change: EventHandler<AdminUser>, on_delete: EventHandler<i64>) -> Element {
    let mut panel = use_signal(|| false);
    let mut filter = use_signal(String::new);
    let lib = LIBRARY.read();
    let folders: Vec<(String, String)> = lib.cats.iter().map(|c| (c.kind.clone(), c.label.clone())).collect();
    let all: Vec<Rc<Item>> = lib.all();
    drop(lib);

    let has_access = |u: &AdminUser, item: &Item| u.folders.contains(&item.kind) || u.videos.contains(&item.key);
    let checked = all.iter().filter(|i| has_access(&user, i)).count();

    let save = move |user: AdminUser, folders: Vec<String>, videos: Vec<String>| {
        spawn(async move {
            let path = format!("/admin/users/{}/access", user.id);
            if api::send_ok(Method::POST, path, Some(json!({ "folders": folders, "videos": videos }))).await.is_ok() {
                on_change.call(AdminUser { folders, videos, ..user });
            } else {
                model::toast("Falha ao salvar acesso", Tone::Error);
            }
        });
    };

    // pasta inteira: vira acesso de pasta e limpa os avulsos daquele tipo
    let set_folder = {
        let all = all.clone();
        let folders = folders.clone();
        move |user: AdminUser, kind: String, on: bool| {
            let keys: Vec<String> = all.iter().filter(|i| i.kind == kind).map(|i| i.key.clone()).collect();
            let videos: Vec<String> = user.videos.iter().filter(|k| !keys.contains(k)).cloned().collect();
            let new_folders: Vec<String> = folders.iter().map(|(k, _)| k.clone()).filter(|k| if *k == kind { on } else { user.folders.contains(k) }).collect();
            save(user, new_folders, videos);
        }
    };

    let set_item = {
        let all = all.clone();
        let set_folder = set_folder.clone();
        move |user: AdminUser, item: Rc<Item>, on: bool| {
            let keys: Vec<String> = all.iter().filter(|i| i.kind == item.kind).map(|i| i.key.clone()).collect();
            if on {
                let mut videos = user.videos.clone();
                videos.push(item.key.clone());
                // todos do tipo marcados → promove para acesso de pasta
                if keys.iter().all(|k| videos.contains(k)) {
                    set_folder(user, item.kind.clone(), true);
                    return;
                }
                save(user.clone(), user.folders.clone(), videos);
            } else if user.folders.contains(&item.kind) {
                // tinha a pasta inteira → desce para avulsos menos este
                let folders: Vec<String> = user.folders.iter().filter(|f| **f != item.kind).cloned().collect();
                let mut videos: Vec<String> = user.videos.iter().filter(|k| !keys.contains(k)).cloned().collect();
                videos.extend(keys.iter().filter(|k| **k != item.key).cloned());
                save(user, folders, videos);
            } else {
                let videos = user.videos.iter().filter(|k| **k != item.key).cloned().collect();
                save(user.clone(), user.folders.clone(), videos);
            }
        }
    };

    let role_note = if user.role == "admin" {
        "admin".to_string()
    } else if !user.videos.is_empty() {
        format!("{} vídeo(s)", user.videos.len())
    } else {
        String::new()
    };
    let filter_lower = filter().to_lowercase();
    let matches = |i: &Item| filter_lower.is_empty() || i.pt_title.as_deref().unwrap_or(&i.title).to_lowercase().contains(&filter_lower) || i.title.to_lowercase().contains(&filter_lower);
    let groups: Vec<(String, String, Vec<Rc<Item>>)> = folders
        .iter()
        .map(|(k, l)| (k.clone(), l.clone(), all.iter().filter(|i| i.kind == *k && matches(i)).cloned().collect::<Vec<_>>()))
        .filter(|(_, _, items)| !items.is_empty())
        .collect();

    let pass_user = user.clone();
    let del_user = user.clone();
    rsx! {
        div { class: "admin-user",
            div { class: "admin-user-name", "{user.username}" small { "{role_note}" } }
            button {
                class: "admin-vid-btn",
                onclick: move |_| {
                    let u = pass_user.clone();
                    spawn(async move {
                        let Some(password) = dialog::prompt(format!("Nova senha para \"{}\"", u.username), true).await else { return };
                        match api::post::<Value>(format!("/admin/users/{}/password", u.id), json!({ "password": password })).await {
                            Ok(_) => dialog::alert("Senha alterada", "").await,
                            Err(e) => dialog::alert("Erro ao alterar senha", e.to_string()).await,
                        }
                    });
                },
                "Senha"
            }
            if user.role != "admin" {
                div { style: "display: flex; flex-wrap: wrap; gap: 0.7rem; align-items: center; flex: 1",
                    div { class: "admin-folders",
                        for (kind , label) in folders.iter() {
                            label { key: "{kind}",
                                input {
                                    r#type: "checkbox",
                                    checked: user.folders.contains(kind),
                                    onchange: {
                                        let (u, k, set_folder) = (user.clone(), kind.clone(), set_folder.clone());
                                        move |e: FormEvent| set_folder(u.clone(), k.clone(), e.checked())
                                    },
                                }
                                "{label}"
                            }
                        }
                    }
                    button { class: "admin-vid-btn", onclick: move |_| panel.set(!panel()), "Vídeos ({checked})" }
                    button {
                        class: "admin-del",
                        onclick: move |_| {
                            let u = del_user.clone();
                            spawn(async move {
                                if !dialog::confirm(format!("Excluir o usuário \"{}\"?", u.username), "", "Excluir", true).await {
                                    return;
                                }
                                if api::send_ok(Method::DELETE, format!("/admin/users/{}", u.id), None).await.is_ok() {
                                    on_delete.call(u.id);
                                }
                            });
                        },
                        "Excluir"
                    }
                    if panel() {
                        div { class: "admin-videos",
                            input { r#type: "text", placeholder: "Filtrar títulos...", value: "{filter}", oninput: move |e| filter.set(e.value()) }
                            div {
                                for (kind , label , items) in groups.iter() {
                                    div { key: "{kind}",
                                        label { class: "admin-tree-header",
                                            input {
                                                r#type: "checkbox",
                                                checked: user.folders.contains(kind),
                                                onchange: {
                                                    let (u, k, set_folder) = (user.clone(), kind.clone(), set_folder.clone());
                                                    move |e: FormEvent| set_folder(u.clone(), k.clone(), e.checked())
                                                },
                                            }
                                            {format!("{} ({}/{})", label, items.iter().filter(|i| has_access(&user, i)).count(), items.len())}
                                        }
                                        for item in items.iter() {
                                            label { key: "{item.key}", class: "admin-video-item admin-tree-item",
                                                input {
                                                    r#type: "checkbox",
                                                    checked: has_access(&user, item),
                                                    onchange: {
                                                        let (u, it, set_item) = (user.clone(), item.clone(), set_item.clone());
                                                        move |e: FormEvent| set_item(u.clone(), it.clone(), e.checked())
                                                    },
                                                }
                                                {item.pt_title.clone().unwrap_or_else(|| item.title.clone())}
                                            }
                                        }
                                    }
                                }
                                if groups.is_empty() {
                                    div { class: "admin-empty", "Nada encontrado" }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
