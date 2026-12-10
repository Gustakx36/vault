import fs from 'fs';
import path from 'path';
import type { NextRequest } from 'next/server';
import { DEFAULT_VIDEO_MIME, VIDEO_MIME_BY_EXTENSION } from '@/constants/mediaFormats';
import { STREAM_CORS_ORIGINS } from '@/constants/serverConfig';
import { authenticateWithAccess, canAccessItem } from '@/services/accessControlService';
import { buildItemKeyFromPath, openFileStream, resolveMediaFilePath } from '@/services/mediaFileService';
import { textResponse } from '@/utils/httpResponses';

export const dynamic = 'force-dynamic';

// CORS entre movie/proxymovie/nexus — o client roteia o vídeo para o host mais rápido
function corsHeadersForRequest(request: NextRequest): Record<string, string> {
  const origin = request.headers.get('origin');
  if (!origin || !STREAM_CORS_ORIGINS.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    Vary: 'Origin',
    'Access-Control-Allow-Headers': 'Range, Authorization',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, ETag',
    'Access-Control-Max-Age': '86400',
  };
}

export async function OPTIONS(request: NextRequest) {
  return new Response(null, { status: 204, headers: corsHeadersForRequest(request) });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ type: string; mediaPath: string[] }> }) {
  const authenticated = await authenticateWithAccess(request);
  if (!authenticated) return textResponse('Não autorizado', 401);

  const { type, mediaPath } = await params;
  const corsHeaders = corsHeadersForRequest(request);

  const resolved = resolveMediaFilePath(type, mediaPath);
  if (resolved === 'invalid_type') return textResponse('Tipo inválido', 400);
  if (resolved === 'forbidden') return textResponse('Acesso negado', 403);

  // 403 antes de qualquer byte
  const itemKey = buildItemKeyFromPath(type, mediaPath);
  if (!canAccessItem(authenticated.userAccess, type, itemKey)) return textResponse('Acesso negado', 403);

  if (!fs.existsSync(resolved.filePath)) return textResponse('Arquivo não encontrado', 404);

  const fileStat = fs.statSync(resolved.filePath);
  const fileSize = fileStat.size;
  const rangeHeader = request.headers.get('range');
  const extension = path.extname(resolved.filePath).toLowerCase();
  const contentType = VIDEO_MIME_BY_EXTENSION[extension] || DEFAULT_VIDEO_MIME;

  // ETag baseado em tamanho + mtime — permite cache condicional no browser
  const etag = `"${fileSize}-${fileStat.mtimeMs.toFixed(0)}"`;

  if (request.headers.get('if-none-match') === etag && !rangeHeader) {
    return new Response(null, { status: 304, headers: corsHeaders });
  }

  const baseHeaders: Record<string, string> = {
    ...corsHeaders,
    ETag: etag,
    'Cache-Control': 'private, max-age=3600',
    'Accept-Ranges': 'bytes',
    'Content-Type': contentType,
  };

  if (rangeHeader) {
    const [startText, endText] = rangeHeader.replace(/bytes=/, '').split('-');
    const start = parseInt(startText, 10);
    // Range aberto (bytes=X-): serve até o EOF — o backpressure TCP regula o ritmo
    // e o browser aborta a conexão quando o buffer está cheio ou em seek.
    const end = endText ? parseInt(endText, 10) : fileSize - 1;
    return new Response(openFileStream(resolved.filePath, { start, end }), {
      status: 206,
      headers: {
        ...baseHeaders,
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Content-Length': String(end - start + 1),
      },
    });
  }

  return new Response(openFileStream(resolved.filePath), {
    status: 200,
    headers: { ...baseHeaders, 'Content-Length': String(fileSize) },
  });
}
