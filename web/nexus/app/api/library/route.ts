import type { NextRequest } from 'next/server';
import { categoriesMetadata, emptyLibraryByType } from '@/constants/categories';
import { episodeRepository } from '@/repositories/episodeRepository';
import { libraryItemRepository } from '@/repositories/libraryItemRepository';
import { authenticateWithAccess, canAccessItem } from '@/services/accessControlService';
import { parseEpisodesJson } from '@/services/libraryService';
import { unauthorizedResponse } from '@/utils/httpResponses';
import type { ScannedLibraryItem } from '@/types/library';

export const dynamic = 'force-dynamic';

const sseEncoder = new TextEncoder();

function formatSseEvent(event: string, data: unknown): Uint8Array {
  return sseEncoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// ── Library API (SSE — streaming progressivo) ──────────────────────────────────
// Serve SÓ o que está no banco — NÃO escaneia o storage. Scan/registro é manual (admin → Mídia).
export async function GET(request: NextRequest) {
  const authenticated = await authenticateWithAccess(request);
  if (!authenticated) return unauthorizedResponse();
  const { userAccess } = authenticated;

  const databaseItems = await libraryItemRepository.listAll();
  const episodeTmdbNamesByUrl = await episodeRepository.listTmdbNamesByUrl();

  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown) => controller.enqueue(formatSseEvent(event, data));

      const isAllowed = (type: string, itemKey: string) => canAccessItem(userAccess, type, itemKey);

      const libraryByType = emptyLibraryByType<ScannedLibraryItem>();
      for (const item of databaseItems) {
        if (!isAllowed(item.type, item.itemKey)) continue;
        const episodes = parseEpisodesJson(item);
        for (const episode of episodes) {
          if (episodeTmdbNamesByUrl[episode.url]) episode.tmdb_name = episodeTmdbNamesByUrl[episode.url];
        }
        const libraryEntry: ScannedLibraryItem = {
          key: item.itemKey,
          title: item.title,
          type: item.type,
          stream_type: (item.streamType as 'normal' | 'hls') || 'normal',
          episodes,
          url: episodes[0]?.url || '',
        };
        if (libraryByType[libraryEntry.type]) libraryByType[libraryEntry.type].push(libraryEntry);
      }

      send('cats', categoriesMetadata());
      send('basic', libraryByType);

      for (const item of databaseItems) {
        if (!isAllowed(item.type, item.itemKey) || (!item.poster && !item.ptTitle)) continue;
        // Posters/backdrops servidos pelo cache local (não direto do TMDB)
        const imageVersion = item.imageVersion ?? 0;
        send('meta', {
          category: item.type,
          key: item.itemKey,
          meta: {
            poster: item.poster ? `/poster?key=${encodeURIComponent(item.itemKey)}&v=${imageVersion}` : item.poster,
            backdrop: item.backdrop ? `/backdrop?key=${encodeURIComponent(item.itemKey)}&v=${imageVersion}` : item.backdrop,
            pt_title: item.ptTitle,
            original_title: item.originalTitle || null,
            use_original_title: item.useOriginalTitle,
            overview: item.overview,
            rating: item.rating,
            year: item.year,
            genres: item.genres ? item.genres.split(', ') : [],
            tags: item.tags,
          },
        });
      }

      send('done', {});
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}
