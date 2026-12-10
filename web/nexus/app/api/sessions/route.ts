import type { NextRequest } from 'next/server';
import { authenticateRequest } from '@/services/accessControlService';
import { listHostSessionsForUser } from '@/services/remoteControlSessionService';
import { jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const tokenPayload = authenticateRequest(request);
  if (!tokenPayload) return unauthorizedResponse();
  return jsonOk(listHostSessionsForUser(tokenPayload.id));
}
