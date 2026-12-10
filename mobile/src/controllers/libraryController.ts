import { apiFetch, apiUrl, getAuthToken } from '../services/apiClient';
import { connectSse } from '../services/sseClient';
import { vaultAppState, type LibraryDisplayItem } from '../models/vaultAppState';

// ── Carrega a biblioteca via SSE progressivo (cats → basic → meta* → done) ──────
export function loadLibrary(): Promise<void> {
  vaultAppState.resetLibrary();

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    // Um notify() por LOTE de eventos, não por evento. O servidor emite um
    // evento `meta` POR ITEM da biblioteca, e cada notify() percorre todos os
    // assinantes do estado (App, AppHeader, CatalogSections, overlays montados)
    // agendando re-render em cada um. O React 18 já agrupa os re-renders da
    // mesma task, então o resultado visual é IDÊNTICO — o que cai é o custo de
    // agendamento repetido. O flush vem do onBatch do sseClient.
    let dirty = false;
    const flush = () => {
      if (!dirty) return;
      dirty = false;
      vaultAppState.notify();
    };

    connectSse(apiUrl(`/api/library?token=${encodeURIComponent(getAuthToken() || '')}`), {
      onEvent(eventName, data) {
        if (eventName === 'cats') {
          vaultAppState.categories = JSON.parse(data);
          vaultAppState.adminFolders = vaultAppState.categories.map((category) => [category.type, category.label]);
          dirty = true;
        } else if (eventName === 'basic') {
          vaultAppState.library = JSON.parse(data);
          vaultAppState.libraryByKey = {};
          Object.values(vaultAppState.library)
            .flat()
            .forEach((item) => {
              vaultAppState.libraryByKey[item.key] = item;
            });
          dirty = true;
        } else if (eventName === 'meta') {
          const { key, meta } = JSON.parse(data);
          vaultAppState.metaKeys.add(key);
          const item = vaultAppState.libraryByKey[key];
          if (item) {
            const { ep_names: episodeNames, ...metadataFields } = meta;
            // substitui item e array (imutável): MediaCard memoizado e o cache de
            // ordenação do catálogo dependem da identidade das referências
            const next: LibraryDisplayItem = { ...item, ...metadataFields };
            if (episodeNames) {
              next.episodes = item.episodes.map((episode) =>
                episodeNames[episode.url] ? { ...episode, tmdb_name: episodeNames[episode.url] } : episode,
              );
            }
            vaultAppState.libraryByKey[key] = next;
            if (vaultAppState.library[item.type]) {
              vaultAppState.library[item.type] = vaultAppState.library[item.type].map((candidate) =>
                candidate.key === key ? next : candidate,
              );
            }
            dirty = true;
          }
        } else if (eventName === 'done') {
          vaultAppState.libraryDone = true;
          dirty = true;
          flush();
          finish();
        }
      },
      onBatch: flush,
      onError: () => {
        flush();
        finish();
      },
      onDone: () => {
        flush();
        finish();
      },
    });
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
