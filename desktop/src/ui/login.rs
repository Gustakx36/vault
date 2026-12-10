//! Entrar (porta do `LoginOverlay`): usuário/senha ou QR Code. O QR aponta para
//! nexus.cutwise.site/qr/<id>; o celular (app ou site, já logado) aprova e o desktop
//! entra sozinho (consulta a cada 2s).

use dioxus::prelude::*;

use crate::api::{self, QrOutcome, QrSession};
use crate::{model, rt};

const QR_POLL_MS: u64 = 2000;

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Password,
    Qr,
}

#[derive(Clone, PartialEq)]
enum QrState {
    Loading,
    Ready(String),
    Expired,
    Error,
}

fn qr_svg(text: &str) -> Option<String> {
    use qrcode::render::svg;
    let code = qrcode::QrCode::new(text.as_bytes()).ok()?;
    let image = code
        .render::<svg::Color>()
        .min_dimensions(220, 220)
        .dark_color(svg::Color("#0a0a0a"))
        .light_color(svg::Color("#f0f0f0"))
        .quiet_zone(false)
        .build();
    image.find("<svg").map(|i| image[i..].to_string())
}

#[component]
pub fn LoginOverlay() -> Element {
    let mut mode = use_signal(|| Mode::Password);
    let mut username = use_signal(String::new);
    let mut password = use_signal(String::new);
    let mut error = use_signal(String::new);
    let mut submitting = use_signal(|| false);
    let mut qr = use_signal(|| QrState::Loading);
    // cada sessão de QR tem um número: trocar de modo ou gerar outro encerra a consulta antiga
    let mut qr_gen = use_signal(|| 0u64);

    let mut start_qr = move || {
        let g = *qr_gen.peek() + 1;
        qr_gen.set(g);
        qr.set(QrState::Loading);
        spawn(async move {
            let Ok(session) = api::qr_create().await else {
                if *qr_gen.peek() == g {
                    qr.set(QrState::Error);
                }
                return;
            };
            let url = format!("{}/qr/{}", api::SERVER, session.qr_id);
            match qr_svg(&url) {
                Some(svg) => qr.set(QrState::Ready(svg)),
                None => {
                    qr.set(QrState::Error);
                    return;
                }
            }
            loop {
                rt::sleep(QR_POLL_MS).await;
                if *qr_gen.peek() != g || *mode.peek() != Mode::Qr {
                    return;
                }
                match api::qr_poll(QrSession { ..session.clone() }).await {
                    QrOutcome::Approved => {
                        model::logged_in();
                        return;
                    }
                    QrOutcome::Expired => {
                        qr.set(QrState::Expired);
                        return;
                    }
                    QrOutcome::Pending => {}
                }
            }
        });
    };

    let mut submit = move || {
        let user = username.peek().trim().to_string();
        let pass = password.peek().clone();
        if user.is_empty() || pass.is_empty() {
            error.set("Preencha todos os campos".into());
            return;
        }
        if *submitting.peek() {
            return;
        }
        submitting.set(true);
        spawn(async move {
            let result = api::login(user, pass).await;
            submitting.set(false);
            match result {
                Ok(()) => model::logged_in(),
                Err(e) => error.set(e.to_string()),
            }
        });
    };

    rsx! {
        div { class: "login-overlay", id: "loginOverlay",
            div { class: "login-box",
                div { class: "login-logo", "VAULT" }
                div { class: "login-sub", "acesso restrito" }
                if mode() == Mode::Password {
                    div { class: "form-group",
                        label { "Usuário" }
                        input {
                            r#type: "text",
                            id: "loginUser",
                            autofocus: true,
                            spellcheck: "false",
                            value: "{username}",
                            oninput: move |e| username.set(e.value()),
                            onkeydown: move |e| if e.key() == Key::Enter { submit() },
                        }
                    }
                    div { class: "form-group",
                        label { "Senha" }
                        input {
                            r#type: "password",
                            id: "loginPass",
                            value: "{password}",
                            oninput: move |e| password.set(e.value()),
                            onkeydown: move |e| if e.key() == Key::Enter { submit() },
                        }
                    }
                    button { class: "btn-login", id: "btnLogin", disabled: submitting(), onclick: move |_| submit(),
                        if submitting() { "Entrando..." } else { "Entrar" }
                    }
                    div { class: "login-error", id: "loginError", "{error}" }
                    div {
                        class: "login-toggle",
                        onclick: move |_| {
                            error.set(String::new());
                            mode.set(Mode::Qr);
                            start_qr();
                        },
                        "Entrar com QR Code"
                    }
                } else {
                    div { class: "qr-login-box",
                        match qr() {
                            QrState::Loading => rsx! {
                                div { class: "qr-login-status",
                                    div { class: "spinner" }
                                    "Gerando QR Code..."
                                }
                            },
                            QrState::Ready(svg) => rsx! {
                                div { class: "qr-login-svg", dangerous_inner_html: "{svg}" }
                                div { class: "qr-login-hint", "Aponte a câmera do celular para o código e confirme o login por lá" }
                                div { class: "qr-login-status",
                                    div { class: "spinner" }
                                    "Aguardando confirmação..."
                                }
                            },
                            QrState::Expired => rsx! {
                                div { class: "qr-login-hint", "QR Code expirado" }
                                button { class: "btn-login", onclick: move |_| start_qr(), "Gerar novo QR Code" }
                            },
                            QrState::Error => rsx! {
                                div { class: "qr-login-hint", "Não foi possível gerar o QR Code" }
                                button { class: "btn-login", onclick: move |_| start_qr(), "Tentar novamente" }
                            },
                        }
                    }
                    div {
                        class: "login-toggle",
                        onclick: move |_| {
                            error.set(String::new());
                            let n = *qr_gen.peek() + 1;
                            qr_gen.set(n);
                            mode.set(Mode::Password);
                        },
                        "Entrar com usuário e senha"
                    }
                }
            }
        }
    }
}
