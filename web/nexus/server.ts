import { loadEnvConfig } from '@next/env';

loadEnvConfig(process.cwd());

import http from 'http';
import crypto from 'crypto';
import next from 'next';
import { parse } from 'url';
import { WebSocketServer, type WebSocket } from 'ws';
import { SERVER_CONFIG } from './src/constants/serverConfig';
import { verifyAuthToken } from './src/services/authService';
import {
  describeDeviceFromUserAgent,
  getRemoteControlSessions,
  platformFromUserAgent,
  type RemoteControlSession,
} from './src/services/remoteControlSessionService';
import { runStartupTasks } from './src/services/startupService';

const WS_AUTH_TIMEOUT_MS = 5000;
const WS_PING_INTERVAL_MS = 20000;
// Clientes mandam ping a cada 20s e toda mensagem atualiza lastSeen — sessão sem
// mensagem há mais de 60s é zumbi que escapou do dedup por deviceId.
const WS_SESSION_IDLE_TIMEOUT_MS = 60000;

const isDevelopment = process.env.NODE_ENV !== 'production';
const nextApp = next({ dev: isDevelopment });
const handleNextRequest = nextApp.getRequestHandler();

interface TrackedWebSocket extends WebSocket {
  isAlive?: boolean;
}

function sendJson(socket: WebSocket, payload: unknown): void {
  try {
    if (socket.readyState === 1) socket.send(JSON.stringify(payload));
  } catch {
    // socket fechado no meio do envio — ignorado
  }
}

