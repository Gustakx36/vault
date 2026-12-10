import type { Episode } from '@prisma/client';
import { prismaClient } from '@/repositories/prismaClient';
import type { ScannedEpisode } from '@/types/library';

export const episodeRepository = {
  listByItemKey(itemKey: string): Promise<Episode[]> {
    return prismaClient.episode.findMany({ where: { itemKey }, orderBy: { epIndex: 'asc' } });
  },

  findByEpisodeUrl(episodeUrl: string): Promise<Episode | null> {
    return prismaClient.episode.findUnique({ where: { episodeUrl } });
  },

  async listTmdbNamesByUrl(itemKey?: string): Promise<Record<string, string>> {
    const rows = await prismaClient.episode.findMany({
      where: { tmdbName: { not: null }, ...(itemKey ? { itemKey } : {}) },
      select: { episodeUrl: true, tmdbName: true },
    });
    return Object.fromEntries(rows.map((row) => [row.episodeUrl, row.tmdbName as string]));
  },

  async insertManyIgnoringDuplicates(itemKey: string, episodes: ScannedEpisode[]): Promise<void> {
    if (!episodes.length) return;
    await prismaClient.episode.createMany({
      data: episodes.map((episode, index) => ({
        itemKey,
        episodeUrl: episode.url,
        name: episode.name || '',
        season: episode.season || null,
        epIndex: index,
      })),
      skipDuplicates: true,
    });
  },

  async updateTmdbName(episodeUrl: string, tmdbName: string): Promise<void> {
    await prismaClient.episode.updateMany({ where: { episodeUrl }, data: { tmdbName } });
  },

  // Nome + sinopse + still (URL de origem no TMDB; a imagem é cacheada no storage sob demanda)
  async updateDetails(episodeUrl: string, details: { name: string; overview: string | null; still: string | null }): Promise<void> {
    await prismaClient.episode.updateMany({
      where: { episodeUrl },
      data: {
        ...(details.name ? { tmdbName: details.name } : {}),
        ...(details.overview ? { overview: details.overview } : {}),
        ...(details.still ? { still: details.still } : {}),
      },
    });
  },

  listDetailsByItemKey(itemKey: string): Promise<Array<Pick<Episode, 'episodeUrl' | 'tmdbName' | 'overview' | 'still' | 'epIndex'>>> {
    return prismaClient.episode.findMany({
      where: { itemKey },
      select: { episodeUrl: true, tmdbName: true, overview: true, still: true, epIndex: true },
      orderBy: { epIndex: 'asc' },
    });
  },

  async deleteOne(itemKey: string, episodeUrl: string): Promise<void> {
    await prismaClient.episode.deleteMany({ where: { itemKey, episodeUrl } });
  },
};
