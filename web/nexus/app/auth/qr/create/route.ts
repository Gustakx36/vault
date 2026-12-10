import { qrLoginService } from '@/services/qrLoginService';
import { jsonOk } from '@/utils/httpResponses';

export const dynamic = 'force-dynamic';

// Criado pela tela de login (não autenticada) que vai exibir o QR
export async function POST() {
  const session = qrLoginService.createSession();
  return jsonOk({
    qr_id: session.qrId,
    device_secret: session.deviceSecret,
    expires_in: session.expiresInSeconds,
  });
}
