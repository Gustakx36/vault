import fs from 'fs';
import path from 'path';
import { CATEGORIES, type Category } from '@/constants/categories';
import { HLS_MASTER_FILENAME, HLS_ROOT_FOLDER, INBOX_MP4_FOLDER, INBOX_ROOT_FOLDER } from '@/constants/mediaFormats';
import { SERVER_CONFIG } from '@/constants/serverConfig';
import { scanHlsItemDirectory, scanMediaItemDirectory } from '@/services/mediaScanService';
import type { ScannedLibraryItem } from '@/types/library';

// Caixa de entrada (NotRead): o pipeline sobe tudo para MEDIA_ROOT/NotRead e o painel
// move para a biblioteca ao processar — e devolve para cá ao excluir.
//   NotRead/HLS/<Cat>/<Nome> ⇄ MEDIA_ROOT/HLS/<Cat>/<Nome>
//   NotRead/mp4/<Cat>/<Nome> ⇄ MEDIA_ROOT/<Cat>/<Nome>
// Regra de conflito: se qualquer pedaço já existir no destino, NADA é movido.

type InboxLane = typeof HLS_ROOT_FOLDER | typeof INBOX_MP4_FOLDER;
const INBOX_LANES: InboxLane[] = [HLS_ROOT_FOLDER, INBOX_MP4_FOLDER];
const MAX_REPORTED_CONFLICTS = 10;

export interface InboxEntry {
  source: string; // "HLS/Animes/Nome" — relativo a NotRead, identifica a pasta de origem
  item: ScannedLibraryItem;
}

export type MoveOutcome = { status: 'moved' } | { status: 'conflict'; conflicts: string[] };

const mediaRoot = () => SERVER_CONFIG.mediaRoot;
const inboxCategoryPath = (lane: InboxLane, category: Category) =>
  path.join(mediaRoot(), INBOX_ROOT_FOLDER, lane, category.folder);
const libraryCategoryPath = (lane: InboxLane, category: Category) =>
  lane === HLS_ROOT_FOLDER ? path.join(mediaRoot(), HLS_ROOT_FOLDER, category.folder) : path.join(mediaRoot(), category.folder);
const relativeToMediaRoot = (absolutePath: string) => path.relative(mediaRoot(), absolutePath).split(path.sep).join('/');

// Nome de pasta/arquivo seguro: sem separadores, sem "." / ".." e sem ocultos (".up_*" do pipeline)
const isSafeName = (name: string) =>
  Boolean(name) && !name.startsWith('.') && !name.includes('/') && !name.includes('\\') && !name.includes('\0');

const pathExists = (target: string) =>
  fs.promises.lstat(target).then(
    () => true,
    () => false,
  );

function scanInboxDirectory(lane: InboxLane, category: Category, name: string): Promise<ScannedLibraryItem | null> {
  const basePath = inboxCategoryPath(lane, category);
  return lane === HLS_ROOT_FOLDER
    ? scanHlsItemDirectory(basePath, category.type, name)
    : scanMediaItemDirectory(basePath, category.type, name);
}

// Serializa as movimentações — dois cliques/abas não mexem no mesmo disco ao mesmo tempo
let moveQueue: Promise<unknown> = Promise.resolve();
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = moveQueue.then(task, task);
  moveQueue = run.catch(() => undefined);
  return run;
}

// Pasta de episódio/filme HLS é uma unidade: nunca mescla o conteúdo de duas
const isAtomicDirectory = (directoryPath: string) => fs.existsSync(path.join(directoryPath, HLS_MASTER_FILENAME));

// O que de `sourcePath` já existe em `targetPath`. Pastas comuns são mescladas (ex.: a
// temporada já existe e o episódio é novo); arquivos e pastas HLS atômicas são conflito.
async function collectConflicts(sourcePath: string, targetPath: string, conflicts: string[]): Promise<void> {
  if (conflicts.length >= MAX_REPORTED_CONFLICTS) return;
  const targetStat = await fs.promises.stat(targetPath).catch(() => null);
  if (!targetStat) return;
  const sourceStat = await fs.promises.stat(sourcePath);
  if (sourceStat.isDirectory() && targetStat.isDirectory() && !isAtomicDirectory(sourcePath)) {
    for (const child of await fs.promises.readdir(sourcePath)) {
      await collectConflicts(path.join(sourcePath, child), path.join(targetPath, child), conflicts);
    }
    return;
  }
  conflicts.push(relativeToMediaRoot(targetPath));
}

