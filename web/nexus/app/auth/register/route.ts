import type { NextRequest } from 'next/server';
import { authService, isPasswordLongEnough } from '@/services/authService';
import { jsonError, jsonOk } from '@/utils/httpResponses';

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const username = String(body?.username || body?.name || '').trim();
  const password = String(body?.password || '');
  if (!username || !isPasswordLongEnough(password)) return jsonError('Nome e senha (mín. 4) obrigatórios', 400);

  const registrationResult = await authService.register(username, password);
  if (registrationResult === 'taken') return jsonError('Nome já em uso', 409);
  return jsonOk(registrationResult);
}
