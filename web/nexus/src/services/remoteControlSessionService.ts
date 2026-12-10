// 'app' = app React Native (UA "VaultApp"), 'desktop' = app Tauri (UA "VaultDesktop"),
// 'web' = navegador comum — controle remoto de host web não é suportado.
export type RemoteSessionPlatform = 'app' | 'desktop' | 'web';

export interface RemoteControlSession {
  userId: number;
  sessionId: string;
  // Identidade persistente do dispositivo (enviada no auth). Reconexão do mesmo
  // aparelho substitui a sessão anterior em vez de duplicá-la. null = cliente antigo.
  deviceId: string | null;
  socket: { readyState: number; send: (data: string) => void };
  role: 'host' | 'controller';
  deviceHint: string;
  platform: RemoteSessionPlatform;
  lastSeen: number;
  connectedTo: string | null;
  playing: boolean;
}

export interface HostSessionSummary {
  sessionId: string;
  deviceHint: string;
  platform: RemoteSessionPlatform;
  lastSeen: number;
  playing: boolean;
}

// Estado 100% em memória — compartilhado entre o WS server e as rotas HTTP
// via globalThis (o custom server e os route handlers rodam no mesmo processo).
const globalForSessions = globalThis as unknown as { remoteControlSessions?: Map<string, RemoteControlSession> };

export function getRemoteControlSessions(): Map<string, RemoteControlSession> {
  if (!globalForSessions.remoteControlSessions) globalForSessions.remoteControlSessions = new Map();
  return globalForSessions.remoteControlSessions;
}

export function listHostSessionsForUser(userId: number): HostSessionSummary[] {
  const summaries: HostSessionSummary[] = [];
  for (const session of getRemoteControlSessions().values()) {
    if (session.userId === userId && session.role === 'host') {
      summaries.push({
        sessionId: session.sessionId,
        deviceHint: session.deviceHint,
        platform: session.platform,
        lastSeen: session.lastSeen,
        playing: session.playing || false,
      });
    }
  }
  return summaries;
}

export function describeDeviceFromUserAgent(userAgent: string | undefined): string {
  if (!userAgent) return 'Desconhecido';
  if (/mobile|android|iphone|ipad/i.test(userAgent)) return 'Celular';
  if (/smart-tv|tv|webos|tizen|android tv/i.test(userAgent)) return 'TV';
  return 'PC / Browser';
}

export function platformFromUserAgent(userAgent: string | undefined): RemoteSessionPlatform {
  if (userAgent && /vaultapp/i.test(userAgent)) return 'app';
  if (userAgent && /vaultdesktop/i.test(userAgent)) return 'desktop';
  return 'web';
}
