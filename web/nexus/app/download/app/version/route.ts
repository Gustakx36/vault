import type { NextRequest } from 'next/server';
import { authenticateRequest } from '@/services/accessControlService';
import { latestMobileRelease } from '@/services/appStoreBridge';
import { jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

export const dynamic = 'force-dynamic';

// Só para o APK antigo (até 4.7) achar a atualização: devolve a versão publicada na loja.
export async function GET(request: NextRequest) {
  const tokenPayload = authenticateRequest(request);
  if (!tokenPayload) return unauthorizedResponse();
  const release = await latestMobileRelease();
  return jsonOk({ version: release?.version ?? null });
}
