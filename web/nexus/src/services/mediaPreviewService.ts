'use client';

import { streamUrl } from '@/controllers/streamRouteController';
import { getAuthToken } from '@/services/apiClient';
import type { LibraryDisplayItem } from '@/models/vaultAppState';

// ── Preview do card (expand estilo "hover") ─────────────────────────────────
// Sonda duração + faixas de áudio/legenda do 1º episódio, sob demanda (hover)
// e com cache por item — mesmas fontes que o player usa:
//   HLS  → manifest master (/hls/...): EXT-X-MEDIA (AUDIO/SUBTITLES) + EXTINF da variante
//   MP4  → <video preload="metadata"> para a duração; legendas vêm de episode.subtitles

export interface MediaPreviewInfo {
  durationSeconds: number | null;
  audioLangs: string[];
  subtitleLangs: string[];
}

const previewCache = new Map<string, Promise<MediaPreviewInfo>>();

const PROBE_TIMEOUT_MS = 8000;

const hlsMasterUrl = (episodeUrl: string) => '/hls' + episodeUrl.slice('/stream'.length);

function normalizeLang(code: string): string {
  const lower = (code || '').toLowerCase();
  if (lower.startsWith('pt') || lower === 'por') return 'pt';
  if (lower.startsWith('en') || lower === 'eng') return 'en';
  return lower;
}

function parseMediaAttribute(line: string, attribute: string): string {
  const match = line.match(new RegExp(attribute + '="([^"]*)"'));
  return match ? match[1] : '';
}

async function fetchManifest(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error('manifest ' + response.status);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

async function probeHls(episodeUrl: string): Promise<MediaPreviewInfo> {
  const token = encodeURIComponent(getAuthToken() || '');
  const masterUrl = hlsMasterUrl(episodeUrl) + '?token=' + token;
  const master = await fetchManifest(masterUrl);

  const audioLangs: string[] = [];
  const subtitleLangs: string[] = [];
  let variantUri = '';

  const lines = master.split('\n').map((line) => line.trim());
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const lang = normalizeLang(parseMediaAttribute(line, 'LANGUAGE') || parseMediaAttribute(line, 'NAME'));
      if (!lang) continue;
      if (line.includes('TYPE=AUDIO') && !audioLangs.includes(lang)) audioLangs.push(lang);
      if (line.includes('TYPE=SUBTITLES') && !subtitleLangs.includes(lang)) subtitleLangs.push(lang);
    } else if (line.startsWith('#EXT-X-STREAM-INF') && !variantUri) {
      const next = lines[index + 1];
      if (next && !next.startsWith('#')) variantUri = next;
    }
  }

  let durationSeconds: number | null = null;
  // Master sem variantes = já é a playlist de mídia (single-level)
  const mediaPlaylist = variantUri
    ? await fetchManifest(new URL(variantUri, location.origin + masterUrl).toString())
    : master;
  const total = mediaPlaylist
    .split('\n')
    .filter((line) => line.startsWith('#EXTINF:'))
    .reduce((sum, line) => sum + (parseFloat(line.slice(8)) || 0), 0);
  if (total > 0) durationSeconds = total;

  return { durationSeconds, audioLangs, subtitleLangs };
}

function probeMp4Duration(episodeUrl: string): Promise<number | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const finish = (value: number | null) => {
      video.removeAttribute('src');
      video.load();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), PROBE_TIMEOUT_MS);
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => {
      clearTimeout(timer);
      finish(isFinite(video.duration) && video.duration > 0 ? video.duration : null);
    };
    video.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    video.src = streamUrl(episodeUrl) + '?token=' + encodeURIComponent(getAuthToken() || '');
  });
}

export function loadMediaPreview(item: LibraryDisplayItem): Promise<MediaPreviewInfo> {
  const cached = previewCache.get(item.key);
  if (cached) return cached;

  const episode = item.episodes[0];
  const promise: Promise<MediaPreviewInfo> = (async () => {
    if (!episode) return { durationSeconds: null, audioLangs: [], subtitleLangs: [] };
    if (item.stream_type === 'hls') {
      const info = await probeHls(episode.url);
      // legendas externas (sidecar) também contam
      for (const subtitle of episode.subtitles) {
        const lang = normalizeLang(subtitle.lang);
        if (lang && !info.subtitleLangs.includes(lang)) info.subtitleLangs.push(lang);
      }
      return info;
    }
    const durationSeconds = await probeMp4Duration(episode.url);
    const subtitleLangs = [...new Set(episode.subtitles.map((subtitle) => normalizeLang(subtitle.lang)).filter(Boolean))];
    return { durationSeconds, audioLangs: [], subtitleLangs };
  })().catch(() => {
    previewCache.delete(item.key); // permite nova tentativa no próximo hover
    return { durationSeconds: null, audioLangs: [], subtitleLangs: [] };
  });

  previewCache.set(item.key, promise);
  return promise;
}
