import type { NextRequest } from 'next/server';
import { episodeRepository } from '@/repositories/episodeRepository';
import { libraryItemRepository } from '@/repositories/libraryItemRepository';
import { nodeStreamToWebStream } from '@/services/mediaFileService';
import { posterCacheService, type PosterKind } from '@/services/posterCacheService';

// Serve poster/backdrop do cache no storage (Vault/posters); baixa do TMDB se ainda não cacheado;
// redireciona para a URL original como último recurso.
export async function servePosterImage(request: NextRequest, kind: PosterKind): Promise<Response> {
  const itemKey = new URL(request.url).searchParams.get('key');
  if (!itemKey) return new Response(null, { status: 400 });

  const item = await libraryItemRepository.findByItemKey(itemKey);
  if (!item) return new Response(null, { status: 404 });

  const sourceUrl = kind === 'backdrop' ? item.backdrop : item.poster;

  let cachedStat = await posterCacheService.statCachedImage(item.title, kind);
  if (!cachedStat) {
    await posterCacheService.downloadAndStore(item.title, kind, sourceUrl);
    cachedStat = await posterCacheService.statCachedImage(item.title, kind);
  }

  if (cachedStat) {
    const etag = `"${cachedStat.size}-${cachedStat.lastModified.getTime()}"`;
    if (request.headers.get('if-none-match') === etag) {
      return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'no-cache' } });
    }
    const imageStream = await posterCacheService.openCachedImageStream(item.title, kind);
    return new Response(nodeStreamToWebStream(imageStream), {
      headers: {
        ETag: etag,
        'Cache-Control': 'no-cache',
        'Content-Type': 'image/jpeg',
        'Content-Length': String(cachedStat.size),
      },
    });
  }

  if (sourceUrl) return Response.redirect(sourceUrl, 302);
  return new Response(null, { status: 404 });
}

// Still (backdrop horizontal) do episódio: storage primeiro; só baixa do TMDB quando ainda não cacheado.
export async function serveEpisodeStill(request: NextRequest): Promise<Response> {
  const episodeUrl = new URL(request.url).searchParams.get('u');
  if (!episodeUrl) return new Response(null, { status: 400 });

  let cachedStat = await posterCacheService.statCachedStill(episodeUrl);
  let sourceUrl: string | null = null;

  if (!cachedStat) {
    const episode = await episodeRepository.findByEpisodeUrl(episodeUrl);
    sourceUrl = episode?.still ?? null;
    if (!sourceUrl) return new Response(null, { status: 404 });
    await posterCacheService.downloadAndStoreStill(episodeUrl, sourceUrl);
    cachedStat = await posterCacheService.statCachedStill(episodeUrl);
  }

  if (cachedStat) {
    const etag = `"${cachedStat.size}-${cachedStat.lastModified.getTime()}"`;
    if (request.headers.get('if-none-match') === etag) {
      return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'public, max-age=86400' } });
    }
    const imageStream = await posterCacheService.openCachedStillStream(episodeUrl);
    return new Response(nodeStreamToWebStream(imageStream), {
      headers: {
        ETag: etag,
        'Cache-Control': 'public, max-age=86400',
        'Content-Type': 'image/jpeg',
        'Content-Length': String(cachedStat.size),
      },
    });
  }

  if (sourceUrl) return Response.redirect(sourceUrl, 302);
  return new Response(null, { status: 404 });
}
