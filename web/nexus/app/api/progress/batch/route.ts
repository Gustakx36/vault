import type { NextRequest } from 'next/server';
import { authenticateRequest } from '@/services/accessControlService';
import { watchProgressRepository } from '@/repositories/watchProgressRepository';
import { jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

// Batch: marca/desmarca vários episódios de uma vez (temporada inteira ou série inteira)
export async function POST(request: NextRequest) {
  const tokenPayload = authenticateRequest(request);
  if (!tokenPayload) return unauthorizedResponse();

  const body = await request.json().catch(() => ({}));
  const items = body?.items;
  if (!Array.isArray(items)) return jsonError('items obrigatório', 400);

  await watchProgressRepository.upsertBatch(tokenPayload.id, items);
  return jsonOk({ ok: true });
}
