import { beforeAll, describe, expect, it } from 'vitest';
import { APP_BASE_URL, authorizedFetch, loginAsAdmin, uniqueUsername } from './testEnvironment';

let adminToken: string;

beforeAll(async () => {
  adminToken = await loginAsAdmin();
});

interface SseEvent {
  event: string;
  data: unknown;
}

async function readSseEvents(url: string): Promise<SseEvent[]> {
  const response = await fetch(url);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const rawBody = await response.text();
  const events: SseEvent[] = [];
  for (const block of rawBody.split('\n\n')) {
    const eventMatch = block.match(/^event: (.+)$/m);
    const dataMatch = block.match(/^data: (.+)$/m);
    if (eventMatch && dataMatch) events.push({ event: eventMatch[1], data: JSON.parse(dataMatch[1]) });
  }
  return events;
}

describe('GET /api/library (SSE)', () => {
  it('emite cats → basic → meta* → done com a biblioteca migrada', async () => {
    const events = await readSseEvents(`${APP_BASE_URL}/api/library?token=${encodeURIComponent(adminToken)}`);
    const eventNames = events.map((entry) => entry.event);

    expect(eventNames[0]).toBe('cats');
    expect(eventNames[1]).toBe('basic');
    expect(eventNames[eventNames.length - 1]).toBe('done');

    const categories = events[0].data as Array<{ type: string; label: string }>;
    expect(categories.map((category) => category.type)).toEqual(['filme', 'serie', 'anime', 'ghibli', 'animacao', 'disney']);

    const basicLibrary = events[1].data as Record<string, Array<{ key: string; episodes: unknown[] }>>;
    const totalItems = Object.values(basicLibrary).flat().length;
    expect(totalItems).toBeGreaterThan(0);

    const metaEvents = events.filter((entry) => entry.event === 'meta');
    expect(metaEvents.length).toBeGreaterThan(0);
    const firstMeta = metaEvents[0].data as { key: string; meta: { poster: string | null } };
    expect(firstMeta.key).toContain(':');
    if (firstMeta.meta.poster) expect(firstMeta.meta.poster).toMatch(/^\/poster\?key=/);
  });

  it('usuário sem permissões recebe biblioteca vazia (controle de acesso aditivo)', async () => {
    const username = uniqueUsername('semacesso');
    const registered = await fetch(`${APP_BASE_URL}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'senha1234' }),
    });
    const { token } = await registered.json();

    const events = await readSseEvents(`${APP_BASE_URL}/api/library?token=${encodeURIComponent(token)}`);
    const basicLibrary = events.find((entry) => entry.event === 'basic')!.data as Record<string, unknown[]>;
    expect(Object.values(basicLibrary).flat()).toHaveLength(0);

    const users = await (await authorizedFetch(adminToken, '/admin/users')).json();
    const createdUser = users.find((user: { username: string }) => user.username === username);
    if (createdUser) await authorizedFetch(adminToken, `/admin/users/${createdUser.id}`, { method: 'DELETE' });
  });
});

describe('GET /admin/library', () => {
  it('lista os itens migrados com poster servido pelo cache local', async () => {
    const items = await (await authorizedFetch(adminToken, '/admin/library')).json();
    expect(items.length).toBeGreaterThan(0);
    const withPoster = items.find((item: { poster: string | null }) => item.poster);
    expect(withPoster).toBeTruthy();
    expect(withPoster.poster).toMatch(/^\/poster\?key=/);
    expect(withPoster.item_key).toContain(':');
  });
});

describe('GET /admin/library/episodes', () => {
  it('retorna a árvore de episódios de uma série migrada', async () => {
    const items = await (await authorizedFetch(adminToken, '/admin/library')).json();
    const series = items.find((item: { episode_count: number }) => item.episode_count > 1);
    expect(series).toBeTruthy();

    const episodes = await (
      await authorizedFetch(adminToken, `/admin/library/episodes?item_key=${encodeURIComponent(series.item_key)}`)
    ).json();
    expect(episodes.length).toBeGreaterThan(1);
    expect(episodes[0]).toHaveProperty('url');
    expect(episodes[0]).toHaveProperty('name');
    expect(episodes[0]).toHaveProperty('season');
    expect(episodes[0]).toHaveProperty('tmdb_name');
  });

  it('item inexistente → 404', async () => {
    const response = await authorizedFetch(adminToken, '/admin/library/episodes?item_key=filme:__nao-existe__');
    expect(response.status).toBe(404);
  });
});

describe('POST /admin/users/:id/access', () => {
  it('normaliza aliases de pasta e retorna o acesso atualizado', async () => {
    const username = uniqueUsername('acesso');
    await fetch(`${APP_BASE_URL}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'senha1234' }),
    });
    const users = await (await authorizedFetch(adminToken, '/admin/users')).json();
    const createdUser = users.find((user: { username: string }) => user.username === username);

    const updated = await authorizedFetch(adminToken, `/admin/users/${createdUser.id}/access`, {
      method: 'POST',
      body: { folders: ['Filmes', 'anime'], videos: ['serie:Alguma Serie'] },
    });
    expect(updated.status).toBe(200);
    const payload = await updated.json();
    expect(payload.folders.sort()).toEqual(['anime', 'filme']);
    expect(payload.videos).toEqual(['serie:Alguma Serie']);

    await authorizedFetch(adminToken, `/admin/users/${createdUser.id}`, { method: 'DELETE' });
  });
});

describe('GET /api/continue-watching', () => {
  it('retorna progresso parcial de item existente na biblioteca', async () => {
    const items = await (await authorizedFetch(adminToken, '/admin/library')).json();
    const anyItem = items[0];
    const episodeUrl = `/stream/${anyItem.type}/teste-cw-${Date.now()}.mp4`;

    await authorizedFetch(adminToken, '/api/progress', {
      method: 'POST',
      body: {
        item_key: anyItem.item_key,
        item_title: anyItem.title,
        item_type: anyItem.type,
        episode_url: episodeUrl,
        episode_name: 'CW Teste',
        position: 500,
        duration: 1000,
      },
    });

    const continueWatching = await (await authorizedFetch(adminToken, '/api/continue-watching')).json();
    const entry = continueWatching.find((candidate: { episode_url: string }) => candidate.episode_url === episodeUrl);
    expect(entry).toBeTruthy();
    expect(entry.item_key).toBe(anyItem.item_key);

    await authorizedFetch(adminToken, '/api/progress', {
      method: 'DELETE',
      body: { item_key: anyItem.item_key, episode_url: episodeUrl },
    });
  });
});
