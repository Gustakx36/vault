// Detecta tags de áudio/legenda de um item recém-processado (mesma regra do scripts/backfill-tags.ts).
// Formato gravado em library_items.tags:
//   "Dublado<audio>|Português (Brasil)<audiotype>|EN<legenda>|PT<legenda>"
//   <audio>     → Dual Audio (2+ idiomas com PT) | Legendado (2+ sem PT) | Dublado (só PT) | nome do idioma único
//   <audiotype> → lista dos idiomas de áudio detectados
//   <legenda>   → um por idioma de legenda (embutida ou sidecar)
// HLS usa só o master.m3u8; MP4/MKV requer ffprobe no PATH (instalado na imagem Docker).
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { CATEGORY_FOLDER_BY_TYPE } from '@/constants/categories';
import { HLS_ROOT_FOLDER } from '@/constants/mediaFormats';
import { SERVER_CONFIG } from '@/constants/serverConfig';
import type { ScannedEpisode, StreamType } from '@/types/library';

export const LANGUAGE_CATALOG: Record<string, string> = {
  por: 'Português (Brasil)',
  eng: 'Inglês',
  jpn: 'Japonês',
  spa: 'Espanhol (Latam)',
  fre: 'Francês',
  ger: 'Alemão',
  ita: 'Italiano',
  kor: 'Coreano',
  chi: 'Chinês (Mandarim)',
  tur: 'Turco',
  pol: 'Polonês',
  dut: 'Holandês',
  swe: 'Sueco',
  nor: 'Norueguês',
  fin: 'Finlandês',
  dan: 'Dinamarquês',
  ces: 'Tcheco',
  ell: 'Grego',
  ind: 'Indonésio',
  ukr: 'Ucraniano',
  hun: 'Húngaro',
  ron: 'Romeno',
  und: 'Desconhecido',
};

export const LANGUAGE_CATALOG_ABREV: Record<string, string> = {
  por: 'PT',
  eng: 'EN',
  jpn: 'JP',
  spa: 'ES',
  fre: 'FR',
  ger: 'DE',
  ita: 'IT',
  kor: 'KR',
  chi: 'CN',
  tur: 'TR',
  pol: 'PL',
  dut: 'NL',
  swe: 'SE',
  nor: 'NO',
  fin: 'FI',
  dan: 'DK',
  ces: 'CZ',
  ell: 'GR',
  ind: 'ID',
  ukr: 'UA',
  hun: 'HU',
  ron: 'RO',
  und: 'UND',
};

function normalizeLang(code: string): string {
  const lower = (code || '').toLowerCase();
  return LANGUAGE_CATALOG[lower] ? lower : '';
}

// /stream/<type>/<seg>/<seg>... → caminho no disco (HLS tenta MEDIA_ROOT/HLS/<pasta> e MEDIA_ROOT/<pasta>)
function resolveEpisodeFile(episodeUrl: string, streamType: StreamType): string | null {
  const segments = episodeUrl.replace(/^\/stream\//, '').split('/').map(decodeURIComponent);
  const type = segments.shift() || '';
  const folder = CATEGORY_FOLDER_BY_TYPE[type];
  if (!folder) return null;
  const relative = path.join(...segments);
  const candidates =
    streamType === 'hls'
      ? [
          path.join(SERVER_CONFIG.mediaRoot, HLS_ROOT_FOLDER, folder, relative),
          path.join(SERVER_CONFIG.mediaRoot, folder, relative),
        ]
      : [path.join(SERVER_CONFIG.mediaRoot, folder, relative)];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function ffprobeStreams(filePath: string): Promise<Array<{ codec_type: string; tags?: { language?: string } }>> {
  return new Promise((resolve, reject) => {
    execFile(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_type:stream_tags=language', '-of', 'json', filePath],
      { timeout: 60000, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout) => {
        if (error) return reject(error);
        try {
          resolve(JSON.parse(stdout).streams || []);
        } catch (parseError) {
          reject(parseError);
        }
      },
    );
  });
}

function parseHlsMaster(masterPath: string): { audio: string[]; subs: string[] } {
  const audio: string[] = [];
  const subs: string[] = [];
  for (const line of fs.readFileSync(masterPath, 'utf8').split('\n')) {
    if (!line.startsWith('#EXT-X-MEDIA:')) continue;
    const langMatch = line.match(/LANGUAGE="([^"]*)"/) || line.match(/NAME="([^"]*)"/);
    const lang = normalizeLang(langMatch?.[1] || '');
    if (!lang) continue;
    if (line.includes('TYPE=AUDIO') && !audio.includes(lang)) audio.push(lang);
    if (line.includes('TYPE=SUBTITLES') && !subs.includes(lang)) subs.push(lang);
  }
  return { audio, subs };
}

// Retorna a string de tags detectada, ou '' quando não há info (deixa para edição manual no painel)
export async function detectItemTags(input: { streamType: StreamType; episodes: ScannedEpisode[] }): Promise<string> {
  const episodes = input.episodes;
  if (!episodes.length) return '';

  const audioLangs: string[] = [];
  const subLangs: string[] = [];
  const addLang = (list: string[], lang: string) => lang && !list.includes(lang) && list.push(lang);

  // legendas sidecar (todas do 1º episódio — representativas do item)
  for (const subtitle of episodes[0].subtitles || []) addLang(subLangs, normalizeLang(subtitle.lang));

  const filePath = resolveEpisodeFile(episodes[0].url, input.streamType);
  if (filePath) {
    if (input.streamType === 'hls') {
      const manifest = parseHlsMaster(filePath);
      manifest.audio.forEach((lang) => addLang(audioLangs, lang));
      manifest.subs.forEach((lang) => addLang(subLangs, lang));
    } else {
      try {
        for (const stream of await ffprobeStreams(filePath)) {
          const lang = normalizeLang(stream.tags?.language || '');
          if (stream.codec_type === 'audio') addLang(audioLangs, lang || 'und');
          if (stream.codec_type === 'subtitle') addLang(subLangs, lang);
        }
      } catch (error) {
        console.warn(`[tags] ffprobe falhou em ${filePath}: ${(error as Error).message.split('\n')[0]}`);
      }
    }
  } else {
    console.warn(`[tags] arquivo não encontrado para ${episodes[0].url}`);
  }

  const parts: string[] = [];
  const realAudio = audioLangs.filter((lang) => LANGUAGE_CATALOG[lang] && lang !== 'und');

  if (realAudio.length > 0) {
    const temPortugues = realAudio.some((lang) => lang === 'por');
    if (realAudio.length > 1 && temPortugues) {
      parts.push('Dual Audio<audio>');
    } else if (realAudio.length > 1 && !temPortugues) {
      parts.push('Legendado<audio>');
    } else if (temPortugues) {
      parts.push('Dublado<audio>');
    } else {
      parts.push(`${LANGUAGE_CATALOG[realAudio[0]]}<audio>`);
    }
    parts.push(`${realAudio.map((lang) => LANGUAGE_CATALOG[lang]).join(', ')}<audiotype>`);
  }
  for (const lang of subLangs.filter(Boolean)) parts.push(`${LANGUAGE_CATALOG_ABREV[lang]}<legenda>`);
  return parts.join('|');
}
