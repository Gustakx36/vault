// Tempo (ms) que é preciso segurar o card de "Continuar Assistindo" (mouse OU Enter/OK
// do controle) para abrir a confirmação de exclusão. Ponto único: muda os dois.
export const CONTINUE_WATCHING_HOLD_MS = 500;

// Long-press de ↓/↑ dentro do player para entrar/sair do modo navegação por controle
export const PLAYER_NAV_HOLD_MS = 500;

export const STREAM_HOSTS = { proxy: 'proxymovie.cutwise.site', direct: 'movie.cutwise.site' } as const;
export const FAST_ROUTE_MIN_MBPS = 20;

export const AUTH_TOKEN_STORAGE_KEY = 'vault_token';
export const PREFS_STORAGE_KEY = 'vault_prefs';
export const PREFS_SAVE_DEBOUNCE_MS = 400;

export const PRELOAD_BYTES = 2 * 1024 * 1024;

export const SUBTITLE_PREF_DEFAULTS = {
  subColor: '#e8c84a',
  subSize: 1.65,
  subPos: 88,
  subLang: 'off',
  audioLang: '',
} as const;

export const SUBTITLE_COLORS: Array<[string, string]> = [
  ['#e8c84a', 'Amarelo'],
  ['#ffffff', 'Branco'],
  ['#4ae8d0', 'Ciano'],
  ['#4ae87a', 'Verde'],
  ['#e8944a', 'Laranja'],
  ['#f47fff', 'Rosa'],
];

export const HLS_PLAYER_CONFIG = {
  subtitleDisplay: false,
  maxBufferLength: 30,
  maxMaxBufferLength: 120,
  maxBufferSize: 40 * 1024 * 1024,
  backBufferLength: 10,
  highBufferWatchdogPeriod: 2,
  // Tolerância a redes lentas (4G, etc.)
  fragLoadingTimeOut: 60000,
  fragLoadingMaxRetry: 6,
  fragLoadingRetryDelay: 500,
  fragLoadingMaxRetryTimeout: 8000,
  levelLoadingTimeOut: 20000,
  levelLoadingMaxRetry: 4,
  manifestLoadingTimeOut: 20000,
  manifestLoadingMaxRetry: 4,
} as const;


export const LANGUAGE_LABELS: Record<string, string> = {
  por: 'Português',
  pt: 'Português',
  'pt-br': 'Português (BR)',
  eng: 'English',
  en: 'English',
  spa: 'Español',
  es: 'Español',
  jpn: '日本語',
  ja: '日本語',
  fra: 'Français',
  fr: 'Français',
};

export const WATCHED_COMPLETION_RATIO = 0.9;
export const RESUME_MAX_RATIO = 0.95;
export const STARTED_MIN_RATIO = 0.03;
export const AUTO_COMPLETE_PREVIOUS_MIN_RATIO = 0.6;
export const EPISODE_END_NEXT_COUNTDOWN_SECONDS = 10;
