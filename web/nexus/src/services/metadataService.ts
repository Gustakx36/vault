import {
  JIKAN_API_BASE_URL,
  JIKAN_REQUEST_DELAY_MS,
  METADATA_GENRE_LIMIT,
  OMDB_API_BASE_URL,
  TMDB_API_BASE_URL,
  TMDB_BACKDROP_SIZE,
  TMDB_IMAGE_BASE_URL,
  TMDB_MOVIE_GENRES,
  TMDB_POSTER_SIZE,
  TMDB_STILL_SIZE,
  TMDB_TV_GENRES,
} from '@/constants/metadataProviders';
import { SERVER_CONFIG } from '@/constants/serverConfig';
import { isSeriesItem } from '@/constants/categories';
import { parseSeasonEpisodeFromFilename, parseSeasonNumberFromDirName } from '@/utils/episodeFilenameParser';
import { splitMergedSeasonByFinales } from '@/utils/mergedSeasonSplitter';
import type {
  EpisodeDetailsByUrl,
  EpisodeNamesByUrl,
  SeasonEpisodeDetailsMap,
  SeasonEpisodeNameMap,
  TitleMetadata,
} from '@/types/metadata';
import type { ScannedEpisode } from '@/types/library';

const metadataCache: Record<string, TitleMetadata | SeasonEpisodeDetailsMap | null> = {};
// Episódios marcados como episode_type="finale" por temporada do TMDB (chave season:<tmdbId>:<n>)
const seasonFinaleCache: Record<string, number[]> = {};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function stripYearSuffix(title: string): string {
  return title.replace(/\(\d{4}\)$/, '').trim();
}

function extractYearSuffix(title: string): string {
  return title.match(/\((\d{4})\)$/)?.[1] || '';
}

// ── Fallback: Jikan (MyAnimeList) — anime, sem API key ────────────────────────
async function fetchTitleFromJikan(title: string): Promise<TitleMetadata | null> {
  const cleanTitle = stripYearSuffix(title);
  try {
    const searchUrl = `${JIKAN_API_BASE_URL}/anime?q=${encodeURIComponent(cleanTitle)}&limit=1`;
    const searchResult = await fetch(searchUrl).then((response) => response.json());
    const anime = searchResult.data?.[0];
    if (!anime) return null;
    return {
      tmdb_id: null,
      poster: anime.images?.jpg?.large_image_url || anime.images?.jpg?.image_url || null,
      backdrop: null,
      pt_title: anime.title_portuguese || anime.title_english || anime.title || null,
      original_title: anime.title || null,
      overview: anime.synopsis || null,
      rating: anime.score ? Math.round(anime.score * 10) / 10 : null,
      year: anime.year ? String(anime.year) : anime.aired?.prop?.from?.year ? String(anime.aired.prop.from.year) : null,
      genres: (anime.genres || []).slice(0, METADATA_GENRE_LIMIT).map((genre: { name: string }) => genre.name),
    };
  } catch {
    return null;
  }
}

// ── Fallback: OMDb — filmes e séries ──────────────────────────────────────────
async function fetchTitleFromOmdb(title: string, type: string, episodes: ScannedEpisode[] = []): Promise<TitleMetadata | null> {
  if (!SERVER_CONFIG.omdbApiKey) return null;
  const cleanTitle = stripYearSuffix(title);
  const year = extractYearSuffix(title);
  try {
    const url = `${OMDB_API_BASE_URL}/?t=${encodeURIComponent(cleanTitle)}&type=${isSeriesItem(type, episodes) ? 'series' : 'movie'}${year ? `&y=${year}` : ''}&apikey=${SERVER_CONFIG.omdbApiKey}`;
    const result = await fetch(url).then((response) => response.json());
    if (result.Response !== 'True') return null;
    return {
      tmdb_id: null,
      poster: result.Poster && result.Poster !== 'N/A' ? result.Poster : null,
      backdrop: null,
      pt_title: result.Title || null,
      original_title: result.Title || null,
      overview: result.Plot && result.Plot !== 'N/A' ? result.Plot : null,
      rating: result.imdbRating && result.imdbRating !== 'N/A' ? parseFloat(result.imdbRating) : null,
      year: result.Year?.slice(0, 4) || null,
      genres: result.Genre ? result.Genre.split(', ').slice(0, METADATA_GENRE_LIMIT) : [],
    };
  } catch {
    return null;
  }
}

