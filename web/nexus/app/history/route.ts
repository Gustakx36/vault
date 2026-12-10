import type { NextRequest } from 'next/server';
import { authenticateRequest } from '@/services/accessControlService';
import { watchProgressRepository } from '@/repositories/watchProgressRepository';
import { jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

// ── Histórico (aliases do watch_progress no formato da spec) ───────────────────
export async function POST(request: NextRequest) {
  const tokenPayload = authenticateRequest(request);
  if (!tokenPayload) return unauthorizedResponse();

  const body = await request.json().catch(() => ({}));
  const { videoId, folderId, progress, itemKey, itemTitle, episodeName, duration } = body || {};
  if (!videoId) return jsonError('videoId obrigatório', 400);

  await watchProgressRepository.upsert(tokenPayload.id, {
    item_key: itemKey || '',
    item_title: itemTitle || '',
    item_type: folderId || '',
    episode_url: videoId,
    episode_name: episodeName || '',
    position: progress ?? 0,
    duration: duration ?? 0,
  });
  return jsonOk({ ok: true });
}

export async function GET(request: NextRequest) {
  const tokenPayload = authenticateRequest(request);
  if (!tokenPayload) return unauthorizedResponse();

  // Isolado por usuário no nível da query — nunca cross-user
  const rows = await watchProgressRepository.listByUserOrderedByRecency(tokenPayload.id);
  return jsonOk(
    rows.map((row) => ({
      videoId: row.episodeUrl,
      folderId: row.itemType,
      progress: row.position,
      watchedAt: row.updatedAt,
    })),
  );
}
