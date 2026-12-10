import fs from 'fs';
import path from 'path';
import { CATEGORIES, CATEGORY_FOLDER_BY_TYPE } from '@/constants/categories';
import {
  HLS_EPISODE_DIR_PATTERN,
  HLS_MASTER_FILENAME,
  HLS_ROOT_FOLDER,
  EPISODE_FOLDER_PATTERN,
  VIDEO_EXTENSIONS,
} from '@/constants/mediaFormats';
import { SERVER_CONFIG } from '@/constants/serverConfig';
import { parseSeasonEpisodeFromFilename, stripEpisodeSuffixFromFolderName } from '@/utils/episodeFilenameParser';
import type { ScannedEpisode, ScannedLibraryItem, SubtitleTrackRef } from '@/types/library';

const isVideoFile = (filename: string) => VIDEO_EXTENSIONS.has(path.extname(filename).toLowerCase());

// Encontra .srt/.vtt no padrão: <base>.<lang>.{srt,vtt} (ex: Borat (2006).eng.srt)
function findSubtitlesForVideo(
  directory: string,
  videoFile: string,
  type: string,
  showName: string,
  seasonName: string | null,
): SubtitleTrackRef[] {
  const base = path.basename(videoFile, path.extname(videoFile));
  try {
    return fs
      .readdirSync(directory)
      .filter((filename) => {
        const lowercase = filename.toLowerCase();
        if (!lowercase.endsWith('.srt') && !lowercase.endsWith('.vtt')) return false;
        if (!filename.startsWith(base + '.')) return false;
        const lang = filename.slice(base.length + 1, -4);
        return lang.length > 0 && !lang.includes('.');
      })
      .map((filename) => {
        const lang = filename.slice(base.length + 1, -4);
        const url = seasonName
          ? `/subtitle/${encodeURIComponent(type)}/${encodeURIComponent(showName)}/${encodeURIComponent(seasonName)}/${encodeURIComponent(filename)}`
          : `/subtitle/${encodeURIComponent(type)}/${encodeURIComponent(showName)}/${encodeURIComponent(filename)}`;
        return { lang, url };
      });
  } catch {
    return [];
  }
}

