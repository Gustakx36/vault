import type { NextRequest } from 'next/server';
import { authenticateAdmin } from '@/services/accessControlService';
import { libraryItemRepository } from '@/repositories/libraryItemRepository';
import { forbiddenResponse, jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

// Atualiza as tags de áudio/legenda de um item ("Dublado<audio>,Leg EN<legenda>")
export async function PATCH(request: NextRequest) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const body = await request.json().catch(() => ({}));
  const itemKey = body?.item_key;
  if (!itemKey) return jsonError('item_key obrigatório', 400);
  const tags = typeof body?.tags === 'string' ? body.tags.trim() : null;

  const updated = await libraryItemRepository.updateTags(itemKey, tags).catch(() => null);
  if (!updated) return jsonError('Item não encontrado', 404);
  return jsonOk({ ok: true, tags: updated.tags });
}
