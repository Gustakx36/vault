import type { LibraryItem } from '@prisma/client';
import { isSeriesItem } from '@/constants/categories';
import { episodeRepository } from '@/repositories/episodeRepository';
import { libraryItemRepository } from '@/repositories/libraryItemRepository';
import { mediaInboxService } from '@/services/mediaInboxService';
import { scanSingleItem } from '@/services/mediaScanService';
import {
  fetchTitleMetadata,
  invalidateSeasonCache,
  invalidateTitleMetadataCache,
  resolveEpisodeDetails,
} from '@/services/metadataService';
import { posterCacheService } from '@/services/posterCacheService';
import { migrateWatchProgressToNewUrls } from '@/services/progressService';
import { detectItemTags } from '@/services/tagDetectionService';
import type { ScannedEpisode, ScannedLibraryItem, UnprocessedItemSummary } from '@/types/library';
import type { EpisodeDetailsByUrl, TitleMetadata } from '@/types/metadata';

export function parseEpisodesJson(item: LibraryItem): ScannedEpisode[] {
  const raw = item.episodesJson;
  if (Array.isArray(raw)) return raw as unknown as ScannedEpisode[];
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return [];
    }
  }
  return [];
}

async function persistEpisodeDetails(detailsByUrl: EpisodeDetailsByUrl): Promise<void> {
  for (const [episodeUrl, details] of Object.entries(detailsByUrl)) {
    await episodeRepository.updateDetails(episodeUrl, details);
  }
}

async function applyTitleMetadata(itemKey: string, title: string, metadata: Partial<TitleMetadata>): Promise<void> {
  await libraryItemRepository.updateMetadata(itemKey, {
    tmdb_id: metadata.tmdb_id ?? null,
    pt_title: metadata.pt_title ?? null,
    original_title: metadata.original_title ?? null,
    poster: metadata.poster ?? null,
    backdrop: metadata.backdrop ?? null,
    overview: metadata.overview ?? null,
    rating: metadata.rating ?? null,
    year: metadata.year ?? null,
    genres: Array.isArray(metadata.genres) ? metadata.genres : [],
  });
  await posterCacheService.downloadAndStore(title, 'poster', metadata.poster);
  await posterCacheService.downloadAndStore(title, 'backdrop', metadata.backdrop);
}

type ProcessItemResult =
  | { status: 'not_found' }
  | { status: 'merged'; item_key: string; episode_count: number }
  | {
      status: 'created';
      item_key: string;
      title: string;
      type: string;
      pt_title: string | null;
      poster: string | null;
      year: string | null;
      episode_count: number;
    };

// Itens já enriquecidos nesta instância — evita repetir a busca no TMDB a cada abertura
const episodeDetailsEnrichedKeys = new Set<string>();

