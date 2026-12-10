import Database from 'better-sqlite3';
import { PrismaClient } from '@prisma/client';

const SQLITE_DATABASE_PATH = process.env.SQLITE_DATABASE_PATH || '/legacy-data/vault.db';

interface SqliteUserRow {
  id: number;
  username: string;
  password_hash: string;
  created_at: string;
  role: string;
  access_folders: string | null;
  access_videos: string | null;
  prefs: string | null;
}

interface SqliteLibraryItemRow {
  id: number;
  item_key: string;
  title: string;
  pt_title: string | null;
  original_title: string | null;
  use_original_title: number;
  type: string;
  stream_type: string | null;
  tmdb_id: number | null;
  poster: string | null;
  backdrop: string | null;
  overview: string | null;
  rating: number | null;
  year: string | null;
  genres: string | null;
  episode_count: number;
  episodes_json: string | null;
  image_version: number;
  saved_at: string;
}

interface SqliteEpisodeRow {
  id: number;
  item_key: string;
  episode_url: string;
  name: string;
  tmdb_name: string | null;
  season: string | null;
  ep_index: number;
  saved_at: string;
}

interface SqliteWatchProgressRow {
  id: number;
  user_id: number;
  item_key: string;
  item_title: string;
  item_type: string;
  item_poster: string | null;
  episode_url: string;
  episode_name: string;
  position: number;
  duration: number;
  updated_at: string;
}

function parseSqliteUtcDate(value: string | null): Date {
  if (!value) return new Date();
  return new Date(value.replace(' ', 'T') + 'Z');
}

function parseJsonOrNull(value: string | null): object | undefined {
  if (!value) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

async function migrateDatabase(): Promise<void> {
  const sqlite = new Database(SQLITE_DATABASE_PATH, { readonly: true });
  const prisma = new PrismaClient();

  const users = sqlite.prepare('SELECT * FROM users').all() as SqliteUserRow[];
  const libraryItems = sqlite.prepare('SELECT * FROM library_items').all() as SqliteLibraryItemRow[];
  const episodes = sqlite.prepare('SELECT * FROM episodes').all() as SqliteEpisodeRow[];
  const watchProgress = sqlite.prepare('SELECT * FROM watch_progress').all() as SqliteWatchProgressRow[];

  console.log(
    `[migrate-db] origem: ${users.length} usuários, ${libraryItems.length} itens, ${episodes.length} episódios, ${watchProgress.length} progressos`,
  );

  // IDs preservados: watch_progress referencia user_id e os JWTs ativos carregam o id do usuário
  const insertedUsers = await prisma.user.createMany({
    data: users.map((user) => ({
      id: user.id,
      username: user.username,
      passwordHash: user.password_hash,
      role: user.role || 'user',
      accessFolders: parseJsonOrNull(user.access_folders),
      accessVideos: parseJsonOrNull(user.access_videos),
      prefs: parseJsonOrNull(user.prefs),
      createdAt: parseSqliteUtcDate(user.created_at),
    })),
    skipDuplicates: true,
  });

  const insertedItems = await prisma.libraryItem.createMany({
    data: libraryItems.map((item) => ({
      itemKey: item.item_key,
      title: item.title,
      ptTitle: item.pt_title,
      originalTitle: item.original_title,
      useOriginalTitle: Boolean(item.use_original_title),
      type: item.type,
      streamType: item.stream_type || 'normal',
      tmdbId: item.tmdb_id,
      poster: item.poster,
      backdrop: item.backdrop,
      overview: item.overview,
      rating: item.rating,
      year: item.year,
      genres: item.genres,
      episodeCount: item.episode_count || 0,
      episodesJson: parseJsonOrNull(item.episodes_json),
      imageVersion: item.image_version || 0,
      savedAt: parseSqliteUtcDate(item.saved_at),
    })),
    skipDuplicates: true,
  });

  const knownItemKeys = new Set(libraryItems.map((item) => item.item_key));
  const insertedEpisodes = await prisma.episode.createMany({
    data: episodes
      .filter((episode) => knownItemKeys.has(episode.item_key))
      .map((episode) => ({
        itemKey: episode.item_key,
        episodeUrl: episode.episode_url,
        name: episode.name || '',
        tmdbName: episode.tmdb_name,
        season: episode.season,
        epIndex: episode.ep_index || 0,
        savedAt: parseSqliteUtcDate(episode.saved_at),
      })),
    skipDuplicates: true,
  });

  const knownUserIds = new Set(users.map((user) => user.id));
  const insertedProgress = await prisma.watchProgress.createMany({
    data: watchProgress
      .filter((progress) => knownUserIds.has(progress.user_id))
      .map((progress) => ({
        userId: progress.user_id,
        itemKey: progress.item_key,
        itemTitle: progress.item_title,
        itemType: progress.item_type,
        itemPoster: progress.item_poster,
        episodeUrl: progress.episode_url,
        episodeName: progress.episode_name,
        position: progress.position || 0,
        duration: progress.duration || 0,
        updatedAt: parseSqliteUtcDate(progress.updated_at),
      })),
    skipDuplicates: true,
  });

  // Sequences ajustadas após inserts com IDs explícitos
  await prisma.$executeRawUnsafe(
    `SELECT setval(pg_get_serial_sequence('users', 'id'), COALESCE((SELECT MAX(id) FROM users), 0) + 1, false)`,
  );

  console.log(
    `[migrate-db] inseridos: ${insertedUsers.count} usuários, ${insertedItems.count} itens, ${insertedEpisodes.count} episódios, ${insertedProgress.count} progressos`,
  );

  const finalCounts = {
    users: await prisma.user.count(),
    libraryItems: await prisma.libraryItem.count(),
    episodes: await prisma.episode.count(),
    watchProgress: await prisma.watchProgress.count(),
  };
  console.log('[migrate-db] totais no Postgres:', JSON.stringify(finalCounts));

  await prisma.$disconnect();
  sqlite.close();
}

migrateDatabase().catch((error) => {
  console.error('[migrate-db] falha:', error);
  process.exit(1);
});
