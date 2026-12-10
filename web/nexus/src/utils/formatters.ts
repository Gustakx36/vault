import { LANGUAGE_LABELS } from '@/constants/playback';
import type { LibraryDisplayItem, LibraryEpisode } from '@/models/vaultAppState';

const padTwoDigits = (value: number) => String(value).padStart(2, '0');

// Extrai o número do episódio a partir do nome do arquivo (SxxExx, 1x05, "05 - Titulo", etc).
// Mesma lógica de src/utils/episodeFilenameParser.ts, mas sem o import de 'path' (roda no client).
// Necessário porque a posição no array não bate com o número real quando faltam episódios
// no início (ex: só a partir do ep 3 no disco) — sem isso o ep 3 apareceria rotulado como "1".
function parseEpisodeNumberFromName(name: string): number | null {
  const seasonEpisodeMatch = name.match(/[Ss](\d{1,2})[Ee](\d{1,3})/);
  if (seasonEpisodeMatch) return parseInt(seasonEpisodeMatch[2]);
  const crossFormatMatch = name.match(/(\d{1,2})x(\d{2,3})/i);
  if (crossFormatMatch) return parseInt(crossFormatMatch[2]);
  const leadingNumberMatch = name.match(/^(\d{1,3})[\s\-._]/);
  if (leadingNumberMatch) return parseInt(leadingNumberMatch[1]);
  const bareNumberMatch = name.match(/^(\d{1,3})$/);
  if (bareNumberMatch) return parseInt(bareNumberMatch[1]);
  return null;
}

// Número de episódio a exibir: real (parseado do nome do arquivo) com fallback pra posição na lista
export function episodeNumberOf(episode: LibraryEpisode, fallbackPosition: number): number {
  return parseEpisodeNumberFromName(episode.name) ?? fallbackPosition;
}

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

export function displayTitleOf(item: Pick<LibraryDisplayItem, 'title' | 'pt_title' | 'original_title' | 'use_original_title'>): string {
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
    const positionInSeason = seasonEpisodes.findIndex((candidate) => candidate.url === episode.url) + 1;
    const tag = `T${seasonNumber} · EP ${episodeNumberOf(episode, positionInSeason)}`;
    return episodeName ? `${tag} · ${episodeName}` : tag;
  }
  const tag = episodeIndex >= 0 ? `EP ${episodeNumberOf(episode, episodeIndex + 1)}` : '';
  return episodeName ? (tag ? `${tag} · ${episodeName}` : episodeName) : tag;
}

export function formatTimeAgo(timestampMs: number): string {
  const seconds = Math.floor((Date.now() - timestampMs) / 1000);
  if (seconds < 60) return 'agora mesmo';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min atrás';
  return Math.floor(seconds / 3600) + 'h atrás';
}

export function normalizeForSearch(text: string): string {
  return (text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}
