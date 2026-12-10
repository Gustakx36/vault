import fs from 'fs';
import path from 'path';

function loadDotEnv(): Record<string, string> {
  const envPath = path.resolve(__dirname, '../../.env');
  const variables: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return variables;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match) variables[match[1]] = match[2];
  }
  return variables;
}

const dotEnv = loadDotEnv();

export const APP_BASE_URL = `http://localhost:${dotEnv.APP_HOST_PORT || '3002'}`;
export const ADMIN_USERNAME = dotEnv.ADMIN_USER || 'admin';
export const ADMIN_PASSWORD = dotEnv.ADMIN_PASS || '';
// Pasta do host montada no container como STORAGE_ROOT (Home > Vault do SFTPGo)
export const VAULT_STORAGE_HOST_DIR = dotEnv.VAULT_STORAGE_HOST_DIR || '/mnt/storagebox/sftpgo/gustavo/Vault';

export async function loginAs(username: string, password: string): Promise<string> {
  const response = await fetch(`${APP_BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (!response.ok) throw new Error(`login falhou (${response.status}) para ${username}`);
  const payload = await response.json();
  return payload.token;
}

export async function loginAsAdmin(): Promise<string> {
  return loginAs(ADMIN_USERNAME, ADMIN_PASSWORD);
}

export function authorizedFetch(token: string, url: string, options: Omit<RequestInit, 'body'> & { body?: unknown } = {}) {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
    Authorization: `Bearer ${token}`,
  };
  let body = options.body as BodyInit | undefined;
  if (options.body && typeof options.body === 'object') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  return fetch(`${APP_BASE_URL}${url}`, { ...options, headers, body });
}

export function uniqueUsername(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}
