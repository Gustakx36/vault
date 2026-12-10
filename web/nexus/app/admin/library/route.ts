import type { NextRequest } from 'next/server';
import { authenticateAdmin } from '@/services/accessControlService';
import { libraryItemRepository } from '@/repositories/libraryItemRepository';
import { describeConflicts } from '@/services/mediaInboxService';
import { libraryService } from '@/services/libraryService';
import { forbiddenResponse, jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

// Lista todos os itens da biblioteca para o painel de gestão
export async function GET(request: NextRequest) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const items = await libraryItemRepository.listAll();
  return jsonOk(
    items.map((item) => ({
      item_key: item.itemKey,
      title: item.title,
      pt_title: item.ptTitle,
      original_title: item.originalTitle,
      type: item.type,
      poster: item.poster ? `/poster?key=${encodeURIComponent(item.itemKey)}&v=${item.imageVersion}` : item.poster,
      year: item.year,
      episode_count: item.episodeCount,
      use_original_title: item.useOriginalTitle ? 1 : 0,
      tmdb_id: item.tmdbId,
      image_version: item.imageVersion,
      tags: item.tags,
    })),
  );
}

// Remove um item da biblioteca e devolve a pasta para NotRead (mantém watch_progress).
// Já existe igual no NotRead → 409, nada acontece.
export async function DELETE(request: NextRequest) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const body = await request.json().catch(() => ({}));
  const itemKey = body?.item_key;
  if (!itemKey) return jsonError('item_key obrigatório', 400);

  const result = await libraryService.deleteItem(itemKey);
  if (result.status === 'conflict') return jsonError(describeConflicts(result.conflicts), 409);
  return jsonOk({ ok: true, deleted: result.deleted });
}
