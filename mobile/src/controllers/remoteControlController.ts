import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { WS_URL } from '../constants/appConfig';
import { DEVICE_ID_STORAGE_KEY, RESUME_MAX_RATIO } from '../constants/playback';
import { getAuthToken } from '../services/apiClient';
import { vaultAppState } from '../models/vaultAppState';
import { playerController, type HostPlayerState } from './playerBridge';
import { loadPreferencesFromServer, savePreferences } from './preferencesController';

const RECONNECT_BACKOFF_START_MS = 1000;
const RECONNECT_BACKOFF_MAX_MS = 30000;
const KEEPALIVE_INTERVAL_MS = 20000;

export type RemoteControlScreen = 1 | 2 | 3;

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
let pendingConnect: { sessionId: string; onSettled?: (connected: boolean) => void } | null = null;
let previousConnectedTo: string | null = null;

const notify = () => vaultAppState.notify();

// O servidor deriva o nome do dispositivo do User-Agent do upgrade WS:
// /smart-tv|tv/ → "TV", /mobile|android|iphone/ → "Celular"
const DEVICE_USER_AGENT = Platform.isTV ? 'VaultApp smart-tv' : 'VaultApp android mobile';

// Identidade persistente por INSTALAÇÃO (gerada uma vez e guardada no AsyncStorage).
// Vai no auth do WS: o servidor substitui a sessão antiga do mesmo userId+deviceId
// em vez de listar o aparelho duplicado (reload ↻, reconexão, troca de rede).
let cachedDeviceId: string | null = null;

async function getDeviceId(): Promise<string> {
  if (cachedDeviceId) return cachedDeviceId;
  try {
    const stored = await AsyncStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (stored) {
      cachedDeviceId = stored;
      return stored;
    }
  } catch {
    // storage indisponível — segue com um ID novo (persistência tentada abaixo)
  }
  const generated = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
  cachedDeviceId = generated;
  AsyncStorage.setItem(DEVICE_ID_STORAGE_KEY, generated).catch(() => {});
  return generated;
}

export function emitHostState(): void {
  if (socket?.readyState !== WebSocket.OPEN || remoteControlState.role !== 'host') return;
  const controller = playerController();
  if (!controller) return;
  socket.send(JSON.stringify({ type: 'state', ...controller.buildHostState() }));
}

function handleHostCommand(command: string, payload: Record<string, unknown>): void {
  // Executa no host o comando recebido.
  // NÃO recarregar prefs do servidor aqui: o GET devolvia valores DEFASADOS
  // (o PUT do savePreferences é debounced) e revertia o ajuste que o próprio
  // comando acabou de aplicar — era o slider de legenda "voltando sozinho".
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
      if (item) {
        const episodeUrl = payload.episode_url ? String(payload.episode_url) : null;
        // Retoma de onde parou: posição enviada pelo controller ou progresso salvo no host
        let startPosition =
          typeof payload.position === 'number' && isFinite(payload.position) ? payload.position : undefined;
        if (startPosition === undefined && episodeUrl) {
          const saved = vaultAppState.progressCache[episodeUrl];
          if (saved && saved.duration > 0 && saved.position / saved.duration < RESUME_MAX_RATIO) {
            startPosition = saved.position;
          }
        }
        // prefs mais novas (ex.: legenda escolhida noutro aparelho) antes de abrir
        void loadPreferencesFromServer().finally(() =>
          controller.openPlayer(item, episodeUrl ? { episodeUrl, position: startPosition } : {}),
        );
      }
      break;
    }
    case 'close_player':
      if (controller.isOpen()) controller.closePlayer();
      break;
    case 'get_state':
      controller.emitState();
      break;
    case 'set_volume':
      controller.setVolume(Math.max(0, Math.min(1, Number(payload.volume ?? 1))));
      break;
    case 'fullscreen':
      // App nativo: sem limitação de gesto do navegador — entra direto em fullscreen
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

export function sendRemoteCommand(command: string, payload: Record<string, unknown> = {}): void {
  if (socket?.readyState === WebSocket.OPEN && remoteControlState.role === 'controller') {
    socket.send(JSON.stringify({ type: 'cmd', cmd: command, payload }));
  }
}

let onConnectedAsController: (() => void) | null = null;
let onHostClosed: (() => void) | null = null;
let onSessionsUpdate: (() => void) | null = null;

