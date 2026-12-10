'use client';

import Hls from 'hls.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EPISODE_END_NEXT_COUNTDOWN_SECONDS,
  HLS_PLAYER_CONFIG,
  PLAYER_NAV_HOLD_MS,
  PRELOAD_BYTES,
  RESUME_MAX_RATIO,
  SUBTITLE_COLORS,
} from '@/constants/playback';
import { loadContinueWatching, loadProgress, bestProgressOf, firstUnwatchedEpisodeOf } from '@/controllers/libraryController';
import {
  registerOpenInfoHandler,
  registerPlayerController,
  openInfoOverlay,
  type HostPlayerState,
  type OpenPlayerOptions,
} from '@/controllers/playerBridge';
import { savePreferences, registerPreferencesAppliedHandler } from '@/controllers/preferencesController';
import { autoCompletePreviousEpisodes } from '@/controllers/progressController';
import { emitHostState } from '@/controllers/remoteControlController';
import { streamUrl } from '@/controllers/streamRouteController';
import { apiFetch, getAuthToken } from '@/services/apiClient';
import { useVaultState } from '@/hooks/useVaultState';
import { vaultAppState, type LibraryDisplayItem, type LibraryEpisode } from '@/models/vaultAppState';
import { displayTitleOf, formatEpisodeLabel, formatPlaybackTime, languageLabel } from '@/utils/formatters';
import { isDesktopApp } from '@/utils/platform';
import {
  audioTrackLabel,
  currentAudioTrack,
  findAudioByLanguage,
  selectAudioTrack,
  startOnPreferredVersion,
} from './hlsVersions';
import { lockScroll, unlockScroll } from '@/utils/scrollLock';
import { registerFullscreenPromptAcceptHandler, showFullscreenPrompt } from '@/components/player/FullscreenPrompt';

const CONTROLS_HIDE_DELAY_MS = 3000;
const OSD_HIDE_DELAY_MS = 1200;
const PROGRESS_SAVE_INTERVAL_MS = 10000;
const STALL_RECOVERY_DELAY_MS = 2000;
const MEDIA_ERROR_MAX_RETRIES = 2;

const CONTROL_EXCLUDE_SELECTOR =
  '.player-controls, .player-close-btn, .player-fit-btn, .player-top-btns, .player-placeholder, .sub-wrap, .pbtn, .ep-end';

const PLAYER_FOCUSABLE_SELECTOR =
  '#playerSeek, .player-row .pbtn, .mobile-center-ctrl button, .player-top-btns button, .sub-slider, .color-pick, .sub-opt, #volSlider';

const FIT_MODES = [
  { id: 'contain', label: 'Normal' },
  { id: 'cover', label: 'Preencher' },
  { id: 'fill', label: 'Esticar' },
] as const;

const isIOS = () =>
  typeof navigator !== 'undefined' &&
  (/iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent)));

const isMobileDevice = () =>
  typeof navigator !== 'undefined' &&
  (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent)));

// Janela nativa do Tauri quando rodando no app desktop; null no navegador comum.
const tauriWindow = () => {
  if (!isDesktopApp() || typeof window === 'undefined' || !window.__TAURI__) return null;
  return window.__TAURI__.window.getCurrentWindow();
};

interface CurrentEpisodeInfo {
  url: string;
  item_key: string;
  item_title: string;
  item_type: string;
  item_poster: string | null;
  episode_name: string;
}

interface SubtitleMenuTrack {
  lang: string;
  name?: string;
}