async function fetchFallbackTitleMetadata(title: string, type: string, episodes: ScannedEpisode[] = []): Promise<TitleMetadata | null> {
  if (type === 'anime') return fetchTitleFromJikan(title);
  return fetchTitleFromOmdb(title, type, episodes);
}

interface TmdbSearchResult {
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  poster_path?: string | null;
}

// O 1º resultado do TMDB às vezes é um cadastro vazio (sem pôster, 1 episódio) do mesmo título.
// Descarta resultados sem pôster quando há algum com pôster e, entre eles, prefere o nome exato.
function pickBestSearchMatch<T extends TmdbSearchResult>(results: T[], searchedTitle: string): T | undefined {
  const withPoster = results.filter((result) => result.poster_path);
  const candidates = withPoster.length ? withPoster : results;
  const normalize = (value?: string) => (value || '').trim().toLowerCase();
  const searched = normalize(searchedTitle);
  const exactMatch = candidates.find((result) =>
    [result.title, result.name, result.original_title, result.original_name].some((value) => normalize(value) === searched),
  );
  return exactMatch ?? candidates[0];
}

export async function fetchTitleMetadata(
  title: string,
  type: string,
  episodes: ScannedEpisode[] = [],
): Promise<TitleMetadata | Record<string, never>> {
  const cacheKey = `${type}:${title}`;
  if (metadataCache[cacheKey] !== undefined) return (metadataCache[cacheKey] as TitleMetadata) ?? {};

  try {
    if (SERVER_CONFIG.tmdbApiKey) {
      const treatAsSeries = isSeriesItem(type, episodes);
      const endpoint = treatAsSeries ? 'tv' : 'movie';
      const cleanTitle = stripYearSuffix(title);
      const year = extractYearSuffix(title);
      const url = `${TMDB_API_BASE_URL}/search/${endpoint}?api_key=${SERVER_CONFIG.tmdbApiKey}&query=${encodeURIComponent(cleanTitle)}${year ? `&year=${year}` : ''}&language=pt-BR`;
      const searchResult = await fetch(url).then((response) => response.json());
      const match = pickBestSearchMatch<any>(searchResult.results || [], cleanTitle);
      if (match) {
        const genreMap = treatAsSeries ? TMDB_TV_GENRES : TMDB_MOVIE_GENRES;
        const metadata: TitleMetadata = {
          tmdb_id: match.id || null,
          poster: match.poster_path ? `${TMDB_IMAGE_BASE_URL}/${TMDB_POSTER_SIZE}${match.poster_path}` : null,
          backdrop: match.backdrop_path ? `${TMDB_IMAGE_BASE_URL}/${TMDB_BACKDROP_SIZE}${match.backdrop_path}` : null,
          pt_title: match.title || match.name || null,
          original_title: match.original_title || match.original_name || null,
          overview: match.overview || null,
          rating: match.vote_average ? Math.round(match.vote_average * 10) / 10 : null,
          year: (match.release_date || match.first_air_date || '').slice(0, 4) || null,
          genres: (match.genre_ids || [])
            .slice(0, METADATA_GENRE_LIMIT)
            .map((genreId: number) => genreMap[genreId])
            .filter(Boolean),
        };
        metadataCache[cacheKey] = metadata;
        return metadata;
      }
      console.log(`[tmdb] sem resultado para "${title}" — tentando fallback`);
    }
    const fallback = await fetchFallbackTitleMetadata(title, type, episodes);
    if (fallback) console.log(`[fallback] "${title}" via ${type === 'anime' ? 'Jikan' : 'OMDb'}`);
    metadataCache[cacheKey] = fallback;
    return fallback ?? {};
  } catch {
    const fallback = await fetchFallbackTitleMetadata(title, type, episodes).catch(() => null);
    metadataCache[cacheKey] = fallback;
    return fallback ?? {};
  }
}

