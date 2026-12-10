import type { NextRequest } from 'next/server';
import { authenticateAdmin } from '@/services/accessControlService';
import { libraryItemRepository } from '@/repositories/libraryItemRepository';
import { posterCacheService } from '@/services/posterCacheService';
import { forbiddenResponse, jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

// Salva imagem escolhida (poster ou backdrop) substituindo o arquivo no storage
export async function POST(request: NextRequest) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const body = await request.json().catch(() => ({}));
  const { item_key, kind, url } = body || {};
  if (!item_key || !kind || !url) return jsonError('item_key, kind e url obrigatórios', 400);
  if (!['poster', 'backdrop'].includes(kind)) return jsonError('kind inválido', 400);

  const item = await libraryItemRepository.findByItemKey(item_key);
  if (!item) return jsonError('Item não encontrado', 404);

  try {
    await posterCacheService.downloadAndStore(item.title, kind, url, true); // force=true: substitui objeto existente
    const newImageVersion = await libraryItemRepository.replaceImage(item_key, kind, url);
    const newUrl = `/${kind === 'poster' ? 'poster' : 'backdrop'}?key=${encodeURIComponent(item_key)}&v=${newImageVersion}`;
    return jsonOk({ ok: true, url: newUrl });
  } catch {
    return jsonError('Erro ao salvar imagem', 500);
  }
}
