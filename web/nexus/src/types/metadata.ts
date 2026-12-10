export interface TitleMetadata {
  tmdb_id: number | null;
  poster: string | null;
  backdrop: string | null;
  pt_title: string | null;
  original_title: string | null;
  overview: string | null;
  rating: number | null;
  year: string | null;
  genres: string[];
}

export type SeasonEpisodeNameMap = Record<number, string>;
export type EpisodeNamesByUrl = Record<string, string>;

// Dados por episódio vindos do TMDB (nome + sinopse + still horizontal)
export interface EpisodeDetails {
  name: string;
  overview: string | null;
  still: string | null;
}

export type SeasonEpisodeDetailsMap = Record<number, EpisodeDetails>;
export type EpisodeDetailsByUrl = Record<string, EpisodeDetails>;