// Episódios HLS: subpasta no padrão "... - SxxExx" contendo master.m3u8
function scanHlsEpisodes(
  type: string,
  showName: string,
  showPath: string,
  subDirectories: fs.Dirent[],
): ScannedEpisode[] {
  const episodes: ScannedEpisode[] = [];
  for (const subDirectory of subDirectories) {
    const subPath = path.join(showPath, subDirectory.name);
    if (HLS_EPISODE_DIR_PATTERN.test(subDirectory.name)) {
      // Episódio direto sob o show (sem pasta de temporada) — season null
      if (!fs.existsSync(path.join(subPath, HLS_MASTER_FILENAME))) continue;
      episodes.push({
        name: subDirectory.name,
        file: subDirectory.name,
        subtitles: [],
        season: null,
        url: `/stream/${encodeURIComponent(type)}/${encodeURIComponent(showName)}/${encodeURIComponent(subDirectory.name)}/${HLS_MASTER_FILENAME}`,
      });
    } else {
      // Pode ser uma pasta de temporada (ex: "Season 1", "Temporada 1") — busca um nível abaixo
      try {
        const innerDirectories = fs.readdirSync(subPath, { withFileTypes: true }).filter((entry) => entry.isDirectory());
        for (const episodeDir of innerDirectories) {
          if (!HLS_EPISODE_DIR_PATTERN.test(episodeDir.name)) continue;
          if (!fs.existsSync(path.join(subPath, episodeDir.name, HLS_MASTER_FILENAME))) continue;
          const parsed = parseSeasonEpisodeFromFilename(episodeDir.name);
          episodes.push({
            name: episodeDir.name,
            file: episodeDir.name,
            subtitles: [],
            season: parsed && parsed.s != null ? `Temporada ${parsed.s}` : subDirectory.name,
            url: `/stream/${encodeURIComponent(type)}/${encodeURIComponent(showName)}/${encodeURIComponent(subDirectory.name)}/${encodeURIComponent(episodeDir.name)}/${HLS_MASTER_FILENAME}`,
          });
        }
      } catch {
        // pasta ilegível — ignora
      }
    }
  }
  return episodes.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

// ── Agrupa pastas de episódios soltos (ex: "Serie – S01E01", "Serie – S01E02")
// em um único item de série com chave baseada no nome-base.
function groupLooseEpisodeFolders(rawItems: ScannedLibraryItem[], type: string): ScannedLibraryItem[] {
  const episodeGroups = new Map<string, ScannedLibraryItem[]>();
  const output: ScannedLibraryItem[] = [];
  for (const item of rawItems) {
    // Candidato a pasta-de-episódio: 1 único vídeo na raiz, sem sub-pastas, nome com padrão SxxExx
    const isSoloRoot = item.episodes.length === 1 && !item.episodes[0].season;
    if (isSoloRoot && EPISODE_FOLDER_PATTERN.test(item.title)) {
      const baseName = stripEpisodeSuffixFromFolderName(item.title);
      if (!episodeGroups.has(baseName)) episodeGroups.set(baseName, []);
      episodeGroups.get(baseName)!.push(item);
    } else {
      output.push(item);
    }
  }
  for (const [baseName, group] of episodeGroups) {
    if (group.length >= 2) {
      group.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
      const episodes = group.flatMap((groupItem) => groupItem.episodes);
      output.push({
        key: `${type}:${baseName}`,
        title: baseName,
        type,
        stream_type: group[0].stream_type || 'normal',
        episodes,
        url: episodes[0].url,
      });
    } else {
      output.push(...group); // episódio único → item individual
    }
  }
  return output;
}

// Escaneia UMA pasta de item (<categoryPath>/<directoryName>) — vídeos soltos, temporadas
// ou episódios HLS dentro da categoria. As URLs geradas não dependem de categoryPath,
// então o mesmo scan serve para a biblioteca e para a caixa de entrada (NotRead).
export async function scanMediaItemDirectory(
  categoryPath: string,
  type: string,
  directoryName: string,
): Promise<ScannedLibraryItem | null> {
  const directoryPath = path.join(categoryPath, directoryName);
  try {
    const innerEntries = await fs.promises.readdir(directoryPath, { withFileTypes: true });
    const seasonDirectories = innerEntries.filter((entry) => entry.isDirectory());
    const rootVideoFiles = innerEntries
      .filter((entry) => entry.isFile() && isVideoFile(entry.name))
      .map((entry) => entry.name);

    const hlsEpisodes = scanHlsEpisodes(type, directoryName, directoryPath, seasonDirectories);
    if (hlsEpisodes.length) {
      return {
        key: `${type}:${directoryName}`,
        title: directoryName,
        type,
        stream_type: 'hls',
        episodes: hlsEpisodes,
        url: hlsEpisodes[0].url,
      };
    }

    let episodes: ScannedEpisode[] = [];

    if (seasonDirectories.length > 0) {
      for (const season of seasonDirectories) {
        const seasonPath = path.join(directoryPath, season.name);
        const videoFiles = (await fs.promises.readdir(seasonPath)).filter(isVideoFile).sort();
        for (const videoFile of videoFiles) {
          episodes.push({
            name: path.basename(videoFile, path.extname(videoFile)),
            file: videoFile,
            season: season.name,
            subtitles: findSubtitlesForVideo(seasonPath, videoFile, type, directoryName, season.name),
            url: `/stream/${encodeURIComponent(type)}/${encodeURIComponent(directoryName)}/${encodeURIComponent(season.name)}/${encodeURIComponent(videoFile)}`,
          });
        }
      }
    } else {
      episodes = rootVideoFiles.sort().map((videoFile) => ({
        name: path.basename(videoFile, path.extname(videoFile)),
        file: videoFile,
        subtitles: findSubtitlesForVideo(directoryPath, videoFile, type, directoryName, null),
        url: `/stream/${encodeURIComponent(type)}/${encodeURIComponent(directoryName)}/${encodeURIComponent(videoFile)}`,
      }));
    }
    if (!episodes.length) return null;
    return { key: `${type}:${directoryName}`, title: directoryName, type, episodes, url: episodes[0].url };
  } catch {
    return null;
  }
}

// ── Scan assíncrono — não bloqueia o event loop durante leitura do NAS ─────────
export async function scanCategoryDirectory(
  categoryPath: string,
  type: string,
  onlyDirectories: Set<string> | null = null,
): Promise<ScannedLibraryItem[]> {
  try {
    await fs.promises.access(categoryPath);
  } catch {
    return [];
  }
  const entries = await fs.promises.readdir(categoryPath, { withFileTypes: true });
  const directories = entries.filter((entry) => entry.isDirectory() && (!onlyDirectories || onlyDirectories.has(entry.name)));

  const results = await Promise.all(
    directories.map((directory) => scanMediaItemDirectory(categoryPath, type, directory.name)),
  );
  // Agrupa pastas de episódios soltos somente quando não há filtro por dir específico
  const items = results.filter((item): item is ScannedLibraryItem => Boolean(item));
  return onlyDirectories ? items : groupLooseEpisodeFolders(items, type);
}

// ── Scan HLS — MEDIA_ROOT/HLS/<Categoria>/<Nome>/master.m3u8 ────────────────────
function buildSingleHlsItem(type: string, name: string): ScannedLibraryItem {
  const episode: ScannedEpisode = {
    name,
    file: HLS_MASTER_FILENAME,
    subtitles: [],
    url: `/stream/${encodeURIComponent(type)}/${encodeURIComponent(name)}/${HLS_MASTER_FILENAME}`,
  };
  return { key: `${type}:${name}`, title: name, type, stream_type: 'hls', episodes: [episode], url: episode.url };
}

// Escaneia UMA pasta HLS (<basePath>/<name>): filme (master.m3u8 na raiz) ou série
// (pastas "... - SxxExx", direto ou dentro de temporadas). Serve para HLS/<Cat> e NotRead/HLS/<Cat>.
export async function scanHlsItemDirectory(basePath: string, type: string, name: string): Promise<ScannedLibraryItem | null> {
  const directoryPath = path.join(basePath, name);
  try {
    if (fs.existsSync(path.join(directoryPath, HLS_MASTER_FILENAME))) return buildSingleHlsItem(type, name);
    const subDirectories = (await fs.promises.readdir(directoryPath, { withFileTypes: true })).filter((entry) =>
      entry.isDirectory(),
    );
    const episodes = scanHlsEpisodes(type, name, directoryPath, subDirectories);
    if (!episodes.length) return null;
    return { key: `${type}:${name}`, title: name, type, stream_type: 'hls', episodes, url: episodes[0].url };
  } catch {
    return null;
  }
}

export async function scanHlsCategory(type: string): Promise<ScannedLibraryItem[]> {
  const basePath = path.join(SERVER_CONFIG.mediaRoot, HLS_ROOT_FOLDER, CATEGORY_FOLDER_BY_TYPE[type]);
  try {
    await fs.promises.access(basePath);
  } catch {
    return [];
  }
  const directories = (await fs.promises.readdir(basePath, { withFileTypes: true })).filter((entry) => entry.isDirectory());
  const items: ScannedLibraryItem[] = [];
  for (const directory of directories) {
    const item = await scanHlsItemDirectory(basePath, type, directory.name);
    if (item) items.push(item);
  }
  return items;
}

// Escaneia UM item específico no storage (item_key = "type:NomeDaPasta") → objeto ou null
export async function scanSingleItem(itemKey: string): Promise<ScannedLibraryItem | null> {
  const separatorIndex = itemKey.indexOf(':');
  if (separatorIndex < 0) return null;
  const type = itemKey.slice(0, separatorIndex);
  const directoryName = itemKey.slice(separatorIndex + 1);
  const category = CATEGORIES.find((candidate) => candidate.type === type);
  if (!category) return null;
  if (!directoryName || directoryName.includes('/') || directoryName.includes('\\') || directoryName.startsWith('.')) return null;

  // HLS tem prioridade (mesma ordem de antes) — lê só a pasta do item, sem varrer a categoria
  const hlsItem = await scanHlsItemDirectory(
    path.join(SERVER_CONFIG.mediaRoot, HLS_ROOT_FOLDER, category.folder),
    type,
    directoryName,
  );
  if (hlsItem) return hlsItem;

  // Tenta pasta específica (caso comum); se não achar, faz scan completo
  // (necessário para itens agrupados de pastas de episódios)
  const categoryPath = path.join(SERVER_CONFIG.mediaRoot, category.folder);
  const directScan = await scanCategoryDirectory(categoryPath, type, new Set([directoryName])).catch(() => []);
  if (directScan.length) return directScan.find((item) => item.key === itemKey) || null;

  const fullScan = await scanCategoryDirectory(categoryPath, type).catch(() => []);
  return fullScan.find((item) => item.key === itemKey) || null;
}
