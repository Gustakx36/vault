import type { NextRequest } from 'next/server';
import { authenticateAdmin } from '@/services/accessControlService';
import { libraryService } from '@/services/libraryService';
import { forbiddenResponse, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

export const dynamic = 'force-dynamic';

// Lê só MEDIA_ROOT/NotRead → itens novos + séries do banco com episódios novos
export async function GET(request: NextRequest) {
  const adminCheck = await authenticateAdmin(request);
  if (adminCheck === 'unauthorized') return unauthorizedResponse();
  if (adminCheck === 'forbidden') return forbiddenResponse();

  return jsonOk(await libraryService.listUnprocessedItems());
}
