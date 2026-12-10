'use client';

import { getAuthToken } from '@/services/apiClient';
import { RESUME_MAX_RATIO } from '@/constants/playback';
import { vaultAppState } from '@/models/vaultAppState';
import { playerController, type HostPlayerState } from '@/controllers/playerBridge';
import { loadPreferencesFromServer, savePreferences } from '@/controllers/preferencesController';

const RECONNECT_BACKOFF_START_MS = 1000;
const RECONNECT_BACKOFF_MAX_MS = 30000;
const KEEPALIVE_INTERVAL_MS = 20000;

export type RemoteControlScreen = 1 | 2 | 3;

// CONTROLE REMOTO NA WEB: somente HOST (receptor). O lado controller (enviar
// comandos) foi desativado — quem comanda é exclusivamente o app .apk. As
// funções de controller abaixo viram no-ops para o restante do código compilar.

// Estado do controle remoto (WS) — mutável, notifica via vaultAppState (mesmo ciclo de render)
export const remoteControlState = {
  socketConnected: false,
  role: 'host' as 'host' | 'controller',
  sessionId: null as string | null,
  connectedTo: null as string | null,
  hostState: {} as Partial<HostPlayerState>,
  overlayOpen: false,
  activeScreen: 1 as RemoteControlScreen,
  connectedDeviceName: '',
  seekDragging: false,
};

let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectBackoffMs = RECONNECT_BACKOFF_START_MS;
let keepaliveInterval: ReturnType<typeof setInterval> | null = null;

const notify = () => vaultAppState.notify();

// Identidade persistente por NAVEGADOR (gerada uma vez, guardada no localStorage).
// Vai no auth do WS: o servidor substitui a sessão antiga do mesmo userId+deviceId
// em vez de listar o aparelho duplicado (reload ↻, re-login, troca de rede).
const DEVICE_ID_STORAGE_KEY = 'vault_device_id';
let cachedDeviceId: string | null = null;

function getDeviceId(): string {
  if (cachedDeviceId) return cachedDeviceId;
  try {
    const stored = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (stored) {
      cachedDeviceId = stored;
      return stored;
    }
  } catch {
    // storage indisponível — segue com um ID novo por sessão
  }
  const generated = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
  cachedDeviceId = generated;
  try {
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, generated);
  } catch {
    // sem persistência — ok, vale só para esta aba
  }
  return generated;
}

export function emitHostState(): void {
  if (socket?.readyState !== WebSocket.OPEN || remoteControlState.role !== 'host') return;
  const controller = playerController();
  if (!controller) return;
  socket.send(JSON.stringify({ type: 'state', ...controller.buildHostState() }));
}

function handleHostCommand(command: string, payload: Record<string, unknown>): void {
  // Executa no host o comando recebido. NÃO recarrega prefs aqui: o GET devolveria o
  // valor antigo (PUT debounçado ainda em voo) e reverteria o ajuste recém-aplicado.
  const controller = playerController();
  if (!controller) return;
  switch (command) {
    case 'play':
      controller.play();
      break;
    case 'pause':
      controller.pause();
      break;
    case 'seek':
      if (isFinite(Number(payload.position))) controller.seekTo(Number(payload.position));
      break;
    case 'set_subtitle':
      controller.setSubtitle(String(payload.lang || 'off'));
      break;
    case 'set_audio':
      controller.setAudioByLanguage(String(payload.lang || ''));
      break;
    case 'open_item': {
      const item = vaultAppState.libraryByKey[String(payload.item_key || '')];
      // Única situação em que prefs frescas de outro aparelho importam: antes de abrir
      // o vídeo (legenda/áudio preferidos salvos em outro dispositivo).
      if (item) {
        const episodeUrl = payload.episode_url ? String(payload.episode_url) : null;
        // Retoma de onde parou: posição enviada pelo controller ou progresso salvo no host
        let startPosition = typeof payload.position === 'number' && isFinite(payload.position) ? payload.position : undefined;
        if (startPosition === undefined && episodeUrl) {
          const saved = vaultAppState.progressCache[episodeUrl];
          if (saved && saved.duration > 0 && saved.position / saved.duration < RESUME_MAX_RATIO) startPosition = saved.position;
        }
        void loadPreferencesFromServer().finally(() =>
          controller.openPlayer(item, episodeUrl ? { episodeUrl, position: startPosition } : {}),
        );
      }
      break;
    }
    case 'close_player':
      // Fechamento pelo controle remoto: volta direto ao catálogo, sem abrir a info
      if (controller.isOpen()) controller.closePlayer({ skipInfo: true });
      break;
    case 'get_state':
      controller.emitState();
      break;
    case 'set_volume':
      controller.setVolume(Math.max(0, Math.min(1, Number(payload.volume ?? 1))));
      break;
    case 'fullscreen':
      controller.requestFullscreenWithPrompt();
      break;
    case 'exit_fullscreen':
      controller.exitFullscreenAndEmit();
      break;
    case 'set_sub_config':
      controller.applySubtitleConfig({
        subColor: payload.subColor as string | undefined,
        subSize: payload.subSize as number | undefined,
        subPos: payload.subPos as number | undefined,
      });
      break;
  }
}