export default function PlayerModal() {
  const state = useVaultState();

  // ── Estado estrutural (re-renderiza) ─────────────────────────────────────────
  const [open, setOpen] = useState(false);
  const [item, setItem] = useState<LibraryDisplayItem | null>(null);
  const [placeholderVisible, setPlaceholderVisible] = useState(false);
  const [selectorMode, setSelectorMode] = useState(false);
  const [episodeListOpen, setEpisodeListOpen] = useState(false);
  const [activeEpisodeUrl, setActiveEpisodeUrl] = useState<string | null>(null);
  const [controlsHidden, setControlsHidden] = useState(false);
  const [subMenuOpen, setSubMenuOpen] = useState(false);
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [subtitleTracks, setSubtitleTracks] = useState<SubtitleMenuTrack[]>([]);
  const [audioTracks, setAudioTracks] = useState<Array<{ label: string; lang: string; active: boolean }>>([]);
  const [subtitlePref, setSubtitlePrefState] = useState('off');
  const [osdText, setOsdText] = useState('');
  const [osdVisible, setOsdVisible] = useState(false);
  const [loaderVisible, setLoaderVisible] = useState(false);
  const [transitionVisible, setTransitionVisible] = useState(false);
  const [transitionName, setTransitionName] = useState('');
  const [episodeEndVisible, setEpisodeEndVisible] = useState(false);
  const [episodeEndNextLabel, setEpisodeEndNextLabel] = useState('');
  const [fitIndex, setFitIndex] = useState(0);
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(true);
  const [bufferDotClass, setBufferDotClass] = useState('player-buf-dot');

  // ── Refs imperativas ─────────────────────────────────────────────────────────
  const videoRef = useRef<HTMLVideoElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const seekRef = useRef<HTMLInputElement>(null);
  const volSliderRef = useRef<HTMLInputElement>(null);
  const progPlayedRef = useRef<HTMLDivElement>(null);
  const progBufferedRef = useRef<HTMLDivElement>(null);
  const timeTextRef = useRef<HTMLSpanElement>(null);
  const dlSpeedRef = useRef<HTMLDivElement>(null);
  const transitionFillRef = useRef<HTMLDivElement>(null);
  const cueStyleRef = useRef<HTMLStyleElement | null>(null);

  const itemRef = useRef<LibraryDisplayItem | null>(null);
  const currentEpisodeRef = useRef<CurrentEpisodeInfo | null>(null);
  const subtitlePrefRef = useRef('off');
  const hlsRef = useRef<Hls | null>(null);
  const isHlsJsRef = useRef(false);
  const hlsNativeRef = useRef(false);
  const openRef = useRef(false);
  const scrubbing = useRef(false);
  const controlsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const osdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const progressTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stallTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const errorRetries = useRef(0);
  const lastSentSecond = useRef(0);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const transitionAbortRef = useRef<AbortController | null>(null);
  const videoTotalBytes = useRef(0);
  const speedBufferEnd = useRef(0);
  const speedBufferTime = useRef(0);
  const lastPerfEntryCount = useRef(0);
  const lastTtfbMs = useRef<number | null>(null);
  const lastSpeedLabel = useRef('');
  const episodeEndTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const episodeEndNextRef = useRef<LibraryEpisode | null>(null);
  const episodeEndVisibleRef = useRef(false);
  const transitionVisibleRef = useRef(false);
  const loaderVisibleRef = useRef(false);
  const playerNavMode = useRef(false);
  const playerFocusRef = useRef<HTMLElement | null>(null);
  const editingSlider = useRef(false);
  const holdKeyRef = useRef<'up' | 'down' | null>(null);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdFiredRef = useRef(false);
  const touchStart = useRef({ x: 0, y: 0, volume: 0, time: 0 });
  const swiping = useRef(false);
  const swipeAxis = useRef<'x' | 'y' | null>(null);
  const lastTapAt = useRef(0);
  const wasControlsHidden = useRef(false);
  const subSettingsRef = useRef({
    color: vaultAppState.userPrefs.subColor,
    size: vaultAppState.userPrefs.subSize,
    position: vaultAppState.userPrefs.subPos,
  });

  const video = () => videoRef.current!;
  const wrap = () => wrapRef.current!;

  // ── Legendas: estilo dos cues ────────────────────────────────────────────────
  const applyCuePosition = useCallback(() => {
    const player = videoRef.current;
    if (!player) return;
    Array.from(player.textTracks).forEach((textTrack) => {
      if (!textTrack.cues) return;
      for (let index = 0; index < textTrack.cues.length; index++) {
        const cue = textTrack.cues[index] as VTTCue;
        cue.snapToLines = false;
        cue.line = subSettingsRef.current.position; // 0–100 = % do topo do vídeo
      }
    });
  }, []);

  const applyCueStyle = useCallback(() => {
    if (!cueStyleRef.current) {
      cueStyleRef.current = document.createElement('style');
      document.head.appendChild(cueStyleRef.current);
    }
    const settings = subSettingsRef.current;
    cueStyleRef.current.textContent = `
      .player-wrap video::cue {
        background: transparent !important;
        color: ${settings.color} !important;
        font-size: ${settings.size}rem !important;
        font-weight: 500 !important;
        text-shadow: 0 2px 6px #000, 0 0 14px #000, 2px 2px 0 #000,
                     -2px -2px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000 !important;
      }
    `;
    applyCuePosition();
  }, [applyCuePosition]);

  // ── Wake Lock — impede tela apagar durante o vídeo ───────────────────────────
  const acquireWakeLock = useCallback(async () => {
    if (!('wakeLock' in navigator) || wakeLockRef.current) return;
    try {
      wakeLockRef.current = await (navigator as Navigator & { wakeLock: { request: (type: string) => Promise<{ release: () => Promise<void> }> } }).wakeLock.request('screen');
    } catch {
      // wake lock negado — segue sem
    }
  }, []);
  const releaseWakeLock = useCallback(() => {
    if (wakeLockRef.current) {
      wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
    }
  }, []);

  // ── Controles auto-hide ──────────────────────────────────────────────────────
  const hideControls = useCallback(() => {
    if (playerNavMode.current) return; // não esconder controles enquanto navega por controle
    setControlsHidden(true);
    setSubMenuOpen(false);
    setAudioMenuOpen(false);
  }, []);

  const showControls = useCallback(() => {
    setControlsHidden(false);
    if (controlsTimer.current) clearTimeout(controlsTimer.current);
    controlsTimer.current = setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) hideControls();
    }, CONTROLS_HIDE_DELAY_MS);
  }, [hideControls]);

  const showOsd = useCallback((text: string) => {
    setOsdText(text);
    setOsdVisible(true);
    if (osdTimer.current) clearTimeout(osdTimer.current);
    osdTimer.current = setTimeout(() => setOsdVisible(false), OSD_HIDE_DELAY_MS);
  }, []);

  // ── Fullscreen ───────────────────────────────────────────────────────────────
  // No fullscreen nativo do desktop (Tauri) document.fullscreenElement/fullscreenchange
  // não disparam — o estado vive neste flag, atualizado por enter/exitFullscreen.
  const nativeFullscreenRef = useRef(false);

  const isFullscreen = useCallback(() => {
    if (tauriWindow()) return nativeFullscreenRef.current;
    const wrapElement = wrapRef.current;
    const playerElement = videoRef.current as (HTMLVideoElement & { webkitDisplayingFullscreen?: boolean }) | null;
    const doc = document as Document & {
      webkitFullscreenElement?: Element;
      mozFullScreenElement?: Element;
      msFullscreenElement?: Element;
    };
    return Boolean(
      wrapElement?.classList.contains('ios-fullscreen') ||
        playerElement?.webkitDisplayingFullscreen ||
        document.fullscreenElement ||
        doc.webkitFullscreenElement ||
        doc.mozFullScreenElement ||
        doc.msFullscreenElement,
    );
  }, []);

  const enterFullscreen = useCallback(async () => {
    const nativeWindow = tauriWindow();
    if (nativeWindow) {
      try {
        await nativeWindow.setFullscreen(true);
        nativeFullscreenRef.current = true;
      } catch {
        // fullscreen nativo indisponível
      }
      return;
    }
    const wrapElement = wrapRef.current;
    const playerElement = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!wrapElement || !playerElement) return;
    if (isIOS()) {
      if (playerElement.webkitEnterFullscreen) {
        playerElement.webkitEnterFullscreen();
        return;
      }
      wrapElement.classList.add('ios-fullscreen');
      return;
    }
    let entered = false;
    try {
      const wrapWithVendor = wrapElement as HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> };
      if (wrapElement.requestFullscreen) {
        await wrapElement.requestFullscreen();
        entered = true;
      } else if (wrapWithVendor.webkitRequestFullscreen) {
        await wrapWithVendor.webkitRequestFullscreen();
        entered = true;
      }
    } catch {
      // fullscreen negado pelo browser
    }
    if (entered) {
      try {
        await (screen.orientation as ScreenOrientation & { lock?: (orientation: string) => Promise<void> }).lock?.('landscape');
      } catch {
        // orientação não suportada
      }
    }
  }, []);

  const exitFullscreen = useCallback(async () => {
    const nativeWindow = tauriWindow();
    if (nativeWindow) {
      try {
        await nativeWindow.setFullscreen(false);
      } catch {
        // fullscreen nativo indisponível
      }
      nativeFullscreenRef.current = false;
      return;
    }
    const wrapElement = wrapRef.current;
    if (wrapElement?.classList.contains('ios-fullscreen')) wrapElement.classList.remove('ios-fullscreen');
    const doc = document as Document & {
      webkitFullscreenElement?: Element;
      webkitExitFullscreen?: () => void;
      mozFullScreenElement?: Element;
      mozCancelFullScreen?: () => void;
      msFullscreenElement?: Element;
      msExitFullscreen?: () => void;
    };
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
    } catch {
      // já fora do fullscreen
    }
    if (doc.webkitFullscreenElement) doc.webkitExitFullscreen?.();
    if (doc.mozFullScreenElement) doc.mozCancelFullScreen?.();
    if (doc.msFullscreenElement) doc.msExitFullscreen?.();
    try {
      (screen.orientation as ScreenOrientation & { unlock?: () => void }).unlock?.();
    } catch {
      // orientação não suportada
    }
    // Dá tempo ao browser de processar a saída antes de prosseguir
    await new Promise((resolve) => setTimeout(resolve, 300));
  }, []);

  // ── Estado emitido ao controle remoto ───────────────────────────────────────
  const getAvailableSubtitles = useCallback((): Array<{ lang: string; label: string }> => {
    if (hlsRef.current) {
      return (hlsRef.current.subtitleTracks || []).map((track) => ({ lang: track.lang || '', label: track.name || track.lang || '' }));
    }
    const player = videoRef.current;
    if (!player) return [];
    return Array.from(player.textTracks || [])
      .filter((track) => track.kind === 'subtitles' || track.kind === 'captions')
      .map((track) => ({ lang: track.language, label: track.label || track.language }));
  }, []);

  const getAvailableAudios = useCallback((): Array<{ lang: string; label: string }> => {
    if (hlsRef.current) {
      return (hlsRef.current.allAudioTracks || []).map((track, index) => ({
        lang: track.lang || '',
        label: audioTrackLabel(track, index),
      }));
    }
    const playerWithAudio = videoRef.current as
      | (HTMLVideoElement & { audioTracks?: ArrayLike<{ language: string; label: string }> })
      | null;
    if (playerWithAudio?.audioTracks) {
      return Array.from(playerWithAudio.audioTracks).map(
        (track, index) => ({
          lang: track.language,
          label: track.label || languageLabel(track.language) || `Faixa ${index + 1}`,
        }),
      );
    }
    return [];
  }, []);

  const getCurrentAudioLanguage = useCallback((): string => {
    if (hlsRef.current && hlsRef.current.audioTracks?.length) {
      return currentAudioTrack(hlsRef.current)?.lang || '';
    }
    const playerWithAudio = videoRef.current as (HTMLVideoElement & { audioTracks?: ArrayLike<{ enabled: boolean; language: string }> }) | null;
    if (playerWithAudio?.audioTracks) {
      const enabledTrack = Array.from(playerWithAudio.audioTracks).find((track) => track.enabled);
      return enabledTrack?.language || '';
    }
    return '';
  }, []);

  const buildHostState = useCallback((): HostPlayerState => {
    const player = videoRef.current;
    return {
      playing: Boolean(player && !player.paused),
      position: player?.currentTime || 0,
      duration: player?.duration || 0,
      subtitle: subtitlePrefRef.current,
      audio: getCurrentAudioLanguage(),
      item_key: itemRef.current?.key ?? null,
      item_poster: itemRef.current?.poster ?? null,
      episode_url: currentEpisodeRef.current?.url ?? null,
      episode_name:
        currentEpisodeRef.current?.episode_name ?? (itemRef.current ? displayTitleOf(itemRef.current) : null),
      availableSubs: getAvailableSubtitles(),
      availableAudios: getAvailableAudios(),
      fullscreen: isFullscreen(),
      loading: loaderVisibleRef.current,
      subColor: subSettingsRef.current.color,
      subSize: subSettingsRef.current.size,
      subPos: subSettingsRef.current.position,
    };
  }, [getAvailableAudios, getAvailableSubtitles, getCurrentAudioLanguage, isFullscreen]);

  const emitState = useCallback(() => emitHostState(), []);

  // ── Progresso ────────────────────────────────────────────────────────────────
  const saveProgress = useCallback(
    (force = false) => {
      const player = videoRef.current;
      const currentEpisode = currentEpisodeRef.current;
      if (!currentEpisode || !player?.duration) return;
      const position = player.currentTime;
      const duration = player.duration;
      if (!force && (position < 5 || position > duration - 5)) return;

      vaultAppState.progressCache[currentEpisode.url] = { position, duration };

      apiFetch('/api/progress', {
        method: 'POST',
        body: {
          item_key: currentEpisode.item_key,
          item_title: currentEpisode.item_title,
          item_type: currentEpisode.item_type,
          item_poster: currentEpisode.item_poster,
          episode_url: currentEpisode.url,
          episode_name: currentEpisode.episode_name,
          position,
          duration,
        },
      }).catch(() => {});
    },
    [],
  );

  const startProgressTimer = useCallback(() => {
    if (progressTimer.current) clearInterval(progressTimer.current);
    progressTimer.current = setInterval(() => saveProgress(), PROGRESS_SAVE_INTERVAL_MS);
  }, [saveProgress]);

  // ── HLS ──────────────────────────────────────────────────────────────────────
  const destroyHls = useCallback(() => {
    if (hlsRef.current) {
      try {
        hlsRef.current.destroy();
      } catch {
        // instância já destruída
      }
      hlsRef.current = null;
    }
    isHlsJsRef.current = false;
    hlsNativeRef.current = false;
  }, []);

  const hlsMasterUrl = (episodeUrl: string) => '/hls' + episodeUrl.slice('/stream'.length);

  // Define a legenda EFETIVA do vídeo a partir da preferência salva (userPrefs.subLang):
  // usa a preferida só se este vídeo a tiver; senão fica desligada — SEM alterar o prefs salvo.
  const resolveSubtitlePreference = useCallback((availableLangs: string[]) => {
    const preferred = vaultAppState.userPrefs.subLang;
    const effective = preferred !== 'off' && availableLangs.includes(preferred) ? preferred : 'off';
    subtitlePrefRef.current = effective;
    setSubtitlePrefState(effective);
  }, []);

  const setSubtitle = useCallback(
    (lang: string) => {
      subtitlePrefRef.current = lang;
      setSubtitlePrefState(lang);
      savePreferences({ subLang: lang });
      setSubMenuOpen(false);

      const player = videoRef.current;
      if (hlsRef.current) {
        // HLS: legenda vem do manifest (hls.subtitleTracks)
        if (lang === 'off') {
          hlsRef.current.subtitleDisplay = false;
          hlsRef.current.subtitleTrack = -1;
        } else {
          hlsRef.current.subtitleDisplay = true;
          hlsRef.current.subtitleTrack = hlsRef.current.subtitleTracks.findIndex((track) => track.lang === lang);
        }
      } else if (player) {
        Array.from(player.textTracks).forEach((track) => {
          track.mode = lang !== 'off' && track.language === lang ? 'showing' : 'disabled';
        });
      }
      emitState();
    },
    [emitState],
  );

  const refreshNativeAudioMenu = useCallback(() => {
    const playerWithAudio = videoRef.current as (HTMLVideoElement & { audioTracks?: ArrayLike<{ enabled: boolean; language: string; label: string }> & { addEventListener?: unknown } }) | null;
    const tracks = playerWithAudio?.audioTracks;
    const trackList = tracks ? Array.from(tracks) : [];
    if (trackList.length <= 1) {
      setAudioTracks([]);
      setAudioMenuOpen(false);
      return;
    }
    // aplica o idioma de áudio preferido (se este vídeo o tiver)
    const preferredAudio = vaultAppState.userPrefs.audioLang;
    if (preferredAudio) {
      const preferredTrack = trackList.find((track) => track.language === preferredAudio);
      if (preferredTrack && !preferredTrack.enabled) {
        trackList.forEach((track) => {
          track.enabled = track === preferredTrack;
        });
      }
    }
    setAudioTracks(
      trackList.map((track, index) => ({
        label: track.label || languageLabel(track.language) || `Faixa ${index + 1}`,
        lang: track.language || '',
        active: track.enabled,
      })),
    );
  }, []);

  const refreshHlsAudioMenu = useCallback(() => {
    const hls = hlsRef.current;
    // todas as versões do master (legendado, dublado...) — ver hlsVersions.ts
    const tracks = hls?.allAudioTracks || [];
    if (!hls || tracks.length <= 1) {
      setAudioTracks([]);
      setAudioMenuOpen(false);
      return;
    }
    // aplica o idioma de áudio preferido (se este vídeo o tiver)
    const preferredAudio = vaultAppState.userPrefs.audioLang;
    if (preferredAudio && currentAudioTrack(hls)?.lang !== preferredAudio) {
      const preferred = findAudioByLanguage(hls, preferredAudio);
      if (preferred) selectAudioTrack(hls, preferred);
    }
    const current = currentAudioTrack(hls);
    setAudioTracks(
      tracks.map((track, index) => ({
        label: audioTrackLabel(track, index),
        lang: track.lang || '',
        active: track === current,
      })),
    );
  }, []);

  // Legenda do HLS vem do manifest; NAME é amigável (Português (Brasil)) → usa NAME
  const refreshHlsSubtitleMenu = useCallback(() => {
    const hls = hlsRef.current;
    const tracks = hls?.subtitleTracks || [];
    resolveSubtitlePreference(tracks.map((track) => track.lang || ''));
    setSubtitleTracks(tracks.map((track) => ({ lang: track.lang || '', name: track.name })));
    if (!hls) return;
    // off: não exibe nada (ignora o DEFAULT=YES do manifest)
    if (subtitlePrefRef.current === 'off') {
      hls.subtitleDisplay = false;
      hls.subtitleTrack = -1;
      Array.from(video().textTracks).forEach((track) => {
        track.mode = 'disabled';
      });
      emitState();
      return;
    }
    const preferredIndex = tracks.findIndex((track) => track.lang === subtitlePrefRef.current);
    if (preferredIndex >= 0) {
      hls.subtitleDisplay = true;
      hls.subtitleTrack = preferredIndex;
    }
    emitState();
  }, [emitState, resolveSubtitlePreference]);

  const loadSidecarTracks = useCallback(
    (episode: LibraryEpisode) => {
      const player = video();
      // Desabilita antes de remover para evitar legendas fantasmas do vídeo anterior
      Array.from(player.textTracks).forEach((track) => {
        track.mode = 'disabled';
      });
      Array.from(player.querySelectorAll('track')).forEach((trackElement) => trackElement.remove());

      // HLS via hls.js: legenda vem do manifest — não cria <track> sidecar
      if (isHlsJsRef.current) {
        setSubtitleTracks([]);
        setAudioTracks([]);
        setSubMenuOpen(false);
        setAudioMenuOpen(false);
        return;
      }

      const subtitles = episode.subtitles || [];
      resolveSubtitlePreference(subtitles.map((subtitle) => subtitle.lang));
      subtitles.forEach((subtitle) => {
        const trackElement = document.createElement('track');
        trackElement.kind = 'subtitles';
        trackElement.label = languageLabel(subtitle.lang);
        trackElement.srclang = subtitle.lang;
        trackElement.src = subtitle.url + '?token=' + encodeURIComponent(getAuthToken() || '');
        trackElement.addEventListener('load', function (this: HTMLTrackElement) {
          const textTrack = this.track;
          if (!textTrack?.cues) return;
          for (let index = 0; index < textTrack.cues.length; index++) {
            const cue = textTrack.cues[index] as VTTCue;
            cue.snapToLines = false;
            cue.line = subSettingsRef.current.position;
          }
        });
        player.appendChild(trackElement);
      });

      setSubtitleTracks(subtitles.map((subtitle) => ({ lang: subtitle.lang })));

      // Áudio: esconde até o novo vídeo carregar — audioTracks ainda é do vídeo anterior
      setAudioTracks([]);
      setAudioMenuOpen(false);

      player.addEventListener(
        'loadedmetadata',
        () => {
          // HLS nativo (Safari/iOS): faixas vêm dos textTracks/audioTracks nativos
          if (hlsNativeRef.current) {
            const nativeSubtitles = Array.from(player.textTracks)
              .filter((track) => track.kind === 'subtitles' || track.kind === 'captions')
              .map((track) => ({ lang: track.language, name: track.label }));
            resolveSubtitlePreference(nativeSubtitles.map((subtitle) => subtitle.lang));
            setSubtitleTracks(nativeSubtitles);
          }
          Array.from(player.textTracks).forEach((track) => {
            track.mode = subtitlePrefRef.current !== 'off' && track.language === subtitlePrefRef.current ? 'showing' : 'disabled';
          });
          if (!isHlsJsRef.current) refreshNativeAudioMenu();
          emitState();
        },
        { once: true },
      );
    },
    [emitState, refreshNativeAudioMenu, resolveSubtitlePreference],
  );

  // ── Fim de episódio ──────────────────────────────────────────────────────────
  const markCurrentEpisodeWatched = useCallback(() => {
    const currentEpisode = currentEpisodeRef.current;
    const player = videoRef.current;
    if (!currentEpisode) return;
    const duration = player?.duration || vaultAppState.progressCache[currentEpisode.url]?.duration || 1;
    vaultAppState.progressCache[currentEpisode.url] = { position: duration, duration };
    apiFetch('/api/progress', {
      method: 'POST',
      body: {
        item_key: currentEpisode.item_key,
        item_title: currentEpisode.item_title,
        item_type: currentEpisode.item_type,
        item_poster: currentEpisode.item_poster,
        episode_url: currentEpisode.url,
        episode_name: currentEpisode.episode_name,
        position: duration,
        duration,
      },
    }).catch(() => {});
  }, []);

  const hideEpisodeEnd = useCallback(() => {
    setEpisodeEndVisible(false);
    episodeEndVisibleRef.current = false;
    if (episodeEndTimer.current) clearInterval(episodeEndTimer.current);
    episodeEndTimer.current = null;
    episodeEndNextRef.current = null;
  }, []);

  // ── Transição entre episódios (preload + barra) ──────────────────────────────
  const hideEpisodeTransition = useCallback(() => {
    if (transitionFillRef.current) {
      transitionFillRef.current.style.transition = '';
      transitionFillRef.current.style.width = '0%';
    }
    setTransitionVisible(false);
    transitionVisibleRef.current = false;
  }, []);

  const playEpisode = useCallback(
    (episode: LibraryEpisode, playingItem: LibraryDisplayItem, resumeAt = 0) => {
      hideEpisodeEnd();
      const player = video();
      if (currentEpisodeRef.current && player.duration) saveProgress(true);
      if (progressTimer.current) clearInterval(progressTimer.current);

      currentEpisodeRef.current = {
        url: episode.url,
        item_key: playingItem.key,
        item_title: displayTitleOf(playingItem),
        item_type: playingItem.type,
        item_poster: playingItem.poster || null,
        episode_name: episode.name,
      };
      setActiveEpisodeUrl(episode.url);

      subtitlePrefRef.current = 'off'; // estado efetivo; resolveSubtitlePreference eleva à preferência se o vídeo tiver a faixa
      setSubtitlePrefState('off');

      destroyHls();
      isHlsJsRef.current = playingItem.stream_type === 'hls' && Hls.isSupported();
      hlsNativeRef.current = playingItem.stream_type === 'hls' && !isHlsJsRef.current; // Safari/iOS: HLS nativo

      loadSidecarTracks(episode);

      if (playingItem.stream_type === 'hls') {
        videoTotalBytes.current = 0;
        if (isHlsJsRef.current) {
          const hls = new Hls({
            ...HLS_PLAYER_CONFIG,
            xhrSetup: (xhr: XMLHttpRequest) => xhr.setRequestHeader('Authorization', 'Bearer ' + getAuthToken()),
          });
          hlsRef.current = hls;
          hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, refreshHlsAudioMenu);
          hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, refreshHlsAudioMenu);
          hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, refreshHlsSubtitleMenu);
          hls.on(Hls.Events.MANIFEST_PARSED, () => startOnPreferredVersion(hls, vaultAppState.userPrefs.audioLang));
          hls.loadSource(hlsMasterUrl(episode.url));
          hls.attachMedia(player);
        } else {
          player.src = hlsMasterUrl(episode.url) + '?token=' + encodeURIComponent(getAuthToken() || '');
        }
      } else {
        const episodeUrl = streamUrl(episode.url) + '?token=' + encodeURIComponent(getAuthToken() || '');
        videoTotalBytes.current = 0;
        player.src = episodeUrl;
        fetch(episodeUrl, { headers: { Range: 'bytes=0-0' } })
          .then((response) => {
            const contentRange = response.headers.get('Content-Range');
            if (contentRange) {
              const totalBytes = parseInt(contentRange.split('/')[1]);
              if (totalBytes > 0) videoTotalBytes.current = totalBytes;
            }
          })
          .catch(() => {});
      }

      if (progPlayedRef.current) progPlayedRef.current.style.transform = 'scaleX(0)';
      if (progBufferedRef.current) progBufferedRef.current.style.transform = 'scaleX(0)';
      if (seekRef.current) seekRef.current.value = '0';
      if (timeTextRef.current) timeTextRef.current.textContent = '0:00 / 0:00';
      lastSpeedLabel.current = '';
      lastTtfbMs.current = null;
      speedBufferEnd.current = 0;
      speedBufferTime.current = 0;
      if (dlSpeedRef.current) dlSpeedRef.current.textContent = '';

      if (resumeAt > 5) {
        const resumePlayback = () => {
          player.currentTime = resumeAt;
          player.play().catch(() => {});
        };
        if (player.readyState >= 1) resumePlayback();
        else player.addEventListener('loadedmetadata', resumePlayback, { once: true });
      } else {
        player.play().catch(() => {});
      }

      startProgressTimer();
    },
    [
      destroyHls,
      hideEpisodeEnd,
      loadSidecarTracks,
      refreshHlsAudioMenu,
      refreshHlsSubtitleMenu,
      saveProgress,
      startProgressTimer,
    ],
  );

  const preloadAndPlayEpisode = useCallback(
    async (episode: LibraryEpisode, playingItem: LibraryDisplayItem, startPosition = 0) => {
      if (transitionAbortRef.current) {
        transitionAbortRef.current.abort();
        transitionAbortRef.current = null;
      }
      setTransitionName(formatEpisodeLabel(playingItem, episode));
      setTransitionVisible(true);
      transitionVisibleRef.current = true;
      if (transitionFillRef.current) {
        transitionFillRef.current.style.transition = '';
        transitionFillRef.current.style.width = '0%';
      }

      const abortController = new AbortController();
      transitionAbortRef.current = abortController;
      const fill = () => transitionFillRef.current;

      const waitForFillTransition = () =>
        new Promise<void>((resolve) => {
          const fillElement = fill();
          if (!fillElement) return resolve();
          const settle = () => resolve();
          fillElement.addEventListener('transitionend', settle, { once: true });
          abortController.signal.addEventListener('abort', settle, { once: true });
        });

      // HLS: não dá pra fazer byte-range — apenas timer de 5s e então play
      if (playingItem.stream_type === 'hls') {
        const fillElement = fill();
        if (fillElement) {
          void fillElement.offsetWidth;
          fillElement.style.transition = 'width 5s linear';
          fillElement.style.width = '100%';
        }
        await waitForFillTransition();
        if (abortController.signal.aborted) return; // fechou durante o carregamento → não inicia o vídeo
        hideEpisodeTransition();
        playEpisode(episode, playingItem, startPosition);
        return;
      }

      const preloadUrl = streamUrl(episode.url) + '?token=' + encodeURIComponent(getAuthToken() || '');

      try {
        const response = await fetch(preloadUrl, {
          headers: { Range: `bytes=0-${PRELOAD_BYTES - 1}` },
          signal: abortController.signal,
        });

        // Fase 1: download real — barra 0% → 50%
        const reader = response.body!.getReader();
        let receivedBytes = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          receivedBytes += value.length;
          const fillElement = fill();
          if (fillElement) fillElement.style.width = Math.min(50, (receivedBytes / PRELOAD_BYTES) * 50).toFixed(1) + '%';
        }

        if (!abortController.signal.aborted) {
          // Fase 2: timer de 5s — barra 51% → 100%
          const fillElement = fill();
          if (fillElement) {
            fillElement.style.width = '51%';
            void fillElement.offsetWidth;
            fillElement.style.transition = 'width 5s linear';
            fillElement.style.width = '100%';
          }
          await waitForFillTransition();
          if (!abortController.signal.aborted) {
            hideEpisodeTransition();
            playEpisode(episode, playingItem, startPosition);
          }
        }
      } catch (error) {
        if ((error as Error).name !== 'AbortError') {
          hideEpisodeTransition();
          playEpisode(episode, playingItem, startPosition);
        }
      }
    },
    [hideEpisodeTransition, playEpisode],
  );

  const goToNextEpisode = useCallback(() => {
    const nextEpisode = episodeEndNextRef.current;
    markCurrentEpisodeWatched();
    hideEpisodeEnd();
    if (nextEpisode && itemRef.current) {
      void preloadAndPlayEpisode(nextEpisode, itemRef.current, 0);
    }
  }, [hideEpisodeEnd, markCurrentEpisodeWatched, preloadAndPlayEpisode]);

  const showEpisodeEnd = useCallback(
    (nextEpisode: LibraryEpisode | null) => {
      episodeEndNextRef.current = nextEpisode;
      hideControls();
      setEpisodeEndVisible(true);
      episodeEndVisibleRef.current = true;

      if (nextEpisode) {
        let secondsLeft = EPISODE_END_NEXT_COUNTDOWN_SECONDS;
        setEpisodeEndNextLabel(`Próximo episódio (${secondsLeft})`);
        if (episodeEndTimer.current) clearInterval(episodeEndTimer.current);
        episodeEndTimer.current = setInterval(() => {
          secondsLeft--;
          if (secondsLeft <= 0) {
            goToNextEpisode();
            return;
          }
          setEpisodeEndNextLabel(`Próximo episódio (${secondsLeft})`);
        }, 1000);
      }
    },
    [goToNextEpisode, hideControls],
  );

  // ── Abrir / fechar player ────────────────────────────────────────────────────
  const openPlayer = useCallback(
    (itemToPlay: LibraryDisplayItem, options: OpenPlayerOptions = {}) => {
      if (transitionAbortRef.current) {
        transitionAbortRef.current.abort();
        transitionAbortRef.current = null;
      }
      hideEpisodeTransition();
      lastSentSecond.current = 0;
      videoTotalBytes.current = 0;
      speedBufferEnd.current = 0;
      speedBufferTime.current = 0;
      lastPerfEntryCount.current = performance.getEntriesByType('resource').length;
      lastTtfbMs.current = null;
      if (dlSpeedRef.current) dlSpeedRef.current.textContent = '';

      itemRef.current = itemToPlay;
      setItem(itemToPlay);
      setOpen(true);
      openRef.current = true;

      const fromContinueWatching = Boolean(options.episodeUrl);
      const isMultiEpisode = itemToPlay.episodes.length > 1;
      let startEpisodeUrl = options.episodeUrl || null;
      let startPosition = options.position || 0;

      // Se não veio de CW, verifica episódio com progresso parcial ou primeiro não assistido
      if (!fromContinueWatching && isMultiEpisode) {
        const progress = bestProgressOf(itemToPlay);
        if (progress) {
          startEpisodeUrl = progress.ep.url;
          startPosition = progress.position;
        } else {
          const unwatched = firstUnwatchedEpisodeOf(itemToPlay);
          if (unwatched) startEpisodeUrl = unwatched.url;
        }
      }

      lockScroll();

      if (!isMultiEpisode) {
        setEpisodeListOpen(false);
        setPlaceholderVisible(false);
        setSelectorMode(false);
        setActiveEpisodeUrl(itemToPlay.episodes[0]?.url || null);
        if (!options.defer) {
          void preloadAndPlayEpisode(itemToPlay.episodes[0], itemToPlay, startPosition);
          showControls();
          if (isMobileDevice()) setTimeout(() => void enterFullscreen(), 250);
        }
      } else if (fromContinueWatching || startEpisodeUrl) {
        const startIndex = Math.max(
          0,
          itemToPlay.episodes.findIndex((episode) => episode.url === startEpisodeUrl),
        );
        setEpisodeListOpen(false);
        setPlaceholderVisible(false);
        setSelectorMode(false);
        setActiveEpisodeUrl(startEpisodeUrl);
        if (!options.defer) {
          void preloadAndPlayEpisode(itemToPlay.episodes[startIndex], itemToPlay, startPosition);
          showControls();
          if (isMobileDevice()) setTimeout(() => void enterFullscreen(), 250);
        }
      } else {
        setEpisodeListOpen(true);
        setActiveEpisodeUrl(null);
        setPlaceholderVisible(true);
        setSelectorMode(true);
      }
    },
    [enterFullscreen, hideEpisodeTransition, preloadAndPlayEpisode, showControls],
  );

  const closePlayer = useCallback(
    // skipInfo: fechar sem abrir a tela de informações (volta direto ao catálogo) —
    // usado quando o fechamento vem do controle remoto, não de um gesto manual.
    async (options: { openInfo?: boolean; skipInfo?: boolean } = {}) => {
      // Cancela preload/transição pendente ANTES de qualquer await — senão o vídeo pode
      // começar a tocar (áudio de fundo) depois de fechar, se ainda estava carregando.
      if (transitionAbortRef.current) {
        transitionAbortRef.current.abort();
        transitionAbortRef.current = null;
      }
      hideEpisodeTransition();
      if (isFullscreen()) await exitFullscreen();
      hideEpisodeEnd();
      saveProgress(true);
      if (progressTimer.current) clearInterval(progressTimer.current);
      if (controlsTimer.current) clearTimeout(controlsTimer.current);
      const player = videoRef.current;
      if (player) {
        player.pause();
        destroyHls();
        player.src = '';
        Array.from(player.textTracks).forEach((track) => {
          track.mode = 'disabled';
        });
        Array.from(player.querySelectorAll('track')).forEach((trackElement) => trackElement.remove());
      }
      releaseWakeLock();
      setPlaceholderVisible(false);
      setSelectorMode(false);
      const closedItem = itemRef.current;
      currentEpisodeRef.current = null;
      itemRef.current = null;
      setItem(null);
      setActiveEpisodeUrl(null);
      setBufferDotClass('player-buf-dot');
      // Encerra o modo navegação por controle (limpa borda verde e long-press pendente)
      playerNavMode.current = false;
      (window as Window & { __tvSpatial?: { clearHighlight: () => void } }).__tvSpatial?.clearHighlight();
      playerFocusRef.current = null;
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      holdKeyRef.current = null;
      holdFiredRef.current = false;
      setControlsHidden(false);
      setSubMenuOpen(false);
      setEpisodeListOpen(false);
      setOpen(false);
      openRef.current = false;
      unlockScroll();
      if (!options.skipInfo && options.openInfo && closedItem) openInfoOverlay(closedItem);
      Promise.all([loadProgress(), loadContinueWatching()]).then(() => {
        vaultAppState.notify();
        if (!options.skipInfo && !options.openInfo && closedItem) openInfoOverlay(closedItem);
      });
      emitState();
    },
    [destroyHls, emitState, exitFullscreen, hideEpisodeEnd, hideEpisodeTransition, isFullscreen, releaseWakeLock, saveProgress],
  );

  // ── Controles básicos ────────────────────────────────────────────────────────
  const togglePlay = useCallback(() => {
    const player = video();
    if (player.paused) player.play().catch(() => {});
    else player.pause();
  }, []);

  const setAudioByLanguage = useCallback(
    (lang: string) => {
      const hls = hlsRef.current;
      if (!lang || !hls) return;
      const track = findAudioByLanguage(hls, lang);
      if (!track) return;
      // preferência ANTES da troca: o refreshHlsAudioMenu roda no meio dela e reaplica a preferida
      savePreferences({ audioLang: lang });
      selectAudioTrack(hls, track);
      refreshHlsAudioMenu();
      emitState();
    },
    [emitState, refreshHlsAudioMenu],
  );

  // Prévia durante o arrasto: SÓ atualiza o estilo dos cues (nada de persistir/emitir
  // por tick — isso travava o slider). O commit acontece em applySubtitleConfig.
  const previewSubtitleConfig = useCallback(
    (patch: { subSize?: number; subPos?: number }) => {
      if (patch.subSize !== undefined) subSettingsRef.current.size = patch.subSize;
      if (patch.subPos !== undefined) subSettingsRef.current.position = patch.subPos;
      applyCueStyle();
    },
    [applyCueStyle],
  );

  const applySubtitleConfig = useCallback(
    (patch: { subColor?: string; subSize?: number; subPos?: number }) => {
      if (patch.subColor !== undefined) {
        subSettingsRef.current.color = patch.subColor;
        savePreferences({ subColor: patch.subColor });
      }
      if (patch.subSize !== undefined) {
        subSettingsRef.current.size = patch.subSize;
        savePreferences({ subSize: patch.subSize });
      }
      if (patch.subPos !== undefined) {
        subSettingsRef.current.position = patch.subPos;
        savePreferences({ subPos: patch.subPos });
      }
      applyCueStyle();
      applyCuePosition();
      emitState();
    },
    [applyCuePosition, applyCueStyle, emitState],
  );

  // ── Registro do controller (ponte imperativa) ────────────────────────────────
  useEffect(() => {
    registerPlayerController({
      openPlayer,
      closePlayer: (options) => void closePlayer(options),
      isOpen: () => openRef.current,
      play: () => videoRef.current?.play().catch(() => {}),
      pause: () => videoRef.current?.pause(),
      seekTo: (position) => {
        if (!videoRef.current) return;
        videoRef.current.currentTime = position;
        // Eco otimista: emite já com a posição-alvo, sem esperar o próximo timeupdate
        emitState();
      },
      setVolume: (volume) => {
        if (videoRef.current) videoRef.current.volume = volume;
      },
      setSubtitle,
      setAudioByLanguage,
      requestFullscreenWithPrompt: () => {
        if (!isFullscreen()) showFullscreenPrompt();
      },
      exitFullscreenAndEmit: () => {
        void exitFullscreen().then(() => emitState());
      },
      applySubtitleConfig,
      emitState,
      buildHostState,
    });
    registerFullscreenPromptAcceptHandler(() => {
      void enterFullscreen().then(() => emitState());
    });
    registerPreferencesAppliedHandler(() => {
      subSettingsRef.current = {
        color: vaultAppState.userPrefs.subColor,
        size: vaultAppState.userPrefs.subSize,
        position: vaultAppState.userPrefs.subPos,
      };
      subtitlePrefRef.current = vaultAppState.userPrefs.subLang;
      setSubtitlePrefState(vaultAppState.userPrefs.subLang);
      applyCueStyle();
    });
    applyCueStyle();
    return () => {
      registerPlayerController(null);
      registerFullscreenPromptAcceptHandler(null);
    };
  }, [
    applyCueStyle,
    applySubtitleConfig,
    buildHostState,
    closePlayer,
    emitState,
    enterFullscreen,
    exitFullscreen,
    isFullscreen,
    openPlayer,
    setAudioByLanguage,
    setSubtitle,
  ]);

  // Reexpõe openInfo do catálogo quando o overlay de info ainda não montou o próprio handler
  useEffect(() => {
    return () => registerOpenInfoHandler(null);
  }, []);

  // ── Eventos do elemento <video> ──────────────────────────────────────────────
  useEffect(() => {
    const player = videoRef.current;
    if (!player) return;

    const updateBufferInfo = () => {
      if (!player.duration || !player.buffered.length) {
        setBufferDotClass('player-buf-dot');
        if (progBufferedRef.current) progBufferedRef.current.style.transform = 'scaleX(0)';
        return;
      }
      let secondsAhead = 0;
      let bufferEnd = 0;
      for (let index = 0; index < player.buffered.length; index++) {
        if (player.buffered.start(index) <= player.currentTime + 0.5 && player.buffered.end(index) > player.currentTime) {
          secondsAhead = player.buffered.end(index) - player.currentTime;
          bufferEnd = player.buffered.end(index);
          break;
        }
      }
      setBufferDotClass(
        'player-buf-dot' + (secondsAhead >= 2 ? ' buf-green' : secondsAhead >= 1 ? ' buf-yellow' : ' buf-red'),
      );
      if (progBufferedRef.current) progBufferedRef.current.style.transform = `scaleX(${bufferEnd / player.duration})`;
    };

    const checkTtfb = () => {
      const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      for (let index = lastPerfEntryCount.current; index < entries.length; index++) {
        const entry = entries[index];
        if (entry.name.includes('/stream/') && entry.responseStart > 0) {
          lastTtfbMs.current = Math.round(entry.responseStart - entry.startTime);
        }
      }
      lastPerfEntryCount.current = entries.length;
    };

    const getSecondsAhead = () => {
      for (let index = 0; index < player.buffered.length; index++) {
        if (player.buffered.start(index) <= player.currentTime + 0.5 && player.buffered.end(index) > player.currentTime) {
          return player.buffered.end(index) - player.currentTime;
        }
      }
      return 0;
    };

    const updateDownloadSpeed = () => {
      checkTtfb();
      const speedElement = dlSpeedRef.current;
      if (!speedElement) return;
      const secondsAhead = player.duration ? getSecondsAhead() : 0;
      const aheadText = secondsAhead > 0 ? ` · ${secondsAhead.toFixed(1)}s` : '';
      const ttfbText = lastTtfbMs.current !== null ? ` · ${lastTtfbMs.current}ms` : '';

      if (!videoTotalBytes.current || !player.duration || !player.buffered.length) {
        speedElement.textContent = (lastSpeedLabel.current + ttfbText + aheadText).replace(/^ · /, '');
        return;
      }
      const lastBufferedSecond = player.buffered.end(player.buffered.length - 1);
      const now = Date.now();
      if (speedBufferTime.current > 0) {
        const deltaSeconds = (now - speedBufferTime.current) / 1000;
        const deltaBuffered = lastBufferedSecond - speedBufferEnd.current;
        if (deltaSeconds > 0 && deltaBuffered > 0) {
          const bytesPerSecond = (videoTotalBytes.current / player.duration) * (deltaBuffered / deltaSeconds);
          const megabytesPerSecond = bytesPerSecond / (1024 * 1024);
          const speedText =
            megabytesPerSecond >= 1 ? `${megabytesPerSecond.toFixed(1)} MB/s` : `${(bytesPerSecond / 1024).toFixed(0)} KB/s`;
          lastSpeedLabel.current = speedText;
          speedElement.textContent = speedText + ttfbText + aheadText;
        } else {
          // Buffer parou — mantém última velocidade, atualiza apenas ttfb+ahead
          speedElement.textContent = (lastSpeedLabel.current + ttfbText + aheadText).replace(/^ · /, '');
        }
      }
      speedBufferEnd.current = lastBufferedSecond;
      speedBufferTime.current = now;
    };

    const onTimeUpdate = () => {
      if (scrubbing.current || !player.duration) return;
      const ratio = player.currentTime / player.duration;
      if (progPlayedRef.current) progPlayedRef.current.style.transform = `scaleX(${ratio})`;

      const currentSecond = Math.floor(player.currentTime);
      if (Math.abs(currentSecond - lastSentSecond.current) >= 3) {
        lastSentSecond.current = currentSecond;
        emitState();
      }

      if (seekRef.current) seekRef.current.value = String(Math.floor(ratio * 1000));
      if (timeTextRef.current) {
        timeTextRef.current.textContent = `${formatPlaybackTime(player.currentTime)} / ${formatPlaybackTime(player.duration)}`;
      }
      updateBufferInfo();
      updateDownloadSpeed();
    };

    const onProgress = () => {
      updateBufferInfo();
      updateDownloadSpeed();
    };

    const showLoader = () => {
      setLoaderVisible(true);
      loaderVisibleRef.current = true;
    };
    const hideLoader = () => {
      setLoaderVisible(false);
      loaderVisibleRef.current = false;
    };

    // Stall persistente com buffer drenado → soft seek força nova request de Range
    const onWaiting = () => {
      showLoader();
      if (stallTimer.current) clearTimeout(stallTimer.current);
      stallTimer.current = setTimeout(() => {
        if (player.paused || !currentEpisodeRef.current) return;
        const buffered = player.buffered;
        const drained = !buffered.length || buffered.end(buffered.length - 1) < player.currentTime + 1;
        if (drained && player.readyState < 3) player.currentTime = player.currentTime;
      }, STALL_RECOVERY_DELAY_MS);
    };

    // Retry mínimo em erro de mídia — máx 2 tentativas, mesmo endpoint
    const onError = () => {
      if (!currentEpisodeRef.current || !player.currentSrc || errorRetries.current >= MEDIA_ERROR_MAX_RETRIES) return;
      errorRetries.current++;
      const position = player.currentTime;
      const source = player.currentSrc;
      setTimeout(() => {
        if (!currentEpisodeRef.current) return;
        player.src = source;
        player.addEventListener(
          'loadedmetadata',
          () => {
            if (position > 0) player.currentTime = position;
            player.play().catch(() => {});
          },
          { once: true },
        );
      }, 800 * errorRetries.current);
    };

    const onPlaying = () => {
      if (stallTimer.current) clearTimeout(stallTimer.current);
      errorRetries.current = 0;
      hideLoader();
      emitState();
    };

    const onPlay = () => {
      setPaused(false);
      void acquireWakeLock();
      emitState();
    };
    const onPause = () => {
      setPaused(true);
      saveProgress(true);
      vaultAppState.notify();
      releaseWakeLock();
      emitState();
    };

    const onEnded = () => {
      releaseWakeLock();
      let nextEpisode: LibraryEpisode | null = null;
      if (itemRef.current) {
        const currentIndex = itemRef.current.episodes.findIndex(
          (episode) => episode.url === currentEpisodeRef.current?.url,
        );
        if (currentIndex >= 0 && currentIndex < itemRef.current.episodes.length - 1) {
          nextEpisode = itemRef.current.episodes[currentIndex + 1];
        }
      }
      showEpisodeEnd(nextEpisode);
    };

    const onSeeked = () => {
      hideLoader();
      emitState();
    };
    const onCanPlay = () => {
      hideLoader();
      emitState();
    };
    const emitOnly = () => emitState();

    player.addEventListener('timeupdate', onTimeUpdate);
    player.addEventListener('progress', onProgress);
    player.addEventListener('waiting', onWaiting);
    player.addEventListener('stalled', showLoader);
    player.addEventListener('stalled', emitOnly);
    player.addEventListener('waiting', emitOnly);
    player.addEventListener('playing', onPlaying);
    player.addEventListener('canplay', onCanPlay);
    player.addEventListener('seeked', onSeeked);
    player.addEventListener('error', onError);
    player.addEventListener('play', onPlay);
    player.addEventListener('pause', onPause);
    player.addEventListener('ended', onEnded);
    player.addEventListener('webkitbeginfullscreen', emitOnly);
    player.addEventListener('webkitendfullscreen', emitOnly);

    const playerWithAudio = player as HTMLVideoElement & {
      audioTracks?: { addEventListener?: (type: string, listener: () => void) => void };
    };
    playerWithAudio.audioTracks?.addEventListener?.('addtrack', refreshNativeAudioMenu);
    playerWithAudio.audioTracks?.addEventListener?.('removetrack', refreshNativeAudioMenu);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !player.paused) void acquireWakeLock();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    const onFullscreenChange = () => {
      if (!document.fullscreenElement) {
        try {
          (screen.orientation as ScreenOrientation & { unlock?: () => void }).unlock?.();
        } catch {
          // orientação não suportada
        }
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);

    return () => {
      player.removeEventListener('timeupdate', onTimeUpdate);
      player.removeEventListener('progress', onProgress);
      player.removeEventListener('waiting', onWaiting);
      player.removeEventListener('stalled', showLoader);
      player.removeEventListener('stalled', emitOnly);
      player.removeEventListener('waiting', emitOnly);
      player.removeEventListener('playing', onPlaying);
      player.removeEventListener('canplay', onCanPlay);
      player.removeEventListener('seeked', onSeeked);
      player.removeEventListener('error', onError);
      player.removeEventListener('play', onPlay);
      player.removeEventListener('pause', onPause);
      player.removeEventListener('ended', onEnded);
      player.removeEventListener('webkitbeginfullscreen', emitOnly);
      player.removeEventListener('webkitendfullscreen', emitOnly);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
    };
  }, [acquireWakeLock, emitState, refreshNativeAudioMenu, releaseWakeLock, saveProgress, showEpisodeEnd]);

  // ── Teclado do player (modo padrão + modo navegação por controle) ────────────
  useEffect(() => {
    const tvSpatial = () =>
      (window as Window & {
        __tvSpatial?: {
          isVisible: (element: Element) => boolean;
          nearest: (from: Element, candidates: Element[], direction: string) => HTMLElement | null;
          highlight: (element: Element | null) => void;
          clearHighlight: () => void;
        };
      }).__tvSpatial;

    const playerFocusCandidates = () => {
      const spatial = tvSpatial();
      const wrapElement = wrapRef.current;
      if (!spatial || !wrapElement) return [] as HTMLElement[];
      return [...wrapElement.querySelectorAll<HTMLElement>(PLAYER_FOCUSABLE_SELECTOR)].filter((element) =>
        spatial.isVisible(element),
      );
    };

    const adjustVolume = (up: boolean) => {
      const player = video();
      player.volume = Math.max(0, Math.min(1, +(player.volume + (up ? 0.1 : -0.1)).toFixed(2)));
      player.muted = player.volume === 0;
      setMuted(player.muted);
      if (volSliderRef.current) volSliderRef.current.value = String(player.volume);
      showOsd(player.muted ? '🔇 Mudo' : `${player.volume < 0.5 ? '🔉' : '🔊'} ${Math.round(player.volume * 100)}%`);
    };

    const enterPlayerNav = () => {
      const spatial = tvSpatial();
      if (!spatial) return;
      playerNavMode.current = true;
      showControls();
      const candidates = playerFocusCandidates();
      playerFocusRef.current = candidates.find((element) => element.id === 'playerSeek') || candidates[0] || null;
      if (playerFocusRef.current) spatial.highlight(playerFocusRef.current);
      showOsd('◀ ▲ ▼ ▶ navegar • OK selecionar');
    };

    const exitPlayerNav = () => {
      playerNavMode.current = false;
      tvSpatial()?.clearHighlight();
      playerFocusRef.current = null;
      showControls();
      showOsd('Modo padrão: ◀ ▶ avançar • ▲ ▼ volume');
    };

    const movePlayerFocus = (direction: string) => {
      const spatial = tvSpatial();
      if (!spatial) return;
      showControls();
      const candidates = playerFocusCandidates();
      if (!playerFocusRef.current || !spatial.isVisible(playerFocusRef.current)) {
        playerFocusRef.current = candidates[0] || null;
      } else {
        const next = spatial.nearest(playerFocusRef.current, candidates, direction);
        if (next) playerFocusRef.current = next;
      }
      if (playerFocusRef.current) spatial.highlight(playerFocusRef.current);
    };

    // vídeo carregando: tela de preload (ep-transition) ou barra de buffering visível
    const isPlayerLoading = () => transitionVisibleRef.current || loaderVisibleRef.current;

    const onKeyDown = (event: KeyboardEvent) => {
      if (!openRef.current) return;
      if ((event.target as HTMLElement).tagName === 'INPUT' && !editingSlider.current) return;

      const isUp = event.key === 'ArrowUp' || event.keyCode === 38;
      const isDown = event.key === 'ArrowDown' || event.keyCode === 40;
      const isLeft = event.key === 'ArrowLeft' || event.keyCode === 37;
      const isRight = event.key === 'ArrowRight' || event.keyCode === 39;
      const isOk = event.key === 'Enter' || event.keyCode === 13;

      // Atalhos de teclado preservados (ambos os modos)
      if (event.key === ' ' || event.key === 'k') {
        event.preventDefault();
        togglePlay();
        showControls();
        return;
      }
      if (event.key === 'f') {
        if (isFullscreen()) void exitFullscreen();
        else void enterFullscreen();
        return;
      }
      if (event.key === 'Escape') {
        if (isFullscreen()) {
          // No navegador o próprio browser sai do fullscreen com Esc; no fullscreen
          // nativo do desktop isso não acontece, então saímos manualmente aqui.
          if (tauriWindow()) void exitFullscreen();
          return;
        }
        void closePlayer();
        return;
      }

      // ↑ / ↓ → NÃO agem no keydown: apenas armam (long-press) o toggle do modo.
      if (isUp || isDown) {
        event.preventDefault();
        const key = isUp ? 'up' : 'down';
        if (holdKeyRef.current === key) return; // auto-repeat → ignora
        holdKeyRef.current = key;
        holdFiredRef.current = false;
        if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
        const armToggle =
          (key === 'down' && !playerNavMode.current && !isPlayerLoading()) || (key === 'up' && playerNavMode.current);
        if (armToggle) {
          hintTimerRef.current = setTimeout(
            () => showOsd(key === 'down' ? 'Segure ↓ para navegar…' : 'Segure ↑ para sair…'),
            600,
          );
          holdTimerRef.current = setTimeout(() => {
            if (key === 'down' && isPlayerLoading()) return; // começou a carregar durante o hold → não ativa
            holdFiredRef.current = true;
            if (key === 'down') enterPlayerNav();
            else exitPlayerNav();
          }, PLAYER_NAV_HOLD_MS);
        }
        return;
      }

      // ← / → e OK → agem no keydown
      if (isLeft || isRight) {
        if (editingSlider.current) {
          const focused = playerFocusRef.current as HTMLInputElement | null;
          if (focused?.matches('.sub-slider')) {
            const step = Number(focused.step || 1);
            let value = Number(focused.value);
            if (isLeft) value -= step;
            if (isRight) value += step;
            value = Math.min(Number(focused.max), Math.max(Number(focused.min), value));
            focused.value = String(value);
            focused.dispatchEvent(new Event('input', { bubbles: true }));
          }
          return;
        }
        event.preventDefault();
        const direction = isLeft ? 'left' : 'right';
        if (playerNavMode.current) {
          movePlayerFocus(direction);
        } else {
          video().currentTime += isLeft ? -10 : 10;
          showControls();
        }
        return;
      }
      if (isOk) {
        event.preventDefault();
        // O player já tratou o OK: impede que a navegação TV processe o MESMO Enter.
        event.stopImmediatePropagation();

        if (editingSlider.current) {
          editingSlider.current = false;
          playerFocusRef.current?.blur();
          tvSpatial()?.highlight(playerFocusRef.current);
          return;
        }

        if (playerNavMode.current && playerFocusRef.current?.matches('.sub-slider, .vol-slider')) {
          editingSlider.current = true;
          playerFocusRef.current.focus();
          return;
        }

        if (playerNavMode.current) {
          playerFocusRef.current?.click();
          showControls();
        } else {
          togglePlay();
          showControls();
        }
        return;
      }
    };

    // ↑ / ↓ agem no KEYUP: tap curto = volume (padrão) / mover foco (navegação)
    const onKeyUp = (event: KeyboardEvent) => {
      if (!openRef.current) return;
      if ((event.target as HTMLElement).tagName === 'INPUT') return;
      const isUp = event.key === 'ArrowUp' || event.keyCode === 38;
      const isDown = event.key === 'ArrowDown' || event.keyCode === 40;
      if (!isUp && !isDown) return;
      const key = isUp ? 'up' : 'down';
      if (holdKeyRef.current !== key) return; // soltura de outra tecla / já tratada
      event.preventDefault();
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      holdKeyRef.current = null;
      if (holdFiredRef.current) {
        holdFiredRef.current = false;
        return; // toggle de modo já ocorreu → suprime volume
      }
      if (playerNavMode.current) movePlayerFocus(key);
      else adjustVolume(key === 'up');
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
    };
  }, [closePlayer, enterFullscreen, exitFullscreen, isFullscreen, showControls, showOsd, togglePlay]);

  // ── Handlers de interação no wrap (clique, duplo clique, scroll, gestos) ─────
  const anyMenuOpen = subMenuOpen || audioMenuOpen;

  const onWrapClick = (event: React.MouseEvent) => {
    const target = event.target as HTMLElement;
    if (anyMenuOpen) {
      if (!target.closest('.sub-wrap')) {
        setSubMenuOpen(false);
        setAudioMenuOpen(false);
      }
      return;
    }
    if (target.closest(CONTROL_EXCLUDE_SELECTOR) || target === seekRef.current || target === volSliderRef.current) return;
    if (transitionVisibleRef.current || episodeEndVisibleRef.current) return;
    togglePlay();
    showControls();
  };

  const onWrapDoubleClick = (event: React.MouseEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest(CONTROL_EXCLUDE_SELECTOR) || target === seekRef.current || target === volSliderRef.current) return;
    if (episodeEndVisibleRef.current) return;
    // dblclick já disparou dois clicks (dois toggles) → desfaz o segundo para manter estado original
    if (!transitionVisibleRef.current) togglePlay();
    if (isFullscreen()) void exitFullscreen();
    else void enterFullscreen();
  };

  const onWrapWheel = (event: React.WheelEvent) => {
    if ((event.target as HTMLElement).closest(CONTROL_EXCLUDE_SELECTOR)) return;
    event.preventDefault();
    const player = video();
    player.volume = Math.max(0, Math.min(1, player.volume + (event.deltaY < 0 ? 0.1 : -0.1)));
    player.muted = player.volume === 0;
    setMuted(player.muted);
    if (volSliderRef.current) volSliderRef.current.value = String(player.volume);
    showOsd(player.muted ? '🔇 Mudo' : `${player.volume < 0.5 ? '🔉' : '🔊'} ${Math.round(player.volume * 100)}%`);
  };

  const onWrapTouchStart = (event: React.TouchEvent) => {
    wasControlsHidden.current = wrap().classList.contains('ctrl-hidden'); // captura ANTES
    showControls();
    if ((event.target as HTMLElement).closest(CONTROL_EXCLUDE_SELECTOR)) return;
    const touch = event.touches[0];
    const player = video();
    touchStart.current = { x: touch.clientX, y: touch.clientY, volume: player.volume, time: player.currentTime };
    swiping.current = false;
    swipeAxis.current = null;
  };

  const onWrapTouchMove = (event: React.TouchEvent) => {
    if ((event.target as HTMLElement).closest(CONTROL_EXCLUDE_SELECTOR) || event.touches.length !== 1) return;
    const deltaX = event.touches[0].clientX - touchStart.current.x;
    const deltaY = event.touches[0].clientY - touchStart.current.y;

    if (!swipeAxis.current) {
      if (Math.abs(deltaX) < 10 && Math.abs(deltaY) < 10) return;
      swipeAxis.current = Math.abs(deltaX) >= Math.abs(deltaY) ? 'x' : 'y';
      swiping.current = true;
    }

    event.preventDefault(); // impede scroll e suprime o click posterior
    const player = video();

    if (swipeAxis.current === 'y') {
      // Dedo pra cima = volume sobe
      const volume = Math.max(0, Math.min(1, touchStart.current.volume - deltaY / (wrap().clientHeight * 0.75)));
      player.volume = volume;
      player.muted = volume === 0;
      setMuted(player.muted);
      if (volSliderRef.current) volSliderRef.current.value = String(volume);
      showOsd(volume === 0 ? '🔇 Mudo' : `${volume < 0.5 ? '🔉' : '🔊'} ${Math.round(volume * 100)}%`);
    } else {
      // Dedo pra direita = avança
      const duration = player.duration || 0;
      const seekSeconds = (deltaX / wrap().clientWidth) * Math.min(duration, 120);
      player.currentTime = Math.max(0, Math.min(duration, touchStart.current.time + seekSeconds));
      showOsd(seekSeconds >= 0 ? `+${Math.round(seekSeconds)}s` : `${Math.round(seekSeconds)}s`);
    }
  };

  const onWrapTouchEnd = (event: React.TouchEvent) => {
    if (swiping.current) {
      swiping.current = false;
      swipeAxis.current = null;
      return;
    }
    if ((event.target as HTMLElement).closest(CONTROL_EXCLUDE_SELECTOR)) return;

    event.preventDefault();

    // Controles já visíveis: toque no fundo → esconde instantaneamente
    if (!wasControlsHidden.current) {
      if (controlsTimer.current) clearTimeout(controlsTimer.current);
      hideControls();
      wasControlsHidden.current = false;
      return;
    }

    // Controles estavam ocultos — detecta duplo toque para fullscreen
    const now = Date.now();
    if (now - lastTapAt.current < 300) {
      lastTapAt.current = 0;
      if (isFullscreen()) void exitFullscreen();
      else void enterFullscreen();
    } else {
      lastTapAt.current = now;
    }
    wasControlsHidden.current = false;
  };

  // ── Seleção de episódio pela lista lateral ───────────────────────────────────
  const playEpisodeFromList = (episode: LibraryEpisode) => {
    if (!itemRef.current) return;
    if (selectorMode) {
      setSelectorMode(false);
      setPlaceholderVisible(false);
      showControls();
      if (isMobileDevice()) setTimeout(() => void enterFullscreen(), 250);
    }
    const saved = vaultAppState.progressCache[episode.url];
    const startPosition = saved && saved.duration > 0 && saved.position / saved.duration < RESUME_MAX_RATIO ? saved.position : 0;
    autoCompletePreviousEpisodes(episode, itemRef.current);
    void preloadAndPlayEpisode(episode, itemRef.current, startPosition);
  };

  const currentFitMode = FIT_MODES[fitIndex];
  const isMultiEpisode = (item?.episodes.length || 0) > 1;
  const hasSeasons = Boolean(item?.episodes.some((episode) => episode.season));
  const seasonGroups: Array<{ season: string | null; episodes: LibraryEpisode[] }> = [];
  if (item) {
    if (hasSeasons) {
      for (const season of [...new Set(item.episodes.map((episode) => episode.season))]) {
        seasonGroups.push({ season: season || null, episodes: item.episodes.filter((episode) => episode.season === season) });
      }
    } else {
      seasonGroups.push({ season: null, episodes: item.episodes });
    }
  }

  const activeEpisode = item?.episodes.find((episode) => episode.url === activeEpisodeUrl) || null;
  const episodeEndIsMovie = (itemRef.current?.episodes?.length || 1) <= 1;

  return (
    <div
      className={'modal-overlay' + (open ? ' open' : '')}
      id="modalOverlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) void closePlayer();
      }}
    >
      <div className="modal">
        <div className="modal-header">
          <span className="modal-title" id="modalTitle">
            {item ? displayTitleOf(item) : ''}
          </span>
          <button className="modal-close" id="modalClose" onClick={() => void closePlayer()}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div
          className={
            'player-wrap' + (controlsHidden ? ' ctrl-hidden' : '') + (selectorMode || episodeListOpen ? ' selector-mode' : '')
          }
          id="playerWrap"
          ref={wrapRef}
          onMouseMove={showControls}
          onClick={onWrapClick}
          onDoubleClick={onWrapDoubleClick}
          onWheel={onWrapWheel}
          onTouchStart={onWrapTouchStart}
          onTouchMove={onWrapTouchMove}
          onTouchEnd={onWrapTouchEnd}
        >
          <video
            id="player"
            ref={videoRef}
            preload="metadata"
            playsInline
            style={{ objectFit: currentFitMode.id }}
            {...{ 'webkit-playsinline': 'true' }}
          />

          {/* Seletor de episódio (séries/animes) */}
          <div className={'player-placeholder' + (placeholderVisible ? '' : ' hidden')} id="playerPlaceholder">
            {item?.poster && <img className="placeholder-bg" id="placeholderBg" src={item.poster} alt="" />}
            <div className="placeholder-msg">
              <div className="placeholder-icon">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5v14l11-7z" />
                </svg>
              </div>
              Selecione um episódio
            </div>
          </div>

          {/* OSD: feedback de volume/seek por gesto */}
          <div className={'player-osd' + (osdVisible ? ' visible' : '')} id="playerOSD">
            {osdText}
          </div>

          {/* Loader: barra animada quando o vídeo está buffering */}
          <div className={'player-loader' + (loaderVisible ? ' visible' : '')} id="playerLoader">
            <div className="player-loader-bar" />
          </div>

          <div className={'ep-transition' + (transitionVisible ? ' visible' : '')} id="epTransition">
            <div className="ep-transition-name" id="epTransitionName">
              {transitionName}
            </div>
            <div className="ep-transition-track">
              <div className="ep-transition-fill" id="epTransitionFill" ref={transitionFillRef} />
            </div>
          </div>

          {/* Fim do episódio: próximo / reiniciar / tela inicial */}
          <div className={'ep-end' + (episodeEndVisible ? ' visible' : '')} id="epEnd">
            <div className="ep-end-title" id="epEndTitle">
              {episodeEndIsMovie ? 'Filme finalizado' : 'Episódio finalizado'}
            </div>
            <div className="ep-end-btns">
              {episodeEndNextRef.current && (
                <button
                  className="info-btn info-btn-play"
                  id="epEndNext"
                  onClick={(event) => {
                    event.stopPropagation();
                    goToNextEpisode();
                  }}
                >
                  {episodeEndNextLabel}
                </button>
              )}
              <button
                className="info-btn info-btn-resume"
                id="epEndRestart"
                onClick={(event) => {
                  event.stopPropagation();
                  // Reiniciar NÃO marca como visto — zera o progresso
                  const currentEpisode = currentEpisodeRef.current;
                  const player = video();
                  if (currentEpisode) {
                    vaultAppState.progressCache[currentEpisode.url] = { position: 0, duration: player.duration || 1 };
                    apiFetch('/api/progress', {
                      method: 'POST',
                      body: {
                        item_key: currentEpisode.item_key,
                        item_title: currentEpisode.item_title,
                        item_type: currentEpisode.item_type,
                        item_poster: currentEpisode.item_poster,
                        episode_url: currentEpisode.url,
                        episode_name: currentEpisode.episode_name,
                        position: 0,
                        duration: player.duration || 1,
                      },
                    }).catch(() => {});
                  }
                  hideEpisodeEnd();
                  player.currentTime = 0;
                  player.play().catch(() => {});
                }}
              >
                {episodeEndIsMovie ? 'Reiniciar filme' : 'Reiniciar episódio'}
              </button>
              <button
                className="info-btn info-btn-resume"
                id="epEndHome"
                onClick={(event) => {
                  event.stopPropagation();
                  markCurrentEpisodeWatched();
                  hideEpisodeEnd();
                  void closePlayer();
                }}
              >
                Tela inicial
              </button>
            </div>
          </div>

          {/* Controles centrais mobile (Netflix-style) */}
          <div className="mobile-center-ctrl" id="mobileCenterCtrl">
            <button
              className="mob-seek-btn"
              id="mobileBack"
              onTouchEnd={(event) => {
                event.preventDefault();
                event.stopPropagation();
                video().currentTime = Math.max(0, video().currentTime - 10);
                showOsd('-10s');
                showControls();
              }}
            >
              <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor">
                <path d="M11.99 5V1l-5 5 5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6h-2c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z" />
                <text x="12" y="15.5" textAnchor="middle" fontSize="4.5" fontFamily="sans-serif" fill="currentColor">
                  10
                </text>
              </svg>
            </button>
            <button
              className="mob-pp-btn"
              id="mobilePP"
              onTouchEnd={(event) => {
                event.preventDefault();
                event.stopPropagation();
                togglePlay();
                showControls();
              }}
            >
              {paused ? (
                <svg id="mobIconPlay" width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5v14l11-7z" />
                </svg>
              ) : (
                <svg id="mobIconPause" width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                </svg>
              )}
            </button>
            <button
              className="mob-seek-btn"
              id="mobileFwd"
              onTouchEnd={(event) => {
                event.preventDefault();
                event.stopPropagation();
                video().currentTime = Math.min(video().duration || 0, video().currentTime + 10);
                showOsd('+10s');
                showControls();
              }}
            >
              <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12.01 5V1l5 5-5 5V7c-3.31 0-6 2.69-6 6s2.69 6 6 6 6-2.69 6-6h2c0 4.42-3.58 8-8 8s-8-3.58-8-8 3.58-8 8-8z" />
                <text x="12" y="15.5" textAnchor="middle" fontSize="4.5" fontFamily="sans-serif" fill="currentColor">
                  10
                </text>
              </svg>
            </button>
          </div>

          {/* Botões topo direito */}
          <div className="player-top-btns">
            <button
              className="player-fit-btn"
              id="btnPlayerFit"
              title={currentFitMode.label}
              onClick={(event) => {
                event.stopPropagation();
                setFitIndex((fitIndex + 1) % FIT_MODES.length);
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <rect x="2" y="5" width="20" height="14" rx="1.5" />
              </svg>
            </button>
            <button className="player-close-btn" id="btnPlayerClose" title="Fechar" onClick={() => void closePlayer({ openInfo: true })}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>

          <div className="player-controls" id="playerControls">
            <div className="player-prog-wrap">
              <div className="player-buffered" id="progBuffered" ref={progBufferedRef} style={{ transform: 'scaleX(0)' }} />
              <div className="player-played" id="progPlayed" ref={progPlayedRef} style={{ transform: 'scaleX(0)' }} />
              <input
                type="range"
                className="player-seek"
                id="playerSeek"
                min={0}
                max={1000}
                step={1}
                defaultValue={0}
                ref={seekRef}
                onMouseDown={() => {
                  scrubbing.current = true;
                }}
                onTouchStart={() => {
                  scrubbing.current = true;
                }}
                onInput={() => {
                  const player = video();
                  const ratio = Number(seekRef.current?.value || 0) / 1000;
                  if (progPlayedRef.current) progPlayedRef.current.style.transform = `scaleX(${ratio})`;
                  if (player.duration && timeTextRef.current) {
                    timeTextRef.current.textContent = `${formatPlaybackTime(ratio * player.duration)} / ${formatPlaybackTime(player.duration)}`;
                  }
                }}
                onChange={() => {
                  scrubbing.current = false;
                  const player = video();
                  if (player.duration) player.currentTime = (Number(seekRef.current?.value || 0) / 1000) * player.duration;
                }}
              />
            </div>

            <div className="player-row">
              <button className="pbtn" id="btnPlay" onClick={togglePlay}>
                {paused ? (
                  <svg id="iconPlay" width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                ) : (
                  <svg id="iconPause" width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                  </svg>
                )}
              </button>

              <button className="pbtn" id="btnBack" onClick={() => (video().currentTime -= 10)}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M11.99 5V1l-5 5 5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6h-2c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z" />
                  <text x="12" y="15.5" textAnchor="middle" fontSize="4.5" fontFamily="sans-serif" fill="currentColor">
                    10
                  </text>
                </svg>
              </button>

              <button className="pbtn" id="btnFwd" onClick={() => (video().currentTime += 10)}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12.01 5V1l5 5-5 5V7c-3.31 0-6 2.69-6 6s2.69 6 6 6 6-2.69 6-6h2c0 4.42-3.58 8-8 8s-8-3.58-8-8 3.58-8 8-8z" />
                  <text x="12" y="15.5" textAnchor="middle" fontSize="4.5" fontFamily="sans-serif" fill="currentColor">
                    10
                  </text>
                </svg>
              </button>

              <span className="player-time" id="playerTime" ref={timeTextRef}>
                0:00 / 0:00
              </span>

              <div className="player-center">
                <div className="player-center-row">
                  <span className="player-ep-name" id="playerEpName">
                    {activeEpisode && item ? formatEpisodeLabel(item, activeEpisode) : ''}
                  </span>
                  <span className={bufferDotClass} id="playerBufInfo" />
                </div>
                <div className="player-dl-speed" id="playerDlSpeed" ref={dlSpeedRef} />
              </div>

              {/* Episódios (só para séries/animes) */}
              <button
                className={'pbtn' + (isMultiEpisode ? '' : ' hidden') + (episodeListOpen ? ' active' : '')}
                id="btnEpList"
                title="Episódios"
                onClick={() => {
                  if (episodeListOpen) {
                    setEpisodeListOpen(false);
                    if (!placeholderVisible) setSelectorMode(false);
                  } else {
                    setEpisodeListOpen(true);
                    setSelectorMode(true);
                  }
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M3 5h2V3c-1.1 0-2 .9-2 2zm0 8h2v-2H3v2zm4 8h2v-2H7v2zm-4-4h2v-2H3v2zm10-16H7v2h6V1zm6 0v2h2c0-1.1-.9-2-2-2zM3 1v2h2V1H3zm6 8h2v2h2v-2h2V9h-2V7h-2v2H9zm0 8h8v-2H9v2zm8-4h2v-2h-2v2zm0 8c1.1 0 2-.9 2-2h-2v2zm0-12h2V9h-2v2zm-4 12h2v-2h-2v2zm-8 0h2v-2H7v2z" />
                </svg>
              </button>

              {/* Áudio */}
              <div className="sub-wrap" id="audioWrap">
                <div className={'sub-menu' + (audioMenuOpen ? '' : ' hidden')} id="audioMenu">
                  <div className="sub-section-hdr">Áudio</div>
                  {audioTracks.map((track, index) => (
                    <div
                      key={`${track.lang}-${index}`}
                      className={'sub-opt' + (track.active ? ' active' : '')}
                      onClick={() => {
                        const hls = hlsRef.current;
                        if (hls) {
                          const hlsTrack = hls.allAudioTracks[index];
                          if (hlsTrack) {
                            savePreferences({ audioLang: hlsTrack.lang || '' });
                            selectAudioTrack(hls, hlsTrack);
                            refreshHlsAudioMenu();
                            emitState();
                          }
                        } else {
                          const playerWithAudio = video() as HTMLVideoElement & {
                            audioTracks?: ArrayLike<{ enabled: boolean; language: string }>;
                          };
                          if (playerWithAudio.audioTracks) {
                            Array.from(playerWithAudio.audioTracks).forEach((audioTrack, audioIndex) => {
                              audioTrack.enabled = audioIndex === index;
                            });
                          }
                          savePreferences({ audioLang: track.lang || '' });
                          refreshNativeAudioMenu();
                          emitState();
                        }
                        setAudioMenuOpen(false);
                      }}
                    >
                      {track.label}
                    </div>
                  ))}
                </div>
                <button
                  className={'pbtn' + (audioTracks.length > 1 ? '' : ' hidden')}
                  id="btnAudio"
                  title="Faixa de áudio"
                  onClick={(event) => {
                    event.stopPropagation();
                    setSubMenuOpen(false);
                    setAudioMenuOpen(!audioMenuOpen);
                  }}
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 3a9 9 0 1 0 0 18A9 9 0 0 0 12 3zm0 16a7 7 0 1 1 0-14 7 7 0 0 1 0 14zm-1-9h2v5h-2zm0-3h2v2h-2z" />
                  </svg>
                </button>
              </div>

              {/* Legenda */}
              <div className="sub-wrap">
                <div className={'sub-menu' + (subMenuOpen ? '' : ' hidden')} id="subMenu">
                  <div className="sub-section-hdr">Legenda</div>
                  <div
                    className={'sub-opt' + (subtitlePref === 'off' ? ' active' : '')}
                    data-lang="off"
                    onClick={() => setSubtitle('off')}
                  >
                    Desligado
                  </div>
                  {subtitleTracks.length > 0 ? (
                    subtitleTracks.map((track) => (
                      <div
                        key={track.lang}
                        className={'sub-opt' + (subtitlePref === track.lang ? ' active' : '')}
                        data-lang={track.lang}
                        onClick={() => setSubtitle(track.lang)}
                      >
                        {track.name || languageLabel(track.lang)}
                      </div>
                    ))
                  ) : (
                    <div style={{ padding: '0.3rem 0.9rem 0.5rem', fontSize: '0.72rem', color: 'var(--muted)' }}>
                      Nenhuma legenda
                    </div>
                  )}
                  <div className="sub-divider" />
                  <div className="sub-section-hdr">Configurações</div>
                  <div className="sub-srow">
                    <span className="sub-slabel">Cor</span>
                    <div className="color-picks">
                      {SUBTITLE_COLORS.map(([colorValue, colorLabel]) => (
                        <button
                          key={colorValue}
                          className={'color-pick' + (subSettingsRef.current.color === colorValue ? ' active' : '')}
                          style={{ background: colorValue }}
                          title={colorLabel}
                          onClick={(event) => {
                            event.stopPropagation();
                            applySubtitleConfig({ subColor: colorValue });
                          }}
                        />
                      ))}
                    </div>
                  </div>
                  <div className="sub-srow">
                    <span className="sub-slabel">
                      Tamanho <span>{subSettingsRef.current.size.toFixed(1)}x</span>
                    </span>
                    <input
                      type="range"
                      className="sub-slider"
                      min={0.8}
                      max={3.5}
                      step={0.1}
                      defaultValue={subSettingsRef.current.size}
                      onClick={(event) => event.stopPropagation()}
                      onInput={(event) => {
                        event.stopPropagation();
                        previewSubtitleConfig({ subSize: parseFloat((event.target as HTMLInputElement).value) });
                      }}
                      onPointerUp={(event) => {
                        applySubtitleConfig({ subSize: parseFloat((event.target as HTMLInputElement).value) });
                      }}
                      onKeyUp={(event) => {
                        applySubtitleConfig({ subSize: parseFloat((event.target as HTMLInputElement).value) });
                      }}
                    />
                  </div>
                  <div className="sub-srow">
                    <span className="sub-slabel">
                      Posição <small style={{ fontSize: '0.62rem', color: 'var(--muted)' }}>↑ cima · baixo ↓</small>
                    </span>
                    <input
                      type="range"
                      className="sub-slider"
                      min={10}
                      max={92}
                      step={2}
                      defaultValue={subSettingsRef.current.position}
                      onClick={(event) => event.stopPropagation()}
                      onInput={(event) => {
                        event.stopPropagation();
                        previewSubtitleConfig({ subPos: parseInt((event.target as HTMLInputElement).value) });
                      }}
                      onPointerUp={(event) => {
                        applySubtitleConfig({ subPos: parseInt((event.target as HTMLInputElement).value) });
                      }}
                      onKeyUp={(event) => {
                        applySubtitleConfig({ subPos: parseInt((event.target as HTMLInputElement).value) });
                      }}
                    />
                  </div>
                </div>
                <button
                  className={
                    'pbtn' +
                    (subtitleTracks.length > 0 || hlsNativeRef.current ? '' : ' hidden') +
                    (subtitlePref !== 'off' && subtitleTracks.length > 0 ? ' sub-on' : '')
                  }
                  id="btnCC"
                  title="Legendas"
                  onClick={(event) => {
                    event.stopPropagation();
                    setAudioMenuOpen(false);
                    setSubMenuOpen(!subMenuOpen);
                  }}
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm-9 8H9.5v-.5h-2v3h2V14H11v1c0 .55-.45 1-1 1H7c-.55 0-1-.45-1-1v-4c0-.55.45-1 1-1h3c.55 0 1 .45 1 1v1zm7 0h-1.5v-.5h-2v3h2V14H18v1c0 .55-.45 1-1 1h-3c-.55 0-1-.45-1-1v-4c0-.55.45-1 1-1h3c.55 0 1 .45 1 1v1z" />
                  </svg>
                </button>
              </div>

              {/* Volume */}
              <div className="vol-wrap">
                <button
                  className="pbtn"
                  id="btnMute"
                  onClick={() => {
                    const player = video();
                    player.muted = !player.muted;
                    setMuted(player.muted);
                  }}
                >
                  {muted ? (
                    <svg id="iconMute" width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z" />
                    </svg>
                  ) : (
                    <svg id="iconVol" width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z" />
                    </svg>
                  )}
                </button>
                <input
                  type="range"
                  className="vol-slider"
                  id="volSlider"
                  min={0}
                  max={1}
                  step={0.05}
                  defaultValue={1}
                  ref={volSliderRef}
                  onInput={() => {
                    const player = video();
                    player.volume = parseFloat(volSliderRef.current?.value || '1');
                    player.muted = player.volume === 0;
                    setMuted(player.muted);
                  }}
                />
              </div>

              {/* Fullscreen */}
              <button
                className="pbtn"
                id="btnFull"
                onClick={() => {
                  if (isFullscreen()) void exitFullscreen();
                  else void enterFullscreen();
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z" />
                </svg>
              </button>
            </div>
          </div>
        </div>

        <div
          className={'episode-list' + (episodeListOpen ? '' : ' hidden')}
          id="episodeList"
          style={transitionVisible || episodeEndVisible ? { pointerEvents: 'none' } : undefined}
        >
          {seasonGroups.map((group) => (
            <div key={group.season || '_flat'}>
              {group.season && <div className="season-header">{group.season}</div>}
              {group.episodes.map((episode) => {
                const progress = state.progressCache[episode.url];
                const ratio = progress && progress.duration > 0 ? progress.position / progress.duration : 0;
                const done = ratio >= 0.95;
                const partial = ratio > 0.03 && !done;
                return (
                  <div
                    key={episode.url}
                    className={'episode-item' + (episode.url === activeEpisodeUrl ? ' active' : '')}
                    onClick={() => playEpisodeFromList(episode)}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M8 5v14l11-7z" />
                    </svg>
                    <div className="ep-info">
                      <div className="ep-name">{episode.tmdb_name || episode.name}</div>
                      {partial && (
                        <>
                          <div className="ep-prog-bar">
                            <div className="ep-prog-fill" style={{ width: `${(ratio * 100).toFixed(1)}%` }} />
                          </div>
                          <div className="ep-time">{formatPlaybackTime(progress!.duration - progress!.position)} restantes</div>
                        </>
                      )}
                    </div>
                    {done && (
                      <svg className="ep-done" width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
                      </svg>
                    )}
                    <button
                      className="ep-mark"
                      title={done ? 'Marcar como não visto' : 'Marcar como visto'}
                      onClick={async (event) => {
                        event.stopPropagation();
                        if (!itemRef.current) return;
                        const duration = progress && progress.duration > 0 ? progress.duration : 1;
                        const position = done ? 0 : duration;
                        const response = await apiFetch('/api/progress', {
                          method: 'POST',
                          body: {
                            item_key: itemRef.current.key,
                            item_title: displayTitleOf(itemRef.current),
                            item_type: itemRef.current.type,
                            item_poster: itemRef.current.poster || null,
                            episode_url: episode.url,
                            episode_name: episode.tmdb_name || episode.name,
                            position,
                            duration,
                          },
                        }).catch(() => null);
                        if (!response?.ok) return;
                        vaultAppState.progressCache[episode.url] = { position, duration };
                        vaultAppState.notify();
                      }}
                    >
                      {done ? (
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <circle cx="12" cy="12" r="9" />
                          <path d="M15 9l-6 6M9 9l6 6" />
                        </svg>
                      ) : (
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <circle cx="12" cy="12" r="9" />
                          <path d="M8 12l3 3 5-6" />
                        </svg>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
