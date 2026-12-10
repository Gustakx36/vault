import fs from 'fs';
import path from 'path';
import type { NextRequest } from 'next/server';
import { HLS_DEFAULT_MIME, HLS_MIME_BY_EXTENSION } from '@/constants/mediaFormats';
import { authenticateWithAccess, canAccessItem, extractBearerToken } from '@/services/accessControlService';
import { buildItemKeyFromPath, openFileStream, resolveHlsFilePath } from '@/services/mediaFileService';
import { textResponse } from '@/utils/httpResponses';

export const dynamic = 'force-dynamic';

// .m3u8: reescreve URIs relativas com ?token= (HLS nativo no Safari/iOS não manda header)
function rewriteManifestWithToken(manifestContent: string, token: string): string {
  const encodedToken = encodeURIComponent(token);
  return manifestContent
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (fullMatch, uri) =>
          /^https?:/.test(uri) || uri.includes('?') ? fullMatch : `URI="${uri}?token=${encodedToken}"`,
        );
      }
      if (/^https?:/.test(trimmed) || trimmed.includes('?')) return line;
      return trimmed + '?token=' + encodedToken;
    })
    .join('\n');
}

// ?version=<GROUP-ID> | main → master só com UMA versão do filme (o vídeo e o grupo de
// áudio dele). Um master pode ter várias versões (ex.: legendado e dublado, cada uma com
// o próprio vídeo): o hls.js troca o vídeo junto com o áudio, mas o ExoPlayer (mobile)
// escolhe o áudio sem olhar o vídeo — por isso o mobile pede uma versão por vez.
// "main" = grupo do 1º áudio do master. Com 0/1 grupo de áudio o master volta igual.
function manifestAttribute(line: string, attribute: string): string {
  const match = line.match(new RegExp('(?:^|[:,])' + attribute + '="([^"]*)"'));
  return match ? match[1] : '';
}

function filterManifestVersion(manifestContent: string, version: string): string {
  const lines = manifestContent.split('\n');
  const isAudio = (line: string) => line.startsWith('#EXT-X-MEDIA:') && /(?:^|[:,])TYPE=AUDIO(?:,|$)/.test(line.trim());
  const groups: string[] = [];
  for (const line of lines) {
    const group = isAudio(line) ? manifestAttribute(line, 'GROUP-ID') : '';
    if (group && !groups.includes(group)) groups.push(group);
  }
  if (groups.length < 2) return manifestContent;
  const wanted = version === 'main' ? groups[0] : version;
  if (!groups.includes(wanted)) return manifestContent;

  const output: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (isAudio(line) && manifestAttribute(line, 'GROUP-ID') !== wanted) continue;
    if (line.startsWith('#EXT-X-STREAM-INF:') && manifestAttribute(line, 'AUDIO') !== wanted) {
      // pula também a URI da variante (próxima linha que não é tag/vazia)
      while (index + 1 < lines.length && (!lines[index + 1].trim() || lines[index + 1].startsWith('#'))) index++;
      index++;
      continue;
    }
    output.push(line);
  }
  return output.join('\n');
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ type: string; mediaPath: string[] }> }) {
  const authenticated = await authenticateWithAccess(request);
  if (!authenticated) return textResponse('Não autorizado', 401);

  const { type, mediaPath } = await params;

  const itemKey = buildItemKeyFromPath(type, mediaPath);
  if (!canAccessItem(authenticated.userAccess, type, itemKey)) return textResponse('Acesso negado', 403);

  const resolved = resolveHlsFilePath(type, mediaPath);
  if (resolved === 'invalid_type') return textResponse('Tipo inválido', 400);
  if (resolved === 'forbidden') return textResponse('Acesso negado', 403);
  if (resolved === 'not_found') return textResponse('Não encontrado', 404);

  const extension = path.extname(resolved.filePath).toLowerCase();

  if (extension === '.m3u8') {
    const token = extractBearerToken(request) || '';
    const version = request.nextUrl.searchParams.get('version');
    let content = fs.readFileSync(resolved.filePath, 'utf8');
    if (version) content = filterManifestVersion(content, version);
    const manifest = rewriteManifestWithToken(content, token);
    return new Response(manifest, {
      headers: {
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Cache-Control': 'no-store',
      },
    });
  }

  return new Response(openFileStream(resolved.filePath), {
    headers: {
      'Content-Type': HLS_MIME_BY_EXTENSION[extension] || HLS_DEFAULT_MIME,
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
