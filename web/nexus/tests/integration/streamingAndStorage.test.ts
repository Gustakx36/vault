import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { APP_BASE_URL, VAULT_STORAGE_HOST_DIR, authorizedFetch, loginAsAdmin } from './testEnvironment';

const PROBE_EXPECTED_BYTES = 1.5 * 1024 * 1024;

let adminToken: string;

beforeAll(async () => {
  adminToken = await loginAsAdmin();
});

describe('GET /probe', () => {
  it('retorna exatamente 1.5MB incompressíveis sem cache', async () => {
    const response = await fetch(`${APP_BASE_URL}/probe`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const payload = await response.arrayBuffer();
    expect(payload.byteLength).toBe(PROBE_EXPECTED_BYTES);
  });
});

describe('GET /poster e /backdrop (cache no storage Vault/posters)', () => {
  it('serve o poster migrado como image/jpeg com ETag e 304 condicional', async () => {
    const items = await (await authorizedFetch(adminToken, '/admin/library')).json();
    const withPoster = items.find((item: { poster: string | null }) => item.poster);
    expect(withPoster).toBeTruthy();

    const posterResponse = await fetch(`${APP_BASE_URL}${withPoster.poster}`);
    expect(posterResponse.status).toBe(200);
    expect(posterResponse.headers.get('content-type')).toBe('image/jpeg');
    const etag = posterResponse.headers.get('etag');
    expect(etag).toBeTruthy();
    const imageBytes = await posterResponse.arrayBuffer();
    expect(imageBytes.byteLength).toBeGreaterThan(1000);

    const conditional = await fetch(`${APP_BASE_URL}${withPoster.poster}`, {
      headers: { 'If-None-Match': etag! },
    });
    expect(conditional.status).toBe(304);
  });

  it('key inexistente → 404', async () => {
    const response = await fetch(`${APP_BASE_URL}/poster?key=filme:__nao-existe__`);
    expect(response.status).toBe(404);
  });
});

describe('GET /stream/:type/* (NAS real, Range requests)', () => {
  it('sem token → 401; range parcial → 206 com Content-Range; if-none-match → 304', async () => {
    const items = await (await authorizedFetch(adminToken, '/admin/library')).json();
    const normalItem = items.find(
      (item: { item_key: string }) =>
        item.item_key && !String(item.item_key).includes('HLS'),
    );
    const episodes = await (
      await authorizedFetch(adminToken, `/admin/library/episodes?item_key=${encodeURIComponent(normalItem.item_key)}`)
    ).json();
    const episodeUrl: string = episodes.length ? episodes[0].url : '';
    const streamPath = episodeUrl || (await firstMovieUrl());
    if (!streamPath.startsWith('/stream/') || streamPath.endsWith('.m3u8')) return;

    const unauthorized = await fetch(`${APP_BASE_URL}${streamPath}`);
    expect(unauthorized.status).toBe(401);

    const partial = await fetch(`${APP_BASE_URL}${streamPath}?token=${encodeURIComponent(adminToken)}`, {
      headers: { Range: 'bytes=0-99' },
    });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-length')).toBe('100');
    expect(partial.headers.get('content-range')).toMatch(/^bytes 0-99\/\d+$/);
    expect(partial.headers.get('accept-ranges')).toBe('bytes');
    const etag = partial.headers.get('etag');
    expect(etag).toBeTruthy();
    const bytes = await partial.arrayBuffer();
    expect(bytes.byteLength).toBe(100);

    const conditional = await fetch(`${APP_BASE_URL}${streamPath}?token=${encodeURIComponent(adminToken)}`, {
      headers: { 'If-None-Match': etag! },
    });
    expect(conditional.status).toBe(304);
  });

  it('path traversal é bloqueado com 400/403', async () => {
    const response = await fetch(
      `${APP_BASE_URL}/stream/filme/..%2F..%2F..%2Fetc%2Fpasswd?token=${encodeURIComponent(adminToken)}`,
    );
    expect([400, 403, 404]).toContain(response.status);
  });

  async function firstMovieUrl(): Promise<string> {
    const events = await fetch(`${APP_BASE_URL}/api/library?token=${encodeURIComponent(adminToken)}`).then((response) =>
      response.text(),
    );
    const basicMatch = events.match(/^event: basic\ndata: (.+)$/m);
    if (!basicMatch) return '';
    const library = JSON.parse(basicMatch[1]) as Record<string, Array<{ url: string }>>;
    return Object.values(library).flat()[0]?.url || '';
  }
});

describe('Storage no SFTPGo (Home > Vault)', () => {
  it('pastas da aplicação existem e têm os arquivos migrados', () => {
    const postersDir = path.join(VAULT_STORAGE_HOST_DIR, 'posters');
    const filesDir = path.join(VAULT_STORAGE_HOST_DIR, 'files');
    expect(fs.statSync(postersDir).isDirectory()).toBe(true);
    expect(fs.statSync(filesDir).isDirectory()).toBe(true);
    expect(fs.readdirSync(postersDir).some((name) => name.endsWith('-imagem.img'))).toBe(true);
  });

});

describe('GET /download/app (ponte do APK antigo para a loja app.cutwise.site)', () => {
  it('logado → redireciona para o APK da loja', async () => {
    const response = await authorizedFetch(adminToken, '/download/app', { redirect: 'manual' });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toMatch(/^https:\/\/app\.cutwise\.site\/vault\/download\/mobile\//);
  });

  it('sem token → 401', async () => {
    const response = await fetch(`${APP_BASE_URL}/download/app`);
    expect(response.status).toBe(401);
  });
});
