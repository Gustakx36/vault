import type { NextRequest } from 'next/server';
import { serveEpisodeStill } from '@/controllers/posterImageController';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return serveEpisodeStill(request);
}