export function invalidateTitleMetadataCache(title: string, type: string): void {
  delete metadataCache[`${type}:${title}`];
}

// Descarta as temporadas em cache de uma série (reprocessar precisa pegar nomes recém-traduzidos no TMDB)
export function invalidateSeasonCache(tmdbId: number | null | undefined): void {
  if (!tmdbId) return;
  const prefix = `season:${tmdbId}:`;
  for (const key of Object.keys(metadataCache)) if (key.startsWith(prefix)) delete metadataCache[key];
  for (const key of Object.keys(seasonFetchedAt)) if (key.startsWith(prefix)) delete seasonFetchedAt[key];
  for (const key of Object.keys(seasonFinaleCache)) if (key.startsWith(prefix)) delete seasonFinaleCache[key];
  delete originalLanguageCache[tmdbId];
}

// Temporadas expiram sozinhas: episódios novos ganham nome/sinopse no TMDB dias depois de lançados
const SEASON_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const seasonFetchedAt: Record<string, number> = {};
const originalLanguageCache: Record<number, string | null> = {};

// Nome genérico que o TMDB devolve quando não há tradução ("Episódio 55", "Episode 55", "第55話")
const GENERIC_EPISODE_NAME = /^\s*(?:epis[oó]dio|episode|episodio|ep\.?|第)\s*\d+\s*(?:話)?\s*$/i;
function isUsableEpisodeName(name: string | null | undefined): name is string {
  return Boolean(name && name.trim() && !GENERIC_EPISODE_NAME.test(name));
}

interface TmdbSeasonEpisode {
  episode_number: number;
  name: string;
  overview?: string;
  still_path?: string | null;
  episode_type?: string;
}

async function fetchTmdbSeasonEpisodes(tmdbId: number, seasonNumber: number, language: string): Promise<TmdbSeasonEpisode[]> {
  const url = `${TMDB_API_BASE_URL}/tv/${tmdbId}/season/${seasonNumber}?api_key=${SERVER_CONFIG.tmdbApiKey}&language=${language}`;
  const seasonResult = await fetch(url).then((response) => response.json());
  return seasonResult.episodes || [];
}

async function fetchOriginalLanguage(tmdbId: number): Promise<string | null> {
  if (originalLanguageCache[tmdbId] !== undefined) return originalLanguageCache[tmdbId];
  const url = `${TMDB_API_BASE_URL}/tv/${tmdbId}?api_key=${SERVER_CONFIG.tmdbApiKey}`;
  const show = await fetch(url)
    .then((response) => response.json())
    .catch(() => null);
  return (originalLanguageCache[tmdbId] = show?.original_language || null);
}

