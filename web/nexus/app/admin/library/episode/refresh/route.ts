import type { NextRequest } from 'next/server';
import { authenticateAdmin } from '@/services/accessControlService';
import { libraryService } from '@/services/libraryService';
import { forbiddenResponse, jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

// Reprocessa nome TMDB de 1 ep {item_key, episode_url}
export async function POST(request: NextRequest) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const body = await request.json().catch(() => ({}));
  const { item_key, episode_url } = body || {};
  if (!item_key || !episode_url) return jsonError('item_key e episode_url obrigatórios', 400);

  const result = await libraryService.refreshEpisodeName(item_key, episode_url);
  if (result.status === 'not_found') return jsonError('Item não encontrado', 404);
  if (result.status === 'not_series') return jsonError('Item não é série', 400);
  return jsonOk({ ok: true, tmdb_name: result.tmdb_name });
}
