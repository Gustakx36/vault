import { DeviceEventEmitter, NativeModules } from 'react-native';

// ── Wrapper do AppUpdateModule.kt ───────────────────────────────────────────────
// Baixa o APK novo e dispara o instalador do sistema; cuida da permissão de
// "instalar apps desconhecidos" (Android 8+, por-app).

interface VaultAppUpdateNative {
  canRequestInstalls(): Promise<boolean>;
  openInstallPermissionSettings(): Promise<boolean>;
  downloadAndInstall(url: string): Promise<boolean>;
}

const nativeModule: VaultAppUpdateNative | undefined = NativeModules.VaultAppUpdate;

export async function canRequestInstalls(): Promise<boolean> {
  if (!nativeModule) return false;
  return nativeModule.canRequestInstalls().catch(() => false);
}

export async function openInstallPermissionSettings(): Promise<void> {
  await nativeModule?.openInstallPermissionSettings().catch(() => {});
}

export async function downloadAndInstallApk(url: string): Promise<boolean> {
  if (!nativeModule) return false;
  return nativeModule.downloadAndInstall(url);
}

export function addUpdateProgressListener(
  onProgress: (received: number, total: number) => void,
): () => void {
  const subscription = DeviceEventEmitter.addListener(
    'vaultUpdateProgress',
    (event: { received: number; total: number }) => onProgress(event.received, event.total),
  );
  return () => subscription.remove();
}
