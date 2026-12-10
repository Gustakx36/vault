import type { NextRequest } from 'next/server';
import { authenticateAdmin } from '@/services/accessControlService';
import { userRepository } from '@/repositories/userRepository';
import { forbiddenResponse, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

function toStringArray(value: unknown): string[] {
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

export async function GET(request: NextRequest) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const users = await userRepository.listAll();
  return jsonOk(
    users.map((user) => ({
      id: user.id,
      username: user.username,
      role: user.role,
      created_at: user.createdAt,
      folders: toStringArray(user.accessFolders),
      videos: toStringArray(user.accessVideos),
    })),
  );
}
