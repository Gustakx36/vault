import type { NextRequest } from 'next/server';
import { authenticateAdmin } from '@/services/accessControlService';
import { libraryItemRepository } from '@/repositories/libraryItemRepository';
import { forbiddenResponse, jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

// Alterna exibição de título: português ↔ original
export async function PATCH(request: NextRequest) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const body = await request.json().catch(() => ({}));
  const { item_key, use_original_title } = body || {};
  if (!item_key || use_original_title === undefined) return jsonError('item_key e use_original_title obrigatórios', 400);

  await libraryItemRepository.updateTitleMode(item_key, Boolean(use_original_title));
  return jsonOk({ ok: true });
}