// Temporada completa do TMDB: nome + sinopse + still (backdrop horizontal) por episódio.
// Idioma: pt-BR → inglês → idioma original (nome); sinopse cai só até o inglês.
export async function fetchSeasonEpisodeDetails(tmdbId: number, seasonNumber: number): Promise<SeasonEpisodeDetailsMap> {
  const cacheKey = `season:${tmdbId}:${seasonNumber}`;
  const isFresh = Date.now() - (seasonFetchedAt[cacheKey] ?? 0) < SEASON_CACHE_TTL_MS;
  if (metadataCache[cacheKey] !== undefined && isFresh) return (metadataCache[cacheKey] as SeasonEpisodeDetailsMap) ?? {};
  if (!SERVER_CONFIG.tmdbApiKey) return (metadataCache[cacheKey] = {});
  try {
    const ptEpisodes = await fetchTmdbSeasonEpisodes(tmdbId, seasonNumber, 'pt-BR');
    const detailsByEpisodeNumber: SeasonEpisodeDetailsMap = {};
    const finaleEpisodeNumbers: number[] = [];
    for (const episode of ptEpisodes) {
      if (episode.episode_type === 'finale') finaleEpisodeNumbers.push(episode.episode_number);
      detailsByEpisodeNumber[episode.episode_number] = {
        name: episode.name,
        overview: episode.overview || null,
        still: episode.still_path ? `${TMDB_IMAGE_BASE_URL}/${TMDB_STILL_SIZE}${episode.still_path}` : null,
      };
    }

    const needsName = () => Object.values(detailsByEpisodeNumber).some((detail) => !isUsableEpisodeName(detail.name));
    const needsOverview = () => Object.values(detailsByEpisodeNumber).some((detail) => !detail.overview);

    // Sem tradução em pt-BR → inglês
    if (needsName() || needsOverview()) {
      const enEpisodes = await fetchTmdbSeasonEpisodes(tmdbId, seasonNumber, 'en-US').catch((): TmdbSeasonEpisode[] => []);
      for (const episode of enEpisodes) {
        const detail = detailsByEpisodeNumber[episode.episode_number];
        if (!detail) continue;
        if (!isUsableEpisodeName(detail.name) && isUsableEpisodeName(episode.name)) detail.name = episode.name;
        if (!detail.overview && episode.overview) detail.overview = episode.overview;
      }
    }

    // Nem em inglês → nome no idioma original da série
    if (needsName()) {
      const originalLanguage = await fetchOriginalLanguage(tmdbId);
      if (originalLanguage && originalLanguage !== 'en' && originalLanguage !== 'pt') {
        const originalEpisodes = await fetchTmdbSeasonEpisodes(tmdbId, seasonNumber, originalLanguage).catch(
          (): TmdbSeasonEpisode[] => [],
        );
        for (const episode of originalEpisodes) {
          const detail = detailsByEpisodeNumber[episode.episode_number];
          if (detail && !isUsableEpisodeName(detail.name) && isUsableEpisodeName(episode.name)) detail.name = episode.name;
        }
      }
    }

    seasonFinaleCache[cacheKey] = finaleEpisodeNumbers;
    seasonFetchedAt[cacheKey] = Date.now();
    return (metadataCache[cacheKey] = detailsByEpisodeNumber);
  } catch {
    return (metadataCache[cacheKey] = {});
  }
}

// Temporada N vazia no TMDB → recorta a Temporada 1 mesclada pelos marcadores de "fim de temporada".
// Não depende de quais episódios existem localmente (funciona tendo só a T3, por exemplo).
async function fetchSeasonFromMergedSeasonOne(tmdbId: number, seasonNumber: number): Promise<SeasonEpisodeDetailsMap> {
  if (seasonNumber < 2) return {};
  const mergedSeasonMap = await fetchSeasonEpisodeDetails(tmdbId, 1).catch((): SeasonEpisodeDetailsMap => ({}));
  return splitMergedSeasonByFinales(mergedSeasonMap, seasonFinaleCache[`season:${tmdbId}:1`] || [], seasonNumber);
}

// Temporada pelo número local: a própria temporada do TMDB, ou a fatia da Temporada 1 mesclada
export async function fetchLocalSeasonEpisodeDetails(tmdbId: number, seasonNumber: number): Promise<SeasonEpisodeDetailsMap> {
  const seasonMap = await fetchSeasonEpisodeDetails(tmdbId, seasonNumber).catch((): SeasonEpisodeDetailsMap => ({}));
  if (Object.keys(seasonMap).length) return seasonMap;
  return fetchSeasonFromMergedSeasonOne(tmdbId, seasonNumber);
}

export async function fetchSeasonEpisodeNames(tmdbId: number, seasonNumber: number): Promise<SeasonEpisodeNameMap> {
  const details = await fetchLocalSeasonEpisodeDetails(tmdbId, seasonNumber);
  const namesByEpisodeNumber: SeasonEpisodeNameMap = {};
  for (const [episodeNumber, detail] of Object.entries(details)) namesByEpisodeNumber[Number(episodeNumber)] = detail.name;
  return namesByEpisodeNumber;
}

