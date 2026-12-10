import type { NextRequest } from 'next/server';
import { authenticateAdmin } from '@/services/accessControlService';
import { describeConflicts } from '@/services/mediaInboxService';
import { libraryService } from '@/services/libraryService';
import { forbiddenResponse, jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

// Exclui 1 ep: devolve o arquivo para NotRead → reaparece em "Não processados"
export async function DELETE(request: NextRequest) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const body = await request.json().catch(() => ({}));
  const { item_key, episode_url } = body || {};
  if (!item_key || !episode_url) return jsonError('item_key e episode_url obrigatórios', 400);

  const result = await libraryService.deleteEpisode(item_key, episode_url);
  if (result.status === 'not_found') return jsonError('Item não encontrado', 404);
  if (result.status === 'conflict') return jsonError(describeConflicts(result.conflicts), 409);
  return jsonOk({ ok: true, episode_count: result.episode_count });
}
