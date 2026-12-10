import { watchProgressRepository } from '@/repositories/watchProgressRepository';
import type { ScannedEpisode } from '@/types/library';

// Migra progresso de URLs antigas para novas ao trocar formato (MP4↔HLS).
// oldEpisodes: lista de episódios anteriores (pode ser vazia se o item foi excluído e reprocessado).
// Quando oldEpisodes é vazio, deriva a ordem a partir das entradas já existentes no watch_progress.
export async function migrateWatchProgressToNewUrls(
  itemKey: string,
  oldEpisodes: ScannedEpisode[],
  newEpisodes: ScannedEpisode[],
): Promise<number> {
  if (!newEpisodes.length) return 0;

  const newUrls = new Set(newEpisodes.map((episode) => episode.url));
  const newEpisodeByIndex = Object.fromEntries(newEpisodes.map((episode, index) => [index, episode]));

  let migratedCount = 0;

  if (oldEpisodes.length) {
    // Reprocessar: match por índice entre episódios antigos e novos
    const existingProgress = await watchProgressRepository.listByItemKey(itemKey);
    if (!existingProgress.length) return 0;

    const oldIndexByUrl = Object.fromEntries(oldEpisodes.map((episode, index) => [episode.url, index]));
    for (const progress of existingProgress) {
      if (newUrls.has(progress.episodeUrl)) continue; // já na URL nova, não precisa migrar
      const oldIndex = oldIndexByUrl[progress.episodeUrl];
      if (oldIndex === undefined) continue;
      const newEpisode = newEpisodeByIndex[oldIndex];
      if (!newEpisode) continue;
      const created = await watchProgressRepository.createIgnoringDuplicate({
        userId: progress.userId,
        itemKey,
        itemTitle: progress.itemTitle,
        itemType: progress.itemType,
        itemPoster: progress.itemPoster,
        episodeUrl: newEpisode.url,
        episodeName: newEpisode.name || progress.episodeName,
        position: progress.position,
        duration: progress.duration,
      });
      if (created) migratedCount++;
    }
  } else {
    // Novo item com mesmo item_key: deriva ordem do progress existente (URLs antigas ordenadas)
    const existingProgress = await watchProgressRepository.listByItemKeyExcludingUrls(
      itemKey,
      newEpisodes.map((episode) => episode.url),
    );
    if (!existingProgress.length) return 0;

    // Agrupa por usuário; ordena URLs antigas (S01E01 < S01E02 etc.) para preservar ordem
    const progressByUser: Record<number, typeof existingProgress> = {};
    for (const progress of existingProgress) {
      if (!progressByUser[progress.userId]) progressByUser[progress.userId] = [];
      progressByUser[progress.userId].push(progress);
    }
    for (const userEntries of Object.values(progressByUser)) {
      userEntries.sort((a, b) => a.episodeUrl.localeCompare(b.episodeUrl));
      for (let index = 0; index < userEntries.length; index++) {
        const progress = userEntries[index];
        const newEpisode = newEpisodeByIndex[index];
        if (!newEpisode) continue;
        const created = await watchProgressRepository.createIgnoringDuplicate({
          userId: progress.userId,
          itemKey,
          itemTitle: progress.itemTitle,
          itemType: progress.itemType,
          itemPoster: progress.itemPoster,
          episodeUrl: newEpisode.url,
          episodeName: newEpisode.name || progress.episodeName,
          position: progress.position,
          duration: progress.duration,
        });
        if (created) migratedCount++;
      }
    }
  }

  if (migratedCount > 0) console.log(`[progress-migrate] "${itemKey}": ${migratedCount} entrada(s) migrada(s)`);
  return migratedCount;
}
