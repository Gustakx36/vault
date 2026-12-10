import { STORE_KEY } from '@/constants/appStoreKey';

// O app agora só é distribuído pela loja (app.cutwise.site/vault). O nexus não guarda nem
// serve mais APK/EXE: esta ponte existe só para os APKs até a 4.7, que ainda perguntam a
// versão em /download/app/version e baixam de /download/app. Ela responde com o que está
// publicado na loja e redireciona o download para lá; a partir do APK 4.8.0 o app fala
// direto com a loja. Pode sair quando nenhum aparelho estiver mais na 4.7.

const STORE = 'https://app.cutwise.site/vault';

export interface StoreRelease {
  version: string;
  download: string;
}

export async function latestMobileRelease(): Promise<StoreRelease | null> {
  try {
    const response = await fetch(`${STORE}/api/latest?platform=mobile`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as { version?: string | null; download?: string | null };
    if (!payload.version || !payload.download) return null;
    return { version: payload.version, download: payload.download };
  } catch {
    return null;
  }
}

export function storeDownloadUrl(release: StoreRelease): string {
  return `${release.download}?k=${encodeURIComponent(STORE_KEY)}`;
}