// Desativado na web: a web nunca envia comandos (papel de controller é só do .apk)
export function sendRemoteCommand(_command: string, _payload: Record<string, unknown> = {}): void {}

let onSessionsUpdate: (() => void) | null = null;

export function registerRemoteControlUiHandlers(handlers: {
  onConnectedAsController: () => void;
  onHostClosed: () => void;
  onSessionsUpdate: () => void;
}): void {
  // onConnectedAsController/onHostClosed são do lado controller — desativados na web
  onSessionsUpdate = handlers.onSessionsUpdate;
}

export function connectWebSocket(): void {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  // Fecha o socket anterior ANTES de abrir outro: o ↻/re-login chamava connect de
  // novo e o socket velho ficava aberto para sempre (pong é automático no protocolo,
  // então o servidor nunca o derrubava) = dispositivo duplicado na lista de sessões.
  if (socket) {
    const staleSocket = socket;
    socket = null;
    staleSocket.onopen = null;
    staleSocket.onmessage = null;
    staleSocket.onerror = null;
    staleSocket.onclose = null; // sem reconexão agendada pelo socket descartado
    try {
      staleSocket.close();
    } catch {
      // já fechado
    }
  }
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  const newSocket = new WebSocket(`${protocol}://${location.host}/ws`);
  socket = newSocket;

  newSocket.onopen = () => {
    reconnectBackoffMs = RECONNECT_BACKOFF_START_MS;
    newSocket.send(JSON.stringify({ type: 'auth', token: getAuthToken(), deviceId: getDeviceId() }));
    remoteControlState.socketConnected = true;
    notify();
    // Keepalive cliente→servidor a cada 20s para manter NAT/proxy vivo
    if (keepaliveInterval) clearInterval(keepaliveInterval);
    keepaliveInterval = setInterval(() => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'ping' }));
    }, KEEPALIVE_INTERVAL_MS);
  };

  newSocket.onmessage = (event) => {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }

    if (message.type === 'session_id') {
      // Web é sempre host: nunca envia 'connect' nem assume papel de controller
      remoteControlState.sessionId = String(message.sessionId);
      remoteControlState.role = 'host';
      notify();
    } else if (message.type === 'sessions_update') {
      onSessionsUpdate?.();
    } else if (message.type === 'cmd' && remoteControlState.role === 'host') {
      handleHostCommand(String(message.cmd), (message.payload as Record<string, unknown>) || {});
    }
  };

  newSocket.onclose = () => {
    if (socket !== newSocket) return; // socket já substituído — não mexe no estado atual
    if (keepaliveInterval) clearInterval(keepaliveInterval);
    keepaliveInterval = null;
    socket = null;
    remoteControlState.sessionId = null;
    remoteControlState.connectedTo = null;
    remoteControlState.role = 'host';
    remoteControlState.hostState = {};
    remoteControlState.socketConnected = false;
    notify();
    reconnectTimer = setTimeout(() => {
      if (getAuthToken()) connectWebSocket();
    }, reconnectBackoffMs);
    reconnectBackoffMs = Math.min(reconnectBackoffMs * 2, RECONNECT_BACKOFF_MAX_MS);
  };

  newSocket.onerror = () => newSocket.close();
}

// Reconecta imediatamente (sem backoff) — usado ao voltar do sleep ou rede
export function reconnectWebSocketNow(): void {
  if (!getAuthToken()) return;
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectBackoffMs = RECONNECT_BACKOFF_START_MS;
  connectWebSocket();
}

// Desativado na web: conectar-se a um host é papel exclusivo do .apk
export function requestConnectToHost(_targetSessionId: string, onSettled?: (connected: boolean) => void): void {
  onSettled?.(false);
}

// Desativado na web: a web nunca está conectada como controller
export function disconnectFromHost(): void {}

export function persistRemoteSubtitleChoice(lang: string): void {
  savePreferences({ subLang: lang });
}

export function persistRemoteAudioChoice(lang: string): void {
  savePreferences({ audioLang: lang });
}