// Busca nomes de episódios de uma temporada específica via Jikan (anime)
async function fetchJikanSeasonEpisodeNames(title: string, seasonNumber: number): Promise<SeasonEpisodeNameMap | null> {
  const ordinals = ['', '1st', '2nd', '3rd', '4th', '5th', '6th'];
  const ordinal = ordinals[seasonNumber] || `${seasonNumber}th`;
  const searchQueries =
    seasonNumber === 1 ? [title] : [`${title} ${ordinal} Season`, `${title} Season ${seasonNumber}`, `${title} ${seasonNumber}`];

  const baseTitleLower = title.toLowerCase();

  function pickBestAnimeMatch(results: Array<{ title?: string; title_english?: string; mal_id: number }>, targetSeason: number) {
    const candidates = results.filter((anime) => {
      const animeTitle = (anime.title || '').toLowerCase();
      const englishTitle = (anime.title_english || '').toLowerCase();
      return animeTitle.includes(baseTitleLower) || englishTitle.includes(baseTitleLower);
    });
    if (!candidates.length) return null;
    if (targetSeason === 1) return candidates[0];

    const ordinalLower = (ordinals[targetSeason] || `${targetSeason}th`).toLowerCase();
    const withExplicitSeason = candidates.filter((anime) => {
      const animeTitle = (anime.title || '').toLowerCase();
      return (
        animeTitle.includes(ordinalLower) ||
        animeTitle.includes(`season ${targetSeason}`) ||
        animeTitle.includes(` ${targetSeason}`) ||
        animeTitle.endsWith(` ${targetSeason}`)
      );
    });
    return withExplicitSeason.length ? withExplicitSeason[0] : candidates[0];
  }

  for (const query of searchQueries) {
    try {
      await sleep(JIKAN_REQUEST_DELAY_MS);
      const search = await fetch(`${JIKAN_API_BASE_URL}/anime?q=${encodeURIComponent(query)}&limit=8`).then((response) =>
        response.json(),
      );
      if (!search.data?.length) continue;
      const anime = pickBestAnimeMatch(search.data, seasonNumber);
      if (!anime) continue;
      await sleep(JIKAN_REQUEST_DELAY_MS);
      const episodesResult = await fetch(`${JIKAN_API_BASE_URL}/anime/${anime.mal_id}/episodes?page=1`).then((response) =>
        response.json(),
      );
      const episodes = episodesResult.data || [];
      if (!episodes.length) continue;
      const namesByEpisodeNumber: SeasonEpisodeNameMap = {};
      episodes.forEach((episode: { mal_id: number; title?: string; title_romanji?: string }) => {
        const episodeName = (episode.title || episode.title_romanji || '').replace(/\xa0/g, '').trim() || null;
        if (episodeName) namesByEpisodeNumber[episode.mal_id] = episodeName;
      });
      console.log(`[jikan-eps] "${title}" S${seasonNumber} via MAL ${anime.mal_id} (${anime.title}): ${episodes.length} eps`);
      return namesByEpisodeNumber;
    } catch {
      continue;
    }
  }
  return null;
}

