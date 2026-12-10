import type { NextRequest } from 'next/server';
import { authenticateWithAccess } from '@/services/accessControlService';
import { qrLoginService } from '@/services/qrLoginService';
import { jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

export const dynamic = 'force-dynamic';

// Confirmação vinda do celular autenticado: autoriza o login da tela do QR
export async function POST(request: NextRequest) {
  const authenticated = await authenticateWithAccess(request);
  if (!authenticated) return unauthorizedResponse();

  const body = await request.json().catch(() => ({}));
  const qrId = body?.qr_id;
  if (!qrId) return jsonError('qr_id obrigatório', 400);

  const approved = qrLoginService.approveSession(qrId, authenticated.tokenPayload, authenticated.userAccess.role);
  if (!approved) return jsonError('QR Code expirado ou já utilizado', 404);
  return jsonOk({ ok: true });
}
