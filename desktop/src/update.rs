//! Atualização automática pela loja (app.cutwise.site/vault), igual ao Concord e ao
//! Escutify: ao abrir e a cada 30 min consulta /api/latest?platform=desktop; se a versão
//! publicada for MAIOR que esta, aparece "Atualizar" no topo. O .exe novo é baixado PELO
//! PRÓPRIO APP com a chave da loja (sem a marca "veio da internet", então o Windows não
//! mostra aviso), conferido pelo SHA-256 publicado, troca de lugar com o atual (o Windows
//! deixa renomear um .exe em uso) e o app reabre sozinho.

use std::path::{Path, PathBuf};
use std::time::Duration;

use dioxus::prelude::*;
use futures_util::StreamExt;
use serde::Deserialize;
use sha2::Digest;

use crate::model::{toast, Tone};
use crate::{api, rt};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
const STORE: &str = "https://app.cutwise.site/vault";
/// chave de download da loja (arquivo fora do código: desktop/store.key)
const STORE_KEY: &str = include_str!("../store.key");
const CHECK_EVERY_MS: u64 = 30 * 60 * 1000;
/// o app novo recebe isto ao reabrir depois de se atualizar
const AFTER_UPDATE: &str = "--after-update";

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Phase {
    Idle,
    Downloading,
    Restarting,
}

#[derive(Clone, Debug, PartialEq)]
pub struct UpdateState {
    pub available: Option<String>,
    pub phase: Phase,
    /// 0..1; None = tamanho desconhecido
    pub progress: Option<f64>,
}

pub static UPDATE: GlobalSignal<UpdateState> = Signal::global(|| UpdateState { available: None, phase: Phase::Idle, progress: None });

#[derive(Deserialize, Default)]
struct StoreLatest {
    version: Option<String>,
    sha256: Option<String>,
    download: Option<String>,
}

/// "1.10.0" > "1.9.3"
pub fn newer(a: &str, b: &str) -> bool {
    let parse = |v: &str| v.split('.').map(|p| p.trim().parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    let (mut pa, mut pb) = (parse(a), parse(b));
    let n = pa.len().max(pb.len());
    pa.resize(n, 0);
    pb.resize(n, 0);
    pa > pb
}

fn sibling(exe: &Path, suffix: &str) -> PathBuf {
    let mut name = exe.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    exe.with_file_name(name)
}

/// Antes de abrir a janela: logo depois de atualizar, espera o processo antigo sair (o
/// WebView2 dele ainda está fechando) e apaga o .exe antigo.
pub fn on_launch() {
    if std::env::args().any(|a| a == AFTER_UPDATE) {
        std::thread::sleep(Duration::from_millis(1500));
    }
    if let Ok(exe) = std::env::current_exe() {
        let _ = std::fs::remove_file(sibling(&exe, ".old"));
        let _ = std::fs::remove_file(sibling(&exe, ".new"));
        let _ = std::fs::remove_file(sibling(&exe, ".new.part"));
    }
}

async fn latest() -> Result<StoreLatest, String> {
    let r = api::HTTP
        .get(format!("{STORE}/api/latest?platform=desktop"))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("loja respondeu {}", r.status()));
    }
    r.json().await.map_err(|e| e.to_string())
}

async fn check() {
    // build de desenvolvimento: não troca o .exe do cargo
    if cfg!(debug_assertions) {
        return;
    }
    let Ok(store) = rt::bg(latest()).await else { return };
    let available = store.version.filter(|v| newer(v, VERSION));
    if UPDATE.peek().available != available {
        UPDATE.write().available = available;
    }
}

/// Ao abrir e a cada 30 min. Avisa se acabou de atualizar.
pub fn start_checks() {
    if std::env::args().any(|a| a == AFTER_UPDATE) {
        toast(format!("Vault atualizado para a versão {VERSION}"), Tone::Success);
    }
    spawn_forever(async {
        loop {
            check().await;
            rt::sleep(CHECK_EVERY_MS).await;
        }
    });
}

/// "Atualizar": baixa, troca o .exe e reabre.
pub fn start() {
    if UPDATE.peek().phase != Phase::Idle {
        return;
    }
    {
        let mut state = UPDATE.write();
        state.phase = Phase::Downloading;
        state.progress = None;
    }
    let (tx, mut rx) = tokio::sync::watch::channel::<Option<f64>>(None);
    spawn_forever(async move {
        while rx.changed().await.is_ok() {
            let value = *rx.borrow();
            UPDATE.write().progress = value;
        }
    });
    spawn_forever(async move {
        match rt::bg(install(tx)).await {
            Ok(exe) => {
                UPDATE.write().phase = Phase::Restarting;
                crate::player::close_now();
                if std::process::Command::new(&exe).arg(AFTER_UPDATE).spawn().is_ok() {
                    std::process::exit(0);
                }
                toast("Atualizado. Feche e abra o Vault.", Tone::Success);
            }
            Err(err) => {
                UPDATE.write().phase = Phase::Idle;
                toast(format!("Não consegui atualizar: {err}"), Tone::Error);
            }
        }
    });
}

async fn install(progress: tokio::sync::watch::Sender<Option<f64>>) -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let store = latest().await?;
    let (Some(url), Some(sha256)) = (store.download, store.sha256) else {
        return Err("nenhuma versão publicada na loja".into());
    };
    let r = api::HTTP
        .get(&url)
        .header("X-Store-Key", STORE_KEY.trim())
        .timeout(Duration::from_secs(600))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("servidor respondeu {}", r.status()));
    }
    let total = r.content_length().unwrap_or(0);
    let mut data = Vec::with_capacity(total as usize);
    let mut stream = r.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        data.extend_from_slice(&chunk);
        if total > 0 {
            let _ = progress.send(Some(data.len() as f64 / total as f64));
        }
    }
    // só troca se veio exatamente o arquivo publicado
    let got: String = sha2::Sha256::digest(&data).iter().map(|b| format!("{b:02x}")).collect();
    if !data.starts_with(b"MZ") || !got.eq_ignore_ascii_case(sha256.trim()) {
        return Err("o arquivo baixado não confere (SHA-256)".into());
    }
    let (new, part) = (sibling(&exe, ".new"), sibling(&exe, ".new.part"));
    std::fs::write(&part, &data).map_err(|e| e.to_string())?;
    std::fs::rename(&part, &new).map_err(|e| e.to_string())?;
    let old = sibling(&exe, ".old");
    let _ = std::fs::remove_file(&old);
    std::fs::rename(&exe, &old).map_err(|e| format!("a pasta do app não aceita escrita: {e}"))?;
    if let Err(e) = std::fs::rename(&new, &exe) {
        // desfaz: o app continua como estava
        let _ = std::fs::rename(&old, &exe);
        return Err(e.to_string());
    }
    Ok(exe)
}

#[cfg(test)]
mod tests {
    #[test]
    fn versions() {
        assert!(super::newer("1.10.0", "1.9.3"));
        assert!(!super::newer("1.0.0", "1.0.0"));
        assert!(!super::newer("0.9", "1.0.0"));
    }
}
