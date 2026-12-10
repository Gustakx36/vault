import fs from 'fs';
import type { NextRequest } from 'next/server';
import { authenticateWithAccess, canAccessItem } from '@/services/accessControlService';
import { buildItemKeyFromPath, resolveMediaFilePath } from '@/services/mediaFileService';
import { convertSubtitleToWebVtt } from '@/services/subtitleService';
import { textResponse } from '@/utils/httpResponses';

export const dynamic = 'force-dynamic';

// ── Subtitle — converte SRT → WebVTT on the fly ────────────────────────────────
export async function GET(request: NextRequest, { params }: { params: Promise<{ type: string; mediaPath: string[] }> }) {
  const authenticated = await authenticateWithAccess(request);
  if (!authenticated) return textResponse('Não autorizado', 401);

  const { type, mediaPath } = await params;

  const resolved = resolveMediaFilePath(type, mediaPath);
  if (resolved === 'invalid_type') return textResponse('Tipo inválido', 400);
  if (resolved === 'forbidden') return textResponse('Acesso negado', 403);

  const itemKey = buildItemKeyFromPath(type, mediaPath);
  if (!canAccessItem(authenticated.userAccess, type, itemKey)) return textResponse('Acesso negado', 403);

  if (!fs.existsSync(resolved.filePath)) return textResponse('Legenda não encontrada', 404);

  try {
    const rawSubtitle = fs.readFileSync(resolved.filePath, 'utf8');
    const webVtt = convertSubtitleToWebVtt(rawSubtitle, resolved.filePath);
    return new Response(webVtt, { headers: { 'Content-Type': 'text/vtt; charset=utf-8' } });
  } catch {
    return textResponse('Erro ao processar legenda', 500);
  }
}