export function registerRemoteControlUiHandlers(handlers: {
  onConnectedAsController: () => void;
  onHostClosed: () => void;
  onSessionsUpdate: () => void;
}): void {
  onConnectedAsController = handlers.onConnectedAsController;
  onHostClosed = handlers.onHostClosed;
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
  // RN aceita headers no 3º argumento — o servidor usa o User-Agent como deviceHint
  const newSocket = new WebSocket(WS_URL, undefined, {
    headers: { 'User-Agent': DEVICE_USER_AGENT },
  } as unknown as undefined);
  socket = newSocket;

  newSocket.onopen = () => {
    reconnectBackoffMs = RECONNECT_BACKOFF_START_MS;
    // deviceId vem do AsyncStorage (ms) — bem dentro do timeout de auth de 5s do servidor
    void getDeviceId().then((deviceId) => {
      if (socket === newSocket && newSocket.readyState === WebSocket.OPEN) {
        newSocket.send(JSON.stringify({ type: 'auth', token: getAuthToken(), deviceId }));
      }
    });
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
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }

    if (message.type === 'session_id') {
      remoteControlState.sessionId = String(message.sessionId);
      remoteControlState.role = 'host';
      // Prioridade: connect explícito do usuário; depois auto-reconexão ao host anterior
      if (pendingConnect) {
        const { sessionId } = pendingConnect;
        pendingConnect = null;
        previousConnectedTo = null;
        newSocket.send(JSON.stringify({ type: 'connect', targetSessionId: sessionId }));
      } else if (previousConnectedTo) {
        const previous = previousConnectedTo;
        previousConnectedTo = null;
        newSocket.send(JSON.stringify({ type: 'connect', targetSessionId: previous }));
      }
      notify();
    } else if (message.type === 'connected') {
      remoteControlState.connectedTo = String(message.hostSessionId);
      remoteControlState.role = 'controller';
      notify();
      onConnectedAsController?.();
    } else if (message.type === 'host_closed') {
      remoteControlState.connectedTo = null;
      previousConnectedTo = null; // host encerrou — não tentar reconectar
      remoteControlState.role = 'host';
      remoteControlState.hostState = {};
      notify();
      onHostClosed?.();
    } else if (message.type === 'error') {
      // Sessão não encontrada (host pode ter sumido) — limpa pendências
      previousConnectedTo = null;
      if (pendingConnect) {
        const settled = pendingConnect.onSettled;
        pendingConnect = null;
        settled?.(false);
      }
      notify();
    } else if (message.type === 'sessions_update') {
      onSessionsUpdate?.();
    } else if (message.type === 'state' && remoteControlState.role === 'controller') {
      remoteControlState.hostState = message as unknown as HostPlayerState;
      notify();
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
    // Salva sessão do host para tentar auto-reconectar após a queda
    previousConnectedTo = remoteControlState.connectedTo ?? previousConnectedTo;
    remoteControlState.connectedTo = null;
    remoteControlState.role = 'host';
    remoteControlState.hostState = {};
    pendingConnect = null;
    remoteControlState.socketConnected = false;
    notify();
    reconnectTimer = setTimeout(() => {
      if (getAuthToken()) connectWebSocket();
    }, reconnectBackoffMs);
    reconnectBackoffMs = Math.min(reconnectBackoffMs * 2, RECONNECT_BACKOFF_MAX_MS);
  };

  newSocket.onerror = () => newSocket.close();
}

// Reconecta imediatamente (sem backoff) — usado ao voltar do background ou rede
export function reconnectWebSocketNow(): void {
  if (!getAuthToken()) return;
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectBackoffMs = RECONNECT_BACKOFF_START_MS;
  connectWebSocket();
}

export function requestConnectToHost(targetSessionId: string, onSettled?: (connected: boolean) => void): void {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'connect', targetSessionId }));
    if (onSettled) pendingConnect = { sessionId: targetSessionId, onSettled };
  } else {
    // WS ainda reconectando: agenda o connect para quando abrir
    pendingConnect = { sessionId: targetSessionId, onSettled };
  }
}

// Desconecta do host (não fecha o player no host) e renova a sessão WS imediatamente
export function disconnectFromHost(): void {
  remoteControlState.connectedTo = null;
  previousConnectedTo = null; // desconexão intencional — não auto-reconectar
  pendingConnect = null;
  remoteControlState.role = 'host';
  remoteControlState.hostState = {};
  notify();
  if (socket) {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    const staleSocket = socket;
    socket = null;
    remoteControlState.sessionId = null;
    remoteControlState.socketConnected = false;
    notify();
    staleSocket.onclose = null; // impede que o onclose agende reconexão com backoff
    staleSocket.close();
    connectWebSocket();
  }
}

export function persistRemoteSubtitleChoice(lang: string): void {
  savePreferences({ subLang: lang });
}

export function persistRemoteAudioChoice(lang: string): void {
  savePreferences({ audioLang: lang });
}
