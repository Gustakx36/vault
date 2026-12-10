import type { NextRequest } from 'next/server';
import { qrLoginService } from '@/services/qrLoginService';
import { jsonError, jsonOk } from '@/utils/httpResponses';

export const dynamic = 'force-dynamic';

// Polling da tela do QR — exige o device_secret recebido no create
export async function GET(request: NextRequest) {
  const searchParams = new URL(request.url).searchParams;
  const qrId = searchParams.get('qr_id');
  const deviceSecret = searchParams.get('device_secret');
  if (!qrId || !deviceSecret) return jsonError('qr_id e device_secret obrigatórios', 400);

  return jsonOk(qrLoginService.pollSession(qrId, deviceSecret));
}
