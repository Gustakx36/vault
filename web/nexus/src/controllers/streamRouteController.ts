'use client';

import { FAST_ROUTE_MIN_MBPS, STREAM_HOSTS } from '@/constants/playback';
import { vaultAppState } from '@/models/vaultAppState';

// ── Roteamento de stream: proxy (CF) se rede rápida, direto se lenta ─────────
// Decisão única no load da página — antes de qualquer request de vídeo.
function applyRoute(isFast: boolean): void {
  vaultAppState.streamHost = isFast ? STREAM_HOSTS.proxy : STREAM_HOSTS.direct;
  vaultAppState.streamRouteLabel = isFast ? 'pro' : 'delux';
  vaultAppState.notify();
}

export function detectStreamRoute(): void {
  vaultAppState.streamHost = location.host;
  if (location.hostname !== STREAM_HOSTS.proxy && location.hostname !== STREAM_HOSTS.direct) return;
  // Medição real de banda no client: baixa ~1.5MB e mede Mbps
  // (cronômetro começa no 1º chunk — desconta latência/TTFB)
  fetch('/probe?ts=' + Date.now(), { cache: 'no-store' })
    .then(async (response) => {
      const reader = response.body!.getReader();
      let firstChunkAt = 0;
      let bytesReceived = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!firstChunkAt) {
          firstChunkAt = performance.now();
          continue; // 1º chunk só marca o relógio
        }
        bytesReceived += value.length;
      }
      const elapsedSeconds = (performance.now() - firstChunkAt) / 1000;
      const megabitsPerSecond = elapsedSeconds > 0 ? (bytesReceived * 8) / 1e6 / elapsedSeconds : 0;
      applyRoute(megabitsPerSecond >= FAST_ROUTE_MIN_MBPS);
    })
    .catch(() => applyRoute(false)); // falha → direto (mais seguro em móvel)
}

// Clique na logo alterna a rota manualmente (pro ↔ delux)
export function toggleStreamRoute(): void {
  if (location.hostname !== STREAM_HOSTS.proxy && location.hostname !== STREAM_HOSTS.direct) return;
  applyRoute(vaultAppState.streamHost !== STREAM_HOSTS.proxy);
}

export function streamUrl(relativeUrl: string): string {
  const host = vaultAppState.streamHost || location.host;
  return host === location.host ? relativeUrl : 'https://' + host + relativeUrl;
}
