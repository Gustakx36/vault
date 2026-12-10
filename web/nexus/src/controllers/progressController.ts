'use client';

import { apiFetch } from '@/services/apiClient';
import { vaultAppState, type LibraryDisplayItem, type LibraryEpisode } from '@/models/vaultAppState';
import { displayTitleOf } from '@/utils/formatters';
import { AUTO_COMPLETE_PREVIOUS_MIN_RATIO, WATCHED_COMPLETION_RATIO } from '@/constants/playback';

export function isEpisodeWatched(episodeUrl: string): boolean {
  const progress = vaultAppState.progressCache[episodeUrl];
  return Boolean(progress && progress.duration > 0 && progress.position / progress.duration > WATCHED_COMPLETION_RATIO);
}

export async function saveEpisodeProgress(
  item: LibraryDisplayItem,
  episode: LibraryEpisode,
  position: number,
  duration: number,
): Promise<boolean> {
  const response = await apiFetch('/api/progress', {
    method: 'POST',
    body: {
      item_key: item.key,
      item_title: displayTitleOf(item),
      item_type: item.type,
      item_poster: item.poster || null,
      episode_url: episode.url,
      episode_name: episode.tmdb_name || episode.name,
      position,
      duration,
    },
  }).catch(() => null);
  if (!response?.ok) return false;
  vaultAppState.progressCache[episode.url] = { position, duration };
  return true;
}

export async function toggleEpisodeWatched(item: LibraryDisplayItem, episode: LibraryEpisode): Promise<boolean> {
  const progress = vaultAppState.progressCache[episode.url];
  const duration = progress && progress.duration > 0 ? progress.duration : 1;
  const position = isEpisodeWatched(episode.url) ? 0 : duration;
  return saveEpisodeProgress(item, episode, position, duration);
}

// Marca/desmarca uma lista de episódios de uma vez (temporada inteira ou série flat)
export async function setEpisodesWatched(
  item: LibraryDisplayItem,
  episodes: LibraryEpisode[],
  watched: boolean,
): Promise<boolean> {
  const items = episodes.map((episode) => {
    const progress = vaultAppState.progressCache[episode.url];
    const duration = progress && progress.duration > 0 ? progress.duration : 1;
    return {
      item_key: item.key,
      item_title: displayTitleOf(item),
      item_type: item.type,
      item_poster: item.poster || null,
      episode_url: episode.url,
      episode_name: episode.tmdb_name || episode.name,
      position: watched ? duration : 0,
      duration,
    };
  });
  const response = await apiFetch('/api/progress/batch', { method: 'POST', body: { items } }).catch(() => null);
  if (!response?.ok) return false;
  items.forEach((entry) => {
    vaultAppState.progressCache[entry.episode_url] = { position: entry.position, duration: entry.duration };
  });
  return true;
}

// Ao pular direto para um episódio: se o anterior tem >=60%, marca os anteriores como vistos
export function autoCompletePreviousEpisodes(episode: LibraryEpisode, item: LibraryDisplayItem): void {
  const index = item.episodes.findIndex((candidate) => candidate.url === episode.url);
  if (index <= 0) return;

  const previousEpisode = item.episodes[index - 1];
  const previousProgress = vaultAppState.progressCache[previousEpisode.url];
  if (
    !previousProgress ||
    !previousProgress.duration ||
    previousProgress.position / previousProgress.duration < AUTO_COMPLETE_PREVIOUS_MIN_RATIO
  ) {
    return;
  }

  const toMark = [previousEpisode];
  if (index > 1) {
    for (let earlierIndex = 0; earlierIndex < index - 1; earlierIndex++) toMark.push(item.episodes[earlierIndex]);
  }

  for (const episodeToMark of toMark) {
    const existing = vaultAppState.progressCache[episodeToMark.url];
    const duration = existing && existing.duration > 0 ? existing.duration : 1;
    vaultAppState.progressCache[episodeToMark.url] = { position: duration, duration };
    void saveEpisodeProgress(item, episodeToMark, duration, duration);
  }
}

export async function removeFromContinueWatching(itemKey: string, episodeUrl: string): Promise<boolean> {
  const response = await apiFetch('/api/progress', {
    method: 'DELETE',
    body: { item_key: itemKey, episode_url: episodeUrl },
  });
  if (!response?.ok) return false;
  vaultAppState.continueWatchingItems = vaultAppState.continueWatchingItems.filter(
    (entry) => entry.episode_url !== episodeUrl,
  );
  delete vaultAppState.progressCache[episodeUrl];
  return true;
}
