import { LANGUAGE_LABELS } from '../constants/playback';
import type { LibraryDisplayItem, LibraryEpisode } from '../models/vaultAppState';
import { displayEpisodeNumber } from './episodeNumber';

const padTwoDigits = (value: number) => String(value).padStart(2, '0');

export function formatPlaybackTime(totalSeconds: number): string {
  const seconds = Math.floor(totalSeconds || 0);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  if (hours > 0) return `${hours < 10 ? '0' + hours : hours}:${padTwoDigits(minutes)}:${padTwoDigits(remainder)}`;
  return `${minutes}:${padTwoDigits(remainder)}`;
}

export function formatClockTime(totalSeconds: number): string {
  if (!isFinite(totalSeconds) || totalSeconds < 0) return '0:00';
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatRuntime(totalSeconds: number): string {
  const minutes = Math.round(totalSeconds / 60);
  if (minutes < 60) return `${minutes}min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours}h ${rest}min` : `${hours}h`;
}

export function languageLabel(code: string): string {
  return LANGUAGE_LABELS[code?.toLowerCase()] || code?.toUpperCase() || '';
}

export function episodeCountSummary(item: LibraryDisplayItem): string {
  const seasons = [...new Set(item.episodes.map((episode) => episode.season).filter(Boolean))];
  return seasons.length > 0 ? `${seasons.length} temp · ${item.episodes.length} ep` : `${item.episodes.length} episódios`;
}

export function displayTitleOf(
  item: Pick<LibraryDisplayItem, 'title' | 'pt_title' | 'original_title' | 'use_original_title'>,
): string {
  return item.use_original_title && item.original_title ? item.original_title : item.pt_title || item.title;
}

export function formatEpisodeLabel(item: LibraryDisplayItem | null, episode: LibraryEpisode): string {
  if (!item || item.episodes.length <= 1) {
    return (item && displayTitleOf(item)) || episode.tmdb_name || episode.name || '';
  }
  const episodeIndex = item.episodes.findIndex((candidate) => candidate.url === episode.url);
  const episodeName = episode.tmdb_name || episode.name || '';
  if (episode.season) {
    const seasonNumber = String(episode.season).replace(/\D/g, '') || episode.season;
    const seasonEpisodes = item.episodes.filter((candidate) => candidate.season === episode.season);
    const numberInSeason = displayEpisodeNumber(
      episode,
      seasonEpisodes.findIndex((candidate) => candidate.url === episode.url),
    );
    const tag = `T${seasonNumber} · EP ${numberInSeason}`;
    return episodeName ? `${tag} · ${episodeName}` : tag;
  }
  const tag = episodeIndex >= 0 ? `EP ${displayEpisodeNumber(episode, episodeIndex)}` : '';
  return episodeName ? (tag ? `${tag} · ${episodeName}` : episodeName) : tag;
}

export function formatTimeAgo(timestampMs: number): string {
  const seconds = Math.floor((Date.now() - timestampMs) / 1000);
  if (seconds < 60) return 'agora mesmo';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min atrás';
  return Math.floor(seconds / 3600) + 'h atrás';
}

// Cache de normalização: chamada por item a cada filtro/ordenação do catálogo;
// normalize('NFD') + regex é caro para rodar milhares de vezes por render.
const normalizeCache = new Map<string, string>();

export function normalizeForSearch(text: string): string {
  const source = text || '';
  const cached = normalizeCache.get(source);
  if (cached !== undefined) return cached;
  const normalized = source
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
  if (normalizeCache.size > 8000) normalizeCache.clear(); // teto de memória
  normalizeCache.set(source, normalized);
  return normalized;
}
