import { describe, expect, it } from 'vitest';
import {
  CATEGORIES,
  CATEGORY_FOLDER_BY_TYPE,
  FOLDER_ALIASES,
  categoriesMetadata,
  emptyLibraryByType,
  isSeriesCategory,
  isSeriesItem,
} from '@/constants/categories';

describe('CATEGORIES (fonte única)', () => {
  it('mantém as 6 categorias do app original na mesma ordem', () => {
    expect(CATEGORIES.map((category) => category.type)).toEqual([
      'filme',
      'serie',
      'anime',
      'ghibli',
      'animacao',
      'disney',
    ]);
  });

  it('deriva kind corretamente: serie/anime são séries, o resto é filme', () => {
    expect(isSeriesCategory('serie')).toBe(true);
    expect(isSeriesCategory('anime')).toBe(true);
    expect(isSeriesCategory('filme')).toBe(false);
    expect(isSeriesCategory('ghibli')).toBe(false);
  });

  it('FOLDER_ALIASES aceita type e nome de pasta em lowercase', () => {
    expect(FOLDER_ALIASES['filme']).toBe('filme');
    expect(FOLDER_ALIASES['filmes']).toBe('filme');
    expect(FOLDER_ALIASES['series']).toBe('serie');
    expect(FOLDER_ALIASES['animes']).toBe('anime');
  });

  it('mapeia type → pasta do storage', () => {
    expect(CATEGORY_FOLDER_BY_TYPE['serie']).toBe('Series');
    expect(CATEGORY_FOLDER_BY_TYPE['ghibli']).toBe('Ghibli');
  });

  it('emptyLibraryByType gera um array vazio por categoria', () => {
    const library = emptyLibraryByType<number>();
    expect(Object.keys(library)).toHaveLength(CATEGORIES.length);
    expect(library['anime']).toEqual([]);
  });

  it('categoriesMetadata expõe apenas type e label (payload do SSE cats)', () => {
    expect(categoriesMetadata()[0]).toEqual({ type: 'filme', label: 'Filmes' });
  });

  it('isSeriesItem: kind movie/series é fixo, independente dos episódios', () => {
    expect(isSeriesItem('filme', [{ season: 'Temporada 1' }, { season: 'Temporada 1' }])).toBe(false);
    expect(isSeriesItem('serie', [])).toBe(true);
  });

  it('isSeriesItem: categoria "mvands" (mista) decide por item, pela estrutura de episódios', () => {
    expect(isSeriesItem('mvands', [{}])).toBe(false); // 1 episódio solto → filme
    expect(isSeriesItem('mvands', [{}, {}])).toBe(true); // múltiplos arquivos → série
    expect(isSeriesItem('mvands', [{ season: 'Temporada 1' }])).toBe(true); // pasta de temporada → série
  });
});
