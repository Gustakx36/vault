import path from 'path';
import { EPISODE_FOLDER_PATTERN } from '@/constants/mediaFormats';

export interface SeasonEpisodeNumbers {
  s: number | null;
  e: number;
}

// Extrai S e E do nome do arquivo: S01E05, 1x05, "05 - Titulo", etc.
export function parseSeasonEpisodeFromFilename(filename: string): SeasonEpisodeNumbers | null {
  const base = path.basename(filename, path.extname(filename));
  const seasonEpisodeMatch = base.match(/[Ss](\d{1,2})[Ee](\d{1,3})/);
  if (seasonEpisodeMatch) return { s: parseInt(seasonEpisodeMatch[1]), e: parseInt(seasonEpisodeMatch[2]) };
  const crossFormatMatch = base.match(/(\d{1,2})x(\d{2,3})/i);
  if (crossFormatMatch) return { s: parseInt(crossFormatMatch[1]), e: parseInt(crossFormatMatch[2]) };
  const leadingNumberMatch = base.match(/^(\d{1,3})[\s\-\._]/);
  if (leadingNumberMatch) return { s: null, e: parseInt(leadingNumberMatch[1]) };
  const bareNumberMatch = base.match(/^(\d{1,3})$/);
  if (bareNumberMatch) return { s: null, e: parseInt(bareNumberMatch[1]) };
  return null;
}

export function parseSeasonNumberFromDirName(dirName: string): number {
  const numberMatch = dirName.match(/(\d+)/);
  return numberMatch ? parseInt(numberMatch[1]) : 1;
}

export function stripEpisodeSuffixFromFolderName(folderName: string): string {
  return folderName.replace(EPISODE_FOLDER_PATTERN, '').trim();
}
