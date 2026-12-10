import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, Linking, StatusBar, StyleSheet, View } from 'react-native';
import { COLORS } from './theme';
import { QR_LOGIN_PAGE_PATH_PREFIX } from './constants/qrLogin';
import { authController } from './controllers/authController';
import { registerAppReloader } from './controllers/appReloadBridge';
import { checkForAppUpdate, onAppResumedCheckUpdate } from './controllers/appUpdateController';
import { loadContinueWatching, loadLibrary, loadProgress } from './controllers/libraryController';
import { loadLocalPreferences, loadPreferencesFromServer } from './controllers/preferencesController';
import { connectWebSocket, reconnectWebSocketNow } from './controllers/remoteControlController';
import { detectStreamRoute } from './controllers/streamRouteController';
import { loadStoredAuthToken, registerUnauthorizedHandler } from './services/apiClient';
import { useVaultState } from './hooks/useVaultState';
import { handleTvBack, setTvMode, startTvNavigation, useSelectMenuOpen } from './tv/tvNavigation';
import LoginOverlay from './components/login/LoginOverlay';
import QrApprovalScreen from './components/login/QrApprovalScreen';
import AppHeader from './components/layout/AppHeader';
import CatalogSections from './components/catalog/CatalogSections';
import MarkWatchedOverlay from './components/catalog/MarkWatchedOverlay';
import InfoOverlay from './components/info/InfoOverlay';
import PlayerModal from './components/player/PlayerModal';
import AdminPanel from './components/admin/AdminPanel';
import RemoteControlOverlay from './components/remote/RemoteControlOverlay';
import { DialogHost } from './components/common/VaultDialog';

function qrIdFromUrl(url: string | null): string | null {
  if (!url) return null;
  const match = url.match(/\/qr\/([A-Za-z0-9\-_]+)/);
  return match && url.includes(QR_LOGIN_PAGE_PATH_PREFIX) ? match[1] : null;
}

export default function App() {
  const state = useVaultState();
  const selectMenuOpen = useSelectMenuOpen();
  const [booted, setBooted] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [qrApprovalId, setQrApprovalId] = useState<string | null>(null);
  const bootRan = useRef(false);

  const loadApp = useCallback(async () => {
    setCatalogLoading(true);
    void authController.checkAdmin();
    void checkForAppUpdate();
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

    (async () => {
      // token + prefs persistidos
      await loadStoredAuthToken();
      state.userPrefs = await loadLocalPreferences();
      detectStreamRoute();

      registerUnauthorizedHandler(() => authController.logout());

      if (authController.hasStoredSession()) {
        state.isLoggedIn = true;
        state.notify();
        void loadApp();
      }
      setBooted(true);

      // Deep link inicial (QR de aprovação escaneado com o app fechado)
      const initialUrl = await Linking.getInitialURL().catch(() => null);
      const qrId = qrIdFromUrl(initialUrl);
      if (qrId) setQrApprovalId(qrId);
    })();

    // Reconecta o WS ao voltar do background (equivale ao visibilitychange/online)
    // e revalida o update (volta da tela de permissão/instalador → retoma/limpa)
    const appStateSubscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        reconnectWebSocketNow();
        void onAppResumedCheckUpdate();
        // Progresso feito em OUTRO aparelho (web/celular) enquanto o app estava em
        // background ficava defasado (só carregava no boot) — o resume começava do zero
        if (state.isLoggedIn) {
          void Promise.all([loadProgress(), loadContinueWatching()]).then(() => state.notify());
        }
      }
    });

    // Deep link com o app aberto
    const linkSubscription = Linking.addEventListener('url', ({ url }) => {
      const qrId = qrIdFromUrl(url);
      if (qrId) setQrApprovalId(qrId);
    });

    // Navegação de TV (teclas do controle) + BACK contextual
    const stopTvNav = startTvNavigation();
    const backSubscription = BackHandler.addEventListener('hardwareBackPress', () => handleTvBack());

    return () => {
      appStateSubscription.remove();
      linkSubscription.remove();
      backSubscription.remove();
      stopTvNav();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // botão ↻ do header refaz o boot de dados (spinner do catálogo incluso)
  useEffect(() => registerAppReloader(loadApp), [loadApp]);

  const handleLoggedIn = useCallback(() => {
    state.isLoggedIn = true;
    state.notify();
    void loadApp();
  }, [state, loadApp]);

  if (!booted) return <View style={styles.root} />;

  return (
    <View
      style={styles.root}
      // qualquer toque desativa o modo controle remoto (equivale ao mousemove/mousedown)
      onStartShouldSetResponderCapture={() => {
        setTvMode(false);
        return false;
      }}
    >
      <StatusBar barStyle="light-content" backgroundColor={COLORS.bg} />
      <AppHeader />
      {/* com o dropdown de categorias aberto, o catálogo ignora toques — senão, no
          Android, ele rouba o scroll do menu (o menu desenha por cima mas o catálogo,
          irmão posterior, recebe o gesto) */}
      <View style={styles.catalogArea} pointerEvents={selectMenuOpen ? 'none' : 'auto'}>
        <CatalogSections loading={catalogLoading} />
      </View>
      {!state.isLoggedIn && <LoginOverlay onLoggedIn={handleLoggedIn} />}
      <AdminPanel />
      <RemoteControlOverlay />
      <InfoOverlay />
      <MarkWatchedOverlay />
      <PlayerModal />
      {qrApprovalId && <QrApprovalScreen qrId={qrApprovalId} onClose={() => setQrApprovalId(null)} />}
      <DialogHost />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  catalogArea: { flex: 1 },
});
