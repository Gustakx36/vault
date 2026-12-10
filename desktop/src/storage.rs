//! O que o app guarda no computador (equivalente ao localStorage do site): sessão,
//! preferências de legenda/áudio, id do aparelho (controle remoto) e o cache de imagens.
//! Tudo em %LOCALAPPDATA%\Vault.

use std::path::PathBuf;
use std::sync::OnceLock;

use serde::de::DeserializeOwned;
use serde::Serialize;

static DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn dir() -> PathBuf {
    DIR.get_or_init(|| {
        let base = dirs::data_local_dir().unwrap_or_else(std::env::temp_dir).join("Vault");
        let _ = std::fs::create_dir_all(base.join("img"));
        base
    })
    .clone()
}

pub fn img_dir() -> PathBuf {
    dir().join("img")
}

pub fn read<T: DeserializeOwned>(name: &str) -> Option<T> {
    let bytes = std::fs::read(dir().join(name)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Grava já (arquivo temporário + rename: nunca fica pela metade). Arquivos pequenos.
pub fn write<T: Serialize>(name: &str, value: &T) {
    let Ok(data) = serde_json::to_vec(value) else { return };
    let target = dir().join(name);
    let tmp = target.with_extension("tmp");
    if std::fs::write(&tmp, &data).is_ok() {
        let _ = std::fs::rename(&tmp, &target);
    }
}

pub fn remove(name: &str) {
    let _ = std::fs::remove_file(dir().join(name));
}

/// Apaga o cache de imagens (botão "↺ Cache").
pub fn clear_images() {
    if let Ok(entries) = std::fs::read_dir(img_dir()) {
        for entry in entries.flatten() {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}
