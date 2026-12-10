import type { NextRequest } from 'next/server';
import { authenticateRequest } from '@/services/accessControlService';
import { libraryService } from '@/services/libraryService';
import { jsonError, jsonOk, unauthorizedResponse } from '@/utils/httpResponses';

export const dynamic = 'force-dynamic';

// GET /api/episodes?key=<itemKey> -> { episodes: { [episodeUrl]: { name, overview, still } } }
// `still` já vem como rota local (/still) — a imagem sai do storage, não do TMDB.
export async function GET(request: NextRequest) {
  if (!authenticateRequest(request)) return unauthorizedResponse();
  const itemKey = request.nextUrl.searchParams.get('key');
  if (!itemKey) return jsonError('key obrigatório', 400);

  const details = await libraryService.episodeDetailsOf(itemKey);
  if (!details) return jsonError('item não encontrado', 404);

  const episodes: Record<string, { name: string | null; overview: string | null; still: string | null }> = {};
  for (const [episodeUrl, detail] of Object.entries(details)) {
    episodes[episodeUrl] = {
      name: detail.name,
      overview: detail.overview,
      still: detail.still ? `/still?u=${encodeURIComponent(episodeUrl)}` : null,
    };
  }
  return jsonOk({ episodes });
}
