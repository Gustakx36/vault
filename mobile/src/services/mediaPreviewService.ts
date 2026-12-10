import { streamUrl } from '../controllers/streamRouteController';
import { apiUrl, getAuthToken } from './apiClient';
import { resolveUrl } from '../utils/resolveUrl';
import type { LibraryDisplayItem } from '../models/vaultAppState';

// ── Preview do card (expand estilo "hover"/foco) ────────────────────────────
// Sonda duração + faixas de áudio/legenda do 1º episódio, sob demanda (foco)
// e com cache por item — mesmas fontes que o player usa:
//   HLS  → manifest master (/hls/...): EXT-X-MEDIA (AUDIO/SUBTITLES) + EXTINF da variante
//   MP4  → átomo mvhd do cabeçalho (Range no início; moov no fim como fallback)

export interface MediaPreviewInfo {
  durationSeconds: number | null;
  audioLangs: string[];
  subtitleLangs: string[];
}

const previewCache = new Map<string, Promise<MediaPreviewInfo>>();

const PROBE_TIMEOUT_MS = 8000;

export const hlsMasterUrl = (episodeUrl: string) => '/hls' + episodeUrl.slice('/stream'.length);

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

// Faixa de áudio do master. Com mais de um GROUP-ID o master tem várias VERSÕES do
// filme (ex.: legendado e dublado), cada uma com o próprio vídeo.
export interface HlsAudioRendition {
  groupId: string;
  name: string;
  lang: string; // LANGUAGE cru do manifest (ex.: "por")
  isDefault: boolean;
}

export interface HlsManifestInfo extends MediaPreviewInfo {
  subtitleTracks: Array<{ lang: string; name: string; uri: string }>;
  audioRenditions: HlsAudioRendition[];
}

// Sonda completa do manifest HLS: idiomas + playlists de legenda (usadas pelo player)
export async function probeHlsManifest(episodeUrl: string): Promise<HlsManifestInfo> {
  const token = encodeURIComponent(getAuthToken() || '');
  const masterUrl = apiUrl(hlsMasterUrl(episodeUrl)) + '?token=' + token;
  const master = await fetchManifest(masterUrl);

  const audioLangs: string[] = [];
  const subtitleLangs: string[] = [];
  const subtitleTracks: Array<{ lang: string; name: string; uri: string }> = [];
  const audioRenditions: HlsAudioRendition[] = [];
  let variantUri = '';

  const lines = master.split('\n').map((line) => line.trim());

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line.startsWith('#EXT-X-MEDIA:')) {
      if (line.includes('TYPE=AUDIO')) {
        audioRenditions.push({
          groupId: parseMediaAttribute(line, 'GROUP-ID'),
          name: parseMediaAttribute(line, 'NAME'),
          lang: parseMediaAttribute(line, 'LANGUAGE'),
          isDefault: line.includes('DEFAULT=YES'),
        });
      }
      const rawLang = parseMediaAttribute(line, 'LANGUAGE') || parseMediaAttribute(line, 'NAME');
      const lang = normalizeLang(rawLang);
      if (!lang) continue;
      if (line.includes('TYPE=AUDIO') && !audioLangs.includes(lang)) audioLangs.push(lang);
      if (line.includes('TYPE=SUBTITLES')) {
        if (!subtitleLangs.includes(lang)) subtitleLangs.push(lang);
        const uri = parseMediaAttribute(line, 'URI');
        const name = parseMediaAttribute(line, 'NAME') || rawLang;
        if (uri && !subtitleTracks.some((track) => track.lang === lang)) {
          subtitleTracks.push({ lang, name, uri: resolveUrl(uri, masterUrl) });
        }
      }
    } else if (line.startsWith('#EXT-X-STREAM-INF') && !variantUri) {
      const next = lines[index + 1];
      if (next && !next.startsWith('#')) variantUri = next;
    }
  }


  let durationSeconds: number | null = null;
  // Master sem variantes = já é a playlist de mídia (single-level)
  let mediaPlaylist = master;

  if (variantUri) {
    mediaPlaylist = await fetchManifest(resolveUrl(variantUri, masterUrl));
  }

  const total = mediaPlaylist
    .split('\n')
    .filter((line) => line.startsWith('#EXTINF:'))
    .reduce((sum, line) => sum + (parseFloat(line.slice(8)) || 0), 0);
  
  if (total > 0) durationSeconds = total;

  return { durationSeconds, audioLangs, subtitleLangs, subtitleTracks, audioRenditions };
}

