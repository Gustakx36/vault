import { beforeAll, describe, expect, it } from 'vitest';
import { authorizedFetch, loginAsAdmin } from './testEnvironment';

let adminToken: string;
const TEST_EPISODE_URL = `/stream/filme/__teste-integracao__/video-${Date.now()}.mp4`;

beforeAll(async () => {
  adminToken = await loginAsAdmin();
});

describe('/api/progress', () => {
  it('POST grava, GET retorna mapa por episode_url, DELETE remove', async () => {
    const saved = await authorizedFetch(adminToken, '/api/progress', {
      method: 'POST',
      body: {
        item_key: 'filme:__teste-integracao__',
        item_title: 'Teste Integração',
        item_type: 'filme',
        item_poster: null,
        episode_url: TEST_EPISODE_URL,
        episode_name: 'Teste',
        position: 120.5,
        duration: 3600,
      },
    });
    expect(saved.status).toBe(200);
    expect((await saved.json()).ok).toBe(true);

    const progressMap = await (await authorizedFetch(adminToken, '/api/progress')).json();
    expect(progressMap[TEST_EPISODE_URL]).toEqual({ position: 120.5, duration: 3600 });

    const deleted = await authorizedFetch(adminToken, '/api/progress', {
      method: 'DELETE',
      body: { item_key: 'filme:__teste-integracao__', episode_url: TEST_EPISODE_URL },
    });
    expect(deleted.status).toBe(200);

    const afterDelete = await (await authorizedFetch(adminToken, '/api/progress')).json();
    expect(afterDelete[TEST_EPISODE_URL]).toBeUndefined();
  });

  it('POST sem episode_url → 400', async () => {
    const response = await authorizedFetch(adminToken, '/api/progress', {
      method: 'POST',
      body: { item_key: 'x' },
    });
    expect(response.status).toBe(400);
  });
});

describe('/api/progress/batch', () => {
  it('grava vários episódios em uma transação e DELETE por item_key limpa todos', async () => {
    const batchUrls = [1, 2, 3].map((index) => `${TEST_EPISODE_URL}-batch-${index}`);
    const batchResponse = await authorizedFetch(adminToken, '/api/progress/batch', {
      method: 'POST',
      body: {
        items: batchUrls.map((episodeUrl, index) => ({
          item_key: 'serie:__teste-batch__',
          item_title: 'Batch',
          item_type: 'serie',
          episode_url: episodeUrl,
          episode_name: `Ep ${index + 1}`,
          position: 100,
          duration: 100,
        })),
      },
    });
    expect(batchResponse.status).toBe(200);

    const progressMap = await (await authorizedFetch(adminToken, '/api/progress')).json();
    for (const episodeUrl of batchUrls) expect(progressMap[episodeUrl]).toEqual({ position: 100, duration: 100 });

    await authorizedFetch(adminToken, '/api/progress', {
      method: 'DELETE',
      body: { item_key: 'serie:__teste-batch__' },
    });
    const afterDelete = await (await authorizedFetch(adminToken, '/api/progress')).json();
    for (const episodeUrl of batchUrls) expect(afterDelete[episodeUrl]).toBeUndefined();
  });

  it('items ausente → 400', async () => {
    const response = await authorizedFetch(adminToken, '/api/progress/batch', { method: 'POST', body: {} });
    expect(response.status).toBe(400);
  });
});

describe('/api/prefs', () => {
  it('PUT faz merge parcial e GET devolve o acumulado', async () => {
    const firstPatch = await authorizedFetch(adminToken, '/api/prefs', {
      method: 'PUT',
      body: { subColor: '#ffffff', subSize: 2.0 },
    });
    expect(firstPatch.status).toBe(200);

    const secondPatch = await authorizedFetch(adminToken, '/api/prefs', { method: 'PUT', body: { subLang: 'por' } });
    const merged = await secondPatch.json();
    expect(merged.subColor).toBe('#ffffff');
    expect(merged.subSize).toBe(2.0);
    expect(merged.subLang).toBe('por');

    const fetched = await (await authorizedFetch(adminToken, '/api/prefs')).json();
    expect(fetched.subColor).toBe('#ffffff');
    expect(fetched.subLang).toBe('por');
  });

  it('PUT com payload não-objeto → 400', async () => {
    const response = await authorizedFetch(adminToken, '/api/prefs', { method: 'PUT', body: [1, 2] });
    expect(response.status).toBe(400);
  });
});

describe('/history (aliases do watch_progress)', () => {
  it('POST grava via contrato videoId/progress e GET devolve no formato da spec', async () => {
    const historyVideoId = `${TEST_EPISODE_URL}-history`;
    const saved = await authorizedFetch(adminToken, '/history', {
      method: 'POST',
      body: { videoId: historyVideoId, folderId: 'filme', progress: 42, itemKey: 'filme:__hist__', itemTitle: 'Hist', duration: 90 },
    });
    expect(saved.status).toBe(200);

    const history = await (await authorizedFetch(adminToken, '/history')).json();
    const entry = history.find((candidate: { videoId: string }) => candidate.videoId === historyVideoId);
    expect(entry).toBeTruthy();
    expect(entry.folderId).toBe('filme');
    expect(entry.progress).toBe(42);

    await authorizedFetch(adminToken, '/api/progress', {
      method: 'DELETE',
      body: { item_key: 'filme:__hist__', episode_url: historyVideoId },
    });
  });
});
