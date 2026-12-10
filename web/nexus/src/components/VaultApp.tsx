'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { authController } from '@/controllers/authController';
import { loadContinueWatching, loadLibrary, loadProgress } from '@/controllers/libraryController';
import { loadLocalPreferences, loadPreferencesFromServer } from '@/controllers/preferencesController';
import { connectWebSocket, reconnectWebSocketNow } from '@/controllers/remoteControlController';
import { detectStreamRoute } from '@/controllers/streamRouteController';
import { registerUnauthorizedHandler } from '@/services/apiClient';
import { useVaultState } from '@/hooks/useVaultState';
import { useTvNavigation } from '@/hooks/useTvNavigation';
import LoginOverlay from '@/components/login/LoginOverlay';
import AppHeader from '@/components/layout/AppHeader';
import CatalogSections from '@/components/catalog/CatalogSections';
import InfoOverlay from '@/components/info/InfoOverlay';
import PlayerModal from '@/components/player/PlayerModal';
import AdminPanel from '@/components/admin/AdminPanel';
import FullscreenPrompt from '@/components/player/FullscreenPrompt';

export default function VaultApp() {
  const state = useVaultState();
  const [booted, setBooted] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const bootRan = useRef(false);

  const loadApp = useCallback(async () => {
    setCatalogLoading(true);
    void authController.checkAdmin();
    // CW e progresso primeiro (consulta local, rápida)
    await Promise.all([loadProgress(), loadContinueWatching(), loadPreferencesFromServer()]);
    state.notify(); // mostra "Continuar assistindo" antes da biblioteca
    await loadLibrary();
    setCatalogLoading(false);
    // WebSocket para controle remoto
    connectWebSocket();
  }, [state]);

  useEffect(() => {
    if (bootRan.current) return;
    bootRan.current = true;

    // ── Service Worker (PWA) ────────────────────────────────────────────────
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

    // ── Versão do app: derivada do cache do sw.js (vault-vN → v.N) ──────────
    fetch('/sw.js', { cache: 'no-store' })
      .then((response) => response.text())
      .then((swSource) => {
        const versionMatch = swSource.match(/vault-v(\d+)/);
        if (versionMatch) {
          state.appVersion = 'v.' + versionMatch[1];
          state.notify();
        }
      })
      .catch(() => {});

    state.userPrefs = loadLocalPreferences();
    detectStreamRoute();

    registerUnauthorizedHandler(() => authController.logout());

    const reconnectOnVisible = () => {
      if (document.visibilityState === 'visible') reconnectWebSocketNow();
    };
    document.addEventListener('visibilitychange', reconnectOnVisible);
    window.addEventListener('online', reconnectWebSocketNow);

    if (authController.hasStoredSession()) {
      state.isLoggedIn = true;
      state.notify();
      void loadApp();
    }
    setBooted(true);

    return () => {
      document.removeEventListener('visibilitychange', reconnectOnVisible);
      window.removeEventListener('online', reconnectWebSocketNow);
    };
  }, [state, loadApp]);

  useTvNavigation();

  const handleLoggedIn = useCallback(() => {
    state.isLoggedIn = true;
    state.notify();
    void loadApp();
  }, [state, loadApp]);

  if (!booted) return null;

  return (
    <>
      <FullscreenPrompt />
      {!state.isLoggedIn && <LoginOverlay onLoggedIn={handleLoggedIn} />}
      <AppHeader />
      <CatalogSections loading={catalogLoading} />
      <AdminPanel />
      {/* RemoteControlOverlay (lado controller) desativado na web: só o app .apk comanda; a web é apenas host */}
      <InfoOverlay />
      <PlayerModal />
    </>
  );
}
