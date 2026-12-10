import { describe, expect, it } from 'vitest';

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://test:test@localhost:5432/test';

const { canAccessItem } = await import('@/services/accessControlService');

const baseAccess = { id: 1, username: 'user', role: 'user', folders: [] as string[], videos: [] as string[] };

describe('canAccessItem (aditivo; sem entrada → nega)', () => {
  it('admin acessa tudo', () => {
    expect(canAccessItem({ ...baseAccess, role: 'admin' }, 'filme', 'filme:Qualquer')).toBe(true);
  });

  it('usuário sem permissão é negado', () => {
    expect(canAccessItem(baseAccess, 'filme', 'filme:Duna (2021)')).toBe(false);
  });

  it('acesso por pasta libera todos os itens do tipo', () => {
    const access = { ...baseAccess, folders: ['anime'] };
    expect(canAccessItem(access, 'anime', 'anime:Naruto')).toBe(true);
    expect(canAccessItem(access, 'filme', 'filme:Duna (2021)')).toBe(false);
  });

  it('acesso por vídeo libera apenas o item específico', () => {
    const access = { ...baseAccess, videos: ['filme:Duna (2021)'] };
    expect(canAccessItem(access, 'filme', 'filme:Duna (2021)')).toBe(true);
    expect(canAccessItem(access, 'filme', 'filme:Outro')).toBe(false);
  });
});
