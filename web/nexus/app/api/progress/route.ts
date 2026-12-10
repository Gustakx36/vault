import type { NextRequest } from 'next/server';
import { authenticateRequest } from '@/services/accessControlService';
import { watchProgressRepository } from '@/repositories/watchProgressRepository';
import { jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';
import type { ProgressMap } from '@/types/progress';

export async function POST(request: NextRequest) {
  const tokenPayload = authenticateRequest(request);
  if (!tokenPayload) return unauthorizedResponse();

  const body = await request.json().catch(() => ({}));
  if (!body?.episode_url) return jsonError('episode_url obrigatório', 400);

  await watchProgressRepository.upsert(tokenPayload.id, body);
  return jsonOk({ ok: true });
}

export async function GET(request: NextRequest) {
  const tokenPayload = authenticateRequest(request);
  if (!tokenPayload) return unauthorizedResponse();

  const rows = await watchProgressRepository.listByUser(tokenPayload.id);
  const progressMap: ProgressMap = {};
  rows.forEach((row) => {
    progressMap[row.episodeUrl] = { position: row.position, duration: row.duration };
  });
  return jsonOk(progressMap);
}

// Remove item do "continuar assistindo"
// Com episode_url → limpa só aquele ep; sem → limpa todo o título
export async function DELETE(request: NextRequest) {
  const tokenPayload = authenticateRequest(request);
  if (!tokenPayload) return unauthorizedResponse();

  const body = await request.json().catch(() => ({}));
  const { item_key, episode_url } = body || {};
  if (!item_key) return jsonError('item_key obrigatório', 400);

  if (episode_url) await watchProgressRepository.deleteByEpisodeUrl(tokenPayload.id, episode_url);
  else await watchProgressRepository.deleteByItemKey(tokenPayload.id, item_key);
  return jsonOk({ ok: true });
}
