import { beforeAll, describe, expect, it } from 'vitest';
import { APP_BASE_URL, authorizedFetch, loginAsAdmin, uniqueUsername } from './testEnvironment';

let adminToken: string;

beforeAll(async () => {
  adminToken = await loginAsAdmin();
});

describe('POST /admin/storage/console-access', () => {
  it('admin recebe gate_url; sem token → 401; usuário comum → 403', async () => {
    const issued = await authorizedFetch(adminToken, '/admin/storage/console-access', { method: 'POST' });
    expect(issued.status).toBe(200);
    const { gate_url } = await issued.json();
    expect(gate_url).toMatch(/^\/storage-gate\//);

    const unauthorized = await fetch(`${APP_BASE_URL}/admin/storage/console-access`, { method: 'POST' });
    expect(unauthorized.status).toBe(401);

    const username = uniqueUsername('storage');
    const registered = await fetch(`${APP_BASE_URL}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'senha1234' }),
    });
    const { token: userToken } = await registered.json();
    const forbidden = await authorizedFetch(userToken, '/admin/storage/console-access', { method: 'POST' });
    expect(forbidden.status).toBe(403);

    const users = await (await authorizedFetch(adminToken, '/admin/users')).json();
    const createdUser = users.find((user: { username: string }) => user.username === username);
    if (createdUser) await authorizedFetch(adminToken, `/admin/users/${createdUser.id}`, { method: 'DELETE' });
  });
});

describe('GET /storage-gate/:token', () => {
  it('troca válida → 302 para o SFTPGo; reuso do mesmo token → 404', async () => {
    const issued = await authorizedFetch(adminToken, '/admin/storage/console-access', { method: 'POST' });
    const { gate_url } = await issued.json();

    const redeemed = await fetch(`${APP_BASE_URL}${gate_url}`, { redirect: 'manual' });
    expect(redeemed.status).toBe(302);
    const location = redeemed.headers.get('location') || '';
    expect(location).toContain('/share/web/client/');
    // Com SFTPGO_CONSOLE_USER/PASSWORD configurados: sessão já aberta em Home > Vault
    if (location.includes('/web/client/files')) {
      const setCookie = redeemed.headers.get('set-cookie') || '';
      expect(setCookie).toContain('jwt=');
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('Path=/share/web/client');
    }

    const reused = await fetch(`${APP_BASE_URL}${gate_url}`, { redirect: 'manual' });
    expect(reused.status).toBe(404);
  });

  it('token inventado → 404', async () => {
    const response = await fetch(`${APP_BASE_URL}/storage-gate/token-invalido`, { redirect: 'manual' });
    expect(response.status).toBe(404);
  });
});
