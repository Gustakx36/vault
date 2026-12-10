import type { NextRequest } from 'next/server';
import { authenticateAdmin } from '@/services/accessControlService';
import { hashPassword, isPasswordLongEnough } from '@/services/authService';
import { userRepository } from '@/repositories/userRepository';
import { forbiddenResponse, jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const { id } = await params;
  const user = await userRepository.findById(Number(id));
  if (!user) return jsonError('Usuário não encontrado', 404);

  const body = await request.json().catch(() => ({}));
  const password = String(body?.password || '');
  if (!isPasswordLongEnough(password)) return jsonError('Senha muito curta (mín. 4)', 400);

  await userRepository.updatePasswordHash(user.id, hashPassword(password));
  return jsonOk({ ok: true });
}
