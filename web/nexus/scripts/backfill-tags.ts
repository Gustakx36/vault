// ── Script TEMPORÁRIO: preenche library_items.tags via ffprobe/manifest ────────
// Formato gravado: "Dublado<audio>,Leg EN<legenda>,Leg PT<legenda>"
//   <audio>   → Dublado (áudio PT detectado) ou Legendado (áudio estrangeiro + legenda)
//   <legenda> → um por idioma de legenda (embutida ou sidecar)
// Itens sem info detectável ficam com tags = '' (edite no painel > Mídia).
// Itens já com tags (script ou manual) são pulados — seguro re-rodar.
//
// Uso (host, com o stack no ar):
//   DATABASE_URL="postgresql://vault:<senha>@localhost:5433/vault?schema=public" \
//   MEDIA_ROOT=/mnt/storagebox/Jellifyn npx tsx scripts/backfill-tags.ts
// Requer ffprobe no PATH para arquivos MP4/MKV (HLS usa só o manifest).

import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { PrismaClient } from '@prisma/client';

const MEDIA_ROOT = process.env.MEDIA_ROOT || '/mnt/storagebox/Jellifyn';
const HLS_ROOT = 'HLS';

// espelho de CATEGORY_FOLDER_BY_TYPE (evita alias @/ fora do Next)
const FOLDER_BY_TYPE: Record<string, string> = {
  filme: 'Filmes',
  serie: 'Series',
  anime: 'Animes',
  ghibli: 'Ghibli',
  animacao: 'Animacao',
  disney: 'Disney',
  dorama: 'Dorama',
};

const LANGUAGE_CATALOG: Record<string, string> = {
  por: "Português (Brasil)",
  eng: "Inglês",
  jpn: "Japonês",
  spa: "Espanhol (Latam)",
  fre: "Francês",
  ger: "Alemão",
  ita: "Italiano",
  kor: "Coreano",
  chi: "Chinês (Mandarim)",
  tur: "Turco",
  pol: "Polonês",
  dut: "Holandês",
  swe: "Sueco",
  nor: "Norueguês",
  fin: "Finlandês",
  dan: "Dinamarquês",
  ces: "Tcheco",
  ell: "Grego",
  ind: "Indonésio",
  ukr: "Ucraniano",
  hun: "Húngaro",
  ron: "Romeno",
  und: "Desconhecido",
}

const LANGUAGE_CATALOG_ABREV: Record<string, string> = {
  por: "PT",
  eng: "EN",
  jpn: "JP",
  spa: "ES",
  fre: "FR",
  ger: "DE",
  ita: "IT",
  kor: "KR",
  chi: "CN",
  tur: "TR",
  pol: "PL",
  dut: "NL",
  swe: "SE",
  nor: "NO",
  fin: "FI",
  dan: "DK",
  ces: "CZ",
  ell: "GR",
  ind: "ID",
  ukr: "UA",
  hun: "HU",
  ron: "RO",
  und: "UND",
}

const prisma = new PrismaClient();

interface EpisodeJson {
  url: string;
  subtitles?: Array<{ lang: string }>;
}

function normalizeLang(code: string): string {
  const lower = (code || '').toLowerCase();
  return LANGUAGE_CATALOG[lower] ? lower: '';
}

const legendaLabel = (lang: string) => `Leg ${lang === 'pt' ? 'PT' : lang === 'en' ? 'EN' : lang.toUpperCase()}`;

// /stream/<type>/<seg>/<seg>... → caminho no disco (tenta MEDIA_ROOT/HLS/<pasta> e MEDIA_ROOT/<pasta>)
function resolveEpisodeFile(episodeUrl: string, streamType: string): string | null {
  const segments = episodeUrl.replace(/^\/stream\//, '').split('/').map(decodeURIComponent);
  const type = segments.shift() || '';
  const folder = FOLDER_BY_TYPE[type];
  if (!folder) return null;
  const relative = path.join(...segments);
  const candidates =
    streamType === 'hls'
      ? [path.join(MEDIA_ROOT, HLS_ROOT, folder, relative), path.join(MEDIA_ROOT, folder, relative)]
      : [path.join(MEDIA_ROOT, folder, relative)];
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

async function detectTags(item: { streamType: string; episodesJson: unknown }): Promise<string> {
  const episodes = (Array.isArray(item.episodesJson) ? item.episodesJson : []) as EpisodeJson[];
  if (!episodes.length) return '';

  const audioLangs: string[] = [];
  const subLangs: string[] = [];
  const addLang = (list: string[], lang: string) => lang && !list.includes(lang) && list.push(lang);

  // legendas sidecar (todas do 1º episódio — representativas do item)
  for (const subtitle of episodes[0].subtitles || []) addLang(subLangs, normalizeLang(subtitle.lang));

  const filePath = resolveEpisodeFile(episodes[0].url, item.streamType);
  if (filePath) {
    if (item.streamType === 'hls') {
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
        console.warn(`  ffprobe falhou: ${(error as Error).message.split('\n')[0]}`);
      }
    }
  } else {
    console.warn(`  arquivo não encontrado: ${episodes[0].url}`);
  }

  const parts: string[] = [];
  const realAudio = audioLangs.filter((lang) => LANGUAGE_CATALOG[lang] && lang !== 'und')
  .map((lang) => lang);

  if (realAudio.length > 0) {
    const temPostugues = realAudio.map((lang) => lang === 'por').some(Boolean);
    if (realAudio.length > 1 && temPostugues) {
      parts.push('Dual Audio<audio>');
    } else if (realAudio.length > 1 && !temPostugues) {
      parts.push(`Legendado<audio>`);
    } else if (temPostugues) {
      parts.push(`Dublado<audio>`);
    } else {
      parts.push(`${LANGUAGE_CATALOG[realAudio[0]]}<audio>`);
    }
  }
  if (realAudio.length > 0) parts.push(`${realAudio.map((lang) => LANGUAGE_CATALOG[lang]).join(', ')}<audiotype>`);
  for (const lang of subLangs.filter(Boolean)) parts.push(`${LANGUAGE_CATALOG_ABREV[lang]}<legenda>`);
  return parts.join('|');
}

async function main() {
  const items = await prisma.libraryItem.findMany({ orderBy: { title: 'asc' } });
  let filled = 0;
  let empty = 0;
  let skipped = 0;

  for (const item of items) {
    const tags = await detectTags(item);
    // if (item.tags !== null) {
    //   skipped++;
    //   continue;
    // }
    if(tags.trim() === '') {
      console.log(`[${item.type}] ${item.title}`);
      skipped++;
      continue;
    }

    await prisma.libraryItem.update({ where: { id: item.id }, data: { tags } });
    if (tags) {
      console.log(`  → ${tags}`);
      filled++;
    } else {
      console.log('  → (sem info — preencher no painel)');
      empty++;
    }
  }

  console.log(`\nConcluído: ${filled} com tags, ${empty} sem info, ${skipped} já tinham (pulados).`);
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
