import { APP_VERSION } from '../constants/appVersion';
import { SUBTITLE_PREF_DEFAULTS } from '../constants/playback';

export interface LibraryEpisode {
  name: string;
  file: string;
  season?: string | null;
  subtitles: Array<{ lang: string; url: string }>;
  url: string;
  tmdb_name?: string | null;
}

export interface LibraryDisplayItem {
  key: string;
  title: string;
  type: string;
  stream_type: 'normal' | 'hls';
  episodes: LibraryEpisode[];
  url: string;
  poster?: string | null;
  backdrop?: string | null;
  pt_title?: string | null;
  original_title?: string | null;
  use_original_title?: boolean;
  overview?: string | null;
  rating?: number | null;
  year?: string | null;
  genres?: string[];
  tags?: string | null;
}

export interface ContinueWatchingEntry {
  item_key: string;
  item_title: string;
  item_type: string;
  item_poster?: string | null;
  episode_url: string;
  episode_name: string;
  position: number;
  duration: number;
}

export interface CategoryTab {
  type: string;
  label: string;
}

export interface UserPlaybackPrefs {
  subColor: string;
  subSize: number;
  subPos: number;
  subLang: string;
  audioLang: string;
}

export interface ProgressEntry {
  position: number;
  duration: number;
}

// ── Estado central do app (Model) ───────────────────────────────────────────────
// Mutável + notify(): as Views assinam via useVaultState e re-renderizam a cada notify,
// espelhando o ciclo render() do app original.
class VaultAppState {
  library: Record<string, LibraryDisplayItem[]> = {};
  libraryByKey: Record<string, LibraryDisplayItem> = {};
  metaKeys = new Set<string>();
  readyTypes = new Set<string>();
  libraryDone = false;
  progressCache: Record<string, ProgressEntry> = {};
  continueWatchingItems: ContinueWatchingEntry[] = [];
  currentTab = 'all';
  searchQuery = '';
  categories: CategoryTab[] = [];
  adminFolders: Array<[string, string]> = [];

  isLoggedIn = false;
  isAdmin = false;
  // "v1.5" embaixo da logo — acompanha a versão real do app (package.json)
  appVersion = `v${APP_VERSION}`;
  // auto-update: versão mais nova disponível no servidor (null = app em dia)
  updateAvailableVersion: string | null = null;

  streamHost: string = '';
  streamRouteLabel: '' | 'pro' | 'delux' = '';

  userPrefs: UserPlaybackPrefs = { ...SUBTITLE_PREF_DEFAULTS };

  private subscribers = new Set<() => void>();
  private version = 0;

  subscribe = (onChange: () => void): (() => void) => {
    this.subscribers.add(onChange);
    return () => this.subscribers.delete(onChange);
  };

  getVersion = (): number => this.version;

  notify = (): void => {
    this.version++;
    this.subscribers.forEach((onChange) => onChange());
  };

  resetLibrary(): void {
    this.library = {};
    this.libraryByKey = {};
    this.metaKeys = new Set();
    this.readyTypes = new Set();
    this.libraryDone = false;
  }

  removeLibraryItem(itemKey: string): void {
    const item = this.libraryByKey[itemKey];
    if (item && this.library[item.type]) {
      this.library[item.type] = this.library[item.type].filter((candidate) => candidate.key !== itemKey);
    }
    delete this.libraryByKey[itemKey];
    this.notify();
  }

  patchLibraryItem(itemKey: string, patch: Partial<LibraryDisplayItem>): void {
    const item = this.libraryByKey[itemKey];
    if (!item) return;
    // substitui o objeto (imutável) em vez de mutar: MediaCard é memoizado por
    // identidade do item, então a mudança precisa gerar uma referência nova
    const next = { ...item, ...patch };
    this.libraryByKey[itemKey] = next;
    if (this.library[item.type]) {
      this.library[item.type] = this.library[item.type].map((candidate) =>
        candidate.key === itemKey ? next : candidate,
      );
    }
    this.notify();
  }
}

export const vaultAppState = new VaultAppState();
