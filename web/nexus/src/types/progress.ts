export interface ProgressUpsertInput {
  item_key: string;
  item_title: string;
  item_type: string;
  item_poster?: string | null;
  episode_url: string;
  episode_name: string;
  position?: number;
  duration?: number;
}

export interface ProgressMapEntry {
  position: number;
  duration: number;
}

export type ProgressMap = Record<string, ProgressMapEntry>;
