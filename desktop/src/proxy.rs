//! Protocolo interno `vault://` (no Windows: http://vault.localhost).
//!
//! - `/assets/…`: hls.js, fontes e ícone embutidos no .exe (nada de CDN).
//! - `/poster`, `/backdrop`, `/still`: imagens da biblioteca com cache em disco. As URLs já
//!   vêm versionadas (`&v=`), então uma vez baixada a imagem nunca mais vai à rede (o site
//!   revalida cada pôster a cada abertura).
//! - todo o resto (HLS e legendas): repassado ao servidor com o token no cabeçalho. Como a
//!   página chama o mesmo endereço, não há CORS no caminho.
//!
//! O vídeo MP4/MKV NÃO passa por aqui: o `<video>` lê direto do servidor (rede do próprio
//! WebView2, com Range nativo), que é o caminho mais rápido.

use std::borrow::Cow;
use std::time::Duration;

use dioxus::desktop::wry::http::{header, Request, Response, StatusCode};
use dioxus::desktop::wry::RequestAsyncResponder;
use sha2::Digest;

use crate::{api, rt, storage};

pub const BASE: &str = if cfg!(windows) { "http://vault.localhost" } else { "vault://localhost" };

const HLS_JS: &[u8] = include_bytes!("../assets/hls.min.js");
const ICON: &[u8] = include_bytes!("../assets/icon.png");
const FONTS: [(&str, &[u8]); 2] = [
    ("BebasNeue.woff2", include_bytes!("../assets/fonts/BebasNeue.woff2")),
    ("DMSans.woff2", include_bytes!("../assets/fonts/DMSans.woff2")),
];

/// Caminho do servidor ("/poster?key=…") → endereço que a página usa.
pub fn local(path: &str) -> String {
    if path.starts_with("http://") || path.starts_with("https://") {
        path.to_string()
    } else {
        format!("{BASE}{path}")
    }
}

/// Imagem: caminho do servidor passa pelo cache; URL completa (TMDB) vai direto.
pub fn img(path: &Option<String>) -> Option<String> {
    path.as_deref().filter(|p| !p.is_empty()).map(local)
}

fn respond(status: StatusCode, mime: &str, cache: &str, body: Cow<'static, [u8]>) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, cache)
        .body(body)
        .unwrap()
}

fn not_found() -> Response<Cow<'static, [u8]>> {
    respond(StatusCode::NOT_FOUND, "text/plain", "no-store", Cow::Borrowed(b"not found"))
}

pub fn handle(request: Request<Vec<u8>>, responder: RequestAsyncResponder) {
    let uri = request.uri();
    let path = uri.path().to_string();
    let path_query = match uri.query() {
        Some(q) => format!("{path}?{q}"),
        None => path.clone(),
    };

    if request.method() == "OPTIONS" {
        responder.respond(
            Response::builder()
                .status(StatusCode::NO_CONTENT)
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "*")
                .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
                .body(Cow::Borrowed(&[][..]))
                .unwrap(),
        );
        return;
    }

    if let Some(asset) = path.strip_prefix("/assets/") {
        let immutable = "public, max-age=31536000, immutable";
        let response = match asset {
            "hls.min.js" => respond(StatusCode::OK, "text/javascript", immutable, Cow::Borrowed(HLS_JS)),
            "icon.png" => respond(StatusCode::OK, "image/png", immutable, Cow::Borrowed(ICON)),
            other => match other.strip_prefix("fonts/").and_then(|n| FONTS.iter().find(|(f, _)| *f == n)) {
                Some((_, bytes)) => respond(StatusCode::OK, "font/woff2", immutable, Cow::Borrowed(bytes)),
                None => not_found(),
            },
        };
        responder.respond(response);
        return;
    }

    let range = request.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).map(str::to_string);
    let cached_image = matches!(path.as_str(), "/poster" | "/backdrop" | "/still");
    rt::RT.spawn(async move {
        let response = if cached_image { image(path_query).await } else { forward(path_query, range).await };
        responder.respond(response);
    });
}

fn image_mime(data: &[u8]) -> &'static str {
    if data.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if data.len() > 12 && &data[0..4] == b"RIFF" && &data[8..12] == b"WEBP" {
        "image/webp"
    } else if data.starts_with(b"GIF8") {
        "image/gif"
    } else {
        "image/jpeg"
    }
}

async fn image(path_query: String) -> Response<Cow<'static, [u8]>> {
    let name: String = sha2::Sha256::digest(path_query.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect();
    let file = storage::img_dir().join(name);
    let cache = "public, max-age=31536000, immutable";
    if let Ok(data) = tokio::fs::read(&file).await {
        if !data.is_empty() {
            return respond(StatusCode::OK, image_mime(&data), cache, Cow::Owned(data));
        }
    }
    let result = api::HTTP.get(api::url(&path_query)).timeout(Duration::from_secs(30)).send().await;
    let Ok(response) = result else { return not_found() };
    if !response.status().is_success() {
        return respond(StatusCode::from_u16(response.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY), "text/plain", "no-store", Cow::Borrowed(b""));
    }
    let Ok(data) = response.bytes().await else { return not_found() };
    let data = data.to_vec();
    let tmp = file.with_extension("part");
    if tokio::fs::write(&tmp, &data).await.is_ok() {
        let _ = tokio::fs::rename(&tmp, &file).await;
    }
    respond(StatusCode::OK, image_mime(&data), cache, Cow::Owned(data))
}

async fn forward(path_query: String, range: Option<String>) -> Response<Cow<'static, [u8]>> {
    let mut req = api::HTTP.get(api::url(&path_query)).timeout(Duration::from_secs(60));
    if let Some(token) = api::token() {
        req = req.bearer_auth(token);
    }
    if let Some(r) = range {
        req = req.header(header::RANGE.as_str(), r);
    }
    let response = match req.send().await {
        Ok(r) => r,
        Err(_) => return respond(StatusCode::BAD_GATEWAY, "text/plain", "no-store", Cow::Borrowed(b"")),
    };
    let status = StatusCode::from_u16(response.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let headers = response.headers().clone();
    let body = match response.bytes().await {
        Ok(b) => b.to_vec(),
        Err(_) => return respond(StatusCode::BAD_GATEWAY, "text/plain", "no-store", Cow::Borrowed(b"")),
    };
    let mut builder = Response::builder().status(status).header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    for name in ["content-type", "content-range", "accept-ranges", "cache-control", "etag"] {
        if let Some(v) = headers.get(name).and_then(|v| v.to_str().ok()) {
            builder = builder.header(name, v);
        }
    }
    builder = builder.header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "Content-Range, Content-Length, Accept-Ranges");
    builder.body(Cow::Owned(body)).unwrap()
}
