import type { NextRequest } from 'next/server';
import { servePosterImage } from '@/controllers/posterImageController';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return servePosterImage(request, 'backdrop');
}
