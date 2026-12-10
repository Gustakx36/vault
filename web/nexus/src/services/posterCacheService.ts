import { episodeStillObjectName, fileStorageService, posterObjectName } from '@/services/fileStorageService';

export type PosterKind = 'poster' | 'backdrop';

// Cache local de imagens (poster/backdrop) no storage (Vault/posters) — evita depender do CDN do TMDB
export const posterCacheService = {
  async downloadAndStore(title: string, kind: PosterKind, sourceUrl: string | null | undefined, force = false): Promise<boolean> {
    if (!sourceUrl) return false;
    const objectName = posterObjectName(title, kind);
    if (!force && (await fileStorageService.objectExists(fileStorageService.posterBucket, objectName))) return true;
    try {
      const response = await fetch(sourceUrl);
      if (!response.ok) return false;
      const imageBuffer = Buffer.from(await response.arrayBuffer());
      await fileStorageService.uploadBuffer(fileStorageService.posterBucket, objectName, imageBuffer, 'image/jpeg');
      return true;
    } catch {
      return false;
    }
  },

  // Remove poster+backdrop cacheados de um título (evita lixo no delete)
  async deleteCachedImages(title: string): Promise<void> {
    for (const kind of ['poster', 'backdrop'] as PosterKind[]) {
      await fileStorageService.removeObject(fileStorageService.posterBucket, posterObjectName(title, kind));
    }
  },

  async statCachedImage(title: string, kind: PosterKind) {
    return fileStorageService.statObject(fileStorageService.posterBucket, posterObjectName(title, kind));
  },

  async openCachedImageStream(title: string, kind: PosterKind) {
    return fileStorageService.downloadStream(fileStorageService.posterBucket, posterObjectName(title, kind));
  },

  // ── Stills de episódio ───────────────────────────────────────────────────────
  // Mesma regra dos pôsteres: se já está no storage, o TMDB nunca é consultado de novo.
  async downloadAndStoreStill(episodeUrl: string, sourceUrl: string | null | undefined): Promise<boolean> {
    if (!sourceUrl) return false;
    const objectName = episodeStillObjectName(episodeUrl);
    if (await fileStorageService.objectExists(fileStorageService.posterBucket, objectName)) return true;
    try {
      const response = await fetch(sourceUrl);
      if (!response.ok) return false;
      const imageBuffer = Buffer.from(await response.arrayBuffer());
      await fileStorageService.uploadBuffer(fileStorageService.posterBucket, objectName, imageBuffer, 'image/jpeg');
      return true;
    } catch {
      return false;
    }
  },

  async statCachedStill(episodeUrl: string) {
    return fileStorageService.statObject(fileStorageService.posterBucket, episodeStillObjectName(episodeUrl));
  },

  async openCachedStillStream(episodeUrl: string) {
    return fileStorageService.downloadStream(fileStorageService.posterBucket, episodeStillObjectName(episodeUrl));
  },
};
