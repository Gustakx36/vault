import type { NextRequest } from 'next/server';
import { verifyAuthToken } from '@/services/authService';
import { userRepository } from '@/repositories/userRepository';
import type { AuthTokenPayload, UserAccess } from '@/types/user';

function parseJsonStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function extractBearerToken(request: NextRequest | Request): string | null {
  const authorizationHeader = request.headers.get('authorization');
  const headerToken = authorizationHeader?.split(' ')[1];
  if (headerToken) return headerToken;
  const url = new URL(request.url);
  return url.searchParams.get('token');
}

export function authenticateRequest(request: NextRequest | Request): AuthTokenPayload | null {
  const token = extractBearerToken(request);
  if (!token) return null;
  return verifyAuthToken(token);
}

// Permissões SEMPRE relidas do banco a cada request — nunca do JWT (revogação imediata)
export async function loadUserAccess(userId: number): Promise<UserAccess | null> {
  const user = await userRepository.findById(userId);
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    folders: parseJsonStringArray(user.accessFolders),
    videos: parseJsonStringArray(user.accessVideos),
  };
}

export function canAccessItem(userAccess: UserAccess, type: string, itemKey: string): boolean {
  if (userAccess.role === 'admin') return true;
  return userAccess.folders.includes(type) || userAccess.videos.includes(itemKey); // aditivo; sem entrada → nega
}

export async function authenticateWithAccess(
  request: NextRequest | Request,
): Promise<{ tokenPayload: AuthTokenPayload; userAccess: UserAccess } | null> {
  const tokenPayload = authenticateRequest(request);
  if (!tokenPayload) return null;
  const userAccess = await loadUserAccess(tokenPayload.id);
  if (!userAccess) return null;
  return { tokenPayload, userAccess };
}

export async function authenticateAdmin(
  request: NextRequest | Request,
): Promise<{ tokenPayload: AuthTokenPayload; userAccess: UserAccess } | 'unauthorized' | 'forbidden'> {
  const tokenPayload = authenticateRequest(request);
  if (!tokenPayload) return 'unauthorized';
  const userAccess = await loadUserAccess(tokenPayload.id);
  if (!userAccess) return 'unauthorized';
  if (userAccess.role !== 'admin') return 'forbidden';
  return { tokenPayload, userAccess };
}
