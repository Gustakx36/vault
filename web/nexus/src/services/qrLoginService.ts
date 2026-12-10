import crypto from 'crypto';
import { QR_LOGIN_SESSION_TTL_SECONDS } from '@/constants/qrLogin';
import { issueSessionToken } from '@/services/authService';
import type { AuthTokenPayload } from '@/types/user';

interface QrLoginSession {
  qrId: string;
  deviceSecret: string;
  status: 'pending' | 'approved';
  approvedAuth: { token: string; username: string; role: string } | null;
  expiresAtMs: number;
}

export type QrSessionStatusResult =
  | { status: 'pending' }
  | { status: 'expired' }
  | { status: 'approved'; token: string; username: string; role: string };

// Sessões 100% em memória — compartilhadas entre rotas via globalThis (mesmo processo)
const globalForQrLogin = globalThis as unknown as { qrLoginSessions?: Map<string, QrLoginSession> };

function getSessions(): Map<string, QrLoginSession> {
  if (!globalForQrLogin.qrLoginSessions) globalForQrLogin.qrLoginSessions = new Map();
  return globalForQrLogin.qrLoginSessions;
}

function pruneExpiredSessions(): void {
  const now = Date.now();
  for (const [qrId, session] of getSessions()) {
    if (session.expiresAtMs < now) getSessions().delete(qrId);
  }
}

function getActiveSession(qrId: string): QrLoginSession | null {
  pruneExpiredSessions();
  return getSessions().get(qrId) ?? null;
}

export const qrLoginService = {
  // Criado pela tela que exibe o QR. O QR carrega SÓ o qrId;
  // o deviceSecret nunca sai dessa tela — é o que autoriza retirar o token no polling.
  createSession(): { qrId: string; deviceSecret: string; expiresInSeconds: number } {
    pruneExpiredSessions();
    const session: QrLoginSession = {
      qrId: crypto.randomUUID(),
      deviceSecret: crypto.randomBytes(32).toString('hex'),
      status: 'pending',
      approvedAuth: null,
      expiresAtMs: Date.now() + QR_LOGIN_SESSION_TTL_SECONDS * 1000,
    };
    getSessions().set(session.qrId, session);
    return { qrId: session.qrId, deviceSecret: session.deviceSecret, expiresInSeconds: QR_LOGIN_SESSION_TTL_SECONDS };
  },

  // Consultado pelo celular antes de mostrar a confirmação — não expõe segredos
  peekSessionStatus(qrId: string): 'pending' | 'expired' {
    const session = getActiveSession(qrId);
    return session && session.status === 'pending' ? 'pending' : 'expired';
  },

  // Aprovado pelo celular autenticado: emite um token novo para o usuário confirmado
  approveSession(qrId: string, approver: AuthTokenPayload, role: string): boolean {
    const session = getActiveSession(qrId);
    if (!session || session.status !== 'pending') return false;
    session.status = 'approved';
    session.approvedAuth = {
      token: issueSessionToken({ id: approver.id, username: approver.username }),
      username: approver.username,
      role,
    };
    return true;
  },

  // Polling da tela do QR: exige o deviceSecret; entrega o token UMA vez e queima a sessão
  pollSession(qrId: string, deviceSecret: string): QrSessionStatusResult {
    const session = getActiveSession(qrId);
    if (!session) return { status: 'expired' };
    const providedDigest = crypto.createHash('sha256').update(deviceSecret).digest();
    const expectedDigest = crypto.createHash('sha256').update(session.deviceSecret).digest();
    if (!crypto.timingSafeEqual(providedDigest, expectedDigest)) return { status: 'expired' };
    if (session.status === 'approved' && session.approvedAuth) {
      getSessions().delete(qrId);
      return { status: 'approved', ...session.approvedAuth };
    }
    return { status: 'pending' };
  },
};
