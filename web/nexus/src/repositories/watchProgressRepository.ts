import type { WatchProgress } from '@prisma/client';
import { prismaClient } from '@/repositories/prismaClient';
import type { ProgressUpsertInput } from '@/types/progress';

const CONTINUE_WATCHING_LIMIT = 20;
const CONTINUE_WATCHING_COMPLETION_CUTOFF = 0.95;

export const watchProgressRepository = {
  async upsert(userId: number, input: ProgressUpsertInput): Promise<void> {
    await prismaClient.watchProgress.upsert({
      where: { userId_episodeUrl: { userId, episodeUrl: input.episode_url } },
      create: {
        userId,
        itemKey: input.item_key ?? '',
        itemTitle: input.item_title ?? '',
        itemType: input.item_type ?? '',
        itemPoster: input.item_poster ?? null,
        episodeUrl: input.episode_url,
        episodeName: input.episode_name ?? '',
        position: input.position ?? 0,
        duration: input.duration ?? 0,
        updatedAt: new Date(),
      },
      update: {
        position: input.position ?? 0,
        duration: input.duration ?? 0,
        itemPoster: input.item_poster ?? null,
        updatedAt: new Date(),
      },
    });
  },

  async upsertBatch(userId: number, inputs: ProgressUpsertInput[]): Promise<void> {
    await prismaClient.$transaction(async (transaction) => {
      for (const input of inputs) {
        if (!input.episode_url) continue;
        await transaction.watchProgress.upsert({
          where: { userId_episodeUrl: { userId, episodeUrl: input.episode_url } },
          create: {
            userId,
            itemKey: input.item_key ?? '',
            itemTitle: input.item_title ?? '',
            itemType: input.item_type ?? '',
            itemPoster: input.item_poster ?? null,
            episodeUrl: input.episode_url,
            episodeName: input.episode_name ?? '',
            position: input.position ?? 0,
            duration: input.duration ?? 0,
            updatedAt: new Date(),
          },
          update: {
            position: input.position ?? 0,
            duration: input.duration ?? 0,
            itemPoster: input.item_poster ?? null,
            updatedAt: new Date(),
          },
        });
      }
    });
  },

  listByUser(userId: number): Promise<WatchProgress[]> {
    return prismaClient.watchProgress.findMany({ where: { userId } });
  },

  listByUserOrderedByRecency(userId: number): Promise<WatchProgress[]> {
    return prismaClient.watchProgress.findMany({ where: { userId }, orderBy: { updatedAt: 'desc' } });
  },

  listByItemKey(itemKey: string): Promise<WatchProgress[]> {
    return prismaClient.watchProgress.findMany({ where: { itemKey } });
  },

  listByItemKeyExcludingUrls(itemKey: string, excludedUrls: string[]): Promise<WatchProgress[]> {
    return prismaClient.watchProgress.findMany({
      where: { itemKey, episodeUrl: { notIn: excludedUrls } },
    });
  },

  async createIgnoringDuplicate(entry: {
    userId: number;
    itemKey: string;
    itemTitle: string;
    itemType: string;
    itemPoster: string | null;
    episodeUrl: string;
    episodeName: string;
    position: number;
    duration: number;
  }): Promise<boolean> {
    const result = await prismaClient.watchProgress.createMany({
      data: [{ ...entry, updatedAt: new Date() }],
      skipDuplicates: true,
    });
    return result.count > 0;
  },

  async deleteByEpisodeUrl(userId: number, episodeUrl: string): Promise<void> {
    await prismaClient.watchProgress.deleteMany({ where: { userId, episodeUrl } });
  },

  async deleteByItemKey(userId: number, itemKey: string): Promise<void> {
    await prismaClient.watchProgress.deleteMany({ where: { userId, itemKey } });
  },

  // Progresso recente ainda não concluído, com o item ainda presente na biblioteca
  async listContinueWatching(userId: number): Promise<Array<Record<string, unknown>>> {
    const rows = await prismaClient.$queryRaw<Array<Record<string, unknown>>>`
      SELECT wp.*, li.*
      FROM watch_progress wp
      INNER JOIN library_items li ON wp.item_key = li.item_key
      WHERE wp.user_id = ${userId}
        AND wp.duration > 0
        AND wp.position > 0
        AND wp.position < wp.duration * ${CONTINUE_WATCHING_COMPLETION_CUTOFF}
      ORDER BY wp.updated_at DESC
      LIMIT ${CONTINUE_WATCHING_LIMIT}
    `;
    return rows;
  },
};