// Resolve nome + sinopse + still de cada episódio: TMDB primeiro, Jikan (só nomes) como fallback para anime
export async function resolveEpisodeDetails(
  item: { key: string; title: string; type: string; episodes: ScannedEpisode[] },
  titleMetadata: Partial<TitleMetadata>,
): Promise<EpisodeDetailsByUrl> {
  const detailsByUrl: EpisodeDetailsByUrl = {};
  if (!isSeriesItem(item.type, item.episodes) || !item.episodes.length) return detailsByUrl;

  const episodesBySeasonNumber: Record<number, Array<{ episode: ScannedEpisode; episodeNumber: number }>> = {};
  for (const episode of item.episodes) {
    const parsed = parseSeasonEpisodeFromFilename(episode.file);
    const seasonNumber = parsed?.s ?? (episode.season ? parseSeasonNumberFromDirName(episode.season) : 1);
    const episodeNumber = parsed?.e ?? null;
    if (episodeNumber === null) continue;
    if (!episodesBySeasonNumber[seasonNumber]) episodesBySeasonNumber[seasonNumber] = [];
    episodesBySeasonNumber[seasonNumber].push({ episode, episodeNumber });
  }

  // Pré-busca Season 1 do TMDB (pode conter todas as temporadas mescladas, comum em anime)
  const tmdbSeasonOneMap: SeasonEpisodeDetailsMap = titleMetadata.tmdb_id
    ? await fetchSeasonEpisodeDetails(titleMetadata.tmdb_id, 1).catch((): SeasonEpisodeDetailsMap => ({}))
    : {};

  const sortedSeasonNumbers = Object.keys(episodesBySeasonNumber)
    .map(Number)
    .sort((a, b) => a - b);

  let cumulativeOffset = 0;
  for (const seasonNumber of sortedSeasonNumbers) {
    const seasonEpisodes = episodesBySeasonNumber[seasonNumber];
    let seasonNameMap: SeasonEpisodeDetailsMap = {};

    if (titleMetadata.tmdb_id) {
      seasonNameMap = await fetchSeasonEpisodeDetails(titleMetadata.tmdb_id, seasonNumber).catch(
        (): SeasonEpisodeDetailsMap => ({}),
      );

      // TMDB vazio para esta temporada → recorta a Season 1 mesclada pelos marcadores de fim de temporada
      if (!Object.keys(seasonNameMap).length) {
        seasonNameMap = await fetchSeasonFromMergedSeasonOne(titleMetadata.tmdb_id, seasonNumber);
        if (Object.keys(seasonNameMap).length) {
          console.log(`[tmdb-finale-split] "${item.title}" S${seasonNumber}: ${Object.keys(seasonNameMap).length} eps (pt-BR)`);
        }
      }

      // Sem marcadores no TMDB → offset pelos episódios locais (só funciona tendo as temporadas anteriores completas)
      if (!Object.keys(seasonNameMap).length && cumulativeOffset > 0 && Object.keys(tmdbSeasonOneMap).length > cumulativeOffset) {
        const offsetMap: SeasonEpisodeDetailsMap = {};
        for (const [episodeNumberKey, episodeDetail] of Object.entries(tmdbSeasonOneMap)) {
          const relativeNumber = parseInt(episodeNumberKey) - cumulativeOffset;
          if (relativeNumber > 0) offsetMap[relativeNumber] = episodeDetail;
        }
        if (Object.keys(offsetMap).length) {
          seasonNameMap = offsetMap;
          console.log(
            `[tmdb-offset] "${item.title}" S${seasonNumber} offset=${cumulativeOffset}: ${Object.keys(offsetMap).length} eps (pt-BR)`,
          );
        }
      }
    }

    // Último fallback: Jikan (inglês) se TMDB ainda vazio
    if (!Object.keys(seasonNameMap).length && item.type === 'anime') {
      const jikanMap = await fetchJikanSeasonEpisodeNames(item.title, seasonNumber).catch(() => null);
      if (jikanMap) {
        seasonNameMap = {};
        for (const [episodeNumberKey, episodeName] of Object.entries(jikanMap)) {
          seasonNameMap[Number(episodeNumberKey)] = { name: episodeName, overview: null, still: null };
        }
      }
    }

    for (const { episode, episodeNumber } of seasonEpisodes) {
      if (seasonNameMap[episodeNumber]) detailsByUrl[episode.url] = seasonNameMap[episodeNumber];
    }

    cumulativeOffset += seasonEpisodes.length;
  }
  return detailsByUrl;
}

// Compatibilidade: só os nomes (usado onde o still/sinopse não interessa)
export async function resolveEpisodeNames(
  item: { key: string; title: string; type: string; episodes: ScannedEpisode[] },
  titleMetadata: Partial<TitleMetadata>,
): Promise<EpisodeNamesByUrl> {
  const details = await resolveEpisodeDetails(item, titleMetadata);
  const namesByUrl: EpisodeNamesByUrl = {};
  for (const [episodeUrl, detail] of Object.entries(details)) {
    if (detail.name) namesByUrl[episodeUrl] = detail.name;
  }
  return namesByUrl;
}
