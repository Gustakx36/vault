export const SERVER_CONFIG = {
  port: Number(process.env.PORT || 3000),
  mediaRoot: process.env.MEDIA_ROOT || '/mnt/storagebox/Jellifyn',
  tmdbApiKey: process.env.TMDB_API_KEY || '',
  omdbApiKey: process.env.OMDB_API_KEY || '',
  jwtSecret: process.env.JWT_SECRET || 'vault-secret-change-me',
  adminUsername: process.env.ADMIN_USER || 'admin',
  adminPassword: process.env.ADMIN_PASSWORD || process.env.ADMIN_PASS || 'vault123',
  publicAppUrl: process.env.NEXT_PUBLIC_APP_URL || 'https://nexus.cutwise.site',
} as const;

export const JWT_EXPIRATION = '30d';
export const PASSWORD_HASH_ROUNDS = 12;
export const MINIMUM_PASSWORD_LENGTH = 4;

// CORS entre movie/proxymovie — o client roteia o vídeo para o host mais rápido
export const STREAM_CORS_ORIGINS = new Set([
  'https://movie.cutwise.site',
  'https://proxymovie.cutwise.site',
  'https://nexus.cutwise.site',
]);

export const BANDWIDTH_PROBE_BYTES = 1.5 * 1024 * 1024;