function attachRemoteControlWebSocket(httpServer: http.Server): void {
  const sessions = getRemoteControlSessions();
  const websocketServer = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request, socket, head) => {
    const { pathname } = parse(request.url || '');
    if (pathname === '/ws') {
      websocketServer.handleUpgrade(request, socket, head, (webSocket) =>
        websocketServer.emit('connection', webSocket, request),
      );
    } else if (pathname?.startsWith('/_next')) {
      // HMR do Next em dev usa upgrade próprio — delega
      nextApp.getUpgradeHandler()(request, socket, head);
    } else {
      socket.destroy();
    }
  });

  websocketServer.on('connection', (webSocket: TrackedWebSocket, request) => {
    let session: RemoteControlSession | null = null;

    // Auth obrigatória em até 5s
    const authTimer = setTimeout(() => {
      if (!session) webSocket.close(4001, 'Auth timeout');
    }, WS_AUTH_TIMEOUT_MS);

    webSocket.isAlive = true;
    webSocket.on('pong', () => {
      webSocket.isAlive = true;
    });

    webSocket.on('message', (rawMessage) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(String(rawMessage));
      } catch {
        return;
      }

      // ── Auth ──────────────────────────────────────────────────────────────
      if (message.type === 'auth') {
        clearTimeout(authTimer);
        const decoded = verifyAuthToken(String(message.token || ''));
        if (!decoded) {
          webSocket.close(4002, 'Invalid token');
          return;
        }

        const deviceId =
          typeof message.deviceId === 'string' && message.deviceId ? message.deviceId.slice(0, 64) : null;

        // Mesmo usuário + mesmo deviceId = mesmo aparelho reconectando (reload, restart,
        // troca de rede): derruba a sessão anterior em vez de deixá-la duplicada na lista.
        if (deviceId) {
          for (const previous of [...sessions.values()]) {
            if (previous.userId === decoded.id && previous.deviceId === deviceId) {
              // deletar do Map ANTES do close(): o /api/sessions fica consistente na hora,
              // e o listener 'close' do socket antigo ainda dispara e cuida das notificações
              // (host_closed para controllers pendurados nele + sessions_update).
              sessions.delete(previous.sessionId);
              try {
                (previous.socket as WebSocket).close(4003, 'Replaced by same device');
              } catch {
                // socket já morto — remover do Map basta
              }
            }
          }
        }

        const sessionId = crypto.randomUUID();
        const deviceHint = describeDeviceFromUserAgent(request.headers['user-agent']);
        session = {
          userId: decoded.id,
          sessionId,
          deviceId,
          socket: webSocket,
          role: 'host',
          deviceHint,
          platform: platformFromUserAgent(request.headers['user-agent']),
          lastSeen: Date.now(),
          connectedTo: null,
          playing: false,
        };
        sessions.set(sessionId, session);
        sendJson(webSocket, { type: 'session_id', sessionId });
        // Avisa outras sessões do mesmo usuário que há um novo dispositivo
        let notifiedCount = 0;
        for (const otherSession of sessions.values()) {
          if (otherSession.userId === decoded.id && otherSession.sessionId !== sessionId) {
            sendJson(otherSession.socket as WebSocket, { type: 'sessions_update' });
            notifiedCount++;
          }
        }
        console.log(
          `[WS] auth ok: uid=${decoded.id} hint="${deviceHint}" sid=${sessionId.slice(0, 8)} — notified ${notifiedCount} session(s), total sessions=${sessions.size}`,
        );
        return;
      }

      if (!session) return; // mensagens antes do auth são ignoradas
      session.lastSeen = Date.now();

      // ── Conectar como controller a um host ────────────────────────────────
      if (message.type === 'connect') {
        const host = sessions.get(String(message.targetSessionId || ''));
        if (!host || host.userId !== session.userId || host.role !== 'host') {
          sendJson(webSocket, { type: 'error', message: 'Sessão não encontrada' });
          return;
        }
        session.role = 'controller';
        session.connectedTo = host.sessionId;
        sendJson(webSocket, { type: 'connected', hostSessionId: host.sessionId });
        // Pede estado imediato ao host
        sendJson(host.socket as WebSocket, { type: 'cmd', cmd: 'get_state', payload: {} });
        return;
      }

      // ── Comando controller → host ─────────────────────────────────────────
      if (message.type === 'cmd' && session.role === 'controller') {
        const host = sessions.get(session.connectedTo || '');
        if (host) sendJson(host.socket as WebSocket, { type: 'cmd', cmd: message.cmd, payload: message.payload || {} });
        return;
      }

      // ── Estado host → todos os controllers vinculados ─────────────────────
      if (message.type === 'state' && session.role === 'host') {
        session.playing = Boolean(message.playing);
        for (const otherSession of sessions.values()) {
          if (otherSession.role === 'controller' && otherSession.connectedTo === session.sessionId) {
            sendJson(otherSession.socket as WebSocket, { type: 'state', ...message });
          }
        }
        return;
      }
    });

    webSocket.on('close', () => {
      clearTimeout(authTimer);
      if (!session) return;
      // Notifica controllers que perderam o host
      if (session.role === 'host') {
        for (const otherSession of sessions.values()) {
          if (otherSession.role === 'controller' && otherSession.connectedTo === session.sessionId) {
            sendJson(otherSession.socket as WebSocket, { type: 'host_closed' });
            otherSession.connectedTo = null;
          }
        }
      }
      sessions.delete(session.sessionId);
      // Avisa sessões restantes do mesmo usuário que um dispositivo saiu
      for (const otherSession of sessions.values()) {
        if (otherSession.userId === session.userId) {
          sendJson(otherSession.socket as WebSocket, { type: 'sessions_update' });
        }
      }
    });
  });

  // Ping periódico para detectar conexões zumbi
  const pingInterval = setInterval(() => {
    for (const session of [...sessions.values()]) {
      const socket = session.socket as TrackedWebSocket;
      if (Date.now() - session.lastSeen > WS_SESSION_IDLE_TIMEOUT_MS) {
        // Remove do Map antes do close: o listener 'close' cuida das notificações.
        sessions.delete(session.sessionId);
        try {
          socket.close?.(4004, 'Session idle timeout');
        } catch {
          // socket já morto
        }
        continue;
      }
      if (!socket.isAlive) {
        socket.terminate?.();
        continue;
      }
      socket.isAlive = false;
      socket.ping?.();
    }
  }, WS_PING_INTERVAL_MS);
  websocketServer.on('close', () => clearInterval(pingInterval));
}

async function startServer(): Promise<void> {
  await nextApp.prepare();

  const httpServer = http.createServer((request, response) => {
    handleNextRequest(request, response, parse(request.url || '', true));
  });

  attachRemoteControlWebSocket(httpServer);
  runStartupTasks();

  httpServer.listen(SERVER_CONFIG.port, () => {
    console.log(`Servidor rodando em http://localhost:${SERVER_CONFIG.port}`);
    console.log(`Mídia em: ${SERVER_CONFIG.mediaRoot}`);
  });
}

startServer().catch((error) => {
  console.error('Falha ao iniciar o servidor:', error);
  process.exit(1);
});