export const libraryService = {
  // Detalhes por episódio (nome/sinopse/still) para a tela de info.
  // Se ainda faltam stills, resolve UMA vez no TMDB e persiste; depois só lê do banco.
  async episodeDetailsOf(itemKey: string): Promise<Record<string, { name: string | null; overview: string | null; still: boolean }> | null> {
    const item = await libraryItemRepository.findByItemKey(itemKey);
    if (!item) return null;

    let rows = await episodeRepository.listDetailsByItemKey(itemKey);
    const missingStill = rows.some((row) => !row.still);
    const episodes = parseEpisodesJson(item);

    if (isSeriesItem(item.type, episodes) && (missingStill || rows.length === 0) && !episodeDetailsEnrichedKeys.has(itemKey)) {
      episodeDetailsEnrichedKeys.add(itemKey);
      if (episodes.length) {
        const metadata = await fetchTitleMetadata(item.title, item.type, episodes).catch(() => ({}));
        const details = await resolveEpisodeDetails(
          { key: itemKey, title: item.title, type: item.type, episodes },
          metadata,
        ).catch((): EpisodeDetailsByUrl => ({}));
        if (Object.keys(details).length) {
          await persistEpisodeDetails(details);
          rows = await episodeRepository.listDetailsByItemKey(itemKey);
        }
      }
    }

    const byUrl: Record<string, { name: string | null; overview: string | null; still: boolean }> = {};
    for (const row of rows) {
      byUrl[row.episodeUrl] = { name: row.tmdbName, overview: row.overview, still: Boolean(row.still) };
    }
    return byUrl;
  },

  // Lista o que está na caixa de entrada (MEDIA_ROOT/NotRead) — só lê o NotRead, sem varrer o storage.
  //  - item novo (não está no banco) → new_episodes = total
  //  - série/anime já no banco (episódios novos) → new_episodes = episódios que o banco ainda não tem
  async listUnprocessedItems(): Promise<UnprocessedItemSummary[]> {
    const entries = await mediaInboxService.listEntries();
    return Promise.all(
      entries.map(async ({ source, item }): Promise<UnprocessedItemSummary> => {
        const existing = await libraryItemRepository.findByItemKey(item.key);
        const knownUrls = new Set(existing ? parseEpisodesJson(existing).map((episode) => episode.url) : []);
        return {
          source,
          item_key: item.key,
          title: item.title,
          type: item.type,
          total_episodes: item.episodes.length,
          new_episodes: item.episodes.filter((episode) => !knownUrls.has(episode.url)).length,
          in_library: Boolean(existing),
        };
      }),
    );
  },

  // Processar = mover NotRead/<lane>/<Cat>/<Nome> para a biblioteca e registrar/mesclar no banco.
  // Se algo já existir no destino, nada é movido nem registrado.
  async processInboxItem(
    source: unknown,
  ): Promise<{ status: 'invalid' } | { status: 'conflict'; conflicts: string[] } | ProcessItemResult> {
    const moved = await mediaInboxService.moveToLibrary(source);
    if (moved.status !== 'moved') return moved;
    return libraryService.processItem(moved.itemKey);
  },

  // Processa um item do storage:
  //  - novo → registra no banco (+ episódios se série) e busca TMDB completo
  //  - já no banco → mescla os episódios novos do disco (séries que ganharam episódios)
  async processItem(itemKey: string): Promise<ProcessItemResult> {
    const scannedItem = await scanSingleItem(itemKey).catch(() => null);
    if (!scannedItem) return { status: 'not_found' };

    const existing = await libraryItemRepository.findByItemKey(itemKey);

    if (existing) {
      // Mescla: atualiza episodes_json/contagem e insere os episódios novos
      await libraryItemRepository.updateEpisodes(itemKey, scannedItem.episodes, scannedItem.stream_type || 'normal');
      if (isSeriesItem(scannedItem.type, scannedItem.episodes)) {
        await episodeRepository.insertManyIgnoringDuplicates(itemKey, scannedItem.episodes);
        const metadata = await fetchTitleMetadata(scannedItem.title, scannedItem.type, scannedItem.episodes).catch(() => ({}));
        const episodeDetails = await resolveEpisodeDetails(scannedItem, metadata).catch(() => ({}));
        await persistEpisodeDetails(episodeDetails);
      }
      return { status: 'merged', item_key: itemKey, episode_count: scannedItem.episodes.length };
    }

    // Registra novo item (mesmo fluxo do scan original)
    await libraryItemRepository.createFromScan({
      itemKey: scannedItem.key,
      title: scannedItem.title,
      type: scannedItem.type,
      streamType: scannedItem.stream_type || 'normal',
      episodes: scannedItem.episodes,
    });
    if (isSeriesItem(scannedItem.type, scannedItem.episodes)) {
      await episodeRepository.insertManyIgnoringDuplicates(scannedItem.key, scannedItem.episodes);
    }

    // Tags de áudio/legenda (mesma regra do backfill-tags.ts) — só no processamento inicial;
    // falha na detecção não bloqueia o processamento (tags ficam vazias p/ edição no painel)
    const detectedTags = await detectItemTags({
      streamType: scannedItem.stream_type || 'normal',
      episodes: scannedItem.episodes,
    }).catch((error) => {
      console.warn(`[tags] detecção falhou para ${scannedItem.key}: ${(error as Error).message}`);
      return '';
    });
    if (detectedTags) await libraryItemRepository.updateTags(scannedItem.key, detectedTags);

    // Migra progresso existente com o mesmo item_key (ex: MP4 → HLS com mesmo nome)
    await migrateWatchProgressToNewUrls(scannedItem.key, [], scannedItem.episodes).catch(() => 0);

    // Metadados TMDB (+ nomes de episódios + posters)
    const metadata = await fetchTitleMetadata(scannedItem.title, scannedItem.type, scannedItem.episodes).catch(() => ({}));
    if (isSeriesItem(scannedItem.type, scannedItem.episodes)) {
      const episodeDetails = await resolveEpisodeDetails(scannedItem, metadata).catch(() => ({}));
      await persistEpisodeDetails(episodeDetails);
    }
    await applyTitleMetadata(scannedItem.key, scannedItem.title, metadata);

    return {
      status: 'created',
      item_key: scannedItem.key,
      title: scannedItem.title,
      type: scannedItem.type,
      pt_title: (metadata as TitleMetadata).pt_title || null,
      poster: (metadata as TitleMetadata).poster || null,
      year: (metadata as TitleMetadata).year || null,
      episode_count: scannedItem.episodes.length,
    };
  },

  // Reprocessa metadados do TMDB de um item (força fetch ignorando o cache) + re-scan do disco
  async refreshItem(itemKey: string): Promise<
    | { status: 'not_found' }
    | { status: 'no_metadata' }
    | { status: 'ok'; pt_title: string | null; poster: string | null; year: string | null }
  > {
    const item = await libraryItemRepository.findByItemKey(itemKey);
    if (!item) return { status: 'not_found' };

    // Re-escaneia o item no disco (pega episódios/legendas novos)
    const scannedItem = await scanSingleItem(itemKey).catch(() => null);
    let episodes = parseEpisodesJson(item);
    if (scannedItem) {
      const previousEpisodes = episodes;
      episodes = scannedItem.episodes;
      await migrateWatchProgressToNewUrls(itemKey, previousEpisodes, scannedItem.episodes).catch(() => 0);
      await libraryItemRepository.updateEpisodes(itemKey, scannedItem.episodes, scannedItem.stream_type || 'normal');
      if (isSeriesItem(scannedItem.type, scannedItem.episodes)) {
        await episodeRepository.insertManyIgnoringDuplicates(itemKey, scannedItem.episodes);
      }
    }

    invalidateTitleMetadataCache(item.title, item.type); // força busca fresca
    const metadata = (await fetchTitleMetadata(item.title, item.type, episodes).catch(() => ({}))) as Partial<TitleMetadata>;
    if (!metadata || (!metadata.tmdb_id && !metadata.pt_title && !metadata.poster)) return { status: 'no_metadata' };
    invalidateSeasonCache(metadata.tmdb_id); // nomes/sinopses de episódios também frescos

    await applyTitleMetadata(itemKey, item.title, metadata);

    // Séries/animes/mvands (por item): re-resolve nomes de episódios
    if (isSeriesItem(item.type, episodes) && episodes.length) {
      const episodeDetails = await resolveEpisodeDetails(
        { key: itemKey, title: item.title, type: item.type, episodes },
        metadata,
      ).catch(() => ({}));
      await persistEpisodeDetails(episodeDetails);
    }
    return {
      status: 'ok',
      pt_title: metadata.pt_title ?? null,
      poster: metadata.poster ?? null,
      year: metadata.year ?? null,
    };
  },

  // Remove um item da biblioteca e devolve a(s) pasta(s) dele para NotRead (mantém watch_progress).
  // Se já existir algo igual no NotRead, nada acontece.
  async deleteItem(itemKey: string): Promise<{ status: 'conflict'; conflicts: string[] } | { status: 'ok'; deleted: number }> {
    const item = await libraryItemRepository.findByItemKey(itemKey);
    if (item) {
      // Pasta = 1º segmento após /stream/<type>/ — itens agrupados (episódios soltos) têm várias
      const folderNames = parseEpisodesJson(item).map((episode) => {
        try {
          return decodeURIComponent(episode.url.split('/')[3] ?? '');
        } catch {
          return '';
        }
      });
      const moved = await mediaInboxService.moveItemToInbox(item.type, folderNames.length ? folderNames : [item.title]);
      if (moved.status === 'conflict') return moved;
    }
    const deletedCount = await libraryItemRepository.deleteByItemKey(itemKey);
    if (item?.title) await posterCacheService.deleteCachedImages(item.title); // limpa imagens cacheadas no storage
    return { status: 'ok', deleted: deletedCount };
  },

  // Reprocessa o nome (TMDB) de um único episódio
  async refreshEpisodeName(
    itemKey: string,
    episodeUrl: string,
  ): Promise<{ status: 'not_found' } | { status: 'not_series' } | { status: 'ok'; tmdb_name: string | null }> {
    const item = await libraryItemRepository.findByItemKey(itemKey);
    if (!item) return { status: 'not_found' };
    const episodes = parseEpisodesJson(item);
    if (!isSeriesItem(item.type, episodes)) return { status: 'not_series' };
    const episode = episodes.find((candidate) => candidate.url === episodeUrl);
    if (!episode) return { status: 'not_found' };
    invalidateTitleMetadataCache(item.title, item.type); // força busca fresca
    const metadata = (await fetchTitleMetadata(item.title, item.type, episodes).catch(() => ({}))) as Partial<TitleMetadata>;
    invalidateSeasonCache(metadata.tmdb_id);
    const details = await resolveEpisodeDetails(
      { key: itemKey, title: item.title, type: item.type, episodes: [episode] },
      metadata,
    ).catch((): EpisodeDetailsByUrl => ({}));
    const episodeDetails = details[episodeUrl] || null;
    if (episodeDetails) await episodeRepository.updateDetails(episodeUrl, episodeDetails);
    const tmdbName = episodeDetails?.name || null;
    return { status: 'ok', tmdb_name: tmdbName };
  },

  // Exclui um episódio: devolve o arquivo/pasta para NotRead (reaparece em "Não processados")
  // e tira do episodes_json + tabela episodes. Se já existir igual no NotRead, nada acontece.
  async deleteEpisode(
    itemKey: string,
    episodeUrl: string,
  ): Promise<{ status: 'not_found' } | { status: 'conflict'; conflicts: string[] } | { status: 'ok'; episode_count: number }> {
    const item = await libraryItemRepository.findByItemKey(itemKey);
    if (!item) return { status: 'not_found' };
    const episodes = parseEpisodesJson(item);
    if (!episodes.some((episode) => episode.url === episodeUrl)) return { status: 'not_found' };
    const moved = await mediaInboxService.moveEpisodeToInbox(item.type, episodeUrl);
    if (moved.status === 'conflict') return moved;
    const remainingEpisodes = episodes.filter((episode) => episode.url !== episodeUrl);
    await libraryItemRepository.updateEpisodes(itemKey, remainingEpisodes, (item.streamType as 'normal' | 'hls') || 'normal');
    await episodeRepository.deleteOne(itemKey, episodeUrl);
    return { status: 'ok', episode_count: remainingEpisodes.length };
  },
};

export type { ScannedLibraryItem };
