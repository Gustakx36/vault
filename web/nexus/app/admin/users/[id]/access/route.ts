import type { NextRequest } from 'next/server';
import { FOLDER_ALIASES } from '@/constants/categories';
import { authenticateAdmin, loadUserAccess } from '@/services/accessControlService';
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
  const { folders, videos } = body || {};
  const normalizedFolders = Array.isArray(folders)
    ? folders.map((folder: unknown) => FOLDER_ALIASES[String(folder).toLowerCase()]).filter(Boolean)
    : undefined;
  const normalizedVideos = Array.isArray(videos) ? videos.map(String) : undefined;

  if (normalizedFolders !== undefined) await userRepository.updateAccessFolders(user.id, normalizedFolders);
  if (normalizedVideos !== undefined) await userRepository.updateAccessVideos(user.id, normalizedVideos);

  const refreshedAccess = await loadUserAccess(user.id);
  return jsonOk({ ok: true, ...refreshedAccess });
}
