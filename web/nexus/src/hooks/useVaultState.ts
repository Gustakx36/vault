'use client';

import { useSyncExternalStore } from 'react';
import { vaultAppState } from '@/models/vaultAppState';

// Assina o estado central: qualquer notify() re-renderiza o componente (equivale ao render() original)
export function useVaultState() {
  useSyncExternalStore(vaultAppState.subscribe, vaultAppState.getVersion, vaultAppState.getVersion);
  return vaultAppState;
}
