import type { NextRequest } from 'next/server';
import { authenticateRequest } from '@/services/accessControlService';
import { userRepository } from '@/repositories/userRepository';
import { jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';
import type { UserPreferences } from '@/types/user';

function parseStoredPreferences(raw: unknown): UserPreferences {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as UserPreferences;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

export async function GET(request: NextRequest) {
  const tokenPayload = authenticateRequest(request);
  if (!tokenPayload) return unauthorizedResponse();

  const user = await userRepository.findById(tokenPayload.id);
  return jsonOk(parseStoredPreferences(user?.prefs));
}

// Merge das prefs novas com as existentes (envia só o que mudou); guarda as últimas escolhas
export async function PUT(request: NextRequest) {
  const tokenPayload = authenticateRequest(request);
  if (!tokenPayload) return unauthorizedResponse();

  const patch = await request.json().catch(() => null);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return jsonError('prefs inválidas', 400);

  const user = await userRepository.findById(tokenPayload.id);
  const merged = { ...parseStoredPreferences(user?.prefs), ...patch };
  await userRepository.updatePreferences(tokenPayload.id, merged);
  return jsonOk(merged);
}
