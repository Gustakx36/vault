#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Vault para Windows: filmes e séries do servidor (nexus.cutwise.site), com o mesmo
//! funcionamento do site — catálogo, continuar assistindo, player, legendas/áudio,
//! controle remoto pelo celular, login por QR Code e o painel admin.

mod api;
mod bridge;
mod format;
mod model;
mod player;
mod proxy;
mod remote;
mod rt;
mod storage;
mod ui;
mod update;

use dioxus::desktop::tao::window::{Icon, Theme};
use dioxus::desktop::{Config, LogicalSize, WindowBuilder};

fn window_icon() -> Option<Icon> {
    let decoder = png::Decoder::new(&include_bytes!("../assets/icon.png")[..]);
    let mut reader = decoder.read_info().ok()?;
    let mut buf = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buf).ok()?;
    if info.color_type != png::ColorType::Rgba || info.bit_depth != png::BitDepth::Eight {
        return None;
    }
    buf.truncate(info.buffer_size());
    Icon::from_rgba(buf, info.width, info.height).ok()
}

fn main() {
    update::on_launch();
    // o vídeo pode começar sem clique (controle remoto, próximo episódio); os demais
    // argumentos são os padrões do wry (sem mini-menu e sem SmartScreen no WebView)
    std::env::set_var(
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required",
    );
    let window = WindowBuilder::new()
        .with_title("Vault")
        .with_inner_size(LogicalSize::new(1280.0, 800.0))
        .with_min_inner_size(LogicalSize::new(420.0, 560.0))
        .with_theme(Some(Theme::Dark));
    let mut config = Config::new()
        .with_window(window)
        .with_menu(None)
        .with_root_name("vault-root")
        .with_background_color((10, 10, 10, 255))
        .with_data_directory(storage::dir().join("webview"))
        .with_disable_context_menu(!cfg!(debug_assertions))
        .with_custom_index(ui::index())
        .with_asynchronous_custom_protocol("vault", proxy::handle);
    if let Some(icon) = window_icon() {
        config = config.with_icon(icon);
    }
    dioxus::LaunchBuilder::new().with_cfg(config).launch(ui::app::App);
}
