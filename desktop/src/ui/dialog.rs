//! Confirmação, aviso e pergunta (no lugar do SweetAlert2 / prompt / alert do site).

use std::cell::RefCell;

use dioxus::prelude::*;
use tokio::sync::oneshot;

use crate::bridge;

#[derive(Clone, Debug, PartialEq)]
pub struct Dialog {
    pub title: String,
    pub text: String,
    pub confirm: String,
    pub cancel: Option<String>,
    pub danger: bool,
    /// campo de texto (prompt); true = senha
    pub input: Option<bool>,
}

pub static DIALOG: GlobalSignal<Option<Dialog>> = Signal::global(|| None);

thread_local! {
    static REPLY: RefCell<Option<oneshot::Sender<Option<String>>>> = const { RefCell::new(None) };
}

async fn show(dialog: Dialog) -> Option<String> {
    answer(None);
    let (tx, rx) = oneshot::channel();
    REPLY.with(|r| *r.borrow_mut() = Some(tx));
    let has_input = dialog.input.is_some();
    *DIALOG.write() = Some(dialog);
    if has_input {
        bridge::focus("vdlgInput", false);
    }
    rx.await.ok().flatten()
}

/// Responde o diálogo aberto (None = cancelou).
pub fn answer(value: Option<String>) {
    if let Some(tx) = REPLY.with(|r| r.borrow_mut().take()) {
        let _ = tx.send(value);
    }
    if DIALOG.peek().is_some() {
        *DIALOG.write() = None;
    }
}

pub async fn confirm(title: impl Into<String>, text: impl Into<String>, confirm: impl Into<String>, danger: bool) -> bool {
    show(Dialog { title: title.into(), text: text.into(), confirm: confirm.into(), cancel: Some("Cancelar".into()), danger, input: None })
        .await
        .is_some()
}

pub async fn alert(title: impl Into<String>, text: impl Into<String>) {
    show(Dialog { title: title.into(), text: text.into(), confirm: "OK".into(), cancel: None, danger: false, input: None }).await;
}

pub async fn prompt(title: impl Into<String>, password: bool) -> Option<String> {
    show(Dialog { title: title.into(), text: String::new(), confirm: "OK".into(), cancel: Some("Cancelar".into()), danger: false, input: Some(password) }).await
}

#[component]
pub fn DialogHost() -> Element {
    let mut value = use_signal(String::new);
    let Some(d) = DIALOG.read().clone() else { return rsx! {} };
    rsx! {
        div {
            class: "vdlg-overlay",
            onclick: move |_| answer(None),
            div { class: "vdlg", onclick: move |e| e.stop_propagation(),
                div { class: "vdlg-title", "{d.title}" }
                if !d.text.is_empty() {
                    div { class: "vdlg-text", "{d.text}" }
                }
                if let Some(password) = d.input {
                    input {
                        id: "vdlgInput",
                        r#type: if password { "password" } else { "text" },
                        spellcheck: "false",
                        value: "{value}",
                        oninput: move |e| value.set(e.value()),
                        onkeydown: move |e| {
                            if e.key() == Key::Enter {
                                answer(Some(value.peek().clone()));
                                value.set(String::new());
                            }
                        },
                    }
                }
                div { class: "vdlg-actions",
                    if let Some(cancel) = d.cancel.clone() {
                        button { class: "vdlg-btn vdlg-cancel", onclick: move |_| { value.set(String::new()); answer(None) }, "{cancel}" }
                    }
                    button {
                        class: if d.danger { "vdlg-btn vdlg-ok danger" } else { "vdlg-btn vdlg-ok" },
                        onclick: move |_| {
                            answer(Some(value.peek().clone()));
                            value.set(String::new());
                        },
                        "{d.confirm}"
                    }
                }
            }
        }
    }
}