async function renameOrCopy(sourcePath: string, targetPath: string): Promise<void> {
  try {
    await fs.promises.rename(sourcePath, targetPath);
  } catch (error) {
    // CIFS às vezes reporta erro mesmo tendo movido — confere o resultado
    if (!(await pathExists(sourcePath)) && (await pathExists(targetPath))) return;
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    await fs.promises.cp(sourcePath, targetPath, { recursive: true, errorOnExist: true, force: false });
    await fs.promises.rm(sourcePath, { recursive: true, force: true });
  }
}

// Move (mesclando pastas comuns). Só é chamado depois de collectConflicts vazio —
// mesmo assim nunca sobrescreve: arquivo existente no destino aborta.
async function moveEntry(sourcePath: string, targetPath: string): Promise<void> {
  const targetStat = await fs.promises.stat(targetPath).catch(() => null);
  if (!targetStat) {
    await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
    await renameOrCopy(sourcePath, targetPath);
    return;
  }
  const sourceStat = await fs.promises.stat(sourcePath);
  if (!sourceStat.isDirectory() || !targetStat.isDirectory() || isAtomicDirectory(sourcePath)) {
    throw new Error(`Já existe no destino: ${relativeToMediaRoot(targetPath)}`);
  }
  for (const child of await fs.promises.readdir(sourcePath)) {
    await moveEntry(path.join(sourcePath, child), path.join(targetPath, child));
  }
  await fs.promises.rmdir(sourcePath).catch(() => undefined);
}

// Remove pastas que ficaram vazias, subindo de `directoryPath` até `stopAt` (exclusivo)
async function pruneEmptyDirectories(directoryPath: string, stopAt: string): Promise<void> {
  let current = directoryPath;
  while (current.startsWith(stopAt + path.sep)) {
    try {
      await fs.promises.rmdir(current); // falha se não estiver vazia → para
    } catch {
      return;
    }
    current = path.dirname(current);
  }
}

// Move vários pares origem→destino de forma tudo-ou-nada quanto a conflitos.
// `pruneUpTo`: após mover, apaga as pastas-pai que ficaram vazias até ali (exclusivo).
async function moveAll(pairs: Array<{ from: string; to: string; pruneUpTo?: string }>): Promise<MoveOutcome> {
  const conflicts: string[] = [];
  for (const pair of pairs) await collectConflicts(pair.from, pair.to, conflicts);
  if (conflicts.length) return { status: 'conflict', conflicts };
  for (const pair of pairs) {
    await moveEntry(pair.from, pair.to);
    if (pair.pruneUpTo) await pruneEmptyDirectories(path.dirname(pair.from), pair.pruneUpTo);
  }
  return { status: 'moved' };
}

function parseInboxSource(source: unknown): { lane: InboxLane; category: Category; name: string } | null {
  if (typeof source !== 'string') return null;
  const [lane, categoryFolder, name, ...rest] = source.split('/');
  if (rest.length || !INBOX_LANES.includes(lane as InboxLane) || !isSafeName(name ?? '')) return null;
  const category = CATEGORIES.find((candidate) => candidate.folder === categoryFolder);
  return category ? { lane: lane as InboxLane, category, name } : null;
}

// Localiza a pasta de um item da biblioteca: HLS/<Cat> tem prioridade (mesma ordem do scan/stream)
async function locateInLibrary(category: Category, relativeSegments: string[]): Promise<InboxLane | null> {
  for (const lane of INBOX_LANES) {
    if (await pathExists(path.join(libraryCategoryPath(lane, category), ...relativeSegments))) return lane;
  }
  return null;
}

