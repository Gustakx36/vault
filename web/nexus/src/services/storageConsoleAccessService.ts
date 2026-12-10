import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { SFTPGO_CONSOLE_CONFIG, STORAGE_CONSOLE_GATE_TOKEN_TTL_SECONDS } from '@/constants/storageConsole';
import { SERVER_CONFIG } from '@/constants/serverConfig';

const GATE_TOKEN_PURPOSE = 'storage-console-gate';

interface GateTokenPayload {
  purpose: string;
  jti: string;
  userId: number;
}

export interface SftpgoSessionCookie {
  name: string;
  value: string;
  path: string;
  maxAgeSeconds: number | undefined;
}

// Tokens de uso único: jti queimado na primeira troca — compartilhado entre
// rotas via globalThis (mesmo processo do custom server).
const globalForGateTokens = globalThis as unknown as { storageGateBurnedTokenIds?: Map<string, number> };

function getBurnedTokenIds(): Map<string, number> {
  if (!globalForGateTokens.storageGateBurnedTokenIds) globalForGateTokens.storageGateBurnedTokenIds = new Map();
  return globalForGateTokens.storageGateBurnedTokenIds;
}

function pruneExpiredBurnedTokenIds(): void {
  const now = Date.now();
  for (const [tokenId, expiresAtMs] of getBurnedTokenIds()) {
    if (expiresAtMs < now) getBurnedTokenIds().delete(tokenId);
  }
}

function parseSetCookie(header: string): SftpgoSessionCookie {
  const [nameValue, ...attributes] = header.split(';').map((part) => part.trim());
  const separator = nameValue.indexOf('=');
  const cookie: SftpgoSessionCookie = {
    name: nameValue.slice(0, separator),
    value: nameValue.slice(separator + 1),
    path: '/',
    maxAgeSeconds: undefined,
  };
  for (const attribute of attributes) {
    const [key, value = ''] = attribute.split('=');
    if (key.toLowerCase() === 'path') cookie.path = value;
    if (key.toLowerCase() === 'max-age') cookie.maxAgeSeconds = Number(value) || undefined;
  }
  return cookie;
}

export const storageConsoleAccessService = {
  // Emitido apenas por admin autenticado; expira em 60s e só pode ser trocado uma vez
  issueGateToken(userId: number): string {
    return jwt.sign({ purpose: GATE_TOKEN_PURPOSE, jti: crypto.randomUUID(), userId } as GateTokenPayload, SERVER_CONFIG.jwtSecret, {
      expiresIn: STORAGE_CONSOLE_GATE_TOKEN_TTL_SECONDS,
    });
  },

  redeemGateToken(token: string): number | null {
    let payload: GateTokenPayload;
    try {
      payload = jwt.verify(token, SERVER_CONFIG.jwtSecret) as GateTokenPayload;
    } catch {
      return null;
    }
    if (payload.purpose !== GATE_TOKEN_PURPOSE || !payload.jti) return null;

    pruneExpiredBurnedTokenIds();
    if (getBurnedTokenIds().has(payload.jti)) return null;
    getBurnedTokenIds().set(payload.jti, Date.now() + STORAGE_CONSOLE_GATE_TOKEN_TTL_SECONDS * 1000);
    return payload.userId;
  },

  isSftpgoLoginConfigured(): boolean {
    return Boolean(SFTPGO_CONSOLE_CONFIG.username && SFTPGO_CONSOLE_CONFIG.password);
  },

  loginPageUrl(): string {
    return `${SFTPGO_CONSOLE_CONFIG.webBaseUrl}/web/client/login`;
  },

  startPageUrl(): string {
    return `${SFTPGO_CONSOLE_CONFIG.webBaseUrl}/web/client/files?path=${encodeURIComponent(SFTPGO_CONSOLE_CONFIG.startPath)}`;
  },

  // Faz o login no web client do SFTPGo como o navegador faria (GET do formulário para
  // pegar o _form_token CSRF → POST das credenciais) e devolve o cookie de sessão (jwt).
  async loginToSftpgo(): Promise<SftpgoSessionCookie> {
    const loginUrl = storageConsoleAccessService.loginPageUrl();
    const signal = AbortSignal.timeout(SFTPGO_CONSOLE_CONFIG.loginTimeoutMs);

    const formResponse = await fetch(loginUrl, { signal, redirect: 'manual' });
    const formHtml = await formResponse.text();
    const formToken = /name="_form_token" value="([^"]+)"/.exec(formHtml)?.[1];
    if (!formToken) throw new Error(`formulário de login do SFTPGo sem _form_token (HTTP ${formResponse.status})`);
    const formCookies = formResponse.headers.getSetCookie().map((header) => header.split(';')[0]).join('; ');

    const loginResponse = await fetch(loginUrl, {
      method: 'POST',
      signal,
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(formCookies ? { Cookie: formCookies } : {}),
      },
      body: new URLSearchParams({
        username: SFTPGO_CONSOLE_CONFIG.username,
        password: SFTPGO_CONSOLE_CONFIG.password,
        _form_token: formToken,
      }),
    });
    await loginResponse.body?.cancel();
    const sessionHeader = loginResponse.headers.getSetCookie().find((header) => header.startsWith('jwt='));
    if (loginResponse.status !== 302 || !sessionHeader) {
      throw new Error(`login no SFTPGo recusado (HTTP ${loginResponse.status}) — confira SFTPGO_CONSOLE_USER/PASSWORD`);
    }
    return parseSetCookie(sessionHeader);
  },
};
