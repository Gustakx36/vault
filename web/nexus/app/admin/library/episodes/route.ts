import type { NextRequest } from 'next/server';
import { authenticateAdmin } from '@/services/accessControlService';
import { episodeRepository } from '@/repositories/episodeRepository';
import { libraryItemRepository } from '@/repositories/libraryItemRepository';
import { parseEpisodesJson } from '@/services/libraryService';
import { forbiddenResponse, jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

// Lista os episódios de um item (para a árvore no painel admin)
export async function GET(request: NextRequest) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const itemKey = new URL(request.url).searchParams.get('item_key');
  if (!itemKey) return jsonError('item_key obrigatório', 400);

  const item = await libraryItemRepository.findByItemKey(itemKey);
  if (!item) return jsonError('Item não encontrado', 404);

  const episodes = parseEpisodesJson(item);
  const tmdbNamesByUrl = await episodeRepository.listTmdbNamesByUrl(itemKey);
  return jsonOk(
    episodes.map((episode) => ({
      url: episode.url,
      name: episode.name,
      season: episode.season || null,
      tmdb_name: tmdbNamesByUrl[episode.url] || null,
    })),
  );
}
