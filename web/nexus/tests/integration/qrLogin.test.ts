import { describe, expect, it } from 'vitest';
import { APP_BASE_URL, authorizedFetch, loginAsAdmin } from './testEnvironment';

async function createQrSession(): Promise<{ qr_id: string; device_secret: string; expires_in: number }> {
  const response = await fetch(`${APP_BASE_URL}/auth/qr/create`, { method: 'POST' });
  expect(response.status).toBe(200);
  return response.json();
}

async function pollQrStatus(qrId: string, deviceSecret: string) {
  const response = await fetch(
    `${APP_BASE_URL}/auth/qr/status?qr_id=${encodeURIComponent(qrId)}&device_secret=${encodeURIComponent(deviceSecret)}`,
  );
  expect(response.status).toBe(200);
  return response.json();
}

describe('POST /auth/qr/create', () => {
  it('cria sessão pendente com id, segredo e validade', async () => {
    const session = await createQrSession();
    expect(session.qr_id).toBeTruthy();
    expect(session.device_secret).toHaveLength(64);
    expect(session.expires_in).toBe(300);

    const info = await (await fetch(`${APP_BASE_URL}/auth/qr/info?qr_id=${session.qr_id}`)).json();
    expect(info.status).toBe('pending');
  });
});

describe('GET /auth/qr/status', () => {
  it('pendente antes da aprovação; segredo errado → expired (não vaza estado)', async () => {
    const session = await createQrSession();

    const pending = await pollQrStatus(session.qr_id, session.device_secret);
    expect(pending.status).toBe('pending');
    expect(pending.token).toBeUndefined();

    const wrongSecret = await pollQrStatus(session.qr_id, 'a'.repeat(64));
    expect(wrongSecret.status).toBe('expired');

    const unknownId = await pollQrStatus('id-inexistente', session.device_secret);
    expect(unknownId.status).toBe('expired');
  });
});

describe('POST /auth/qr/approve → status entrega token uma única vez', () => {
  it('fluxo completo: aprovar autenticado, tela do QR recebe token válido, sessão queimada', async () => {
    const adminToken = await loginAsAdmin();
    const session = await createQrSession();

    const approved = await authorizedFetch(adminToken, '/auth/qr/approve', {
      method: 'POST',
      body: { qr_id: session.qr_id },
    });
    expect(approved.status).toBe(200);

    const delivered = await pollQrStatus(session.qr_id, session.device_secret);
    expect(delivered.status).toBe('approved');
    expect(delivered.token).toBeTruthy();
    expect(delivered.username).toBe('admin');
    expect(delivered.role).toBe('admin');

    const tokenWorks = await authorizedFetch(delivered.token, '/api/prefs');
    expect(tokenWorks.status).toBe(200);

    const afterBurn = await pollQrStatus(session.qr_id, session.device_secret);
    expect(afterBurn.status).toBe('expired');

    const infoAfterBurn = await (await fetch(`${APP_BASE_URL}/auth/qr/info?qr_id=${session.qr_id}`)).json();
    expect(infoAfterBurn.status).toBe('expired');
  });

  it('aprovação sem autenticação → 401; qr_id inexistente → 404; reaprovação → 404', async () => {
    const adminToken = await loginAsAdmin();

    const unauthorized = await fetch(`${APP_BASE_URL}/auth/qr/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ qr_id: 'qualquer' }),
    });
    expect(unauthorized.status).toBe(401);

    const unknownId = await authorizedFetch(adminToken, '/auth/qr/approve', {
      method: 'POST',
      body: { qr_id: 'id-inexistente' },
    });
    expect(unknownId.status).toBe(404);

    const session = await createQrSession();
    await authorizedFetch(adminToken, '/auth/qr/approve', { method: 'POST', body: { qr_id: session.qr_id } });
    const reapproved = await authorizedFetch(adminToken, '/auth/qr/approve', {
      method: 'POST',
      body: { qr_id: session.qr_id },
    });
    expect(reapproved.status).toBe(404);
  });
});

describe('página /qr/:id', () => {
  it('serve a tela de confirmação para o celular', async () => {
    const session = await createQrSession();
    const page = await fetch(`${APP_BASE_URL}/qr/${session.qr_id}`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
  });
});
