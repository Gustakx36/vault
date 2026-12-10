import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';
import type { Readable } from 'stream';
import {
  BACKDROP_OBJECT_SUFFIX,
  FILES_BUCKET,
  POSTER_OBJECT_SUFFIX,
  POSTERS_BUCKET,
  STILL_OBJECT_PREFIX,
  STILL_OBJECT_SUFFIX,
  STORAGE_ROOT,
} from '@/constants/storage';

// ÚNICO ponto de acesso ao storage de arquivos do app — nenhuma outra camada toca o disco
// direto. Cada "bucket" é uma subpasta de STORAGE_ROOT (pasta Vault do SFTPGo) e cada
// objeto é um arquivo comum, visível/editável pelo SFTPGo.

// Arquivos em gravação: escritos com este prefixo e renomeados no fim (leitor nunca vê
// arquivo pela metade); ignorados na listagem.
const TEMP_FILE_PREFIX = '.vault-tmp-';

export interface StoredObjectStat {
  size: number;
  etag: string;
  lastModified: Date;
}

function bucketRoot(bucket: string): string {
  return path.join(STORAGE_ROOT, bucket);
}

// Resolve bucket/objeto para um caminho absoluto, recusando qualquer coisa fora do bucket
function objectPath(bucket: string, objectName: string): string {
  const root = bucketRoot(bucket);
  const resolved = path.resolve(root, objectName);
  if (!resolved.startsWith(root + path.sep)) throw new Error(`nome de objeto inválido: ${objectName}`);
  return resolved;
}

function tempPathFor(finalPath: string): string {
  return path.join(path.dirname(finalPath), TEMP_FILE_PREFIX + crypto.randomUUID());
}

async function writeAtomically(finalPath: string, write: (tempPath: string) => Promise<void>): Promise<void> {
  await fs.promises.mkdir(path.dirname(finalPath), { recursive: true });
  const tempPath = tempPathFor(finalPath);
  try {
    await write(tempPath);
    await fs.promises.rename(tempPath, finalPath);
  } catch (error) {
    await fs.promises.rm(tempPath, { force: true });
    throw error;
  }
}

// Remove diretórios que ficaram vazios entre o arquivo apagado e a raiz do bucket
async function pruneEmptyParents(bucket: string, filePath: string): Promise<void> {
  const root = bucketRoot(bucket);
  let directory = path.dirname(filePath);
  while (directory.startsWith(root + path.sep)) {
    try {
      await fs.promises.rmdir(directory);
    } catch {
      return; // não vazio (ou já removido)
    }
    directory = path.dirname(directory);
  }
}

async function walkFiles(root: string, relativeDir = ''): Promise<{ name: string; absolutePath: string }[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(path.join(root, relativeDir), { withFileTypes: true });
  } catch {
    return [];
  }
  const files: { name: string; absolutePath: string }[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(TEMP_FILE_PREFIX)) continue;
    const relativeName = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await walkFiles(root, relativeName)));
    else if (entry.isFile()) files.push({ name: relativeName, absolutePath: path.join(root, relativeName) });
  }
  return files;
}

function sanitizeTitleForObjectName(title: string): string {
  return title.replace(/[\/\\]/g, '_');
}

export function posterObjectName(title: string, kind: 'poster' | 'backdrop'): string {
  return sanitizeTitleForObjectName(title) + (kind === 'backdrop' ? BACKDROP_OBJECT_SUFFIX : POSTER_OBJECT_SUFFIX);
}

// Still (backdrop horizontal) de um episódio — chaveado pela URL do episódio, que é única
export function episodeStillObjectName(episodeUrl: string): string {
  return STILL_OBJECT_PREFIX + episodeUrl.replace(/^\/+/, '').replace(/[\/\\]/g, '_') + STILL_OBJECT_SUFFIX;
}

export const fileStorageService = {
  async objectExists(bucket: string, objectName: string): Promise<boolean> {
    return (await fileStorageService.statObject(bucket, objectName)) !== null;
  },

  async statObject(bucket: string, objectName: string): Promise<StoredObjectStat | null> {
    try {
      const stat = await fs.promises.stat(objectPath(bucket, objectName));
      if (!stat.isFile()) return null;
      return { size: stat.size, etag: `${stat.size}-${Math.trunc(stat.mtimeMs)}`, lastModified: stat.mtime };
    } catch {
      return null;
    }
  },

  // contentType mantido na assinatura por compatibilidade — arquivo comum não guarda
  // metadado; quem serve o arquivo define o Content-Type.
  async uploadBuffer(bucket: string, objectName: string, content: Buffer, _contentType: string): Promise<void> {
    await writeAtomically(objectPath(bucket, objectName), (tempPath) => fs.promises.writeFile(tempPath, content));
  },

  async downloadStream(bucket: string, objectName: string): Promise<Readable> {
    const fileHandle = await fs.promises.open(objectPath(bucket, objectName), 'r'); // falha já aqui se não existir
    return fileHandle.createReadStream();
  },

  async listObjects(bucket: string, prefix: string): Promise<{ name: string; size: number; lastModified: Date | null }[]> {
    const files = (await walkFiles(bucketRoot(bucket))).filter((file) => file.name.startsWith(prefix));
    const objects: { name: string; size: number; lastModified: Date | null }[] = [];
    for (const file of files) {
      try {
        const stat = await fs.promises.stat(file.absolutePath);
        objects.push({ name: file.name, size: stat.size, lastModified: stat.mtime });
      } catch {
        // removido durante a listagem
      }
    }
    return objects;
  },

  async listObjectNames(bucket: string, prefix: string): Promise<string[]> {
    return (await fileStorageService.listObjects(bucket, prefix)).map((object) => object.name);
  },

  // Monta o arquivo final concatenando as partes já gravadas, na ordem recebida
  async composeFromParts(bucket: string, destObjectName: string, partObjectNames: string[], _contentType: string): Promise<void> {
    await writeAtomically(objectPath(bucket, destObjectName), async (tempPath) => {
      const output = fs.createWriteStream(tempPath);
      try {
        for (const partName of partObjectNames) {
          await pipeline(fs.createReadStream(objectPath(bucket, partName)), output, { end: false });
        }
      } finally {
        await new Promise<void>((resolve, reject) => output.end((error?: Error | null) => (error ? reject(error) : resolve())));
      }
    });
  },

  async removeObject(bucket: string, objectName: string): Promise<void> {
    const filePath = objectPath(bucket, objectName);
    try {
      await fs.promises.unlink(filePath);
    } catch {
      return; // objeto inexistente — nada a remover
    }
    await pruneEmptyParents(bucket, filePath);
  },

  posterBucket: POSTERS_BUCKET,
  filesBucket: FILES_BUCKET,
};
