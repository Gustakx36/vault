import AsyncStorage from '@react-native-async-storage/async-storage';
import { PREFS_SAVE_DEBOUNCE_MS, PREFS_STORAGE_KEY, SUBTITLE_PREF_DEFAULTS } from '../constants/playback';
import { apiFetch } from '../services/apiClient';
import { vaultAppState, type UserPlaybackPrefs } from '../models/vaultAppState';

// Guarda as ÚLTIMAS escolhas do usuário. AsyncStorage = cache; servidor = fonte cross-device.
export async function loadLocalPreferences(): Promise<UserPlaybackPrefs> {
  try {
    const raw = await AsyncStorage.getItem(PREFS_STORAGE_KEY);
    return { ...SUBTITLE_PREF_DEFAULTS, ...JSON.parse(raw || '{}') };
  } catch {
    return { ...SUBTITLE_PREF_DEFAULTS };
  }
}

let prefsSaveTimer: ReturnType<typeof setTimeout> | null = null;
let onPreferencesApplied: (() => void) | null = null;

// Escolhas locais ainda NÃO confirmadas no servidor: acumuladas no debounce
// (pending) e as do PUT em voo (inFlight). Enquanto existirem, elas VENCEM o
// valor vindo do GET — senão o servidor (defasado pelo debounce) revertia o
// ajuste recém-feito (slider de legenda "voltando sozinho" no controle remoto).
let pendingServerPatch: Partial<UserPlaybackPrefs> = {};
let inFlightServerPatch: Partial<UserPlaybackPrefs> = {};

export function registerPreferencesAppliedHandler(handler: () => void): void {
  onPreferencesApplied = handler;
}

export function savePreferences(patch: Partial<UserPlaybackPrefs>): void {
  Object.assign(vaultAppState.userPrefs, patch);
  AsyncStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(vaultAppState.userPrefs)).catch(() => {});
  // acumula o patch: saves consecutivos dentro do debounce não podem descartar
  // as chaves do anterior (o PUT levava só o último patch e perdia o resto)
  Object.assign(pendingServerPatch, patch);
  if (prefsSaveTimer) clearTimeout(prefsSaveTimer);
  prefsSaveTimer = setTimeout(() => {
    const body = pendingServerPatch;
    pendingServerPatch = {};
    Object.assign(inFlightServerPatch, body);
    apiFetch('/api/prefs', { method: 'PUT', body })
      .catch(() => {})
      .then(() => {
        for (const key of Object.keys(body) as Array<keyof UserPlaybackPrefs>) {
          if (!(key in pendingServerPatch)) delete inFlightServerPatch[key];
        }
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
      ...pendingServerPatch,
    };
    AsyncStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(vaultAppState.userPrefs)).catch(() => {});
    onPreferencesApplied?.();
  } catch {
    // servidor indisponível — segue com as prefs locais
  }
}
