import type { NextRequest } from 'next/server';
import { authenticateRequest } from '@/services/accessControlService';
import { latestMobileRelease, storeDownloadUrl } from '@/services/appStoreBridge';
import { jsonError, unauthorizedResponse } from '@/utils/httpResponses';

export const dynamic = 'force-dynamic';

// Só para o APK antigo (até 4.7) se atualizar: o arquivo vem da loja (redirecionamento).
// O nexus não serve mais o app.
export async function GET(request: NextRequest) {
  const tokenPayload = authenticateRequest(request);
  if (!tokenPayload) return unauthorizedResponse();
  const release = await latestMobileRelease();
  if (!release) return jsonError('App não disponível', 404);
  return new Response(null, { status: 302, headers: { Location: storeDownloadUrl(release), 'Cache-Control': 'no-store' } });
}
