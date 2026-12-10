import type { NextRequest } from 'next/server';
import { authService } from '@/services/authService';
import { jsonError, jsonOk } from '@/utils/httpResponses';

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const { username, password } = body || {};
  if (!username || !password) return jsonError('Dados inválidos', 400);

  const authResult = await authService.login(username, password);
  if (!authResult) return jsonError('Usuário ou senha incorretos', 401);
  return jsonOk(authResult);
}
