export interface SubtitleTrackRef {
  lang: string;
  url: string;
}

export interface ScannedEpisode {
  name: string;
  file: string;
  season?: string | null;
  subtitles: SubtitleTrackRef[];
  url: string;
  tmdb_name?: string | null;
}

export type StreamType = 'normal' | 'hls';

export interface ScannedLibraryItem {
  key: string;
  title: string;
  type: string;
  stream_type?: StreamType;
  episodes: ScannedEpisode[];
  url: string;
}

export interface LibraryItemMetadataPayload {
  poster: string | null;
  backdrop: string | null;
  pt_title: string | null;
  original_title: string | null;
  use_original_title: boolean;
  overview: string | null;
  rating: number | null;
  year: string | null;
  genres: string[];
  image_version?: number;
}

export interface UnprocessedItemSummary {
  source: string; // pasta de origem relativa a NotRead (ex.: "HLS/Animes/Nome")
  item_key: string;
  title: string;
  type: string;
  total_episodes: number;
  new_episodes: number;
  in_library: boolean;
}