export const mediaInboxService = {
  // Lê SÓ o NotRead: NotRead/{HLS,mp4}/<Cat>/<Nome> → itens prontos para processar
  async listEntries(): Promise<InboxEntry[]> {
    const perCategory = await Promise.all(
      INBOX_LANES.flatMap((lane) =>
        CATEGORIES.map(async (category): Promise<InboxEntry[]> => {
          const directoryEntries = await fs.promises
            .readdir(inboxCategoryPath(lane, category), { withFileTypes: true })
            .catch(() => []);
          const names = directoryEntries.filter((entry) => entry.isDirectory() && isSafeName(entry.name)).map((entry) => entry.name);
          const scanned = await Promise.all(names.map((name) => scanInboxDirectory(lane, category, name)));
          return scanned.flatMap((item, index) =>
            item ? [{ source: `${lane}/${category.folder}/${names[index]}`, item }] : [],
          );
        }),
      ),
    );
    return perCategory.flat().sort((a, b) => a.item.title.localeCompare(b.item.title, undefined, { numeric: true }));
  },

  // NotRead/<lane>/<Cat>/<Nome> → biblioteca. Conflito = nada acontece.
  moveToLibrary(
    source: unknown,
  ): Promise<
    | { status: 'invalid' }
    | { status: 'not_found' }
    | { status: 'conflict'; conflicts: string[] }
    | { status: 'moved'; itemKey: string }
  > {
    return serialized(async () => {
      const parsed = parseInboxSource(source);
      if (!parsed) return { status: 'invalid' as const };
      const item = await scanInboxDirectory(parsed.lane, parsed.category, parsed.name);
      if (!item) return { status: 'not_found' as const };

      const outcome = await moveAll([
        {
          from: path.join(inboxCategoryPath(parsed.lane, parsed.category), parsed.name),
          to: path.join(libraryCategoryPath(parsed.lane, parsed.category), parsed.name),
        },
      ]);
      return outcome.status === 'moved' ? { status: 'moved' as const, itemKey: item.key } : outcome;
    });
  },

  // Excluir item: devolve as pastas dele para NotRead (itens agrupados podem ter várias)
  moveItemToInbox(type: string, folderNames: string[]): Promise<MoveOutcome> {
    return serialized(async () => {
      const category = CATEGORIES.find((candidate) => candidate.type === type);
      if (!category) return { status: 'moved' as const };
      const pairs: Array<{ from: string; to: string }> = [];
      for (const folderName of new Set(folderNames.filter(isSafeName))) {
        const lane = await locateInLibrary(category, [folderName]);
        if (!lane) continue; // já não está no disco → só sai do banco
        pairs.push({
          from: path.join(libraryCategoryPath(lane, category), folderName),
          to: path.join(inboxCategoryPath(lane, category), folderName),
        });
      }
      return moveAll(pairs);
    });
  },

  // Excluir episódio: devolve o arquivo (+ legendas irmãs) ou a pasta HLS do episódio para
  // NotRead mantendo a estrutura (Nome/Temporada/...) → reaparece em "Não processados"
  moveEpisodeToInbox(type: string, episodeUrl: string): Promise<MoveOutcome> {
    return serialized(async () => {
      const category = CATEGORIES.find((candidate) => candidate.type === type);
      if (!category || !episodeUrl.startsWith('/stream/')) return { status: 'moved' as const };
      const segments = episodeUrl.split('/').slice(2).map((segment) => {
        try {
          return decodeURIComponent(segment);
        } catch {
          return '';
        }
      });
      // "/stream/<type>/<Nome>/.../<arquivo>" → relativo à categoria: [Nome, ..., arquivo]
      const relativeSegments = segments.slice(1);
      if (segments[0] !== type || relativeSegments.length < 2 || !relativeSegments.every(isSafeName)) {
        return { status: 'moved' as const };
      }

      const isHlsEpisode = relativeSegments[relativeSegments.length - 1] === HLS_MASTER_FILENAME;
      const unitSegments = isHlsEpisode ? relativeSegments.slice(0, -1) : relativeSegments;
      const lane = await locateInLibrary(category, unitSegments);
      if (!lane) return { status: 'moved' as const }; // arquivo já não existe → só sai do banco

      const libraryBase = libraryCategoryPath(lane, category);
      const inboxBase = inboxCategoryPath(lane, category);
      const unitNames = [unitSegments[unitSegments.length - 1]];
      const parentSegments = unitSegments.slice(0, -1);
      if (!isHlsEpisode) {
        // Legendas no padrão <base>.<lang>.{srt,vtt} acompanham o vídeo
        const videoFile = unitNames[0];
        const base = path.basename(videoFile, path.extname(videoFile));
        const siblings = await fs.promises.readdir(path.join(libraryBase, ...parentSegments)).catch(() => []);
        for (const sibling of siblings) {
          const lowercase = sibling.toLowerCase();
          if (!lowercase.endsWith('.srt') && !lowercase.endsWith('.vtt')) continue;
          if (!sibling.startsWith(base + '.')) continue;
          const lang = sibling.slice(base.length + 1, -4);
          if (lang && !lang.includes('.')) unitNames.push(sibling);
        }
      }

      return moveAll(
        unitNames.map((name) => ({
          from: path.join(libraryBase, ...parentSegments, name),
          to: path.join(inboxBase, ...parentSegments, name),
          pruneUpTo: libraryBase,
        })),
      );
    });
  },
};

export const describeConflicts = (conflicts: string[]) =>
  `Já existe no destino — nada foi movido:\n${conflicts.map((conflict) => `• ${conflict}`).join('\n')}`;
