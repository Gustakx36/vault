import type { NextRequest } from 'next/server';
import { qrLoginService } from '@/services/qrLoginService';
import { jsonError, jsonOk } from '@/utils/httpResponses';

export const dynamic = 'force-dynamic';

// Consultado pelo celular ao abrir o link do QR — só informa se ainda está válido
export async function GET(request: NextRequest) {
  const qrId = new URL(request.url).searchParams.get('qr_id');
  if (!qrId) return jsonError('qr_id obrigatório', 400);

  return jsonOk({ status: qrLoginService.peekSessionStatus(qrId) });
}
