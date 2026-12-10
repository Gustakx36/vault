// ── Recarregar o app (botão ↻ do header) ────────────────────────────────────────
// Equivalente ao "Limpar Cache" do web: refaz o boot de dados (progresso, CW,
// preferências e biblioteca via SSE — o loadLibrary já reseta o estado). O App
// registra o handler porque é ele quem controla o spinner do catálogo.

let reloadHandler: (() => Promise<void>) | null = null;

export function registerAppReloader(handler: () => Promise<void>): () => void {
  reloadHandler = handler;
  return () => {
    if (reloadHandler === handler) reloadHandler = null;
  };
}

export async function reloadApp(): Promise<void> {
  await reloadHandler?.();
}
