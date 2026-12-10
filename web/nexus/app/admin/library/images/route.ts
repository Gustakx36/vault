import type { NextRequest } from 'next/server';
import {
  TMDB_API_BASE_URL,
  TMDB_IMAGE_BASE_URL,
  TMDB_IMAGE_LIST_LIMIT,
  TMDB_PICKER_BACKDROP_SIZE,
  TMDB_PICKER_POSTER_SIZE,
} from '@/constants/metadataProviders';
import { SERVER_CONFIG } from '@/constants/serverConfig';
import { isSeriesItem } from '@/constants/categories';
import { authenticateAdmin } from '@/services/accessControlService';
import { libraryItemRepository } from '@/repositories/libraryItemRepository';
import { parseEpisodesJson } from '@/services/libraryService';
import { forbiddenResponse, jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

interface TmdbImageEntry {
  file_path: string;
  iso_639_1: string | null;
}

// Retorna lista de posters/backdrops disponíveis no TMDB para um item
export async function GET(request: NextRequest) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const itemKey = new URL(request.url).searchParams.get('item_key');
  if (!itemKey) return jsonError('item_key obrigatório', 400);

  const item = await libraryItemRepository.findByItemKey(itemKey);
  if (!item) return jsonError('Item não encontrado', 404);
  if (!item.tmdbId) return jsonError('Sem tmdb_id para este item', 404);
  if (!SERVER_CONFIG.tmdbApiKey) return jsonError('TMDB não configurado', 503);

  try {
    const mediaType = isSeriesItem(item.type, parseEpisodesJson(item)) ? 'tv' : 'movie';
    const url = `${TMDB_API_BASE_URL}/${mediaType}/${item.tmdbId}/images?include_image_language=pt,en,null&api_key=${SERVER_CONFIG.tmdbApiKey}`;
    const imagesResult = await fetch(url).then((response) => response.json());
    const toImageList = (entries: TmdbImageEntry[] | undefined, size: string) =>
      (entries || []).slice(0, TMDB_IMAGE_LIST_LIMIT).map((image) => ({
        url: `${TMDB_IMAGE_BASE_URL}/${size}${image.file_path}`,
        full: `${TMDB_IMAGE_BASE_URL}/original${image.file_path}`,
        lang: image.iso_639_1 || null,
      }));
    return jsonOk({
      posters: toImageList(imagesResult.posters, TMDB_PICKER_POSTER_SIZE),
      backdrops: toImageList(imagesResult.backdrops, TMDB_PICKER_BACKDROP_SIZE),
    });
  } catch {
    return jsonError('Erro ao buscar imagens no TMDB', 500);
  }
}
