//! Cliente da API do Vault (nexus.cutwise.site): as mesmas rotas e contratos do site.
//! Toda chamada roda no runtime de segundo plano; a interface só recebe o resultado.

use std::collections::HashMap;
use std::fmt;
use std::sync::{LazyLock, RwLock};
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::Method;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc;

use crate::{rt, storage};

pub const SERVER: &str = "https://nexus.cutwise.site";
pub const USER_AGENT: &str = concat!("VaultDesktop/", env!("CARGO_PKG_VERSION"), " (Windows)");

pub static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(15))
        .pool_idle_timeout(Duration::from_secs(90))
        .build()
        .expect("cliente http")
});

// ── sessão ────────────────────────────────────────────────────────────────────

#[derive(Default, Serialize, Deserialize)]
struct Session {
    token: Option<String>,
}

static TOKEN: LazyLock<RwLock<Option<String>>> =
    LazyLock::new(|| RwLock::new(storage::read::<Session>("session.json").and_then(|s| s.token)));

pub fn token() -> Option<String> {
    TOKEN.read().ok().and_then(|t| t.clone())
}

pub fn set_token(token: Option<String>) {
    if let Ok(mut t) = TOKEN.write() {
        *t = token.clone();
    }
    match token {
        Some(_) => storage::write("session.json", &Session { token }),
        None => storage::remove("session.json"),
    }
}

// ── erros ─────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq)]
pub enum ApiError {
    Unauthorized,
    Http(u16, String),
    Net(String),
}

impl ApiError {
    pub fn status(&self) -> u16 {
        match self {
            ApiError::Unauthorized => 401,
            ApiError::Http(code, _) => *code,
            ApiError::Net(_) => 0,
        }
    }
}

impl fmt::Display for ApiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ApiError::Unauthorized => write!(f, "Sessão expirada"),
            ApiError::Http(_, msg) => write!(f, "{msg}"),
            ApiError::Net(_) => write!(f, "Erro de conexão"),
        }
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

/// URL absoluta no servidor ("/api/x" → "https://nexus.cutwise.site/api/x").
pub fn url(path: &str) -> String {
    if path.starts_with("http://") || path.starts_with("https://") {
        path.to_string()
    } else {
        format!("{SERVER}{path}")
    }
}

/// Codifica para query/caminho (como encodeURIComponent).
pub fn enc(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for b in value.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

async fn error_of(response: reqwest::Response) -> ApiError {
    let status = response.status().as_u16();
    if status == 401 {
        return ApiError::Unauthorized;
    }
    let text = response.text().await.unwrap_or_default();
    let msg = serde_json::from_str::<Value>(&text)
        .ok()
        .and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_else(|| if text.trim().is_empty() || text.len() > 300 { format!("Erro {status}") } else { text });
    ApiError::Http(status, msg)
}

async fn request_raw(method: Method, path: String, body: Option<Value>, auth: bool) -> ApiResult<reqwest::Response> {
    let mut req = HTTP.request(method, url(&path)).timeout(Duration::from_secs(120));
    if auth {
        req = req.bearer_auth(token().unwrap_or_default());
    }
    if let Some(body) = body {
        req = req.json(&body);
    }
    let response = req.send().await.map_err(|e| ApiError::Net(e.to_string()))?;
    if !response.status().is_success() {
        return Err(error_of(response).await);
    }
    Ok(response)
}

async fn request_json<T: DeserializeOwned>(method: Method, path: String, body: Option<Value>, auth: bool) -> ApiResult<T> {
    let response = request_raw(method, path, body, auth).await?;
    let bytes = response.bytes().await.map_err(|e| ApiError::Net(e.to_string()))?;
    if bytes.is_empty() {
        return serde_json::from_value(Value::Null).map_err(|e| ApiError::Net(e.to_string()));
    }
    serde_json::from_slice(&bytes).map_err(|e| ApiError::Net(e.to_string()))
}

/// Resultado de volta na thread da interface; 401 derruba a sessão (igual ao site).
async fn finish<T>(result: ApiResult<T>) -> ApiResult<T> {
    if let Err(ApiError::Unauthorized) = &result {
        crate::model::on_unauthorized();
    }
    result
}

pub async fn get<T: DeserializeOwned + Send + 'static>(path: impl Into<String>) -> ApiResult<T> {
    let path = path.into();
    finish(rt::bg(request_json(Method::GET, path, None, true)).await).await
}

pub async fn send<T: DeserializeOwned + Send + 'static>(method: Method, path: impl Into<String>, body: Value) -> ApiResult<T> {
    let path = path.into();
    finish(rt::bg(request_json(method, path, Some(body), true)).await).await
}

