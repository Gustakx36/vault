import type { LibraryItem, Prisma } from '@prisma/client';
import { prismaClient } from '@/repositories/prismaClient';
import type { ScannedEpisode, StreamType } from '@/types/library';
import type { TitleMetadata } from '@/types/metadata';

export const libraryItemRepository = {
  listAll(): Promise<LibraryItem[]> {
    return prismaClient.libraryItem.findMany({ orderBy: [{ type: 'asc' }, { title: 'asc' }] });
  },

  findByItemKey(itemKey: string): Promise<LibraryItem | null> {
    return prismaClient.libraryItem.findUnique({ where: { itemKey } });
  },

  createFromScan(input: {
    itemKey: string;
    title: string;
    type: string;
    streamType: StreamType;
    episodes: ScannedEpisode[];
  }): Promise<LibraryItem> {
    return prismaClient.libraryItem.create({
      data: {
        itemKey: input.itemKey,
        title: input.title,
        type: input.type,
        streamType: input.streamType,
        episodesJson: input.episodes as unknown as Prisma.InputJsonValue,
        episodeCount: input.episodes.length,
      },
    });
  },

  updateEpisodes(itemKey: string, episodes: ScannedEpisode[], streamType: StreamType): Promise<LibraryItem> {
    return prismaClient.libraryItem.update({
      where: { itemKey },
      data: {
        episodesJson: episodes as unknown as Prisma.InputJsonValue,
        episodeCount: episodes.length,
        streamType,
      },
    });
  },

  updateMetadata(itemKey: string, metadata: TitleMetadata): Promise<LibraryItem> {
    return prismaClient.libraryItem.update({
      where: { itemKey },
      data: {
        tmdbId: metadata.tmdb_id,
        ptTitle: metadata.pt_title,
        originalTitle: metadata.original_title,
        poster: metadata.poster,
        backdrop: metadata.backdrop,
        overview: metadata.overview,
        rating: metadata.rating,
        year: metadata.year,
        genres: Array.isArray(metadata.genres) ? metadata.genres.join(', ') : '',
      },
    });
  },

  updateTags(itemKey: string, tags: string | null): Promise<LibraryItem> {
    return prismaClient.libraryItem.update({ where: { itemKey }, data: { tags } });
  },

  updateBackdrop(itemKey: string, backdrop: string): Promise<LibraryItem> {
    return prismaClient.libraryItem.update({ where: { itemKey }, data: { backdrop } });
  },

  updateTitleMode(itemKey: string, useOriginalTitle: boolean): Promise<LibraryItem> {
    return prismaClient.libraryItem.update({ where: { itemKey }, data: { useOriginalTitle } });
  },

  async replaceImage(itemKey: string, kind: 'poster' | 'backdrop', url: string): Promise<number> {
    const updated = await prismaClient.libraryItem.update({
      where: { itemKey },
      data: { [kind]: url, imageVersion: { increment: 1 } },
    });
    return updated.imageVersion;
  },

  async deleteByItemKey(itemKey: string): Promise<number> {
    await prismaClient.episode.deleteMany({ where: { itemKey } });
    const result = await prismaClient.libraryItem.deleteMany({ where: { itemKey } });
    return result.count;
  },
};
