// 'mvands' = categoria mista (filmes e séries na mesma pasta) — cada item decide sozinho
// se é série pela estrutura de episódios encontrada no scan (temporada ou múltiplos arquivos)
export type CategoryKind = 'movie' | 'series' | 'mvands';

export interface Category {
  type: string;
  folder: string;
  label: string;
  kind: CategoryKind;
}

// FONTE ÚNICA de categorias — para adicionar uma pasta nova basta acrescentar uma linha.
// A ordem da lista = ordem de exibição na tela.
export const CATEGORIES: Category[] = [
  { type: 'filme', folder: 'Filmes', label: 'Filmes', kind: 'movie' },
  { type: 'serie', folder: 'Series', label: 'Séries', kind: 'series' },
  { type: 'anime', folder: 'Animes', label: 'Animes', kind: 'series' },
  { type: 'ghibli', folder: 'Ghibli', label: 'Ghibli', kind: 'movie' },
  { type: 'animacao', folder: 'Animacao', label: 'Animacao', kind: 'movie' },
  { type: 'disney', folder: 'Disney', label: 'Disney', kind: 'movie' },
  { type: 'dorama', folder: 'Dorama', label: 'Dorama', kind: 'mvands' },
];

export const CATEGORY_FOLDER_BY_TYPE: Record<string, string> = Object.fromEntries(
  CATEGORIES.map((category) => [category.type, category.folder]),
);

export const CATEGORY_KIND_BY_TYPE: Record<string, CategoryKind> = Object.fromEntries(
  CATEGORIES.map((category) => [category.type, category.kind]),
);

// type→type e nome-da-pasta(lowercase)→type — aceita categorias novas automaticamente
export const FOLDER_ALIASES: Record<string, string> = Object.fromEntries(
  CATEGORIES.flatMap((category) => [
    [category.type, category.type],
    [category.folder.toLowerCase(), category.type],
  ]),
);

export const isSeriesCategory = (type: string): boolean => CATEGORY_KIND_BY_TYPE[type] === 'series';

// Decide se um item específico deve ser tratado como série (TMDB "tv", busca de nomes de
// episódio, etc). Para kind 'series'/'movie' é fixo pela categoria; para 'mvands' (mista)
// olha a estrutura de episódios já escaneada no disco — mesmo critério que a tag temp/ep do front.
export const isSeriesItem = (type: string, episodes: Array<{ season?: string | null }> = []): boolean => {
  const kind = CATEGORY_KIND_BY_TYPE[type];
  if (kind === 'series') return true;
  if (kind === 'movie') return false;
  return episodes.length > 1 || episodes.some((episode) => Boolean(episode.season));
};

export const emptyLibraryByType = <ItemType>(): Record<string, ItemType[]> =>
  Object.fromEntries(CATEGORIES.map((category) => [category.type, []]));

export const categoriesMetadata = () => CATEGORIES.map((category) => ({ type: category.type, label: category.label }));
