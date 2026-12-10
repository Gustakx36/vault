import type { NextRequest } from 'next/server';
import path from 'path';
import { CATEGORIES, isSeriesItem } from '@/constants/categories';
import { SERVER_CONFIG } from '@/constants/serverConfig';
import { authenticateWithAccess, canAccessItem } from '@/services/accessControlService';
import { scanCategoryDirectory, scanHlsCategory } from '@/services/mediaScanService';
import { fetchSeasonEpisodeNames, fetchTitleMetadata } from '@/services/metadataService';
import { parseSeasonEpisodeFromFilename, parseSeasonNumberFromDirName } from '@/utils/episodeFilenameParser';
import { jsonOk, unauthorizedResponse } from '@/utils/httpResponses';
import type { ScannedEpisode, ScannedLibraryItem } from '@/types/library';
import type { TitleMetadata } from '@/types/metadata';

export const dynamic = 'force-dynamic';

interface LibraryJsonItem extends ScannedLibraryItem {
  poster?: string | null;
  pt_title?: string | null;
  overview?: string | null;
  rating?: number | null;
  year?: string | null;
  genres?: string[];
}

// ── Library API (JSON — para clientes nativos) ─────────────────────────────────
export async function GET(request: NextRequest) {
  const authenticated = await authenticateWithAccess(request);
  if (!authenticated) return unauthorizedResponse();

  const scanResults = await Promise.all(
    CATEGORIES.flatMap((category) => [
      scanCategoryDirectory(path.join(SERVER_CONFIG.mediaRoot, category.folder), category.type),
      scanHlsCategory(category.type),
    ]),
  );
  const allItems: LibraryJsonItem[] = scanResults
    .flat()
    .filter((item) => canAccessItem(authenticated.userAccess, item.type, item.key));

  await Promise.all(
    allItems.map(async (item) => {
      try {
        const metadata = (await fetchTitleMetadata(item.title, item.type, item.episodes)) as Partial<TitleMetadata>;
        item.poster = metadata.poster || null;
        item.pt_title = metadata.pt_title || null;
        item.overview = metadata.overview || null;
        item.rating = metadata.rating || null;
        item.year = metadata.year || null;
        item.genres = metadata.genres || [];

        if (metadata.tmdb_id && isSeriesItem(item.type, item.episodes) && item.episodes.length > 0) {
          const episodesBySeason: Record<number, Array<{ episode: ScannedEpisode; episodeNumber: number }>> = {};
          for (const episode of item.episodes) {
            const parsed = parseSeasonEpisodeFromFilename(episode.file);
            const seasonNumber = parsed?.s ?? (episode.season ? parseSeasonNumberFromDirName(episode.season) : 1);
            const episodeNumber = parsed?.e ?? null;
            if (episodeNumber === null) continue;
            if (!episodesBySeason[seasonNumber]) episodesBySeason[seasonNumber] = [];
            episodesBySeason[seasonNumber].push({ episode, episodeNumber });
          }
          for (const [seasonNumberKey, seasonEpisodes] of Object.entries(episodesBySeason)) {
            const seasonNameMap = await fetchSeasonEpisodeNames(metadata.tmdb_id, parseInt(seasonNumberKey)).catch(
              (): Record<number, string> => ({}),
            );
            for (const { episode, episodeNumber } of seasonEpisodes) {
              if (seasonNameMap[episodeNumber]) episode.tmdb_name = seasonNameMap[episodeNumber];
            }
          }
        }
      } catch {
        // item sem metadados — segue sem enriquecer
      }
    }),
  );

  return jsonOk(allItems);
}
