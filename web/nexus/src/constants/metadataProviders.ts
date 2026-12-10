export const TMDB_API_BASE_URL = 'https://api.themoviedb.org/3';
export const TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p';
export const OMDB_API_BASE_URL = 'https://www.omdbapi.com';
export const JIKAN_API_BASE_URL = 'https://api.jikan.moe/v4';

export const TMDB_POSTER_SIZE = 'w300';
export const TMDB_BACKDROP_SIZE = 'w780';
export const TMDB_STILL_SIZE = 'w300';
export const TMDB_PICKER_POSTER_SIZE = 'w342';
export const TMDB_PICKER_BACKDROP_SIZE = 'w780';
export const TMDB_IMAGE_LIST_LIMIT = 24;

export const JIKAN_REQUEST_DELAY_MS = 500;
export const METADATA_GENRE_LIMIT = 3;

export const TMDB_MOVIE_GENRES: Record<number, string> = {
  28: 'Ação', 12: 'Aventura', 16: 'Animação', 35: 'Comédia', 80: 'Crime',
  99: 'Documentário', 18: 'Drama', 10751: 'Família', 14: 'Fantasia', 36: 'História',
  27: 'Terror', 10402: 'Música', 9648: 'Mistério', 10749: 'Romance', 878: 'Ficção Científica',
  10770: 'Cinema TV', 53: 'Suspense', 10752: 'Guerra', 37: 'Faroeste',
};

export const TMDB_TV_GENRES: Record<number, string> = {
  10759: 'Ação & Aventura', 16: 'Animação', 35: 'Comédia', 80: 'Crime', 99: 'Documentário',
  18: 'Drama', 10751: 'Família', 10762: 'Infantil', 9648: 'Mistério', 10765: 'Ficção Científica',
  10766: 'Novela', 10768: 'Guerra & Política', 37: 'Faroeste',
};
