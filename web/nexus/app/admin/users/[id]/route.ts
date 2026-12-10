import type { NextRequest } from 'next/server';
import { authenticateAdmin } from '@/services/accessControlService';
import { userRepository } from '@/repositories/userRepository';
import { forbiddenResponse, jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const { id } = await params;
  const user = await userRepository.findById(Number(id));
  if (!user) return jsonError('Usuário não encontrado', 404);
  if (user.role === 'admin') return jsonError('Não é possível remover admin', 400);

  await userRepository.deleteWithProgress(user.id);
  return jsonOk({ ok: true });
}
