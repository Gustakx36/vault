import type { NextRequest } from 'next/server';
import { authenticateAdmin } from '@/services/accessControlService';
import { libraryService } from '@/services/libraryService';
import { forbiddenResponse, jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

// Reprocessa item: re-scan do disco + TMDB (ignora cache)
export async function POST(request: NextRequest) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const body = await request.json().catch(() => ({}));
  const itemKey = body?.item_key;
  if (!itemKey) return jsonError('item_key obrigatório', 400);

  try {
    const result = await libraryService.refreshItem(itemKey);
    if (result.status === 'not_found') return jsonError('Item não encontrado', 404);
    if (result.status === 'no_metadata') return jsonError('Nenhuma API retornou resultado', 502);
    return jsonOk({ ok: true, pt_title: result.pt_title, poster: result.poster, year: result.year });
  } catch {
    return jsonError('Falha ao reprocessar', 500);
  }
}