pub async fn post<T: DeserializeOwned + Send + 'static>(path: impl Into<String>, body: Value) -> ApiResult<T> {
    send(Method::POST, path, body).await
}

/// Sem resposta útil (só importa se deu certo).
pub async fn send_ok(method: Method, path: impl Into<String>, body: Option<Value>) -> ApiResult<()> {
    let path = path.into();
    finish(rt::bg(async move { request_raw(method, path, body, true).await.map(|_| ()) }).await).await
}

/// Texto (manifest HLS para a prévia do card).
pub async fn get_text(path: impl Into<String>) -> ApiResult<String> {
    let path = path.into();
    rt::bg(async move {
        let response = HTTP
            .get(url(&path))
            .bearer_auth(token().unwrap_or_default())
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .map_err(|e| ApiError::Net(e.to_string()))?;
        if !response.status().is_success() {
            return Err(error_of(response).await);
        }
        response.text().await.map_err(|e| ApiError::Net(e.to_string()))
    })
    .await
}

// ── auth ──────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct TokenReply {
    token: String,
}

/// Entrar (ou criar conta): guarda o token.
pub async fn login(username: String, password: String) -> ApiResult<()> {
    let reply: TokenReply = rt::bg(request_json(
        Method::POST,
        "/auth/login".into(),
        Some(json!({ "username": username, "password": password })),
        false,
    ))
    .await
    .map_err(|e| match e {
        ApiError::Unauthorized => ApiError::Http(401, "Usuário ou senha incorretos".into()),
        other => other,
    })?;
    set_token(Some(reply.token));
    Ok(())
}

/// Criar usuário (painel admin usa a rota pública de cadastro, como o site).
pub async fn register(username: String, password: String) -> ApiResult<()> {
    rt::bg(async move {
        request_raw(Method::POST, "/auth/register".into(), Some(json!({ "username": username, "password": password })), false)
            .await
            .map(|_| ())
    })
    .await
}

#[derive(Clone, Debug, Deserialize)]
pub struct QrSession {
    pub qr_id: String,
    pub device_secret: String,
}

pub async fn qr_create() -> ApiResult<QrSession> {
    rt::bg(request_json(Method::POST, "/auth/qr/create".into(), None, false)).await
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum QrOutcome {
    Pending,
    Expired,
    Approved,
}

pub async fn qr_poll(session: QrSession) -> QrOutcome {
    let path = format!("/auth/qr/status?qr_id={}&device_secret={}", enc(&session.qr_id), enc(&session.device_secret));
    let Ok(reply) = rt::bg(request_json::<Value>(Method::GET, path, None, false)).await else {
        return QrOutcome::Pending;
    };
    let status = reply.get("status").and_then(Value::as_str).unwrap_or("");
    match (status, reply.get("token").and_then(Value::as_str)) {
        ("approved", Some(token)) => {
            set_token(Some(token.to_string()));
            QrOutcome::Approved
        }
        ("expired", _) => QrOutcome::Expired,
        _ => QrOutcome::Pending,
    }
}

// ── biblioteca ────────────────────────────────────────────────────────────────

/// campo que pode vir como texto ou número ("2014" / 2014)
fn lenient_string<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Ok(match Option::<Value>::deserialize(d)? {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    })
}

fn lenient_f64<'de, D: Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> {
    Ok(match Option::<Value>::deserialize(d)? {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => s.parse().ok(),
        _ => None,
    })
}

fn lenient_bool<'de, D: Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    Ok(match Option::<Value>::deserialize(d)? {
        Some(Value::Bool(b)) => b,
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0) != 0.0,
        _ => false,
    })
}

