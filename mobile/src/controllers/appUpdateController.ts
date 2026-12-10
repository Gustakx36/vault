import { APP_VERSION, compareVersions } from '../constants/appVersion';
import { getAuthToken } from '../services/apiClient';
import { STORE_KEY } from '../constants/storeKey';
import { vaultAppState } from '../models/vaultAppState';
import {
  addUpdateProgressListener,
  canRequestInstalls,
  downloadAndInstallApk,
  openInstallPermissionSettings,
} from '../native/appUpdate';

// ── Auto-update do app ──────────────────────────────────────────────────────────
// No boot (e ao voltar do background) consulta a loja de apps
// (app.cutwise.site/vault/api/latest?platform=mobile); se a versão publicada lá
// for MAIOR que a instalada (APP_VERSION), o header mostra o botão Atualizar.
// O APK vem da loja com a chave dela (o login do Vault não vai para a loja). O fluxo baixa o APK e abre o instalador do Android; se a
// permissão de "instalar apps desconhecidos" faltar, abre a tela de ajustes e
// retoma o download sozinho quando o usuário volta com a permissão dada.

const STORE = 'https://app.cutwise.site/vault';

type StoreLatest = { version?: string | null; download?: string | null };

async function storeLatest(): Promise<StoreLatest> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(`${STORE}/api/latest?platform=mobile`, { signal: controller.signal });
    if (!response.ok) throw new Error(`loja respondeu ${response.status}`);
    return (await response.json()) as StoreLatest;
  } finally {
    clearTimeout(timer);
  }
}

export type UpdateStatus =
  | { phase: 'idle' }
  | { phase: 'downloading'; progress: number } // 0..1 (-1 = tamanho desconhecido)
  | { phase: 'installing' };

let status: UpdateStatus = { phase: 'idle' };
const statusSubscribers = new Set<(status: UpdateStatus) => void>();

function setStatus(next: UpdateStatus): void {
  status = next;
  statusSubscribers.forEach((onChange) => onChange(status));
}

export function getUpdateStatus(): UpdateStatus {
  return status;
}

export function subscribeUpdateStatus(onChange: (status: UpdateStatus) => void): () => void {
  statusSubscribers.add(onChange);
  return () => {
    statusSubscribers.delete(onChange);
  };
}

export async function checkForAppUpdate(): Promise<void> {
  if (!getAuthToken() || !vaultAppState.isLoggedIn) return;
  let available: string | null = null;
  try {
    const serverVersion = (await storeLatest()).version || null;
    // só oferece se a loja tiver versão MAIOR (igual/menor/nula → nada aparece)
    if (serverVersion && compareVersions(serverVersion, APP_VERSION) > 0) {
      available = serverVersion;
    }
  } catch {
    // sem rede/loja indisponível → não oferece update
  }
  if (vaultAppState.updateAvailableVersion !== available) {
    vaultAppState.updateAvailableVersion = available;
    vaultAppState.notify();
  }
}

export type StartUpdateResult = 'ok' | 'needs-permission' | 'error';

// Instalador aberto: quando o usuário volta pro app (instalou ou cancelou),
// o estado de download não pode ficar preso em "installing".
let pendingAfterPermission = false;

export async function startAppUpdate(): Promise<StartUpdateResult> {
  if (status.phase !== 'idle') return 'ok'; // já em andamento
  if (!(await canRequestInstalls())) {
    pendingAfterPermission = true;
    await openInstallPermissionSettings();
    return 'needs-permission';
  }
  pendingAfterPermission = false;

  setStatus({ phase: 'downloading', progress: -1 });
  const removeProgressListener = addUpdateProgressListener((received, total) => {
    setStatus({ phase: 'downloading', progress: total > 0 ? Math.min(1, received / total) : -1 });
  });
  try {
    const { download } = await storeLatest();
    if (!download) throw new Error('nenhuma versão publicada na loja');
    await downloadAndInstallApk(`${download}?k=${encodeURIComponent(STORE_KEY)}`);
    setStatus({ phase: 'installing' });
    return 'ok';
  } catch {
    setStatus({ phase: 'idle' });
    return 'error';
  } finally {
    removeProgressListener();
  }
}

// Chamado quando o app volta ao primeiro plano (AppState 'active'):
// - voltou da tela de permissão com ela concedida → retoma o update sozinho;
// - voltou do instalador (concluído/cancelado) → revalida a versão na loja
//   (se atualizou, o app novo abre do zero e o botão simplesmente não aparece).
export async function onAppResumedCheckUpdate(): Promise<void> {
  if (pendingAfterPermission && (await canRequestInstalls())) {
    pendingAfterPermission = false;
    void startAppUpdate();
    return;
  }
  if (status.phase === 'installing') setStatus({ phase: 'idle' });
  void checkForAppUpdate();
}
