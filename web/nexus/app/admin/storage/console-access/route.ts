import type { NextRequest } from 'next/server';
import { STORAGE_CONSOLE_GATE_PATH_PREFIX } from '@/constants/storageConsole';
import { authenticateAdmin } from '@/services/accessControlService';
import { storageConsoleAccessService } from '@/services/storageConsoleAccessService';
import { forbiddenResponse, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

export const dynamic = 'force-dynamic';

// Emite um link de acesso único e de curta validade ao SFTPGo já logado (admin only)
export async function POST(request: NextRequest) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  const gateToken = storageConsoleAccessService.issueGateToken(adminCheck.tokenPayload.id);
  return jsonOk({ gate_url: STORAGE_CONSOLE_GATE_PATH_PREFIX + gateToken });
}
