// ── Motor de legendas em JS ─────────────────────────────────────────────────────
// O app web usava ::cue estilizado (cor/tamanho/posição configuráveis). Para manter
// EXATAMENTE o mesmo comportamento no nativo, as legendas são buscadas, parseadas
// e renderizadas em JS (overlay estilizado), tanto para VTT sidecar (MP4) quanto
// para as faixas do manifest HLS.

import { resolveUrl } from '../../utils/resolveUrl';

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

const TIMESTAMP_PATTERN = /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{3})/;

function parseTimestamp(raw: string): number | null {
  const match = raw.match(TIMESTAMP_PATTERN);
  if (!match) return null;
  const hours = match[1] ? parseInt(match[1], 10) : 0;
  return hours * 3600 + parseInt(match[2], 10) * 60 + parseInt(match[3], 10) + parseInt(match[4], 10) / 1000;
}

function stripCueMarkup(text: string): string {
  return text
    .replace(/<[^>]*>/g, '') // tags <i>, <b>, <c.classname>, <00:00:00.000>
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

export function parseVtt(content: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  // normaliza quebras e divide em blocos
  const blocks = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.split('\n').filter((line) => line.trim().length > 0);
    if (!lines.length) continue;
    const first = lines[0].trim();
    if (first.startsWith('WEBVTT') || first.startsWith('NOTE') || first.startsWith('STYLE') || first.startsWith('REGION')) {
      continue;
    }
    // bloco pode ter identificador de cue na 1ª linha
    let timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex < 0) continue;
    const timingLine = lines[timingIndex];
    const [startRaw, endRaw] = timingLine.split('-->');
    const start = parseTimestamp(startRaw || '');
    const end = parseTimestamp(endRaw || '');
    if (start === null || end === null) continue;
    const text = stripCueMarkup(lines.slice(timingIndex + 1).join('\n'));
    if (text) cues.push({ start, end, text });
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

// `headers` opcional: legendas de fontes EXTERNAS ficam em CDNs que exigem Referer
// (sem ele devolvem 403). As legendas internas passam sem headers, como antes.
export async function loadVttFromUrl(
  url: string,
  headers?: Record<string, string>,
): Promise<SubtitleCue[]> {
  const response = await fetch(url, headers ? { headers } : undefined);
  if (!response.ok) throw new Error('vtt ' + response.status);
  return parseVtt(await response.text());
}

// Playlist m3u8 de legendas: baixa todos os segmentos VTT e concatena os cues.
// (URIs já vêm reescritas com ?token= pelo servidor.)
export async function loadHlsSubtitleTrack(
  playlistUrl: string,
  headers?: Record<string, string>,
): Promise<SubtitleCue[]> {
  const playlistResponse = await fetch(playlistUrl, headers ? { headers } : undefined);
  if (!playlistResponse.ok) throw new Error('subtitle playlist ' + playlistResponse.status);
  const playlist = await playlistResponse.text();
  const segmentUrls = playlist
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => resolveUrl(line, playlistUrl));

  const allCues: SubtitleCue[] = [];
  for (const segmentUrl of segmentUrls) {
    try {
      const segmentCues = await loadVttFromUrl(segmentUrl, headers);
      // evita cues duplicados entre segmentos sobrepostos
      for (const cue of segmentCues) {
        const last = allCues[allCues.length - 1];
        if (last && last.start === cue.start && last.text === cue.text) continue;
        allCues.push(cue);
      }
    } catch {
      // segmento indisponível — segue com os demais
    }
  }
  allCues.sort((a, b) => a.start - b.start);
  return allCues;
}

export function activeCueText(cues: SubtitleCue[], timeSeconds: number): string {
  const active: string[] = [];
  for (const cue of cues) {
    if (cue.start > timeSeconds) break;
    if (timeSeconds >= cue.start && timeSeconds <= cue.end) active.push(cue.text);
  }
  return active.join('\n');
}
