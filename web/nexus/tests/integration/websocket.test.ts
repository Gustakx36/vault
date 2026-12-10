import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { APP_BASE_URL, authorizedFetch, loginAsAdmin } from './testEnvironment';

const WS_BASE_URL = APP_BASE_URL.replace('http://', 'ws://');
const WS_MESSAGE_TIMEOUT_MS = 10000;

function waitForMessage(socket: WebSocket, predicate: (message: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('timeout aguardando mensagem WS')), WS_MESSAGE_TIMEOUT_MS);
    socket.on('message', (raw) => {
      const message = JSON.parse(String(raw));
      if (predicate(message)) {
        clearTimeout(timeout);
        resolve(message);
      }
    });
    socket.on('error', reject);
  });
}

function openSocket(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${WS_BASE_URL}/ws`);
    socket.on('open', () => resolve(socket));
    socket.on('error', reject);
  });
}

describe('WebSocket /ws (controle remoto)', () => {
  it('autentica com token, recebe session_id e aparece em /api/sessions', async () => {
    const adminToken = await loginAsAdmin();
    const socket = await openSocket();
    socket.send(JSON.stringify({ type: 'auth', token: adminToken }));
    const sessionMessage = await waitForMessage(socket, (message) => message.type === 'session_id');
    const sessionId = String(sessionMessage.sessionId);
    expect(sessionId.length).toBeGreaterThan(8);

    const sessions = await (await authorizedFetch(adminToken, '/api/sessions')).json();
    const registered = sessions.find((session: { sessionId: string }) => session.sessionId === sessionId);
    expect(registered).toBeTruthy();
    expect(registered.playing).toBe(false);
    expect(registered.deviceHint).toBeTruthy();

    socket.close();
    await new Promise((resolve) => socket.on('close', resolve));

    const sessionsAfterClose = await (await authorizedFetch(adminToken, '/api/sessions')).json();
    expect(sessionsAfterClose.find((session: { sessionId: string }) => session.sessionId === sessionId)).toBeUndefined();
  });

  it('token inválido → fecha com código 4002', async () => {
    const socket = await openSocket();
    socket.send(JSON.stringify({ type: 'auth', token: 'token-invalido' }));
    const closeCode = await new Promise<number>((resolve) => socket.on('close', (code) => resolve(code)));
    expect(closeCode).toBe(4002);
  });

  it('controller conecta ao host, envia cmd e recebe state de volta', async () => {
    const adminToken = await loginAsAdmin();

    const hostSocket = await openSocket();
    hostSocket.send(JSON.stringify({ type: 'auth', token: adminToken }));
    const hostSession = await waitForMessage(hostSocket, (message) => message.type === 'session_id');

    const controllerSocket = await openSocket();
    controllerSocket.send(JSON.stringify({ type: 'auth', token: adminToken }));
    await waitForMessage(controllerSocket, (message) => message.type === 'session_id');

    const hostReceivesGetState = waitForMessage(
      hostSocket,
      (message) => message.type === 'cmd' && message.cmd === 'get_state',
    );
    controllerSocket.send(JSON.stringify({ type: 'connect', targetSessionId: hostSession.sessionId }));
    const connected = await waitForMessage(controllerSocket, (message) => message.type === 'connected');
    expect(connected.hostSessionId).toBe(hostSession.sessionId);
    await hostReceivesGetState;

    const controllerReceivesState = waitForMessage(controllerSocket, (message) => message.type === 'state');
    hostSocket.send(JSON.stringify({ type: 'state', playing: true, position: 42, duration: 100 }));
    const state = await controllerReceivesState;
    expect(state.playing).toBe(true);
    expect(state.position).toBe(42);

    const sessions = await (await authorizedFetch(adminToken, '/api/sessions')).json();
    const hostListed = sessions.find((session: { sessionId: string }) => session.sessionId === hostSession.sessionId);
    expect(hostListed.playing).toBe(true);

    const controllerNotified = waitForMessage(controllerSocket, (message) => message.type === 'host_closed');
    hostSocket.close();
    await controllerNotified;

    controllerSocket.close();
  });
});
