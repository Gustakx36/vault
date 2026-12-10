'use client';

import { PREFS_SAVE_DEBOUNCE_MS, PREFS_STORAGE_KEY, SUBTITLE_PREF_DEFAULTS } from '@/constants/playback';
import { apiFetch } from '@/services/apiClient';
import { vaultAppState, type UserPlaybackPrefs } from '@/models/vaultAppState';

// Guarda as ÚLTIMAS escolhas do usuário. localStorage = cache; servidor = fonte cross-device.
export function loadLocalPreferences(): UserPlaybackPrefs {
  try {
    return { ...SUBTITLE_PREF_DEFAULTS, ...JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) || '{}') };
  } catch {
    return { ...SUBTITLE_PREF_DEFAULTS };
  }
}

let prefsSaveTimer: ReturnType<typeof setTimeout> | null = null;
let onPreferencesApplied: (() => void) | null = null;
// Overlays de escolhas locais ainda não confirmadas pelo servidor:
// pendingServerPatch = aguardando o debounce; inFlightServerPatch = PUT em voo.
// Ambos vencem o GET em loadPreferencesFromServer para o servidor não "voltar" valores.
let pendingServerPatch: Partial<UserPlaybackPrefs> = {};
let inFlightServerPatch: Partial<UserPlaybackPrefs> = {};

export function registerPreferencesAppliedHandler(handler: () => void): void {
  onPreferencesApplied = handler;
}

export function savePreferences(patch: Partial<UserPlaybackPrefs>): void {
  Object.assign(vaultAppState.userPrefs, patch);
  localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(vaultAppState.userPrefs));
  // Acumula: dois saves dentro do debounce não podem descartar as chaves do primeiro
  Object.assign(pendingServerPatch, patch);
  if (prefsSaveTimer) clearTimeout(prefsSaveTimer);
  prefsSaveTimer = setTimeout(() => {
    const patchToSend = pendingServerPatch;
    pendingServerPatch = {};
    Object.assign(inFlightServerPatch, patchToSend);
    apiFetch('/api/prefs', { method: 'PUT', body: patchToSend })
      .catch(() => {})
      .finally(() => {
        // Remove do overlay só as chaves que NÃO foram re-alteradas enquanto o PUT voava
        (Object.keys(patchToSend) as Array<keyof UserPlaybackPrefs>).forEach((key) => {
          if (!(key in pendingServerPatch)) delete inFlightServerPatch[key];
        });
      });
  }, PREFS_SAVE_DEBOUNCE_MS);
}

// Busca prefs do servidor (cross-device) e aplica ao estado atual
export async function loadPreferencesFromServer(): Promise<void> {
  try {
    const response = await apiFetch('/api/prefs');
    if (!response || !response.ok) return;
    const serverPrefs = await response.json();
    vaultAppState.userPrefs = {
      ...SUBTITLE_PREF_DEFAULTS,
      ...vaultAppState.userPrefs,
      ...serverPrefs,
      ...inFlightServerPatch,
      ...pendingServerPatch, // local não-confirmado SEMPRE vence o GET
    };
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(vaultAppState.userPrefs));
    onPreferencesApplied?.();
  } catch {
    // servidor indisponível — segue com as prefs locais
  }
}
