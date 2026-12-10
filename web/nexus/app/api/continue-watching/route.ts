import type { NextRequest } from 'next/server';
import { authenticateWithAccess, canAccessItem } from '@/services/accessControlService';
import { watchProgressRepository } from '@/repositories/watchProgressRepository';
import { jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

export async function GET(request: NextRequest) {
  const authenticated = await authenticateWithAccess(request);
  if (!authenticated) return unauthorizedResponse();

  const rows = await watchProgressRepository.listContinueWatching(authenticated.tokenPayload.id);
  const allowedRows = rows.filter((row) =>
    canAccessItem(authenticated.userAccess, String(row.item_type), String(row.item_key)),
  );
  return jsonOk(allowedRows);
}