fn null_default<'de, D, T>(d: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Default + Deserialize<'de>,
{
    Ok(Option::<T>::deserialize(d)?.unwrap_or_default())
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SubRef {
    #[serde(default)]
    pub lang: String,
    #[serde(default)]
    pub url: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Episode {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub file: String,
    #[serde(default, deserialize_with = "lenient_string")]
    pub season: Option<String>,
    #[serde(default, deserialize_with = "null_default")]
    pub subtitles: Vec<SubRef>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub tmdb_name: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct Item {
    pub key: String,
    #[serde(default)]
    pub title: String,
    #[serde(rename = "type", default)]
    pub kind: String,
    #[serde(default, deserialize_with = "null_default")]
    pub stream_type: String,
    #[serde(default, deserialize_with = "null_default")]
    pub episodes: Vec<Episode>,
    #[serde(default)]
    pub poster: Option<String>,
    #[serde(default)]
    pub backdrop: Option<String>,
    #[serde(default)]
    pub pt_title: Option<String>,
    #[serde(default)]
    pub original_title: Option<String>,
    #[serde(default, deserialize_with = "lenient_bool")]
    pub use_original_title: bool,
    #[serde(default)]
    pub overview: Option<String>,
    #[serde(default, deserialize_with = "lenient_f64")]
    pub rating: Option<f64>,
    #[serde(default, deserialize_with = "lenient_string")]
    pub year: Option<String>,
    #[serde(default, deserialize_with = "null_default")]
    pub genres: Vec<String>,
    #[serde(default)]
    pub tags: Option<String>,
}

impl Item {
    pub fn is_hls(&self) -> bool {
        self.stream_type == "hls"
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct ItemMeta {
    #[serde(default)]
    pub poster: Option<String>,
    #[serde(default)]
    pub backdrop: Option<String>,
    #[serde(default)]
    pub pt_title: Option<String>,
    #[serde(default)]
    pub original_title: Option<String>,
    #[serde(default, deserialize_with = "lenient_bool")]
    pub use_original_title: bool,
    #[serde(default)]
    pub overview: Option<String>,
    #[serde(default, deserialize_with = "lenient_f64")]
    pub rating: Option<f64>,
    #[serde(default, deserialize_with = "lenient_string")]
    pub year: Option<String>,
    #[serde(default, deserialize_with = "null_default")]
    pub genres: Vec<String>,
    #[serde(default)]
    pub tags: Option<String>,
    #[serde(default)]
    pub ep_names: Option<HashMap<String, String>>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Category {
    #[serde(rename = "type")]
    pub kind: String,
    pub label: String,
}

pub enum LibEvent {
    Cats(Vec<Category>),
    Basic(Vec<(String, Vec<Item>)>),
    /// os metadados chegam um por item; aqui vêm em lotes (um re-render por lote)
    Meta(Vec<(String, ItemMeta)>),
    Done,
}

#[derive(Deserialize)]
struct MetaEvent {
    key: String,
    meta: ItemMeta,
}

/// Biblioteca via SSE progressivo (cats → basic → meta* → done). O parse do JSON (alguns
/// MB) é feito aqui no segundo plano; a interface recebe tudo pronto.
pub fn library_stream() -> mpsc::UnboundedReceiver<LibEvent> {
    let (tx, rx) = mpsc::unbounded_channel();
    rt::fire(async move {
        let path = format!("/api/library?token={}", enc(&token().unwrap_or_default()));
        let response = match HTTP.get(url(&path)).send().await {
            Ok(r) if r.status().is_success() => r,
            _ => {
                let _ = tx.send(LibEvent::Done);
                return;
            }
        };
        let mut order: Vec<String> = Vec::new();
        let mut stream = response.bytes_stream();
        let mut buf: Vec<u8> = Vec::with_capacity(1 << 20);
        let mut metas: Vec<(String, ItemMeta)> = Vec::new();
        let flush = |metas: &mut Vec<(String, ItemMeta)>, tx: &mpsc::UnboundedSender<LibEvent>| {
            if !metas.is_empty() {
                let _ = tx.send(LibEvent::Meta(std::mem::take(metas)));
            }
        };
        let mut done = false;
        let mut last_flush = std::time::Instant::now();
        while let Some(chunk) = stream.next().await {
            let Ok(chunk) = chunk else { break };
            buf.extend_from_slice(&chunk);
            // eventos completos terminam em "\n\n"
            let mut start = 0;
            while let Some(pos) = find(&buf[start..], b"\n\n") {
                let block = &buf[start..start + pos];
                start += pos + 2;
                let text = String::from_utf8_lossy(block);
                let mut event = String::new();
                let mut data = String::new();
                for line in text.lines() {
                    if let Some(v) = line.strip_prefix("event:") {
                        event = v.trim().to_string();
                    } else if let Some(v) = line.strip_prefix("data:") {
                        data.push_str(v.strip_prefix(' ').unwrap_or(v));
                    }
                }
                match event.as_str() {
                    "cats" => {
                        if let Ok(cats) = serde_json::from_str::<Vec<Category>>(&data) {
                            order = cats.iter().map(|c| c.kind.clone()).collect();
                            let _ = tx.send(LibEvent::Cats(cats));
                        }
                    }
                    "basic" => {
                        if let Ok(map) = serde_json::from_str::<HashMap<String, Vec<Item>>>(&data) {
                            let mut list: Vec<(String, Vec<Item>)> = map.into_iter().collect();
                            list.sort_by_key(|(k, _)| order.iter().position(|o| o == k).unwrap_or(usize::MAX));
                            let _ = tx.send(LibEvent::Basic(list));
                        }
                    }
                    "meta" => {
                        if let Ok(m) = serde_json::from_str::<MetaEvent>(&data) {
                            metas.push((m.key, m.meta));
                        }
                    }
                    "done" => {
                        flush(&mut metas, &tx);
                        let _ = tx.send(LibEvent::Done);
                        done = true;
                    }
                    _ => {}
                }
            }
            buf.drain(..start);
            if last_flush.elapsed() > Duration::from_millis(120) {
                flush(&mut metas, &tx);
                last_flush = std::time::Instant::now();
            }
            if done {
                return;
            }
        }
        flush(&mut metas, &tx);
        let _ = tx.send(LibEvent::Done);
    });
    rx
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

// ── progresso / preferências ──────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Progress {
    #[serde(default)]
    pub position: f64,
    #[serde(default)]
    pub duration: f64,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct CwEntry {
    #[serde(default)]
    pub item_key: String,
    #[serde(default)]
    pub item_title: String,
    #[serde(default)]
    pub item_type: String,
    #[serde(default)]
    pub item_poster: Option<String>,
    #[serde(default)]
    pub episode_url: String,
    #[serde(default)]
    pub episode_name: String,
    #[serde(default, deserialize_with = "lenient_f64")]
    pub position: Option<f64>,
    #[serde(default, deserialize_with = "lenient_f64")]
    pub duration: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ProgressUpsert {
    pub item_key: String,
    pub item_title: String,
    pub item_type: String,
    pub item_poster: Option<String>,
    pub episode_url: String,
    pub episode_name: String,
    pub position: f64,
    pub duration: f64,
}

pub async fn save_progress(entry: ProgressUpsert) -> ApiResult<()> {
    send_ok(Method::POST, "/api/progress", Some(serde_json::to_value(entry).unwrap_or_default())).await
}

/// Dispara sem esperar (timer do player, fechar o player): nunca trava a interface.
pub fn save_progress_bg(entry: ProgressUpsert) {
    rt::fire(async move {
        let _ = request_raw(Method::POST, "/api/progress".into(), serde_json::to_value(entry).ok(), true).await;
    });
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    pub sub_color: String,
    pub sub_size: f64,
    pub sub_pos: f64,
    pub sub_lang: String,
    pub audio_lang: String,
}

impl Default for Prefs {
    fn default() -> Self {
        Prefs { sub_color: "#e8c84a".into(), sub_size: 1.65, sub_pos: 88.0, sub_lang: "off".into(), audio_lang: String::new() }
    }
}

// ── admin ─────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct AdminUser {
    pub id: i64,
    pub username: String,
    #[serde(default)]
    pub role: String,
    #[serde(default, deserialize_with = "null_default")]
    pub folders: Vec<String>,
    #[serde(default, deserialize_with = "null_default")]
    pub videos: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct AdminLibEntry {
    pub item_key: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub pt_title: Option<String>,
    #[serde(default)]
    pub original_title: Option<String>,
    #[serde(rename = "type", default)]
    pub kind: String,
    #[serde(default)]
    pub poster: Option<String>,
    #[serde(default, deserialize_with = "lenient_string")]
    pub year: Option<String>,
    #[serde(default)]
    pub episode_count: i64,
    #[serde(default, deserialize_with = "lenient_bool")]
    pub use_original_title: bool,
    #[serde(default)]
    pub tmdb_id: Option<i64>,
    #[serde(default)]
    pub tags: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Unprocessed {
    pub source: String,
    #[serde(default)]
    pub item_key: String,
    #[serde(default)]
    pub title: String,
    #[serde(rename = "type", default)]
    pub kind: String,
    #[serde(default)]
    pub total_episodes: i64,
    #[serde(default)]
    pub new_episodes: i64,
    #[serde(default)]
    pub in_library: bool,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct AdminEpisode {
    pub url: String,
    #[serde(default)]
    pub name: String,
    #[serde(default, deserialize_with = "lenient_string")]
    pub season: Option<String>,
    #[serde(default)]
    pub tmdb_name: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct ImageOption {
    pub url: String,
    #[serde(default)]
    pub full: String,
    #[serde(default)]
    pub lang: Option<String>,
}

/// Tamanho do arquivo de vídeo (para o indicador de velocidade do player).
pub async fn stream_size(path: String) -> Option<u64> {
    rt::bg(async move {
        let response = HTTP
            .get(url(&path))
            .bearer_auth(token().unwrap_or_default())
            .header("Range", "bytes=0-0")
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .ok()?;
        let range = response.headers().get("content-range")?.to_str().ok()?;
        range.rsplit('/').next()?.parse().ok()
    })
    .await
}