// ── Duração de MP4: parse do átomo mvhd (timescale + duration do cabeçalho) ────
// Baixa um pedaço do arquivo via Range e procura o 'mvhd' — primeiro no início
// (faststart) e, se não achar, no FIM (moov no final, layout comum de encoder).
const MP4_PROBE_CHUNK_BYTES = 320 * 1024;

async function fetchRangeBuffer(
  url: string,
  start: number,
  end: number,
): Promise<{ bytes: Uint8Array; totalSize: number | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { Range: `bytes=${start}-${end}` },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('range ' + response.status);
    const contentRange = response.headers.get('content-range') || response.headers.get('Content-Range');
    const totalSize = contentRange ? parseInt(contentRange.split('/')[1], 10) || null : null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { bytes, totalSize };
  } finally {
    clearTimeout(timer);
  }
}

function findMvhdDuration(bytes: Uint8Array): number | null {
  const u32 = (offset: number) =>
    ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
  for (let i = 0; i + 40 < bytes.length; i++) {
    // 'mvhd'
    if (bytes[i] !== 0x6d || bytes[i + 1] !== 0x76 || bytes[i + 2] !== 0x68 || bytes[i + 3] !== 0x64) continue;
    const version = bytes[i + 4];
    let timescale = 0;
    let duration = 0;
    if (version === 1) {
      // v1: creation(8) + modification(8) + timescale(4) + duration(8)
      timescale = u32(i + 24);
      duration = u32(i + 28) * 4294967296 + u32(i + 32);
    } else {
      // v0: creation(4) + modification(4) + timescale(4) + duration(4)
      timescale = u32(i + 16);
      duration = u32(i + 20);
    }
    if (timescale > 0 && duration > 0) {
      const seconds = duration / timescale;
      // sanidade: entre 1min e 24h (descarta falso-positivo do scan por bytes)
      if (seconds >= 60 && seconds <= 86400) return seconds;
    }
  }
  return null;
}

async function probeMp4Duration(episodeUrl: string): Promise<number | null> {
  const url = streamUrl(episodeUrl) + '?token=' + encodeURIComponent(getAuthToken() || '');
  try {
    const head = await fetchRangeBuffer(url, 0, MP4_PROBE_CHUNK_BYTES - 1);
    const fromHead = findMvhdDuration(head.bytes);
    if (fromHead) return fromHead;
    if (head.totalSize && head.totalSize > MP4_PROBE_CHUNK_BYTES) {
      const tail = await fetchRangeBuffer(url, head.totalSize - MP4_PROBE_CHUNK_BYTES, head.totalSize - 1);
      const fromTail = findMvhdDuration(tail.bytes);
      if (fromTail) return fromTail;
    }
  } catch {
    // sem acesso/sem parse — segue sem duração
  }
  return null;
}

export function loadMediaPreview(item: LibraryDisplayItem): Promise<MediaPreviewInfo> {
  const cached = previewCache.get(item.key);
  if (cached) return cached;

  const episode = item.episodes[0];
  const promise: Promise<MediaPreviewInfo> = (async () => {
    if (!episode) return { durationSeconds: null, audioLangs: [], subtitleLangs: [] };
    if (item.stream_type === 'hls') {
      const info = await probeHlsManifest(episode.url);
      // legendas externas (sidecar) também contam
      for (const subtitle of episode.subtitles) {
        const lang = normalizeLang(subtitle.lang);
        if (lang && !info.subtitleLangs.includes(lang)) info.subtitleLangs.push(lang);
      }
      return { durationSeconds: info.durationSeconds, audioLangs: info.audioLangs, subtitleLangs: info.subtitleLangs };
    }
    const durationSeconds = await probeMp4Duration(episode.url);
    const subtitleLangs = [...new Set(episode.subtitles.map((subtitle) => normalizeLang(subtitle.lang)).filter(Boolean))];
    return { durationSeconds, audioLangs: [], subtitleLangs };
  })().catch(() => {
    previewCache.delete(item.key); // permite nova tentativa no próximo foco
    return { durationSeconds: null, audioLangs: [], subtitleLangs: [] };
  });

  previewCache.set(item.key, promise);
  return promise;
}
