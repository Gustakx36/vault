import { prismaClient } from '@/repositories/prismaClient';
import { episodeRepository } from '@/repositories/episodeRepository';
import { libraryItemRepository } from '@/repositories/libraryItemRepository';
import { authService } from '@/services/authService';
import { parseEpisodesJson } from '@/services/libraryService';
import { fetchTitleMetadata, resolveEpisodeDetails } from '@/services/metadataService';
import { posterCacheService } from '@/services/posterCacheService';

// ── Enriquecimento assíncrono de tmdb_names para itens existentes ─────────────
async function enrichMissingEpisodeNames(): Promise<void> {
  const unenriched = await prismaClient.libraryItem.findMany({
    where: {
      type: { in: ['serie', 'anime'] },
      episodesJson: { not: undefined },
      episodes: { none: { tmdbName: { not: null } } },
    },
  });

  for (const item of unenriched) {
    try {
      const episodes = parseEpisodesJson(item);
      if (!episodes.length) continue;
      const scannedShape = { key: item.itemKey, title: item.title, type: item.type, episodes };
      const metadata = await fetchTitleMetadata(item.title, item.type).catch(() => ({}));
      const episodeDetails = await resolveEpisodeDetails(scannedShape, metadata).catch(() => ({}));
      for (const [episodeUrl, details] of Object.entries(episodeDetails)) {
        await episodeRepository.updateDetails(episodeUrl, details);
      }
      if (Object.keys(episodeDetails).length > 0)
        console.log(`[tmdb] ${item.title}: ${Object.keys(episodeDetails).length} ep(s) nomeados`);
    } catch {
      // item sem correspondência — segue para o próximo
    }
  }
}

// ── Recupera poster/backdrop de itens sem imagem e salva no storage ──────────────
async function recoverMissingPosters(): Promise<void> {
  const withoutPoster = await prismaClient.libraryItem.findMany({ where: { poster: null } });
  for (const item of withoutPoster) {
    try {
      const metadata = await fetchTitleMetadata(item.title, item.type).catch(() => ({}));
      if (!metadata || !('poster' in metadata) || !metadata.poster) continue;
      await libraryItemRepository.updateMetadata(item.itemKey, {
        tmdb_id: metadata.tmdb_id ?? null,
        pt_title: metadata.pt_title ?? null,
        original_title: metadata.original_title ?? null,
        poster: metadata.poster,
        backdrop: metadata.backdrop ?? null,
        overview: metadata.overview ?? null,
        rating: metadata.rating ?? null,
        year: metadata.year ?? null,
        genres: Array.isArray(metadata.genres) ? metadata.genres : [],
      });
      await posterCacheService.downloadAndStore(item.title, 'poster', metadata.poster);
      await posterCacheService.downloadAndStore(item.title, 'backdrop', metadata.backdrop);
      console.log(`[poster] ${item.title}: recuperado`);
    } catch {
      // sem metadados — segue para o próximo
    }
  }
}

// ── Busca backdrops ausentes para itens que já têm poster ─────────────────────
async function recoverMissingBackdrops(): Promise<void> {
  const withoutBackdrop = await prismaClient.libraryItem.findMany({
    where: { poster: { not: null }, backdrop: null },
  });
  for (const item of withoutBackdrop) {
    try {
      const metadata = await fetchTitleMetadata(item.title, item.type).catch(() => ({}));
      if (!metadata || !('backdrop' in metadata) || !metadata.backdrop) continue;
      await libraryItemRepository.updateBackdrop(item.itemKey, metadata.backdrop);
      await posterCacheService.downloadAndStore(item.title, 'backdrop', metadata.backdrop);
      console.log(`[backdrop] ${item.title}: recuperado`);
    } catch {
      // sem metadados — segue para o próximo
    }
  }
}

// Roda uma vez na inicialização, sem bloquear o servidor
export function runStartupTasks(): void {
  authService
    .ensureAdminUserExists()
    .then(() => {
      void enrichMissingEpisodeNames().catch(() => {});
      void recoverMissingPosters().catch(() => {});
      void recoverMissingBackdrops().catch(() => {});
    })
    .catch((error) => console.error('[startup] falha ao garantir usuário admin:', error));
}
