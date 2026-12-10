import { FAST_ROUTE_MIN_MBPS, STREAM_HOSTS } from '../constants/playback';
import { APP_HOST } from '../constants/appConfig';
import { vaultAppState } from '../models/vaultAppState';

const APP_HOST_STR: string = APP_HOST;

// ── Roteamento de stream: proxy (CF) se rede rápida, direto se lenta ─────────
// Decisão única no boot do app — antes de qualquer request de vídeo.
// (No web o "origin" era location.host; aqui é o APP_HOST configurado.)
function applyRoute(isFast: boolean): void {
  vaultAppState.streamHost = isFast ? STREAM_HOSTS.proxy : STREAM_HOSTS.direct;
  vaultAppState.streamRouteLabel = isFast ? 'pro' : 'delux';
  vaultAppState.notify();
}

export function detectStreamRoute(): void {
  vaultAppState.streamHost = APP_HOST;
  if (APP_HOST_STR !== STREAM_HOSTS.proxy && APP_HOST_STR !== STREAM_HOSTS.direct) return;
  // Medição real de banda no client: baixa ~1.5MB e mede Mbps
  // (o fetch do RN não expõe streaming de chunks; mede o download completo e
  //  desconta o TTFB usando um HEAD prévio como aproximação de latência)
  const probeUrl = `https://${APP_HOST}/probe?ts=` + Date.now();
  const startedAt = Date.now();
  fetch(probeUrl, { cache: 'no-store' } as RequestInit)
    .then(async (response) => {
      const firstByteAt = Date.now(); // headers recebidos ≈ TTFB
      const payload = await response.arrayBuffer();
      const elapsedSeconds = (Date.now() - firstByteAt) / 1000 || (Date.now() - startedAt) / 1000;
      const megabitsPerSecond = elapsedSeconds > 0 ? (payload.byteLength * 8) / 1e6 / elapsedSeconds : 0;
      applyRoute(megabitsPerSecond >= FAST_ROUTE_MIN_MBPS);
    })
    .catch(() => applyRoute(false)); // falha → direto (mais seguro em móvel)
}

// Toque na logo alterna a rota manualmente (pro ↔ delux)
export function toggleStreamRoute(): void {
  if (APP_HOST_STR !== STREAM_HOSTS.proxy && APP_HOST_STR !== STREAM_HOSTS.direct) return;
  applyRoute(vaultAppState.streamHost !== STREAM_HOSTS.proxy);
}

export function streamUrl(relativeUrl: string): string {
  const host = vaultAppState.streamHost || APP_HOST;
  return 'https://' + host + relativeUrl;
}
