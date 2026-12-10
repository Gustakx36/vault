//! Runtime de segundo plano (rede, disco). A interface roda na thread principal do
//! Dioxus; o trabalho pesado vai para cá e volta como um future comum.

use std::future::Future;
use std::sync::LazyLock;
use std::time::Duration;

pub static RT: LazyLock<tokio::runtime::Runtime> = LazyLock::new(|| {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("vault-bg")
        .enable_all()
        .build()
        .expect("runtime")
});

/// Roda `f` no runtime de segundo plano e espera o resultado.
pub async fn bg<F>(f: F) -> F::Output
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    RT.spawn(f).await.expect("tarefa de segundo plano")
}

/// Dispara sem esperar (ex.: gravar um arquivo, avisar o servidor).
pub fn fire<F>(f: F)
where
    F: Future<Output = ()> + Send + 'static,
{
    RT.spawn(f);
}

pub async fn sleep(ms: u64) {
    bg(tokio::time::sleep(Duration::from_millis(ms))).await
}
