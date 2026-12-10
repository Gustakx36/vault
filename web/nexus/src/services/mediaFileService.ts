import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { CATEGORY_FOLDER_BY_TYPE } from '@/constants/categories';
import { HLS_ROOT_FOLDER } from '@/constants/mediaFormats';
import { SERVER_CONFIG } from '@/constants/serverConfig';

export interface ResolvedMediaFile {
  filePath: string;
  categoryFolder: string;
}

export function resolveCategoryFolder(type: string): string | null {
  return CATEGORY_FOLDER_BY_TYPE[type] || null;
}

export function buildItemKeyFromPath(type: string, pathSegments: string[]): string {
  return `${type}:${pathSegments[0] ?? ''}`;
}

// Resolve o caminho do arquivo dentro de MEDIA_ROOT/<categoria>, bloqueando path traversal
export function resolveMediaFilePath(type: string, pathSegments: string[]): ResolvedMediaFile | 'invalid_type' | 'forbidden' {
  const categoryFolder = resolveCategoryFolder(type);
  if (!categoryFolder) return 'invalid_type';
  const relativePath = pathSegments.join(path.sep);
  const filePath = path.join(SERVER_CONFIG.mediaRoot, categoryFolder, relativePath);
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(path.resolve(SERVER_CONFIG.mediaRoot))) return 'forbidden';
  return { filePath, categoryFolder };
}

// HLS: procura primeiro em MEDIA_ROOT/HLS/<categoria>, depois em MEDIA_ROOT/<categoria>
// (episódios HLS dentro da própria categoria: Series/<Nome>/<Nome> - SxxExx/master.m3u8)
export function resolveHlsFilePath(type: string, pathSegments: string[]): { filePath: string } | 'invalid_type' | 'forbidden' | 'not_found' {
  const categoryFolder = resolveCategoryFolder(type);
  if (!categoryFolder) return 'invalid_type';
  const relativePath = pathSegments.join(path.sep);

  let rootPath = path.join(SERVER_CONFIG.mediaRoot, HLS_ROOT_FOLDER, categoryFolder);
  let filePath = path.join(rootPath, relativePath);
  if (!fs.existsSync(filePath)) {
    const alternativePath = path.join(SERVER_CONFIG.mediaRoot, categoryFolder, relativePath);
    if (fs.existsSync(alternativePath)) {
      rootPath = path.join(SERVER_CONFIG.mediaRoot, categoryFolder);
      filePath = alternativePath;
    }
  }
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(path.resolve(rootPath))) return 'forbidden';
  if (!fs.existsSync(filePath)) return 'not_found';
  return { filePath };
}

export function nodeStreamToWebStream(nodeStream: Readable): ReadableStream {
  return Readable.toWeb(nodeStream) as unknown as ReadableStream;
}

export function openFileStream(filePath: string, range?: { start: number; end: number }): ReadableStream {
  const nodeStream = range ? fs.createReadStream(filePath, range) : fs.createReadStream(filePath);
  return nodeStreamToWebStream(nodeStream);
}
