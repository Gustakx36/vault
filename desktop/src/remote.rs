//! Controle remoto: o desktop é HOST (receptor), igual ao site — quem comanda é o app do
//! celular. WebSocket em /ws: `auth` com token + id do aparelho, recebe `cmd` e responde
//! com o estado do player (`state`). O User-Agent "VaultDesktop" faz o servidor listar este
//! aparelho como desktop. Reconecta sozinho (1s → 30s).

use std::cell::RefCell;
use std::time::Duration;

use dioxus::prelude::*;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

use crate::{api, player, rt, storage};

const WS_URL: &str = "wss://nexus.cutwise.site/ws";

#[derive(Serialize, Deserialize)]
struct Device {
    id: String,
}

/// Identidade persistente do aparelho: reconectar substitui a sessão antiga em vez de duplicar.
fn device_id() -> String {
    if let Some(d) = storage::read::<Device>("device.json") {
        return d.id;
    }
    let id = format!("desktop-{:x}-{:x}", fastrand::u64(..), fastrand::u64(..));
    storage::write("device.json", &Device { id: id.clone() });
    id
}

struct Link {
    /// estado para mandar ao servidor
    out: mpsc::UnboundedSender<String>,
    /// fecha a conexão atual (troca de conta, sair)
    stop: tokio::sync::watch::Sender<bool>,
}

thread_local! {
    static LINK: RefCell<Option<Link>> = const { RefCell::new(None) };
}

pub fn connect() {
    disconnect();
    if api::token().is_none() {
        return;
    }
    let (out_tx, out_rx) = mpsc::unbounded_channel::<String>();
    let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<(String, Value)>();
    let (stop_tx, stop_rx) = tokio::sync::watch::channel(false);
    LINK.with(|l| *l.borrow_mut() = Some(Link { out: out_tx, stop: stop_tx }));
    rt::fire(run(out_rx, cmd_tx, stop_rx, device_id()));
    // comandos chegam no segundo plano e são executados aqui, na thread da interface
    spawn_forever(async move {
        while let Some((cmd, payload)) = cmd_rx.recv().await {
            player::on_remote(&cmd, &payload);
        }
    });
}

pub fn disconnect() {
    LINK.with(|l| {
        if let Some(link) = l.borrow_mut().take() {
            let _ = link.stop.send(true);
        }
    });
}

/// Voltou do sono / da rede: se caiu, reconecta já (sem esperar o recuo).
pub fn reconnect_now() {
    let alive = LINK.with(|l| l.borrow().as_ref().is_some_and(|link| !link.out.is_closed()));
    if !alive && *crate::model::LOGGED_IN.peek() {
        connect();
    }
}

pub fn send_state(state: Value) {
    LINK.with(|l| {
        if let Some(link) = l.borrow().as_ref() {
            let mut msg = json!({ "type": "state" });
            if let (Value::Object(m), Value::Object(s)) = (&mut msg, state) {
                m.extend(s);
            }
            let _ = link.out.send(msg.to_string());
        }
    });
}

async fn run(
    mut out_rx: mpsc::UnboundedReceiver<String>,
    cmd_tx: mpsc::UnboundedSender<(String, Value)>,
    mut stop: tokio::sync::watch::Receiver<bool>,
    device: String,
) {
    let mut backoff = 1000u64;
    loop {
        if *stop.borrow() {
            return;
        }
        let Some(token) = api::token() else { return };
        let mut request = match WS_URL.into_client_request() {
            Ok(r) => r,
            Err(_) => return,
        };
        if let Ok(ua) = api::USER_AGENT.parse() {
            request.headers_mut().insert("User-Agent", ua);
        }
        if let Ok((ws, _)) = tokio_tungstenite::connect_async(request).await {
            backoff = 1000;
            let (mut sink, mut stream) = ws.split();
            let auth = json!({ "type": "auth", "token": token, "deviceId": device }).to_string();
            if sink.send(Message::Text(auth.into())).await.is_ok() {
                let mut keepalive = tokio::time::interval(Duration::from_secs(20));
                keepalive.tick().await;
                loop {
                    tokio::select! {
                        _ = stop.changed() => {
                            let _ = sink.close().await;
                            return;
                        }
                        _ = keepalive.tick() => {
                            if sink.send(Message::Text(json!({ "type": "ping" }).to_string().into())).await.is_err() { break; }
                        }
                        out = out_rx.recv() => {
                            let Some(text) = out else { return };
                            if sink.send(Message::Text(text.into())).await.is_err() { break; }
                        }
                        incoming = stream.next() => {
                            match incoming {
                                Some(Ok(Message::Text(text))) => {
                                    let Ok(msg) = serde_json::from_str::<Value>(&text) else { continue };
                                    if msg.get("type").and_then(Value::as_str) == Some("cmd") {
                                        let cmd = msg.get("cmd").and_then(Value::as_str).unwrap_or("").to_string();
                                        let payload = msg.get("payload").cloned().unwrap_or(Value::Null);
                                        let _ = cmd_tx.send((cmd, payload));
                                    }
                                }
                                Some(Ok(Message::Ping(data))) => { let _ = sink.send(Message::Pong(data)).await; }
                                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                                _ => {}
                            }
                        }
                    }
                }
            }
        }
        // estado acumulado enquanto estava desconectado não vale mais
        while out_rx.try_recv().is_ok() {}
        tokio::select! {
            _ = stop.changed() => return,
            _ = tokio::time::sleep(Duration::from_millis(backoff)) => {}
        }
        backoff = (backoff * 2).min(30_000);
    }
}
