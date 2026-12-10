import { describe, expect, it } from 'vitest';
import { ADMIN_PASSWORD, ADMIN_USERNAME, APP_BASE_URL, authorizedFetch, loginAsAdmin, uniqueUsername } from './testEnvironment';

describe('POST /auth/login', () => {
  it('autentica o admin e retorna token + role', async () => {
    const response = await fetch(`${APP_BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD }),
    });
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.token).toBeTruthy();
    expect(payload.username).toBe(ADMIN_USERNAME);
    expect(payload.role).toBe('admin');
  });

  it('rejeita senha errada com 401 e mensagem original', async () => {
    const response = await fetch(`${APP_BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: ADMIN_USERNAME, password: 'senha-incorreta' }),
    });
    expect(response.status).toBe(401);
    expect((await response.json()).error).toBe('Usuário ou senha incorretos');
  });

  it('rejeita payload incompleto com 400', async () => {
    const response = await fetch(`${APP_BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: ADMIN_USERNAME }),
    });
    expect(response.status).toBe(400);
  });
});

describe('POST /auth/register', () => {
  it('cria usuário sem acessos, rejeita duplicado com 409 e senha curta com 400', async () => {
    const username = uniqueUsername('reg');

    const created = await fetch(`${APP_BASE_URL}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'senha1234' }),
    });
    expect(created.status).toBe(200);
    const payload = await created.json();
    expect(payload.role).toBe('user');
    expect(payload.token).toBeTruthy();

    const duplicated = await fetch(`${APP_BASE_URL}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'senha1234' }),
    });
    expect(duplicated.status).toBe(409);

    const shortPassword = await fetch(`${APP_BASE_URL}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: uniqueUsername('curto'), password: '123' }),
    });
    expect(shortPassword.status).toBe(400);

    const adminToken = await loginAsAdmin();
    const users = await (await authorizedFetch(adminToken, '/admin/users')).json();
    const createdUser = users.find((user: { username: string }) => user.username === username);
    expect(createdUser).toBeTruthy();
    expect(createdUser.folders).toEqual([]);
    await authorizedFetch(adminToken, `/admin/users/${createdUser.id}`, { method: 'DELETE' });
  });
});

describe('autorização', () => {
  it('rota protegida sem token → 401', async () => {
    const response = await fetch(`${APP_BASE_URL}/api/progress`);
    expect(response.status).toBe(401);
  });

  it('rota admin com usuário comum → 403', async () => {
    const username = uniqueUsername('comum');
    const registered = await fetch(`${APP_BASE_URL}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'senha1234' }),
    });
    const { token } = await registered.json();
    const forbidden = await authorizedFetch(token, '/admin/users');
    expect(forbidden.status).toBe(403);

    const adminToken = await loginAsAdmin();
    const users = await (await authorizedFetch(adminToken, '/admin/users')).json();
    const createdUser = users.find((user: { username: string }) => user.username === username);
    if (createdUser) await authorizedFetch(adminToken, `/admin/users/${createdUser.id}`, { method: 'DELETE' });
  });
});
