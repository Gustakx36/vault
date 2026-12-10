'use client';

import { apiFetch, getAuthToken } from '@/services/apiClient';
import { vaultAppState, type LibraryDisplayItem } from '@/models/vaultAppState';

// ── Carrega a biblioteca via SSE progressivo (cats → basic → meta* → done) ──────
export function loadLibrary(): Promise<void> {
  vaultAppState.resetLibrary();

  return new Promise((resolve) => {
    const eventSource = new EventSource(`/api/library?token=${encodeURIComponent(getAuthToken() || '')}`);

    // Lista de categorias (fonte das tabs e seções) — vem antes do 'basic'
    eventSource.addEventListener('cats', (event) => {
      vaultAppState.categories = JSON.parse((event as MessageEvent).data);
      vaultAppState.adminFolders = vaultAppState.categories.map((category) => [category.type, category.label]);
      vaultAppState.notify();
    });

    // Fase 1: itens básicos — renderiza imediatamente
    eventSource.addEventListener('basic', (event) => {
      vaultAppState.library = JSON.parse((event as MessageEvent).data);
      vaultAppState.libraryByKey = {};
      Object.values(vaultAppState.library)
        .flat()
        .forEach((item) => {
          vaultAppState.libraryByKey[item.key] = item;
        });
      vaultAppState.notify();
    });

    // Fase 2: metadados chegam um por um — atualiza cada card no lugar
    eventSource.addEventListener('meta', (event) => {
      const { key, meta } = JSON.parse((event as MessageEvent).data);
      vaultAppState.metaKeys.add(key);
      const item = vaultAppState.libraryByKey[key];
      if (item) {
        const { ep_names: episodeNames, ...metadataFields } = meta;
        Object.assign(item, metadataFields);
        if (episodeNames) {
          item.episodes.forEach((episode) => {
            if (episodeNames[episode.url]) episode.tmdb_name = episodeNames[episode.url];
          });
        }
        vaultAppState.notify();
      }
    });

    eventSource.addEventListener('done', () => {
      vaultAppState.libraryDone = true;
      vaultAppState.notify();
      eventSource.close();
      resolve();
    });
    eventSource.onerror = () => {
      eventSource.close();
      resolve();
    };
    window.addEventListener('beforeunload', () => eventSource.close(), { once: true });
  });
}

export async function loadProgress(): Promise<void> {
  const response = await apiFetch('/api/progress');
  if (!response) return;
  vaultAppState.progressCache = await response.json();
}

export async function loadContinueWatching(): Promise<void> {
  const response = await apiFetch('/api/continue-watching');
  if (!response) return;
  vaultAppState.continueWatchingItems = await response.json();
}

// Categoria pronta = todos os itens já receberam metadados (poster/título), ou o carregamento terminou
export function isCategoryReady(type: string): boolean {
  if (vaultAppState.libraryDone) return true;
  const items = vaultAppState.library[type] || [];
  return items.length > 0 && items.every((item) => vaultAppState.metaKeys.has(item.key));
}

// ── Helpers de progresso ────────────────────────────────────────────────────────
export function bestProgressOf(item: LibraryDisplayItem) {
  let best: { position: number; duration: number; ep: LibraryDisplayItem['episodes'][number] } | null = null;
  for (const episode of item.episodes) {
    const progress = vaultAppState.progressCache[episode.url];
    if (progress && progress.duration > 0) {
      const ratio = progress.position / progress.duration;
      if (ratio > 0.03 && ratio < 0.95 && (!best || progress.position > best.position)) {
        best = { ...progress, ep: episode };
      }
    }
  }
  return best;
}

// Primeiro episódio sem nenhum registro (nunca assistido)
export function firstUnwatchedEpisodeOf(item: LibraryDisplayItem) {
  return (
    item.episodes.find((episode) => {
      const progress = vaultAppState.progressCache[episode.url];
      if (!progress || !progress.duration) return true;
      return progress.position / progress.duration < 0.03; // menos de 3% — considera não iniciado
    }) || null
  );
}

export function isItemFullyWatched(item: LibraryDisplayItem): boolean {
  return (
    item.episodes.length > 0 &&
    item.episodes.every((episode) => {
      const progress = vaultAppState.progressCache[episode.url];
      return Boolean(progress && progress.duration > 0 && progress.position / progress.duration > 0.9);
    })
  );
}
