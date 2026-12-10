import type { NextRequest } from 'next/server';
import { authenticateAdmin } from '@/services/accessControlService';
import { describeConflicts } from '@/services/mediaInboxService';
import { libraryService } from '@/services/libraryService';
import { forbiddenResponse, jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

// Processa um item do NotRead {source: "HLS/Animes/Nome"}: move para a biblioteca e registra no
// banco (+ eps + TMDB); já existente → mescla eps novos. Conflito no destino → 409, nada é movido.
export async function POST(request: NextRequest) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const body = await request.json().catch(() => ({}));
  if (!body?.source) return jsonError('source obrigatório', 400);

  const result = await libraryService.processInboxItem(body.source);
  if (result.status === 'invalid') return jsonError('Origem inválida', 400);
  if (result.status === 'not_found') return jsonError('Item não encontrado no NotRead', 404);
  if (result.status === 'conflict') return jsonError(describeConflicts(result.conflicts), 409);
  if (result.status === 'merged') {
    return jsonOk({ ok: true, merged: true, item_key: result.item_key, episode_count: result.episode_count });
  }
  return jsonOk({
    ok: true,
    item_key: result.item_key,
    title: result.title,
    type: result.type,
    pt_title: result.pt_title,
    poster: result.poster,
    year: result.year,
    episode_count: result.episode_count,
  });
}
