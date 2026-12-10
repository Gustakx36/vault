import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  Animated,
  BackHandler,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';

// celular usa layout lado-a-lado (lista | config) no menu de legenda; TV empilha
const IS_PHONE = !Platform.isTV;
import Video, {
  type VideoRef,
  type OnProgressData,
  type OnLoadData,
} from 'react-native-video';
import Svg, {Path, Rect, Text as SvgText} from 'react-native-svg';
import {COLORS, FONTS, pct} from '../../theme';
import {
  EPISODE_END_NEXT_COUNTDOWN_SECONDS,
  HOLD_RELEASE_GRACE_MS,
  PLAYER_NAV_HOLD_MS,
  RESUME_MAX_RATIO,
  SUBTITLE_COLORS,
} from '../../constants/playback';
import {
  loadContinueWatching,
  loadProgress,
  bestProgressOf,
  firstUnwatchedEpisodeOf,
} from '../../controllers/libraryController';
import {
  registerPlayerController,
  openInfoOverlay,
  type HostPlayerState,
  type OpenPlayerOptions,
} from '../../controllers/playerBridge';
import {
  savePreferences,
  registerPreferencesAppliedHandler,
} from '../../controllers/preferencesController';
import {autoCompletePreviousEpisodes} from '../../controllers/progressController';
import {emitHostState} from '../../controllers/remoteControlController';
import {streamUrl} from '../../controllers/streamRouteController';
import {apiFetch, apiUrl, getAuthToken} from '../../services/apiClient';
import {
  hlsMasterUrl,
  probeHlsManifest,
  type HlsAudioRendition,
} from '../../services/mediaPreviewService';
import {
  vaultAppState,
  type LibraryDisplayItem,
  type LibraryEpisode,
} from '../../models/vaultAppState';
import {
  displayTitleOf,
  formatEpisodeLabel,
  formatPlaybackTime,
  languageLabel,
} from '../../utils/formatters';
import {
  enterFullscreen,
  exitFullscreen,
  isFullscreen,
} from '../../native/fullscreen';
import {addKeyListener} from '../../native/keyEvents';
import {setPlayerOpen as setTvPlayerOpen} from '../../tv/tvNavigation';
import {
  pickBest,
  type Direction,
  type Rect as SpatialRect,
} from '../../tv/spatial';
import {
  activeCueText,
  loadHlsSubtitleTrack,
  loadVttFromUrl,
  type SubtitleCue,
} from './subtitleEngine';
import Slider from '../common/Slider';

const CONTROLS_HIDE_DELAY_MS = 3000;
const OSD_HIDE_DELAY_MS = 1200;
const PROGRESS_SAVE_INTERVAL_MS = 10000;
const STALL_RECOVERY_DELAY_MS = 2000;
const MEDIA_ERROR_MAX_RETRIES = 2;
const DOUBLE_TAP_MS = 300;
// Abaixo disso não vale retomar (é "começo do vídeo") — mesmo limiar do seek de onLoad
const RESUME_MIN_SECONDS = 5;

// Posição de retomada em ms para o `source` do <Video>. O react-native-video
// repassa isso ao ExoPlayer como `player.setMediaSource(source, startPositionMs)`,
// ou seja, a mídia é PREPARADA já na posição — não depende de um seek posterior
// que, em rede ruim, podia se perder e fazer o vídeo começar do zero.
function startPositionMsFor(resumeAtSeconds: number): number | undefined {
  return resumeAtSeconds > RESUME_MIN_SECONDS
    ? Math.round(resumeAtSeconds * 1000)
    : undefined;
}

const FIT_MODES = [
  {id: 'contain', label: 'Normal'},
  {id: 'cover', label: 'Preencher'},
  {id: 'fill', label: 'Esticar'},
] as const;

// Barra de buffering deslizante (animação loader-slide do CSS original)
function BufferingLoader() {
  const slide = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(slide, {
        toValue: 1,
        duration: 1200,
        useNativeDriver: false,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [slide]);
  const left = slide.interpolate({
    inputRange: [0, 1],
    outputRange: ['-40%', '140%'],
  });
  return (
    <View style={styles.loaderTrack} pointerEvents="none">
      <Animated.View style={[styles.loaderBar, {left}]} />
    </View>
  );
}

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
  uri?: string; // playlist HLS da faixa (legendas embutidas no manifest)
  sidecarUrl?: string; // VTT avulso (MP4 / fonte externa)
  headers?: Record<string, string>; // externo: Referer p/ o CDN da legenda (senão 403)
}

interface AudioMenuTrack {
  key: string; // id do foco/menu (idioma, ou v<i> nas versões)
  label: string;
  lang: string;
  active: boolean;
  version?: HlsAudioRendition; // faixa de uma versão do filme (master com vários vídeos)
}

// ── Versões do filme ───────────────────────────────────────────────────────────
// Um master pode ter vários vídeos (ex.: legendado e dublado), cada um com o próprio
// grupo de áudio. O ExoPlayer escolhe o áudio sem olhar o vídeo, então o player pede
// UMA versão por vez ao servidor (/hls/...master.m3u8?version=<GROUP-ID>) e, ao escolher
// um áudio de outra versão, troca a fonte na mesma posição.
const LANG_2: Record<string, string> = {
  por: 'pt', eng: 'en', spa: 'es', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de',
  ita: 'it', jpn: 'ja', kor: 'ko', chi: 'zh', zho: 'zh', rus: 'ru', nor: 'no', nob: 'no',
};
function normLang(code?: string | null): string {
  const lower = (code || '').toLowerCase().split('-')[0];
  return LANG_2[lower] || lower;
}
function renditionLabel(rendition: HlsAudioRendition, index: number): string {
  // NAME do ffmpeg (audio_1) é genérico → rotula pelo idioma
  if (rendition.name && !/^audio_\d+$/i.test(rendition.name)) return rendition.name;
  return languageLabel(rendition.lang) || rendition.name || `Faixa ${index + 1}`;
}

export default function PlayerModal() {
  // Sem useVaultState aqui: assinar o estado global fazia o player inteiro (árvore
  // enorme) re-renderizar a cada notify do app; o único uso era o progressCache,
  // lido direto do vaultAppState no render da lista de episódios.
  const {width: windowWidth, height: windowHeight} = useWindowDimensions();

  // ── Estado estrutural (re-renderiza) ─────────────────────────────────────────
  const [open, setOpen] = useState(false);
  const [item, setItem] = useState<LibraryDisplayItem | null>(null);
  const [placeholderVisible, setPlaceholderVisible] = useState(false);
  const [selectorMode, setSelectorMode] = useState(false);
  const [episodeListOpen, setEpisodeListOpen] = useState(false);
  const [activeEpisodeUrl, setActiveEpisodeUrl] = useState<string | null>(null);
  const [controlsHidden, setControlsHiddenState] = useState(false);
  // ref espelho para o onProgress pular re-renders quando os controles não estão na tela
  const controlsHiddenRef = useRef(false);
  const setControlsHidden = useCallback((hidden: boolean) => {
    controlsHiddenRef.current = hidden;
    setControlsHiddenState(hidden);
  }, []);
  const [subMenuOpen, setSubMenuOpen] = useState(false);
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [subtitleTracks, setSubtitleTracks] = useState<SubtitleMenuTrack[]>([]);
  const [audioTracks, setAudioTracks] = useState<AudioMenuTrack[]>([]);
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
  const [volume, setVolume] = useState(1);
  const [bufferDotColor, setBufferDotColor] = useState('#555');
  const [videoSource, setVideoSource] = useState<{
    uri: string;
    isHls: boolean;
    headers?: Record<string, string>; // fonte externa: headers do CDN (Referer/UA, sem Origin)
    // Retomada ROBUSTA: o ExoPlayer prepara a mídia JÁ nesta posição
    // (`player.setMediaSource(source, startPositionMs)`), em vez de bufferizar
    // do zero e receber um seek depois. Em rede ruim o seek pós-onLoad podia
    // não acontecer e o vídeo começava do início mesmo tendo progresso.
    startPositionMs?: number;
  } | null>(null);
  const [selectedAudioLang, setSelectedAudioLangState] = useState<
    string | null
  >(null);
  const selectedAudioLangRef = useRef<string | null>(null);
  const setSelectedAudioLang = useCallback((lang: string | null) => {
    selectedAudioLangRef.current = lang;
    setSelectedAudioLangState(lang);
  }, []);
  const [positionLabel, setPositionLabel] = useState('0:00 / 0:00');
  const [speedLabel, setSpeedLabel] = useState('');
  const [playedRatio, setPlayedRatio] = useState(0);
  const [bufferedRatio, setBufferedRatio] = useState(0);
  const [subtitleText, setSubtitleText] = useState('');
  const [subSettingsVersion, setSubSettingsVersion] = useState(0);
  const [navFocusId, setNavFocusId] = useState<string | null>(null);
  const [editingSliderId, setEditingSliderId] = useState<string | null>(null);
  const [errorRetrySeed, setErrorRetrySeed] = useState(0);

  // ── Refs imperativas ─────────────────────────────────────────────────────────
  const videoRef = useRef<VideoRef>(null);
  const itemRef = useRef<LibraryDisplayItem | null>(null);
  const currentEpisodeRef = useRef<CurrentEpisodeInfo | null>(null);
  const subtitlePrefRef = useRef('off');
  const openRef = useRef(false);
  const pausedRef = useRef(true);
  const positionRef = useRef(0);
  const durationRef = useRef(0);
  const playableRef = useRef(0);
  const volumeRef = useRef(1);
  const scrubbing = useRef(false);
  const controlsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const osdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const progressTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stallTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const errorRetries = useRef(0);
  const lastSentSecond = useRef(0);
  const transitionAbortRef = useRef<{
    aborted: boolean;
    cancel: () => void;
  } | null>(null);
  const videoTotalBytes = useRef(0);
  const speedBufferEnd = useRef(0);
  const speedBufferTime = useRef(0);
  const lastSpeedLabel = useRef('');
  const episodeEndTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const episodeEndNextRef = useRef<LibraryEpisode | null>(null);
  const episodeEndVisibleRef = useRef(false);
  const transitionVisibleRef = useRef(false);
  // transição "real": esperando o relógio do vídeo andar para liberar o overlay
  const transitionWaitingRef = useRef(false);
  const transitionLastTimeRef = useRef<number | null>(null);
  const transitionFailsafeTimer = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const loaderVisibleRef = useRef(false);
  const playerNavMode = useRef(false);
  const holdKeyRef = useRef<'up' | 'down' | null>(null);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdFiredRef = useRef(false);
  const touchStart = useRef({x: 0, y: 0, volume: 0, time: 0});
  const swiping = useRef(false);
  const swipeAxis = useRef<'x' | 'y' | null>(null);
  const lastTapAt = useRef(0);
  const wasControlsHidden = useRef(false);
  const resumeAtRef = useRef(0);
  // Ponto de retomada ORIGINAL do episódio (o que veio do Continuar Assistindo /
  // do progresso salvo). Diferente de resumeAtRef, NUNCA regride: o retry de erro
  // usava positionRef, que é 0 quando o erro acontece antes do vídeo tocar — em
  // rede ruim isso apagava a retomada e o vídeo recomeçava do início.
  const resumeTargetRef = useRef(0);
  const seekOnLoadDone = useRef(true);
  // versões do filme (ver normLang/renditionLabel): null = master com um grupo só
  const audioVersionsRef = useRef<HlsAudioRendition[] | null>(null);
  const audioGroupRef = useRef(''); // GROUP-ID da versão tocando
  const pendingAudioRef = useRef<HlsAudioRendition | null>(null); // aplicar no onLoad
  const rawAudioTracksRef = useRef<Array<{language?: string; selected?: boolean}>>([]);
  const subtitleTracksRef = useRef<SubtitleMenuTrack[]>([]);
  const audioTracksRef = useRef<AudioMenuTrack[]>([]);
  const cuesRef = useRef<SubtitleCue[]>([]);
  const cueLoadSeq = useRef(0);
  const wrapSizeRef = useRef({width: 0, height: 0});
  const transitionFillAnim = useRef(new Animated.Value(0)).current;
  const editingSliderRef = useRef<string | null>(null);
  const navFocusRef = useRef<string | null>(null);
  const subSettingsRef = useRef({
    color: vaultAppState.userPrefs.subColor,
    size: vaultAppState.userPrefs.subSize,
    position: vaultAppState.userPrefs.subPos,
  });

  // Scroll DIRETO das listas de faixa (legenda/áudio): posição das linhas vem do
  // onLayout de cada linha (coordenada no conteúdo da ScrollView — rect medido de
  // item clipado não é confiável) e o D-pad rola instantâneo pra manter o foco
  // visível. Só a LISTA rola; as CONFIGURAÇÕES da legenda ficam fixas embaixo.
  const subListScrollRef = useRef<ScrollView>(null);
  const audioListScrollRef = useRef<ScrollView>(null);
  const menuRowLayouts = useRef(
    new Map<string, {y: number; height: number}>(),
  ).current;
  const menuScrollState = useRef({
    sub: {offset: 0, viewport: 0, content: 0},
    audio: {offset: 0, viewport: 0, content: 0},
  }).current;
  // Flechinhas ▲/▼ da lista de legenda: rola ~5 itens por clique, travando nas
  // pontas (o scroll por arrasto no celular era instável).
  const scrollSubList = useCallback(
    (dir: 'up' | 'down') => {
      const state = menuScrollState.sub;
      // altura real da linha = conteúdo / nº de linhas (sub-off + faixas). Assim o
      // passo é 5 itens de verdade, não uma estimativa que dava ~3 na prática.
      const rows = subtitleTracksRef.current.length + 1;
      const rowHeight = rows > 0 && state.content > 0 ? state.content / rows : 34;
      const step = rowHeight * 5;
      const maxOffset = Math.max(0, state.content - state.viewport);
      const next =
        dir === 'down'
          ? Math.min(state.offset + step, maxOffset)
          : Math.max(state.offset - step, 0);
      if (next === state.offset) return; // já na ponta → não faz nada
      state.offset = next;
      subListScrollRef.current?.scrollTo({y: next, animated: true});
    },
    [menuScrollState, menuRowLayouts],
  );
  const menuRowLayout = (id: string) => (layoutEvent: LayoutChangeEvent) => {
    menuRowLayouts.set(id, {
      y: layoutEvent.nativeEvent.layout.y,
      height: layoutEvent.nativeEvent.layout.height,
    });
  };

  subtitleTracksRef.current = subtitleTracks;
  audioTracksRef.current = audioTracks;
  navFocusRef.current = navFocusId;
  editingSliderRef.current = editingSliderId;

  // ── Registro dos controles focáveis (navegação por controle no player) ────────
  const playerFocusables = useRef(
    new Map<
      string,
      {
        ref: {current: View | null};
        onPress?: () => void;
        slider?: {adjust: (delta: number) => void; editable: boolean};
      }
    >(),
  ).current;

  const focusableRef = (
    id: string,
    onPress?: () => void,
    slider?: {adjust: (delta: number) => void; editable: boolean},
  ) => {
    let record = playerFocusables.get(id);
    if (!record) {
      record = {ref: {current: null}};
      playerFocusables.set(id, record);
    }
    record.onPress = onPress;
    record.slider = slider;
    return (node: View | null) => {
      record!.ref.current = node;
    };
  };

  const measureFocusable = (id: string): Promise<SpatialRect | null> =>
    new Promise(resolve => {
      const record = playerFocusables.get(id);
      const node = record?.ref.current;
      if (!node) return resolve(null);
      try {
        node.measureInWindow((x, y, width, height) => {
          if (!isFinite(x) || width < 1 || height < 1) return resolve(null);
          resolve({left: x, top: y, right: x + width, bottom: y + height});
        });
      } catch {
        resolve(null);
      }
    });

  const video = () => videoRef.current;

  // ── Controles auto-hide ──────────────────────────────────────────────────────
  const hideControls = useCallback(() => {
    if (playerNavMode.current) return; // não esconder controles enquanto navega por controle
    setControlsHidden(true);
    setSubMenuOpen(false);
    setAudioMenuOpen(false);
  }, [setControlsHidden]);

  const showControls = useCallback(() => {
    setControlsHidden(false);
    if (controlsTimer.current) clearTimeout(controlsTimer.current);
    controlsTimer.current = setTimeout(() => {
      if (!pausedRef.current) hideControls();
    }, CONTROLS_HIDE_DELAY_MS);
  }, [hideControls, setControlsHidden]);

  const showOsd = useCallback((text: string) => {
    setOsdText(text);
    setOsdVisible(true);
    if (osdTimer.current) clearTimeout(osdTimer.current);
    osdTimer.current = setTimeout(
      () => setOsdVisible(false),
      OSD_HIDE_DELAY_MS,
    );
  }, []);

  // ── Estado emitido ao controle remoto ────────────────────────────────────────
  const getAvailableSubtitles = useCallback(
    (): Array<{lang: string; label: string}> =>
      subtitleTracksRef.current.map(track => ({
        lang: track.lang,
        label: track.name || languageLabel(track.lang),
      })),
    [],
  );

  const getAvailableAudios = useCallback(
    (): Array<{lang: string; label: string}> =>
      audioTracksRef.current.map(track => ({
        lang: track.lang,
        label: track.label,
      })),
    [],
  );

  const getCurrentAudioLanguage = useCallback((): string => {
    const active = audioTracksRef.current.find(track => track.active);
    return active?.lang || '';
  }, []);

  const buildHostState = useCallback(
    (): HostPlayerState => ({
      playing:
        openRef.current &&
        !pausedRef.current &&
        Boolean(currentEpisodeRef.current),
      position: positionRef.current,
      duration: durationRef.current,
      subtitle: subtitlePrefRef.current,
      audio: getCurrentAudioLanguage(),
      item_key: itemRef.current?.key ?? null,
      item_poster: itemRef.current?.poster
        ? apiUrl(itemRef.current.poster)
        : null,
      episode_url: currentEpisodeRef.current?.url ?? null,
      episode_name:
        currentEpisodeRef.current?.episode_name ??
        (itemRef.current ? displayTitleOf(itemRef.current) : null),
      availableSubs: getAvailableSubtitles(),
      availableAudios: getAvailableAudios(),
      fullscreen: isFullscreen(),
      loading: loaderVisibleRef.current,
      subColor: subSettingsRef.current.color,
      subSize: subSettingsRef.current.size,
      subPos: subSettingsRef.current.position,
    }),
    [getAvailableAudios, getAvailableSubtitles, getCurrentAudioLanguage],
  );

  const emitState = useCallback(() => emitHostState(), []);

  // ── Progresso ────────────────────────────────────────────────────────────────
  const saveProgress = useCallback((force = false): Promise<void> => {
    const currentEpisode = currentEpisodeRef.current;
    if (!currentEpisode || !durationRef.current) return Promise.resolve();
    const position = positionRef.current;
    const duration = durationRef.current;
    if (!force && (position < 5 || position > duration - 5))
      return Promise.resolve();

    vaultAppState.progressCache[currentEpisode.url] = {position, duration};

    return apiFetch('/api/progress', {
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
    })
      .then(() => {})
      .catch(() => {});
  }, []);

  const startProgressTimer = useCallback(() => {
    if (progressTimer.current) clearInterval(progressTimer.current);
    progressTimer.current = setInterval(
      () => saveProgress(),
      PROGRESS_SAVE_INTERVAL_MS,
    );
  }, [saveProgress]);

  // ── Legendas (motor JS) ──────────────────────────────────────────────────────
  // Define a legenda EFETIVA do vídeo a partir da preferência salva (userPrefs.subLang):
  // usa a preferida só se este vídeo a tiver; senão fica desligada — SEM alterar o prefs salvo.
  const resolveSubtitlePreference = useCallback((availableLangs: string[]) => {
    const preferred = vaultAppState.userPrefs.subLang;
    const effective =
      preferred !== 'off' && availableLangs.includes(preferred)
        ? preferred
        : 'off';
    subtitlePrefRef.current = effective;
    setSubtitlePrefState(effective);
    return effective;
  }, []);

  const loadCuesForLanguage = useCallback((lang: string) => {
    const seq = ++cueLoadSeq.current;
    cuesRef.current = [];
    setSubtitleText('');
    if (lang === 'off') return;
    const track = subtitleTracksRef.current.find(
      candidate => candidate.lang === lang,
    );
    if (!track) return;
    const load = track.uri
      ? loadHlsSubtitleTrack(track.uri, track.headers)
      : track.sidecarUrl
      ? loadVttFromUrl(track.sidecarUrl, track.headers)
      : Promise.resolve([] as SubtitleCue[]);
    load
      .then(cues => {
        if (cueLoadSeq.current === seq) cuesRef.current = cues;
      })
      .catch(() => {
        if (cueLoadSeq.current === seq) cuesRef.current = [];
      });
  }, []);

  const setSubtitle = useCallback(
    (lang: string) => {
      subtitlePrefRef.current = lang;
      setSubtitlePrefState(lang);
      savePreferences({subLang: lang});
      setSubMenuOpen(false);
      loadCuesForLanguage(lang);
      emitState();
    },
    [emitState, loadCuesForLanguage],
  );

  const buildVersionMenu = useCallback(() => {
    const versions = audioVersionsRef.current;
    if (!versions) return;
    const group = audioGroupRef.current;
    const playing =
      selectedAudioLangRef.current ??
      rawAudioTracksRef.current.find(track => track.selected)?.language ??
      versions.find(version => version.groupId === group && version.isDefault)?.lang ??
      '';
    let marked = false;
    const menu: AudioMenuTrack[] = versions.map((version, index) => {
      const active =
        !marked && version.groupId === group && normLang(version.lang) === normLang(playing);
      if (active) marked = true;
      return {
        key: `v${index}`,
        label: renditionLabel(version, index),
        lang: normLang(version.lang),
        active,
        version,
      };
    });
    setAudioTracks(menu);
    audioTracksRef.current = menu;
  }, []);

  // Faixa da versão que JÁ está tocando: escolhe pelo idioma que o ExoPlayer reporta
  const selectInCurrentVersion = useCallback(
    (version: HlsAudioRendition) => {
      const raw = rawAudioTracksRef.current.find(
        track => normLang(track.language) === normLang(version.lang),
      );
      if (raw?.language) setSelectedAudioLang(raw.language);
    },
    [setSelectedAudioLang],
  );

  const selectAudioVersion = useCallback(
    (version: HlsAudioRendition) => {
      const episode = currentEpisodeRef.current;
      if (!episode) return;
      if (version.groupId === audioGroupRef.current) {
        selectInCurrentVersion(version);
      } else {
        // outra versão = outro vídeo: troca a fonte e prepara na mesma posição
        const position =
          positionRef.current > 0 ? positionRef.current : resumeTargetRef.current;
        audioGroupRef.current = version.groupId;
        pendingAudioRef.current = version;
        rawAudioTracksRef.current = [];
        setSelectedAudioLang(null);
        resumeAtRef.current = position;
        resumeTargetRef.current = position;
        seekOnLoadDone.current = false;
        const token = encodeURIComponent(getAuthToken() || '');
        const uri =
          apiUrl(hlsMasterUrl(episode.url)) +
          '?token=' + token +
          '&version=' + encodeURIComponent(version.groupId);
        setVideoSource(source =>
          source
            ? {...source, uri, startPositionMs: startPositionMsFor(position)}
            : source,
        );
      }
      buildVersionMenu();
    },
    [buildVersionMenu, selectInCurrentVersion, setSelectedAudioLang],
  );

  const setAudioByLanguage = useCallback(
    (lang: string) => {
      if (!lang) return;
      const versions = audioVersionsRef.current;
      if (versions) {
        const wanted = normLang(lang);
        const version =
          versions.find(
            candidate =>
              candidate.groupId === audioGroupRef.current &&
              normLang(candidate.lang) === wanted,
          ) || versions.find(candidate => normLang(candidate.lang) === wanted);
        if (!version) return;
        selectAudioVersion(version);
        savePreferences({audioLang: lang});
        emitState();
        return;
      }
      const track = audioTracksRef.current.find(
        candidate => candidate.lang === lang,
      );
      if (!track) return;
      setSelectedAudioLang(lang);
      setAudioTracks(current =>
        current.map(candidate => ({
          ...candidate,
          active: candidate.lang === lang,
        })),
      );
      savePreferences({audioLang: lang});
      emitState();
    },
    [emitState, selectAudioVersion, setSelectedAudioLang],
  );

  // Clique no menu: nas versões escolhe pela faixa (duas versões podem ter o mesmo idioma)
  const selectAudioMenuTrack = useCallback(
    (track: AudioMenuTrack) => {
      if (!track.version) {
        setAudioByLanguage(track.lang);
        return;
      }
      selectAudioVersion(track.version);
      savePreferences({audioLang: track.lang});
      emitState();
    },
    [emitState, selectAudioVersion, setAudioByLanguage],
  );

  // Só o VISUAL (ref + re-render) — usado a cada tick do arrasto dos sliders.
  // Persistir/emitir aqui travava o arrasto: AsyncStorage + send no WS por tick.
  const previewSubtitleConfig = useCallback(
    (patch: {subColor?: string; subSize?: number; subPos?: number}) => {
      if (patch.subColor !== undefined)
        subSettingsRef.current.color = patch.subColor;
      if (patch.subSize !== undefined)
        subSettingsRef.current.size = patch.subSize;
      if (patch.subPos !== undefined)
        subSettingsRef.current.position = patch.subPos;
      setSubSettingsVersion(value => value + 1);
    },
    [],
  );

  const applySubtitleConfig = useCallback(
    (patch: {subColor?: string; subSize?: number; subPos?: number}) => {
      previewSubtitleConfig(patch);
      const prefsPatch: {subColor?: string; subSize?: number; subPos?: number} =
        {};
      if (patch.subColor !== undefined) prefsPatch.subColor = patch.subColor;
      if (patch.subSize !== undefined) prefsPatch.subSize = patch.subSize;
      if (patch.subPos !== undefined) prefsPatch.subPos = patch.subPos;
      savePreferences(prefsPatch);
      emitState();
    },
    [emitState, previewSubtitleConfig],
  );

  // ── Fim de episódio ──────────────────────────────────────────────────────────
  const markCurrentEpisodeWatched = useCallback(() => {
    const currentEpisode = currentEpisodeRef.current;
    if (!currentEpisode) return;
    const duration =
      durationRef.current ||
      vaultAppState.progressCache[currentEpisode.url]?.duration ||
      1;
    vaultAppState.progressCache[currentEpisode.url] = {
      position: duration,
      duration,
    };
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

  // ── Transição entre episódios (carregamento real + barra) ────────────────────
  const hideEpisodeTransition = useCallback(() => {
    transitionWaitingRef.current = false;
    if (transitionFailsafeTimer.current) {
      clearTimeout(transitionFailsafeTimer.current);
      transitionFailsafeTimer.current = null;
    }
    transitionFillAnim.stopAnimation();
    transitionFillAnim.setValue(0);
    setTransitionVisible(false);
    transitionVisibleRef.current = false;
  }, [transitionFillAnim]);

  const playEpisode = useCallback(
    (
      episode: LibraryEpisode,
      playingItem: LibraryDisplayItem,
      resumeAt = 0,
    ) => {
      hideEpisodeEnd();
      if (currentEpisodeRef.current && durationRef.current) saveProgress(true);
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

      subtitlePrefRef.current = 'off'; // estado efetivo; resolve eleva à preferência se o vídeo tiver a faixa
      setSubtitlePrefState('off');
      cuesRef.current = [];
      setSubtitleText('');
      setAudioTracks([]);
      setAudioMenuOpen(false);
      setSelectedAudioLang(null);
      setSubMenuOpen(false);
      audioVersionsRef.current = null;
      audioGroupRef.current = '';
      pendingAudioRef.current = null;
      rawAudioTracksRef.current = [];

      const isHls = playingItem.stream_type === 'hls';
      const token = encodeURIComponent(getAuthToken() || '');
      videoTotalBytes.current = 0;
      speedBufferEnd.current = 0;
      speedBufferTime.current = 0;
      lastSpeedLabel.current = '';
      setSpeedLabel('');
      setPlayedRatio(0);
      setBufferedRatio(0);
      setPositionLabel('0:00 / 0:00');
      positionRef.current = 0;
      durationRef.current = 0;
      playableRef.current = 0;
      errorRetries.current = 0;
      resumeAtRef.current = resumeAt;
      resumeTargetRef.current = resumeAt;
      seekOnLoadDone.current = false;
      const startPositionMs = startPositionMsFor(resumeAt);

      if (isHls) {
        setVideoSource({
          // version=main: com várias versões, o servidor manda só a principal
          // (master de uma versão só volta igual)
          uri: apiUrl(hlsMasterUrl(episode.url)) + '?token=' + token + '&version=main',
          isHls: true,
          startPositionMs,
        });
        // faixas de legenda vêm do manifest — sonda em paralelo
        probeHlsManifest(episode.url)
          .then(info => {
            if (currentEpisodeRef.current?.url !== episode.url) return;
            const groups = [
              ...new Set(info.audioRenditions.map(rendition => rendition.groupId)),
            ];
            if (groups.length > 1) {
              audioVersionsRef.current = info.audioRenditions;
              audioGroupRef.current = groups[0];
              const preferred = normLang(vaultAppState.userPrefs.audioLang);
              const inMain = info.audioRenditions.some(
                rendition =>
                  rendition.groupId === groups[0] && normLang(rendition.lang) === preferred,
              );
              const other = preferred && !inMain
                ? info.audioRenditions.find(rendition => normLang(rendition.lang) === preferred)
                : undefined;
              if (other) selectAudioVersion(other);
              else buildVersionMenu();
            }
            const manifestTracks: SubtitleMenuTrack[] = info.subtitleTracks.map(
              track => ({
                lang: track.lang,
                name: track.name,
                uri: track.uri,
              }),
            );
            // legendas sidecar também contam (mesma regra do web)
            for (const subtitle of episode.subtitles || []) {
              if (!manifestTracks.some(track => track.lang === subtitle.lang)) {
                manifestTracks.push({
                  lang: subtitle.lang,
                  sidecarUrl: apiUrl(subtitle.url) + '?token=' + token,
                });
              }
            }
            setSubtitleTracks(manifestTracks);
            const effective = resolveSubtitlePreference(
              manifestTracks.map(track => track.lang),
            );
            subtitleTracksRef.current = manifestTracks;
            if (effective !== 'off') loadCuesForLanguage(effective);
            emitState();
          })
          .catch(() => {});
      } else {
        const episodeUrl = streamUrl(episode.url) + '?token=' + token;
        setVideoSource({uri: episodeUrl, isHls: false, startPositionMs});
        const subtitles = (episode.subtitles || []).map(subtitle => ({
          lang: subtitle.lang,
          sidecarUrl: apiUrl(subtitle.url) + '?token=' + token,
        }));
        setSubtitleTracks(subtitles);
        subtitleTracksRef.current = subtitles;
        const effective = resolveSubtitlePreference(
          subtitles.map(subtitle => subtitle.lang),
        );
        if (effective !== 'off') loadCuesForLanguage(effective);
        // total de bytes p/ velocidade de download (mesma técnica do web)
        fetch(episodeUrl, {headers: {Range: 'bytes=0-0'}})
          .then(response => {
            const contentRange =
              response.headers.get('Content-Range') ||
              response.headers.get('content-range');
            if (contentRange) {
              const totalBytes = parseInt(contentRange.split('/')[1]);
              if (totalBytes > 0) videoTotalBytes.current = totalBytes;
            }
          })
          .catch(() => {});
      }

      setPaused(false);
      pausedRef.current = false;
      startProgressTimer();
    },
    [
      buildVersionMenu,
      emitState,
      hideEpisodeEnd,
      loadCuesForLanguage,
      resolveSubtitlePreference,
      saveProgress,
      selectAudioVersion,
      setSelectedAudioLang,
      startProgressTimer,
    ],
  );

  // Carregamento REAL (nada de timer fake): o <Video> monta JÁ e o ExoPlayer
  // bufferiza de verdade por trás do overlay; a barra anda como progresso
  // "otimista" até 85% e o overlay só sai quando o relógio do vídeo começa a
  // andar (onProgress avançando = primeiro frame tocando). Terminou a barra,
  // o vídeo está tocando — sem janela morta entre loading e playback.
  const finishEpisodeTransition = useCallback(() => {
    if (transitionFailsafeTimer.current) {
      clearTimeout(transitionFailsafeTimer.current);
      transitionFailsafeTimer.current = null;
    }
    transitionWaitingRef.current = false;
    transitionFillAnim.stopAnimation(() => {
      Animated.timing(transitionFillAnim, {
        toValue: 100,
        duration: 180,
        useNativeDriver: false,
      }).start(() => hideEpisodeTransition());
    });
  }, [hideEpisodeTransition, transitionFillAnim]);

  const preloadAndPlayEpisode = useCallback(
    (
      episode: LibraryEpisode,
      playingItem: LibraryDisplayItem,
      startPosition = 0,
    ) => {
      if (transitionAbortRef.current) {
        transitionAbortRef.current.cancel();
        transitionAbortRef.current = null;
      }
      setTransitionName(formatEpisodeLabel(playingItem, episode));
      setTransitionVisible(true);
      transitionVisibleRef.current = true;
      transitionFillAnim.setValue(0);

      const abort = {
        aborted: false,
        cancel() {
          this.aborted = true;
          transitionWaitingRef.current = false;
          if (transitionFailsafeTimer.current) {
            clearTimeout(transitionFailsafeTimer.current);
            transitionFailsafeTimer.current = null;
          }
          transitionFillAnim.stopAnimation();
        },
      };
      transitionAbortRef.current = abort;

      transitionWaitingRef.current = true;
      transitionLastTimeRef.current = null;
      playEpisode(episode, playingItem, startPosition);
      Animated.timing(transitionFillAnim, {
        toValue: 85,
        duration: 8000,
        useNativeDriver: false,
      }).start();

      // failsafe: fonte problemática não pode prender o usuário no overlay —
      // o loader de buffering/retry de erro assume a tela
      if (transitionFailsafeTimer.current)
        clearTimeout(transitionFailsafeTimer.current);
      transitionFailsafeTimer.current = setTimeout(() => {
        transitionFailsafeTimer.current = null;
        if (transitionVisibleRef.current) {
          transitionWaitingRef.current = false;
          hideEpisodeTransition();
        }
      }, 30000);
    },
    [hideEpisodeTransition, playEpisode, transitionFillAnim],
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
        transitionAbortRef.current.cancel();
        transitionAbortRef.current = null;
      }
      hideEpisodeTransition();
      lastSentSecond.current = 0;
      videoTotalBytes.current = 0;
      speedBufferEnd.current = 0;
      speedBufferTime.current = 0;
      setSpeedLabel('');

      itemRef.current = itemToPlay;
      setItem(itemToPlay);
      setOpen(true);
      openRef.current = true;
      setTvPlayerOpen(true);

      // App nativo: fullscreen automático SEMPRE que o player abre (sem prompt)
      void enterFullscreen().then(() => emitState());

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

      if (!isMultiEpisode) {
        setEpisodeListOpen(false);
        setPlaceholderVisible(false);
        setSelectorMode(false);
        setActiveEpisodeUrl(itemToPlay.episodes[0]?.url || null);
        if (!options.defer) {
          void preloadAndPlayEpisode(
            itemToPlay.episodes[0],
            itemToPlay,
            startPosition,
          );
          showControls();
        }
      } else if (fromContinueWatching || startEpisodeUrl) {
        const startIndex = Math.max(
          0,
          itemToPlay.episodes.findIndex(
            episode => episode.url === startEpisodeUrl,
          ),
        );
        setEpisodeListOpen(false);
        setPlaceholderVisible(false);
        setSelectorMode(false);
        setActiveEpisodeUrl(startEpisodeUrl);
        if (!options.defer) {
          void preloadAndPlayEpisode(
            itemToPlay.episodes[startIndex],
            itemToPlay,
            startPosition,
          );
          showControls();
        }
      } else {
        setEpisodeListOpen(true);
        setActiveEpisodeUrl(null);
        setPlaceholderVisible(true);
        setSelectorMode(true);
      }
    },
    [emitState, hideEpisodeTransition, preloadAndPlayEpisode, showControls],
  );

  const closePlayer = useCallback(
    async (options: {openInfo?: boolean} = {}) => {
      // Cancela preload/transição pendente ANTES de qualquer await — senão o vídeo pode
      // começar a tocar (áudio de fundo) depois de fechar, se ainda estava carregando.
      if (transitionAbortRef.current) {
        transitionAbortRef.current.cancel();
        transitionAbortRef.current = null;
      }
      hideEpisodeTransition();
      if (isFullscreen()) await exitFullscreen();
      hideEpisodeEnd();
      const finalSave = saveProgress(true);
      if (progressTimer.current) clearInterval(progressTimer.current);
      if (controlsTimer.current) clearTimeout(controlsTimer.current);
      if (stallTimer.current) clearTimeout(stallTimer.current);
      setPaused(true);
      pausedRef.current = true;
      setVideoSource(null);
      cuesRef.current = [];
      setSubtitleText('');
      setSubtitleTracks([]);
      setAudioTracks([]);
      setSelectedAudioLang(null);
      setPlaceholderVisible(false);
      setSelectorMode(false);
      const closedItem = itemRef.current;
      currentEpisodeRef.current = null;
      itemRef.current = null;
      setItem(null);
      setActiveEpisodeUrl(null);
      setBufferDotColor('#555');
      // Encerra o modo navegação por controle (limpa borda verde e long-press pendente)
      playerNavMode.current = false;
      setNavFocusId(null);
      setEditingSliderId(null);
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
      holdKeyRef.current = null;
      holdFiredRef.current = false;
      setControlsHidden(false);
      setSubMenuOpen(false);
      setEpisodeListOpen(false);
      setLoaderVisible(false);
      loaderVisibleRef.current = false;
      setOpen(false);
      openRef.current = false;
      setTvPlayerOpen(false);
      if (options.openInfo && closedItem) openInfoOverlay(closedItem);
      // Atualiza o "Continuar Assistindo" DEPOIS do POST final de progresso
      // chegar no servidor — recarregar em paralelo devolvia a lista sem a
      // posição recém-salva e o card não refletia o vídeo que acabou de fechar.
      void finalSave.then(() =>
        Promise.all([loadProgress(), loadContinueWatching()]).then(() =>
          vaultAppState.notify(),
        ),
      );
      emitState();
    },
    [
      emitState,
      hideEpisodeEnd,
      hideEpisodeTransition,
      saveProgress,
      setControlsHidden,
      setSelectedAudioLang,
    ],
  );

  // ── Controles básicos ────────────────────────────────────────────────────────
  const togglePlay = useCallback(() => {
    setPaused(current => {
      pausedRef.current = !current;
      return !current;
    });
  }, []);

  const seekTo = useCallback(
    (positionSeconds: number) => {
      const target = Math.max(
        0,
        Math.min(durationRef.current || positionSeconds, positionSeconds),
      );
      positionRef.current = target;
      video()?.seek(target);
      // eco imediato pro controle remoto (positionRef já é o alvo otimista);
      // sem isso o controller só via a posição nova no próximo tick de progresso
      emitState();
    },
    [emitState],
  );

  const adjustVolume = useCallback(
    (up: boolean) => {
      const next = Math.max(
        0,
        Math.min(1, +(volumeRef.current + (up ? 0.1 : -0.1)).toFixed(2)),
      );
      volumeRef.current = next;
      setVolume(next);
      setMuted(next === 0);
      showOsd(
        next === 0
          ? '🔇 Mudo'
          : `${next < 0.5 ? '🔉' : '🔊'} ${Math.round(next * 100)}%`,
      );
    },
    [showOsd],
  );

  // ── Registro do controller (ponte imperativa) ────────────────────────────────
  useEffect(() => {
    registerPlayerController({
      openPlayer,
      closePlayer: options => void closePlayer(options),
      isOpen: () => openRef.current,
      play: () => {
        pausedRef.current = false;
        setPaused(false);
      },
      pause: () => {
        pausedRef.current = true;
        setPaused(true);
      },
      seekTo,
      setVolume: newVolume => {
        volumeRef.current = newVolume;
        setVolume(newVolume);
        setMuted(newVolume === 0);
      },
      setSubtitle,
      setAudioByLanguage,
      // Sem limitação de gesto no nativo: comando remoto entra em fullscreen direto
      requestFullscreenWithPrompt: () => {
        if (!isFullscreen()) void enterFullscreen().then(() => emitState());
      },
      exitFullscreenAndEmit: () => {
        void exitFullscreen().then(() => emitState());
      },
      applySubtitleConfig,
      emitState,
      buildHostState,
    });
    registerPreferencesAppliedHandler(() => {
      subSettingsRef.current = {
        color: vaultAppState.userPrefs.subColor,
        size: vaultAppState.userPrefs.subSize,
        position: vaultAppState.userPrefs.subPos,
      };
      setSubSettingsVersion(value => value + 1);
    });
    return () => registerPlayerController(null);
  }, [
    applySubtitleConfig,
    buildHostState,
    closePlayer,
    emitState,
    openPlayer,
    seekTo,
    setAudioByLanguage,
    setSubtitle,
  ]);

  // ── Eventos do <Video> ───────────────────────────────────────────────────────
  const onVideoLoad = useCallback(
    (data: OnLoadData) => {
      durationRef.current = data.duration || 0;
      setLoaderVisible(false);
      loaderVisibleRef.current = false;
      // aplica idioma de áudio preferido (se este vídeo o tiver)
      const rawTracks = (data.audioTracks || []) as Array<{
        index: number;
        title?: string;
        language?: string;
        selected?: boolean;
      }>;
      rawAudioTracksRef.current = rawTracks;
      if (audioVersionsRef.current) {
        const pending = pendingAudioRef.current;
        pendingAudioRef.current = null;
        const preferred = vaultAppState.userPrefs.audioLang;
        if (pending && pending.groupId === audioGroupRef.current) {
          selectInCurrentVersion(pending);
        } else if (preferred) {
          const raw = rawTracks.find(
            track => normLang(track.language) === normLang(preferred),
          );
          if (raw?.language) setSelectedAudioLang(raw.language);
        }
        buildVersionMenu();
      } else if (rawTracks.length > 1) {
        const preferred = vaultAppState.userPrefs.audioLang;
        const hasPreferred =
          preferred &&
          rawTracks.some(track => (track.language || '') === preferred);
        const menu = rawTracks.map((track, index) => {
          const lang = track.language || '';
          return {
            key: lang,
            label: languageLabel(lang) || track.title || `Faixa ${index + 1}`,
            lang,
            active: hasPreferred ? lang === preferred : Boolean(track.selected),
          };
        });
        setAudioTracks(menu);
        audioTracksRef.current = menu;
        if (hasPreferred) setSelectedAudioLang(preferred);
      } else {
        setAudioTracks([]);
        audioTracksRef.current = [];
      }
      if (!seekOnLoadDone.current) {
        seekOnLoadDone.current = true;
        const resumeAt = resumeAtRef.current;
        // O startPosition do source já prepara o ExoPlayer na posição certa; este
        // seek é a REDE DE SEGURANÇA (fonte que ignore startPosition, HLS que
        // reinicie no live edge…). Só dispara se o player realmente não chegou lá.
        if (resumeAt > RESUME_MIN_SECONDS) {
          const landedAt = data.currentTime || 0;
          if (Math.abs(landedAt - resumeAt) > 2) {
            video()?.seek(resumeAt);
            positionRef.current = resumeAt;
          } else {
            positionRef.current = landedAt;
          }
        }
      }
      emitState();
    },
    [buildVersionMenu, emitState, selectInCurrentVersion, setSelectedAudioLang],
  );

  const updateSpeedLabel = useCallback(() => {
    const secondsAhead = Math.max(0, playableRef.current - positionRef.current);
    const aheadText = secondsAhead > 0 ? ` · ${secondsAhead.toFixed(1)}s` : '';
    if (!videoTotalBytes.current || !durationRef.current) {
      setSpeedLabel((lastSpeedLabel.current + aheadText).replace(/^ · /, ''));
      return;
    }
    const lastBufferedSecond = playableRef.current;
    const now = Date.now();
    if (speedBufferTime.current > 0) {
      const deltaSeconds = (now - speedBufferTime.current) / 1000;
      const deltaBuffered = lastBufferedSecond - speedBufferEnd.current;
      if (deltaSeconds > 0 && deltaBuffered > 0) {
        const bytesPerSecond =
          (videoTotalBytes.current / durationRef.current) *
          (deltaBuffered / deltaSeconds);
        const megabytesPerSecond = bytesPerSecond / (1024 * 1024);
        const speedText =
          megabytesPerSecond >= 1
            ? `${megabytesPerSecond.toFixed(1)} MB/s`
            : `${(bytesPerSecond / 1024).toFixed(0)} KB/s`;
        lastSpeedLabel.current = speedText;
        setSpeedLabel(speedText + aheadText);
      } else {
        // Buffer parou — mantém última velocidade, atualiza apenas o ahead
        setSpeedLabel((lastSpeedLabel.current + aheadText).replace(/^ · /, ''));
      }
    }
    speedBufferEnd.current = lastBufferedSecond;
    speedBufferTime.current = now;
  }, []);

  const onVideoProgress = useCallback(
    (data: OnProgressData) => {
      positionRef.current = data.currentTime;
      playableRef.current = data.playableDuration || 0;

      // transição "real": o relógio avançando entre dois ticks = vídeo TOCANDO
      // de verdade (primeiro frame na tela) → completa a barra e some o overlay
      if (transitionWaitingRef.current && transitionVisibleRef.current) {
        const lastTime = transitionLastTimeRef.current;
        transitionLastTimeRef.current = data.currentTime;
        if (lastTime !== null && data.currentTime > lastTime + 0.05) {
          finishEpisodeTransition();
        }
      }

      if (!durationRef.current) return;

      // Controles fora da tela → não re-renderiza barra/labels a cada tick (4x/s).
      // Isso deixava o thread JS ocupado e atrasava a resposta das teclas na TV.
      if (!controlsHiddenRef.current) {
        if (!scrubbing.current) {
          const ratio = data.currentTime / durationRef.current;
          setPlayedRatio(ratio);
          setPositionLabel(
            `${formatPlaybackTime(data.currentTime)} / ${formatPlaybackTime(
              durationRef.current,
            )}`,
          );
        }
        setBufferedRatio(
          Math.min(1, playableRef.current / durationRef.current),
        );

        const secondsAhead = Math.max(
          0,
          playableRef.current - data.currentTime,
        );
        setBufferDotColor(
          secondsAhead >= 2
            ? '#4caf50'
            : secondsAhead >= 1
            ? '#ffc107'
            : '#f44336',
        );

        updateSpeedLabel();
      }

      const currentSecond = Math.floor(data.currentTime);
      if (Math.abs(currentSecond - lastSentSecond.current) >= 3) {
        lastSentSecond.current = currentSecond;
        emitState();
      }

      // legendas JS: cue ativo pela posição
      const text = activeCueText(cuesRef.current, data.currentTime);
      setSubtitleText(current => (current === text ? current : text));
    },
    [emitState, finishEpisodeTransition, updateSpeedLabel],
  );

  const onVideoBuffer = useCallback(
    ({isBuffering}: {isBuffering: boolean}) => {
      setLoaderVisible(isBuffering);
      loaderVisibleRef.current = isBuffering;
      emitState();
      if (isBuffering) {
        // Stall persistente → soft seek força nova request (mesma técnica do web)
        if (stallTimer.current) clearTimeout(stallTimer.current);
        stallTimer.current = setTimeout(() => {
          if (pausedRef.current || !currentEpisodeRef.current) return;
          const drained = playableRef.current < positionRef.current + 1;
          if (drained) video()?.seek(positionRef.current);
        }, STALL_RECOVERY_DELAY_MS);
      } else if (stallTimer.current) {
        clearTimeout(stallTimer.current);
        errorRetries.current = 0;
      }
    },
    [emitState],
  );

  const onVideoError = useCallback(() => {
    if (
      !currentEpisodeRef.current ||
      errorRetries.current >= MEDIA_ERROR_MAX_RETRIES
    )
      return;
    errorRetries.current++;
    // NUNCA regride: se o erro veio antes do vídeo tocar, positionRef ainda é 0 e
    // usá-lo apagava a retomada (o vídeo recomeçava do início em rede ruim).
    const position = Math.max(positionRef.current, resumeTargetRef.current);
    setTimeout(() => {
      if (!currentEpisodeRef.current) return;
      resumeAtRef.current = position;
      seekOnLoadDone.current = false;
      // o retry remonta o <Video>; a nova montagem tem que preparar na posição
      setVideoSource(source =>
        source ? {...source, startPositionMs: startPositionMsFor(position)} : source,
      );
      setErrorRetrySeed(seed => seed + 1); // remonta o <Video> no mesmo endpoint
    }, 800 * errorRetries.current);
  }, []);

  const onVideoEnd = useCallback(() => {
    let nextEpisode: LibraryEpisode | null = null;
    if (itemRef.current) {
      const currentIndex = itemRef.current.episodes.findIndex(
        episode => episode.url === currentEpisodeRef.current?.url,
      );
      if (
        currentIndex >= 0 &&
        currentIndex < itemRef.current.episodes.length - 1
      ) {
        nextEpisode = itemRef.current.episodes[currentIndex + 1];
      }
    }
    showEpisodeEnd(nextEpisode);
  }, [showEpisodeEnd]);

  // pause/play refletem no estado remoto + salvam progresso.
  // (sem vaultAppState.notify() aqui: o catálogo está invisível atrás do player e o
  // notify re-renderizava TODOS os cards no mesmo frame do pause — era o delay do OK;
  // o catálogo é atualizado no closePlayer)
  useEffect(() => {
    if (!open) return;
    if (paused) saveProgress(true);
    emitState();
  }, [paused, open, saveProgress, emitState]);

  // ── Navegação por controle dentro do player ──────────────────────────────────
  const playerFocusCandidateIds = useCallback((): string[] => {
    // 'seek' fora do ciclo de foco: a barra de progresso não é focável no modo
    // TV (←→ no modo padrão já avançam/voltam o vídeo — focar nela era redundante)
    const ids: string[] = [];
    ids.push('mob-back', 'mob-pp', 'mob-fwd');
    if ((itemRef.current?.episodes.length || 0) > 1) ids.push('eplist');
    if (audioTracksRef.current.length > 1) ids.push('audio');
    if (subtitleTracksRef.current.length > 0) ids.push('cc');
    ids.push('mute', 'vol', 'full', 'fit', 'close');
    if (subMenuOpen) {
      ids.push('sub-off');
      for (const track of subtitleTracksRef.current)
        ids.push(`sub-${track.lang}`);
      for (const [colorValue] of SUBTITLE_COLORS)
        ids.push(`color-${colorValue}`);
      ids.push('slider-size', 'slider-pos');
    }
    if (audioMenuOpen) {
      for (const track of audioTracksRef.current)
        ids.push(`audio-${track.key}`);
    }
    return ids.filter(id => playerFocusables.get(id)?.ref.current);
  }, [audioMenuOpen, playerFocusables, subMenuOpen]);

  const enterPlayerNav = useCallback(() => {
    playerNavMode.current = true;
    showControls();
    const candidates = playerFocusCandidateIds();
    const first = candidates.includes('mob-pp')
      ? 'mob-pp'
      : candidates[0] || null;
    setNavFocusId(first);
    showOsd('◀ ▲ ▼ ▶ navegar • OK selecionar');
  }, [playerFocusCandidateIds, showControls, showOsd]);

  const exitPlayerNav = useCallback(() => {
    playerNavMode.current = false;
    setNavFocusId(null);
    setEditingSliderId(null);
    showControls();
    showOsd('Modo padrão: ◀ ▶ avançar • ▲ ▼ volume');
  }, [showControls, showOsd]);

  // Menu recém-aberto sempre nasce no topo — zera o offset rastreado pra não
  // rolar com base em posição da abertura anterior
  useEffect(() => {
    if (subMenuOpen) menuScrollState.sub.offset = 0;
  }, [subMenuOpen, menuScrollState]);
  useEffect(() => {
    if (audioMenuOpen) menuScrollState.audio.offset = 0;
  }, [audioMenuOpen, menuScrollState]);

  // Foco do D-pad numa linha de faixa → rola a lista o MÍNIMO necessário pra
  // linha ficar inteira visível, sempre instantâneo (animated:false)
  useEffect(() => {
    if (!navFocusId) return;
    const isSubRow = navFocusId === 'sub-off' || navFocusId.startsWith('sub-');
    const isAudioRow = navFocusId.startsWith('audio-');
    if (!isSubRow && !isAudioRow) return;
    const row = menuRowLayouts.get(navFocusId);
    const state = isSubRow ? menuScrollState.sub : menuScrollState.audio;
    const scroller = (isSubRow ? subListScrollRef : audioListScrollRef).current;
    if (!row || !scroller || state.viewport <= 0) return;
    const PAD = 6;
    let target: number | null = null;
    if (row.y < state.offset + PAD) target = row.y - PAD;
    else if (row.y + row.height > state.offset + state.viewport - PAD) {
      target = row.y + row.height - state.viewport + PAD;
    }
    if (target !== null) {
      state.offset = Math.max(0, target);
      scroller.scrollTo({y: state.offset, animated: false});
    }
  }, [navFocusId, menuRowLayouts, menuScrollState]);

  const movePlayerFocus = useCallback(
    async (direction: Direction) => {
      showControls();
      const candidates = playerFocusCandidateIds();
      const currentId = navFocusRef.current;
      if (!currentId || !candidates.includes(currentId)) {
        setNavFocusId(candidates[0] || null);
        return;
      }

      // FAST PATH: ↑↓ dentro da lista de legenda/áudio navega por ÍNDICE (sem medir
      // ~71 focáveis a cada tecla — era a lentidão na TV). Só nas BORDAS da lista
      // cai no espacial (medido), pra sair pra controles/configurações.
      const isListRow = (id: string) =>
        id === 'sub-off' || id.startsWith('sub-') || id.startsWith('audio-');
      if ((direction === 'up' || direction === 'down') && isListRow(currentId)) {
        const rows = candidates.filter(isListRow);
        const nextIndex = rows.indexOf(currentId) + (direction === 'down' ? 1 : -1);
        if (nextIndex >= 0 && nextIndex < rows.length) {
          setNavFocusId(rows[nextIndex]);
          return;
        }
        // fora da lista (borda) → segue pro espacial abaixo
      }

      const currentRect = await measureFocusable(currentId);
      if (!currentRect) {
        setNavFocusId(candidates[0] || null);
        return;
      }
      // Ao sair da lista, NÃO mede as outras linhas dela (só controles/config) —
      // senão a borda voltava a medir ~71 focáveis.
      const measured: Array<{id: string; rect: SpatialRect}> = [];
      await Promise.all(
        candidates
          .filter(id => id !== currentId && !(isListRow(currentId) && isListRow(id)))
          .map(async id => {
            const rect = await measureFocusable(id);
            if (rect) measured.push({id, rect});
          }),
      );
      const best = pickBest(currentRect, measured, direction);
      if (best) setNavFocusId(best.id);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [playerFocusCandidateIds, showControls],
  );

  // ── Teclado do player (modo padrão + modo navegação por controle) ────────────
  useEffect(() => {
    if (!open) return;
    const remove = addKeyListener(event => {
      const {key, action} = event;

      // Atalhos preservados (ambos os modos)
      if (
        key === 'space' ||
        key === 'k' ||
        key === 'play_pause' ||
        key === 'play' ||
        key === 'pause'
      ) {
        if (action === 'down') {
          togglePlay();
          showControls();
        }
        return true;
      }
      if (key === 'f') {
        if (action === 'down') {
          if (isFullscreen()) void exitFullscreen().then(() => emitState());
          else void enterFullscreen().then(() => emitState());
        }
        return true;
      }
      if (key === 'escape') {
        if (action === 'down') void closePlayer();
        return true;
      }
      if (key === 'fast_forward' || key === 'rewind') {
        if (action === 'down') {
          seekTo(positionRef.current + (key === 'fast_forward' ? 10 : -10));
          showControls();
        }
        return true;
      }

      // ↑ / ↓ → NÃO agem no keydown: apenas armam (long-press) o toggle do modo.
      // Controles de TV (CEC) não seguram o keydown: mandam PARES down/up repetidos
      // enquanto o botão está pressionado. Por isso o keyup NÃO age na hora — ele
      // espera um grace curto; se vier outro down da mesma tecla, é hold contínuo
      // (o timer do toggle segue contando e o volume não mexe — igual ao web).
      if (key === 'up' || key === 'down') {
        if (action === 'down') {
          if (holdKeyRef.current === key) {
            // continuação do hold (auto-repeat ou par down/up do CEC)
            if (releaseTimerRef.current) {
              clearTimeout(releaseTimerRef.current);
              releaseTimerRef.current = null;
            }
            return true;
          }
          // trocou de tecla no meio: descarta a sessão anterior
          if (releaseTimerRef.current) {
            clearTimeout(releaseTimerRef.current);
            releaseTimerRef.current = null;
          }
          if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
          holdKeyRef.current = key;
          holdFiredRef.current = false;
          // Só a TRANSIÇÃO de episódio bloqueia o toggle. O loader de buffering
          // NÃO bloqueia: ele pisca o tempo todo em stream e impedia de ativar
          // o modo navegação segurando ↓ com o filme tocando.
          const armToggle =
            (key === 'down' &&
              !playerNavMode.current &&
              !transitionVisibleRef.current) ||
            (key === 'up' && playerNavMode.current);
          if (armToggle) {
            hintTimerRef.current = setTimeout(
              () =>
                showOsd(
                  key === 'down'
                    ? 'Segure ↓ para navegar…'
                    : 'Segure ↑ para sair…',
                ),
              600,
            );
            holdTimerRef.current = setTimeout(() => {
              if (key === 'down' && transitionVisibleRef.current) return; // preload abriu durante o hold → não ativa
              holdFiredRef.current = true;
              if (key === 'down') enterPlayerNav();
              else exitPlayerNav();
            }, PLAYER_NAV_HOLD_MS);
          }
          return true;
        }
        // KEYUP: aguarda o grace; se ninguém "re-apertar", foi tap curto de verdade
        if (holdKeyRef.current !== key) return true;
        if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
        releaseTimerRef.current = setTimeout(() => {
          releaseTimerRef.current = null;
          if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
          if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
          holdKeyRef.current = null;
          if (holdFiredRef.current) {
            holdFiredRef.current = false;
            return; // toggle de modo já ocorreu → suprime volume
          }
          if (playerNavMode.current) void movePlayerFocus(key);
          else adjustVolume(key === 'up');
        }, HOLD_RELEASE_GRACE_MS);
        return true;
      }

      // ← / → e OK → agem no keydown
      if (key === 'left' || key === 'right') {
        if (action !== 'down') return true;
        if (editingSliderRef.current) {
          const slider = playerFocusables.get(editingSliderRef.current)?.slider;
          slider?.adjust(key === 'left' ? -1 : +1);
          return true;
        }
        if (playerNavMode.current) {
          void movePlayerFocus(key);
        } else {
          seekTo(positionRef.current + (key === 'left' ? -10 : 10));
          showControls();
        }
        return true;
      }
      if (key === 'ok') {
        if (action !== 'down' || event.repeatCount > 0) return true;

        if (editingSliderRef.current) {
          setEditingSliderId(null);
          return true;
        }

        const focused = navFocusRef.current;
        if (playerNavMode.current && focused) {
          const record = playerFocusables.get(focused);
          if (record?.slider?.editable) {
            setEditingSliderId(focused);
            return true;
          }
          record?.onPress?.();
          showControls();
          return true;
        }

        togglePlay();
        showControls();
        return true;
      }
      return true; // player aberto engole as demais teclas (paridade com o web)
    });
    return remove;
  }, [
    open,
    adjustVolume,
    closePlayer,
    emitState,
    enterPlayerNav,
    exitPlayerNav,
    movePlayerFocus,
    playerFocusables,
    seekTo,
    showControls,
    showOsd,
    togglePlay,
  ]);

  // BACK físico: fecha o player (paridade com BACK do controle no web)
  useEffect(() => {
    if (!open) return;
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        void closePlayer();
        return true;
      },
    );
    return () => subscription.remove();
  }, [open, closePlayer]);

  // ── Gestos de toque (swipe seek/volume, tap, duplo tap) ──────────────────────
  // A superfície de gesto fica ABAIXO dos controles/menus/overlays na ordem de
  // empilhamento — toques em botões nunca chegam nela (equivale ao
  // CONTROL_EXCLUDE_SELECTOR do web).
  const anyMenuOpen = subMenuOpen || audioMenuOpen;

  const onSurfaceTouchStart = (event: GestureResponderEvent) => {
    wasControlsHidden.current = controlsHidden; // captura ANTES do showControls do wrap
    const touch = event.nativeEvent;
    touchStart.current = {
      x: touch.pageX,
      y: touch.pageY,
      volume: volumeRef.current,
      time: positionRef.current,
    };
    swiping.current = false;
    swipeAxis.current = null;
  };

  const onSurfaceTouchMove = (event: GestureResponderEvent) => {
    // Menu de legenda/áudio aberto: o arrasto é pra rolar a lista — NÃO mexe em
    // volume/seek do vídeo (isso re-renderizava o <Video> e dava o "zoom do canto"
    // do ExoPlayer no Android quando o gesto vazava da lista pra superfície).
    if (anyMenuOpen) return;
    const deltaX = event.nativeEvent.pageX - touchStart.current.x;
    const deltaY = event.nativeEvent.pageY - touchStart.current.y;

    if (!swipeAxis.current) {
      if (Math.abs(deltaX) < 10 && Math.abs(deltaY) < 10) return;
      swipeAxis.current = Math.abs(deltaX) >= Math.abs(deltaY) ? 'x' : 'y';
      swiping.current = true;
    }

    if (swipeAxis.current === 'y') {
      // Dedo pra cima = volume sobe
      const height = wrapSizeRef.current.height || windowHeight;
      const nextVolume = Math.max(
        0,
        Math.min(1, touchStart.current.volume - deltaY / (height * 0.75)),
      );
      volumeRef.current = nextVolume;
      setVolume(nextVolume);
      setMuted(nextVolume === 0);
      showOsd(
        nextVolume === 0
          ? '🔇 Mudo'
          : `${nextVolume < 0.5 ? '🔉' : '🔊'} ${Math.round(
              nextVolume * 100,
            )}%`,
      );
    } else {
      // Dedo pra direita = avança. SCRUB visual: NÃO seeka o vídeo a cada move
      // (seekar em cada tick faz o ExoPlayer re-buffar = a travadinha). Atualiza só
      // a barra/label/OSD; o seek de verdade acontece uma vez ao soltar (touchEnd).
      scrubbing.current = true;
      const width = wrapSizeRef.current.width || windowWidth;
      const duration = durationRef.current || 0;
      const seekSeconds = (deltaX / width) * Math.min(duration, 120);
      const target = Math.max(0, Math.min(duration, touchStart.current.time + seekSeconds));
      positionRef.current = target;
      if (duration > 0) {
        setPlayedRatio(target / duration);
        setPositionLabel(`${formatPlaybackTime(target)} / ${formatPlaybackTime(duration)}`);
      }
      showOsd(
        seekSeconds >= 0
          ? `+${Math.round(seekSeconds)}s`
          : `${Math.round(seekSeconds)}s`,
      );
    }
  };

  const onSurfaceTouchEnd = () => {
    if (swiping.current) {
      // seek de verdade acontece UMA vez ao soltar (o move só fez scrub visual)
      if (swipeAxis.current === 'x') {
        video()?.seek(positionRef.current);
        scrubbing.current = false;
        emitState();
      }
      swiping.current = false;
      swipeAxis.current = null;
      return;
    }
    if (anyMenuOpen) {
      setSubMenuOpen(false);
      setAudioMenuOpen(false);
      return;
    }
    if (transitionVisibleRef.current || episodeEndVisibleRef.current) return;

    // Controles já visíveis: toque no fundo → esconde instantaneamente
    if (!wasControlsHidden.current) {
      if (controlsTimer.current) clearTimeout(controlsTimer.current);
      hideControls();
      wasControlsHidden.current = false;
      return;
    }

    // Controles estavam ocultos — detecta duplo toque para fullscreen
    const now = Date.now();
    if (now - lastTapAt.current < DOUBLE_TAP_MS) {
      lastTapAt.current = 0;
      if (isFullscreen()) void exitFullscreen().then(() => emitState());
      else void enterFullscreen().then(() => emitState());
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
    }
    setEpisodeListOpen(false);
    const saved = vaultAppState.progressCache[episode.url];
    const startPosition =
      saved &&
      saved.duration > 0 &&
      saved.position / saved.duration < RESUME_MAX_RATIO
        ? saved.position
        : 0;
    autoCompletePreviousEpisodes(episode, itemRef.current);
    void preloadAndPlayEpisode(episode, itemRef.current, startPosition);
  };

  // ── Derivados de render ──────────────────────────────────────────────────────
  const currentFitMode = FIT_MODES[fitIndex];
  const isMultiEpisode = (item?.episodes.length || 0) > 1;
  const hasSeasons = Boolean(item?.episodes.some(episode => episode.season));
  const seasonGroups: Array<{
    season: string | null;
    episodes: LibraryEpisode[];
  }> = [];
  if (item) {
    if (hasSeasons) {
      for (const season of [
        ...new Set(item.episodes.map(episode => episode.season)),
      ]) {
        seasonGroups.push({
          season: season || null,
          episodes: item.episodes.filter(episode => episode.season === season),
        });
      }
    } else {
      seasonGroups.push({season: null, episodes: item.episodes});
    }
  }

  const activeEpisode =
    item?.episodes.find(episode => episode.url === activeEpisodeUrl) || null;
  const episodeEndIsMovie = (itemRef.current?.episodes?.length || 1) <= 1;
  const selectorish = selectorMode || episodeListOpen;
  const playerWrapHeight = selectorish
    ? Math.max(150, Math.round(windowHeight * 0.26))
    : undefined;
  const subSettings = subSettingsRef.current;

  // anel de foco com largura CONSTANTE (transparente fora do foco) + margin
  // negativa compensando: focar/desfocar só troca cor, nada muda de tamanho
  // nem desloca os controles vizinhos
  const navRing = (id: string) => ({
    borderWidth: 2,
    borderRadius: 6,
    margin: -2,
    borderColor:
      navFocusId === id
        ? editingSliderId === id
          ? COLORS.accent
          : COLORS.green
        : 'transparent',
  });

  if (!open) return null;

  const transitionWidth = transitionFillAnim.interpolate({
    inputRange: [0, 100],
    outputRange: ['0%', '100%'],
  });

  return (
    <View style={styles.overlay}>
      <View style={styles.modal}>
        {/* ── Área do player ─────────────────────────────────────────────────── */}
        <View
          style={[
            styles.playerWrap,
            selectorish
              ? {height: playerWrapHeight, flex: undefined}
              : {flex: 1},
          ]}
          onLayout={(layoutEvent: LayoutChangeEvent) => {
            wrapSizeRef.current = {
              width: layoutEvent.nativeEvent.layout.width,
              height: layoutEvent.nativeEvent.layout.height,
            };
          }}
          onTouchStart={showControls}>
          {videoSource && (
            <Video
              key={videoSource.uri + ':' + errorRetrySeed}
              ref={videoRef}
              source={{
                uri: videoSource.uri,
                ...(videoSource.isHls ? {type: 'm3u8'} : {}),
                // ExoPlayer prepara JÁ nesta posição (setMediaSource com
                // startPositionMs): retomada não depende de seek pós-load
                ...(videoSource.startPositionMs
                  ? {startPosition: videoSource.startPositionMs}
                  : {}),
                // Externo: headers do CDN (Referer/UA, NUNCA Origin). Interno: Bearer.
                headers:
                  videoSource.headers ?? {
                    Authorization: 'Bearer ' + (getAuthToken() || ''),
                  },
              }}
              style={StyleSheet.absoluteFill}
              resizeMode={
                currentFitMode.id === 'fill'
                  ? 'stretch'
                  : (currentFitMode.id as 'contain' | 'cover')
              }
              paused={paused}
              volume={muted ? 0 : volume}
              muted={muted}
              progressUpdateInterval={250}
              onLoad={onVideoLoad}
              onProgress={onVideoProgress}
              onBuffer={onVideoBuffer}
              onError={onVideoError}
              onEnd={onVideoEnd}
              selectedAudioTrack={
                selectedAudioLang
                  ? {type: 'language' as never, value: selectedAudioLang}
                  : undefined
              }
              selectedTextTrack={{type: 'disabled' as never}}
              playInBackground={false}
              disableFocus
              preventsDisplaySleepDuringVideoPlayback
            />
          )}

          {/* Legendas JS (cor/tamanho/posição idênticos ao ::cue estilizado).
              Sem key por versão: o re-render (via setSubSettingsVersion) já aplica o
              estilo; remontar a árvore a cada tick do slider era parte da lentidão */}
          {Boolean(subtitleText) && subtitlePref !== 'off' && (
            <View style={[styles.subtitleLayer]} pointerEvents="none">
              <View
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  top: `${subSettings.position}%`,
                }}>
                <Text
                  style={[
                    styles.subtitleText,
                    {
                      color: subSettings.color,
                      fontSize: 16 * subSettings.size,
                      lineHeight: 16 * subSettings.size * 1.25,
                    },
                  ]}>
                  {subtitleText}
                </Text>
              </View>
            </View>
          )}

          {/* Superfície de gesto (abaixo de todos os controles) */}
          <View
            style={StyleSheet.absoluteFill}
            onTouchStart={onSurfaceTouchStart}
            onTouchMove={onSurfaceTouchMove}
            onTouchEnd={onSurfaceTouchEnd}
          />

          {/* Seletor de episódio (séries/animes) */}
          {placeholderVisible && (
            <View style={styles.placeholder}>
              <View style={styles.placeholderMsg}>
                <View style={styles.placeholderIcon}>
                  <Svg width={28} height={28} viewBox="0 0 24 24">
                    <Path d="M8 5v14l11-7z" fill="rgba(255,255,255,0.35)" />
                  </Svg>
                </View>
                <Text style={styles.placeholderLabel}>
                  SELECIONE UM EPISÓDIO
                </Text>
              </View>
            </View>
          )}

          {/* OSD: feedback de volume/seek por gesto */}
          {osdVisible && (
            <View style={styles.osd} pointerEvents="none">
              <Text style={styles.osdText}>{osdText}</Text>
            </View>
          )}

          {/* Loader: barra deslizante quando o vídeo está buffering */}
          {loaderVisible && <BufferingLoader />}

          {/* Transição entre episódios */}
          {transitionVisible && (
            <View style={styles.transition}>
              <Text style={styles.transitionName}>{transitionName}</Text>
              <View style={styles.transitionTrack}>
                <Animated.View
                  style={[styles.transitionFill, {width: transitionWidth}]}
                />
              </View>
            </View>
          )}

          {/* Fim do episódio: próximo / reiniciar / tela inicial */}
          {episodeEndVisible && (
            <View style={styles.episodeEnd}>
              <Text style={styles.episodeEndTitle}>
                {episodeEndIsMovie ? 'FILME FINALIZADO' : 'EPISÓDIO FINALIZADO'}
              </Text>
              <View style={styles.episodeEndButtons}>
                {episodeEndNextRef.current && (
                  <TouchableOpacity
                    style={[styles.infoButton, styles.infoButtonPlay]}
                    onPress={goToNextEpisode}>
                    <Text style={styles.infoButtonPlayLabel}>
                      {episodeEndNextLabel}
                    </Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={[styles.infoButton, styles.infoButtonResume]}
                  onPress={() => {
                    // Reiniciar NÃO marca como visto — zera o progresso
                    const currentEpisode = currentEpisodeRef.current;
                    if (currentEpisode) {
                      vaultAppState.progressCache[currentEpisode.url] = {
                        position: 0,
                        duration: durationRef.current || 1,
                      };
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
                          duration: durationRef.current || 1,
                        },
                      }).catch(() => {});
                    }
                    hideEpisodeEnd();
                    seekTo(0);
                    pausedRef.current = false;
                    setPaused(false);
                  }}>
                  <Text style={styles.infoButtonResumeLabel}>
                    {episodeEndIsMovie
                      ? 'Reiniciar filme'
                      : 'Reiniciar episódio'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.infoButton, styles.infoButtonResume]}
                  onPress={() => {
                    markCurrentEpisodeWatched();
                    hideEpisodeEnd();
                    void closePlayer();
                  }}>
                  <Text style={styles.infoButtonResumeLabel}>Tela inicial</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* Controles centrais (Netflix-style) */}
          {!controlsHidden &&
            !transitionVisible &&
            !episodeEndVisible &&
            !placeholderVisible && (
              <View style={styles.centerControls} pointerEvents="box-none">
                <View
                  ref={focusableRef('mob-back', () => {
                    seekTo(positionRef.current - 10);
                    showOsd('-10s');
                  })}
                  collapsable={false}
                  style={navRing('mob-back')}>
                  <TouchableOpacity
                    style={styles.centerSeekButton}
                    onPress={() => {
                      seekTo(positionRef.current - 10);
                      showOsd('-10s');
                      showControls();
                    }}>
                    <Svg width={26} height={26} viewBox="0 0 24 24">
                      <Path
                        d="M11.99 5V1l-5 5 5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6h-2c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"
                        fill="#fff"
                      />
                      <SvgText
                        x={12}
                        y={15.5}
                        textAnchor="middle"
                        fontSize={4.5}
                        fill="#fff">
                        10
                      </SvgText>
                    </Svg>
                  </TouchableOpacity>
                </View>
                <View
                  ref={focusableRef('mob-pp', togglePlay)}
                  collapsable={false}
                  style={navRing('mob-pp')}>
                  <TouchableOpacity
                    style={styles.centerPlayButton}
                    onPress={() => {
                      togglePlay();
                      showControls();
                    }}>
                    {paused ? (
                      <Svg width={28} height={28} viewBox="0 0 24 24">
                        <Path d="M8 5v14l11-7z" fill="#fff" />
                      </Svg>
                    ) : (
                      <Svg width={28} height={28} viewBox="0 0 24 24">
                        <Path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" fill="#fff" />
                      </Svg>
                    )}
                  </TouchableOpacity>
                </View>
                <View
                  ref={focusableRef('mob-fwd', () => {
                    seekTo(positionRef.current + 10);
                    showOsd('+10s');
                  })}
                  collapsable={false}
                  style={navRing('mob-fwd')}>
                  <TouchableOpacity
                    style={styles.centerSeekButton}
                    onPress={() => {
                      seekTo(positionRef.current + 10);
                      showOsd('+10s');
                      showControls();
                    }}>
                    <Svg width={26} height={26} viewBox="0 0 24 24">
                      <Path
                        d="M12.01 5V1l5 5-5 5V7c-3.31 0-6 2.69-6 6s2.69 6 6 6 6-2.69 6-6h2c0 4.42-3.58 8-8 8s-8-3.58-8-8 3.58-8 8-8z"
                        fill="#fff"
                      />
                      <SvgText
                        x={12}
                        y={15.5}
                        textAnchor="middle"
                        fontSize={4.5}
                        fill="#fff">
                        10
                      </SvgText>
                    </Svg>
                  </TouchableOpacity>
                </View>
              </View>
            )}

          {/* Botões topo direito */}
          {!controlsHidden && (
            <View style={styles.topButtons}>
              <View
                ref={focusableRef('fit', () =>
                  setFitIndex((fitIndex + 1) % FIT_MODES.length),
                )}
                collapsable={false}
                style={navRing('fit')}>
                <TouchableOpacity
                  style={styles.topButton}
                  onPress={() =>
                    setFitIndex((fitIndex + 1) % FIT_MODES.length)
                  }>
                  <Svg width={18} height={18} viewBox="0 0 24 24">
                    <Rect
                      x={2}
                      y={5}
                      width={20}
                      height={14}
                      rx={1.5}
                      stroke="rgba(255,255,255,0.85)"
                      strokeWidth={1.8}
                      fill="none"
                    />
                  </Svg>
                </TouchableOpacity>
              </View>
              <View
                ref={focusableRef(
                  'close',
                  () => void closePlayer({openInfo: true}),
                )}
                collapsable={false}
                style={navRing('close')}>
                <TouchableOpacity
                  style={styles.topButton}
                  onPress={() => void closePlayer({openInfo: true})}>
                  <Svg width={16} height={16} viewBox="0 0 24 24">
                    <Path
                      d="M18 6 6 18M6 6l12 12"
                      stroke="rgba(255,255,255,0.85)"
                      strokeWidth={2.5}
                    />
                  </Svg>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* Barra de controles inferior */}
          {!controlsHidden && (
            <View style={styles.controls}>
              <View style={styles.progressWrap}>
                <View style={styles.progressTrack}>
                  <View
                    style={[
                      styles.progressBuffered,
                      {width: pct(bufferedRatio * 100)},
                    ]}
                  />
                  <View
                    style={[
                      styles.progressPlayed,
                      {width: pct(playedRatio * 100)},
                    ]}
                  />
                </View>
                <View
                  ref={focusableRef('seek')}
                  collapsable={false}
                  style={[StyleSheet.absoluteFill, navRing('seek')]}>
                  <Slider
                    min={0}
                    max={1000}
                    step={1}
                    value={playedRatio * 1000}
                    trackColor="transparent"
                    fillColor="transparent"
                    thumbColor="transparent"
                    onValueChange={rawValue => {
                      scrubbing.current = true;
                      const ratio = rawValue / 1000;
                      setPlayedRatio(ratio);
                      if (durationRef.current) {
                        setPositionLabel(
                          `${formatPlaybackTime(
                            ratio * durationRef.current,
                          )} / ${formatPlaybackTime(durationRef.current)}`,
                        );
                      }
                    }}
                    onSlidingComplete={rawValue => {
                      scrubbing.current = false;
                      if (durationRef.current)
                        seekTo((rawValue / 1000) * durationRef.current);
                    }}
                  />
                </View>
              </View>

              <View style={styles.controlRow}>
                <Text style={styles.timeLabel}>{positionLabel}</Text>

                <View style={styles.centerInfo}>
                  <View style={styles.centerInfoRow}>
                    <Text style={styles.episodeLabel} numberOfLines={1}>
                      {activeEpisode && item
                        ? formatEpisodeLabel(item, activeEpisode)
                        : ''}
                    </Text>
                    <View
                      style={[
                        styles.bufferDot,
                        {backgroundColor: bufferDotColor},
                      ]}
                    />
                  </View>
                  {Boolean(speedLabel) && (
                    <Text style={styles.speedLabel}>{speedLabel}</Text>
                  )}
                </View>

                {/* Episódios (só para séries/animes) */}
                {isMultiEpisode && (
                  <View
                    ref={focusableRef('eplist', () => {
                      if (episodeListOpen) {
                        setEpisodeListOpen(false);
                        if (!placeholderVisible) setSelectorMode(false);
                      } else {
                        setEpisodeListOpen(true);
                        setSelectorMode(true);
                      }
                    })}
                    collapsable={false}
                    style={navRing('eplist')}>
                    <TouchableOpacity
                      style={[
                        styles.controlButton,
                        episodeListOpen && {opacity: 1},
                      ]}
                      onPress={() => {
                        if (episodeListOpen) {
                          setEpisodeListOpen(false);
                          if (!placeholderVisible) setSelectorMode(false);
                        } else {
                          setEpisodeListOpen(true);
                          setSelectorMode(true);
                        }
                      }}>
                      <Svg width={18} height={18} viewBox="0 0 24 24">
                        <Path
                          d="M3 5h2V3c-1.1 0-2 .9-2 2zm0 8h2v-2H3v2zm4 8h2v-2H7v2zm-4-4h2v-2H3v2zm10-16H7v2h6V1zm6 0v2h2c0-1.1-.9-2-2-2zM3 1v2h2V1H3zm6 8h2v2h2v-2h2V9h-2V7h-2v2H9zm0 8h8v-2H9v2zm8-4h2v-2h-2v2zm0 8c1.1 0 2-.9 2-2h-2v2zm0-12h2V9h-2v2zm-4 12h2v-2h-2v2zm-8 0h2v-2H7v2z"
                          fill={episodeListOpen ? COLORS.accent : '#fff'}
                        />
                      </Svg>
                    </TouchableOpacity>
                  </View>
                )}

                {/* Áudio */}
                {audioTracks.length > 1 && (
                  <View style={styles.menuAnchor}>
                    {audioMenuOpen && (
                      <View style={styles.trackMenu}>
                        <Text style={styles.menuHeader}>ÁUDIO</Text>
                        <ScrollView
                          ref={audioListScrollRef}
                          style={{
                            maxHeight: Math.min(
                              260,
                              Math.max(76, windowHeight - 200),
                            ),
                          }}
                          onLayout={(layoutEvent: LayoutChangeEvent) => {
                            menuScrollState.audio.viewport =
                              layoutEvent.nativeEvent.layout.height;
                          }}
                          onScroll={scrollEvent => {
                            menuScrollState.audio.offset =
                              scrollEvent.nativeEvent.contentOffset.y;
                          }}
                          scrollEventThrottle={16}
                          persistentScrollbar
                          nestedScrollEnabled>
                          {audioTracks.map((track, index) => (
                            <View
                              key={`${track.lang}-${index}`}
                              ref={focusableRef(`audio-${track.key}`, () => {
                                selectAudioMenuTrack(track);
                                setAudioMenuOpen(false);
                              })}
                              collapsable={false}
                              style={navRing(`audio-${track.key}`)}
                              onLayout={menuRowLayout(`audio-${track.key}`)}>
                              <TouchableOpacity
                                style={styles.menuOption}
                                onPress={() => {
                                  selectAudioMenuTrack(track);
                                  setAudioMenuOpen(false);
                                }}>
                                <Text
                                  style={[
                                    styles.menuOptionLabel,
                                    track.active && {color: COLORS.accent},
                                  ]}>
                                  {track.active ? '✓ ' : '   '}
                                  {track.label}
                                </Text>
                              </TouchableOpacity>
                            </View>
                          ))}
                        </ScrollView>
                      </View>
                    )}
                    <View
                      ref={focusableRef('audio', () => {
                        setSubMenuOpen(false);
                        setAudioMenuOpen(!audioMenuOpen);
                      })}
                      collapsable={false}
                      style={navRing('audio')}>
                      <TouchableOpacity
                        style={styles.controlButton}
                        onPress={() => {
                          setSubMenuOpen(false);
                          setAudioMenuOpen(!audioMenuOpen);
                        }}>
                        <Svg width={18} height={18} viewBox="0 0 24 24">
                          <Path
                            d="M12 3a9 9 0 1 0 0 18A9 9 0 0 0 12 3zm0 16a7 7 0 1 1 0-14 7 7 0 0 1 0 14zm-1-9h2v5h-2zm0-3h2v2h-2z"
                            fill="#fff"
                          />
                        </Svg>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}

                {/* Legenda */}
                {(subtitleTracks.length > 0 || subMenuOpen) && (
                  <View style={styles.menuAnchor}>
                    {subMenuOpen && (
                      <View
                        style={[
                          styles.trackMenu,
                          {maxHeight: windowHeight - 64},
                          IS_PHONE && styles.trackMenuRow,
                        ]}>
                        {/* Celular: lista à ESQUERDA, configurações à DIREITA.
                            TV: empilhado (lista em cima, config embaixo). Só a lista
                            rola; as configurações ficam fixas. */}
                        <View style={IS_PHONE ? styles.subColList : undefined}>
                        <Text style={styles.menuHeader}>LEGENDA</Text>
                        {subtitleTracks.length > 8 && (
                          <TouchableOpacity
                            style={styles.subArrow}
                            onPress={() => scrollSubList('up')}>
                            <Svg width={16} height={16} viewBox="0 0 24 24">
                              <Path d="M6 15l6-6 6 6" stroke="rgba(255,255,255,0.7)" strokeWidth={2.4} fill="none" />
                            </Svg>
                          </TouchableOpacity>
                        )}
                        <ScrollView
                          ref={subListScrollRef}
                          // maxHeight explícita (como o menu de áudio) torna a lista
                          // rolável de verdade; deixa espaço p/ as CONFIGURAÇÕES abaixo
                          style={{
                            flexGrow: 0,
                            flexShrink: 1,
                            // celular (lado-a-lado) usa a altura toda; TV (empilhado)
                            // deixa espaço pras configurações embaixo
                            maxHeight: Math.max(96, windowHeight - (IS_PHONE ? 150 : 300)),
                          }}
                          onLayout={(layoutEvent: LayoutChangeEvent) => {
                            menuScrollState.sub.viewport =
                              layoutEvent.nativeEvent.layout.height;
                          }}
                          onScroll={scrollEvent => {
                            menuScrollState.sub.offset =
                              scrollEvent.nativeEvent.contentOffset.y;
                          }}
                          onContentSizeChange={(_width, height) => {
                            menuScrollState.sub.content = height;
                          }}
                          scrollEventThrottle={16}
                          persistentScrollbar
                          nestedScrollEnabled>
                          <View
                            ref={focusableRef('sub-off', () =>
                              setSubtitle('off'),
                            )}
                            collapsable={false}
                            style={navRing('sub-off')}
                            onLayout={menuRowLayout('sub-off')}>
                            <TouchableOpacity
                              style={styles.menuOption}
                              onPress={() => setSubtitle('off')}>
                              <Text
                                style={[
                                  styles.menuOptionLabel,
                                  subtitlePref === 'off' && {
                                    color: COLORS.accent,
                                  },
                                ]}>
                                {subtitlePref === 'off' ? '✓ ' : '   '}Desligado
                              </Text>
                            </TouchableOpacity>
                          </View>
                          {subtitleTracks.length > 0 ? (
                            subtitleTracks.map(track => (
                              <View
                                key={track.lang}
                                ref={focusableRef(`sub-${track.lang}`, () =>
                                  setSubtitle(track.lang),
                                )}
                                collapsable={false}
                                style={navRing(`sub-${track.lang}`)}
                                onLayout={menuRowLayout(`sub-${track.lang}`)}>
                                <TouchableOpacity
                                  style={styles.menuOption}
                                  onPress={() => setSubtitle(track.lang)}>
                                  <Text
                                    style={[
                                      styles.menuOptionLabel,
                                      subtitlePref === track.lang && {
                                        color: COLORS.accent,
                                      },
                                    ]}>
                                    {subtitlePref === track.lang ? '✓ ' : '   '}
                                    {track.name || languageLabel(track.lang)}
                                  </Text>
                                </TouchableOpacity>
                              </View>
                            ))
                          ) : (
                            <Text style={styles.menuEmpty}>
                              Nenhuma legenda
                            </Text>
                          )}
                        </ScrollView>
                        {subtitleTracks.length > 8 && (
                          <TouchableOpacity
                            style={styles.subArrow}
                            onPress={() => scrollSubList('down')}>
                            <Svg width={16} height={16} viewBox="0 0 24 24">
                              <Path d="M6 9l6 6 6-6" stroke="rgba(255,255,255,0.7)" strokeWidth={2.4} fill="none" />
                            </Svg>
                          </TouchableOpacity>
                        )}
                        </View>
                        <View style={IS_PHONE ? styles.subDividerV : styles.menuDivider} />
                        <View style={IS_PHONE ? styles.subColConfig : undefined}>
                        <Text style={styles.menuHeader}>CONFIGURAÇÕES</Text>
                        <View style={styles.menuSettingRow}>
                          <Text style={styles.menuSettingLabel}>Cor</Text>
                          <View style={styles.colorPicks}>
                            {SUBTITLE_COLORS.map(([colorValue]) => (
                              <View
                                key={colorValue}
                                ref={focusableRef(`color-${colorValue}`, () =>
                                  applySubtitleConfig({subColor: colorValue}),
                                )}
                                collapsable={false}
                                style={navRing(`color-${colorValue}`)}>
                                <TouchableOpacity
                                  style={[
                                    styles.colorPick,
                                    {backgroundColor: colorValue},
                                    subSettings.color === colorValue &&
                                      styles.colorPickActive,
                                  ]}
                                  onPress={() =>
                                    applySubtitleConfig({subColor: colorValue})
                                  }
                                />
                              </View>
                            ))}
                          </View>
                        </View>
                        <View style={styles.menuSettingRow}>
                          <Text style={styles.menuSettingLabel}>
                            Tamanho{' '}
                            <Text style={{color: COLORS.text}}>
                              {subSettings.size.toFixed(1)}x
                            </Text>
                          </Text>
                          <View
                            ref={focusableRef('slider-size', undefined, {
                              editable: true,
                              adjust: delta =>
                                applySubtitleConfig({
                                  subSize: Math.min(
                                    3.5,
                                    Math.max(
                                      0.8,
                                      +(
                                        subSettingsRef.current.size +
                                        delta * 0.1
                                      ).toFixed(1),
                                    ),
                                  ),
                                }),
                            })}
                            collapsable={false}
                            style={navRing('slider-size')}>
                            <Slider
                              min={0.8}
                              max={3.5}
                              step={0.1}
                              value={subSettings.size}
                              focused={editingSliderId === 'slider-size'}
                              onValueChange={newSize =>
                                previewSubtitleConfig({subSize: newSize})
                              }
                              onSlidingComplete={newSize =>
                                applySubtitleConfig({subSize: newSize})
                              }
                            />
                          </View>
                        </View>
                        <View style={styles.menuSettingRow}>
                          <Text style={styles.menuSettingLabel}>
                            Posição ↑ cima · baixo ↓
                          </Text>
                          <View
                            ref={focusableRef('slider-pos', undefined, {
                              editable: true,
                              adjust: delta =>
                                applySubtitleConfig({
                                  subPos: Math.min(
                                    92,
                                    Math.max(
                                      10,
                                      subSettingsRef.current.position +
                                        delta * 2,
                                    ),
                                  ),
                                }),
                            })}
                            collapsable={false}
                            style={navRing('slider-pos')}>
                            <Slider
                              min={10}
                              max={92}
                              step={2}
                              value={subSettings.position}
                              focused={editingSliderId === 'slider-pos'}
                              onValueChange={newPosition =>
                                previewSubtitleConfig({
                                  subPos: Math.round(newPosition),
                                })
                              }
                              onSlidingComplete={newPosition =>
                                applySubtitleConfig({
                                  subPos: Math.round(newPosition),
                                })
                              }
                            />
                          </View>
                        </View>
                        </View>
                      </View>
                    )}
                    <View
                      ref={focusableRef('cc', () => {
                        setAudioMenuOpen(false);
                        setSubMenuOpen(!subMenuOpen);
                      })}
                      collapsable={false}
                      style={navRing('cc')}>
                      <TouchableOpacity
                        style={styles.controlButton}
                        onPress={() => {
                          setAudioMenuOpen(false);
                          setSubMenuOpen(!subMenuOpen);
                        }}>
                        <Svg width={20} height={20} viewBox="0 0 24 24">
                          <Path
                            d="M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm-9 8H9.5v-.5h-2v3h2V14H11v1c0 .55-.45 1-1 1H7c-.55 0-1-.45-1-1v-4c0-.55.45-1 1-1h3c.55 0 1 .45 1 1v1zm7 0h-1.5v-.5h-2v3h2V14H18v1c0 .55-.45 1-1 1h-3c-.55 0-1-.45-1-1v-4c0-.55.45-1 1-1h3c.55 0 1 .45 1 1v1z"
                            fill={
                              subtitlePref !== 'off' &&
                              subtitleTracks.length > 0
                                ? COLORS.accent
                                : '#fff'
                            }
                          />
                        </Svg>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}

                {/* Volume */}
                <View
                  ref={focusableRef('mute', () => {
                    setMuted(current => !current);
                  })}
                  collapsable={false}
                  style={navRing('mute')}>
                  <TouchableOpacity
                    style={styles.controlButton}
                    onPress={() => setMuted(current => !current)}>
                    {muted ? (
                      <Svg width={18} height={18} viewBox="0 0 24 24">
                        <Path
                          d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"
                          fill="#fff"
                        />
                      </Svg>
                    ) : (
                      <Svg width={18} height={18} viewBox="0 0 24 24">
                        <Path
                          d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z"
                          fill="#fff"
                        />
                      </Svg>
                    )}
                  </TouchableOpacity>
                </View>
                <View
                  ref={focusableRef('vol', undefined, {
                    editable: true,
                    adjust: delta => {
                      const next = Math.max(
                        0,
                        Math.min(
                          1,
                          +(volumeRef.current + delta * 0.05).toFixed(2),
                        ),
                      );
                      volumeRef.current = next;
                      setVolume(next);
                      setMuted(next === 0);
                    },
                  })}
                  collapsable={false}
                  style={[{width: 68}, navRing('vol')]}>
                  <Slider
                    min={0}
                    max={1}
                    step={0.05}
                    value={muted ? 0 : volume}
                    focused={editingSliderId === 'vol'}
                    onValueChange={newVolume => {
                      volumeRef.current = newVolume;
                      setVolume(newVolume);
                      setMuted(newVolume === 0);
                    }}
                  />
                </View>

                {/* Fullscreen */}
                <View
                  ref={focusableRef('full', () => {
                    if (isFullscreen())
                      void exitFullscreen().then(() => emitState());
                    else void enterFullscreen().then(() => emitState());
                  })}
                  collapsable={false}
                  style={navRing('full')}>
                  <TouchableOpacity
                    style={styles.controlButton}
                    onPress={() => {
                      if (isFullscreen())
                        void exitFullscreen().then(() => emitState());
                      else void enterFullscreen().then(() => emitState());
                    }}>
                    <Svg width={18} height={18} viewBox="0 0 24 24">
                      <Path
                        d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"
                        fill="#fff"
                      />
                    </Svg>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          )}
        </View>

        {/* ── Lista de episódios ─────────────────────────────────────────────── */}
        {episodeListOpen && (
          <ScrollView
            style={[
              styles.episodeList,
              (transitionVisible || episodeEndVisible) && {opacity: 0.4},
            ]}
            pointerEvents={
              transitionVisible || episodeEndVisible ? 'none' : 'auto'
            }>
            {seasonGroups.map(group => (
              <View key={group.season || '_flat'}>
                {group.season && (
                  <View style={styles.seasonHeader}>
                    <Text style={styles.seasonHeaderLabel}>
                      {group.season.toUpperCase()}
                    </Text>
                  </View>
                )}
                {group.episodes.map(episode => {
                  const progress = vaultAppState.progressCache[episode.url];
                  const ratio =
                    progress && progress.duration > 0
                      ? progress.position / progress.duration
                      : 0;
                  const done = ratio >= 0.95;
                  const partial = ratio > 0.03 && !done;
                  const isActive = episode.url === activeEpisodeUrl;
                  return (
                    <TouchableOpacity
                      key={episode.url}
                      style={[
                        styles.episodeItem,
                        isActive && styles.episodeItemActive,
                      ]}
                      onPress={() => playEpisodeFromList(episode)}>
                      <Svg
                        width={12}
                        height={12}
                        viewBox="0 0 24 24"
                        style={{marginTop: 3}}>
                        <Path
                          d="M8 5v14l11-7z"
                          fill={isActive ? COLORS.accent : COLORS.muted}
                        />
                      </Svg>
                      <View style={{flex: 1, minWidth: 0}}>
                        <Text
                          style={[
                            styles.episodeItemName,
                            isActive && {color: COLORS.accent},
                          ]}
                          numberOfLines={1}>
                          {episode.tmdb_name || episode.name}
                        </Text>
                        {partial && progress && (
                          <>
                            <View style={styles.episodeProgressTrack}>
                              <View
                                style={[
                                  styles.episodeProgressFill,
                                  {width: pct(ratio * 100)},
                                ]}
                              />
                            </View>
                            <Text style={styles.episodeRemaining}>
                              {formatPlaybackTime(
                                progress.duration - progress.position,
                              )}{' '}
                              restantes
                            </Text>
                          </>
                        )}
                      </View>
                      {done && (
                        <Svg
                          width={12}
                          height={12}
                          viewBox="0 0 24 24"
                          style={{marginTop: 3}}>
                          <Path
                            d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"
                            fill={COLORS.green}
                          />
                        </Svg>
                      )}
                      <TouchableOpacity
                        style={{padding: 3}}
                        onPress={async pressEvent => {
                          pressEvent.stopPropagation();
                          if (!itemRef.current) return;
                          const duration =
                            progress && progress.duration > 0
                              ? progress.duration
                              : 1;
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
                          vaultAppState.progressCache[episode.url] = {
                            position,
                            duration,
                          };
                          vaultAppState.notify();
                        }}>
                        <Svg width={13} height={13} viewBox="0 0 24 24">
                          <Path
                            d={done ? 'M15 9l-6 6M9 9l6 6' : 'M8 12l3 3 5-6'}
                            stroke={COLORS.muted}
                            strokeWidth={2}
                            fill="none"
                          />
                          <Path
                            d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z"
                            stroke={COLORS.muted}
                            strokeWidth={2}
                            fill="none"
                          />
                        </Svg>
                      </TouchableOpacity>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ))}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000',
    zIndex: 200,
    elevation: 8,
  },
  modal: {flex: 1, backgroundColor: '#000'},
  playerWrap: {
    position: 'relative',
    backgroundColor: '#000',
    overflow: 'hidden',
  },
  subtitleLayer: {...StyleSheet.absoluteFillObject, zIndex: 6},
  subtitleText: {
    textAlign: 'center',
    fontFamily: FONTS.medium,
    paddingHorizontal: 24,
    textShadowColor: '#000',
    textShadowOffset: {width: 0, height: 2},
    textShadowRadius: 6,
  },
  placeholder: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#040404',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 5,
  },
  placeholderMsg: {alignItems: 'center', gap: 12},
  placeholderIcon: {
    width: 64,
    height: 64,
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.2)',
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  placeholderLabel: {
    color: 'rgba(255,255,255,0.55)',
    fontSize: 13,
    letterSpacing: 0.8,
    fontFamily: FONTS.regular,
  },
  osd: {
    position: 'absolute',
    top: '50%',
    alignSelf: 'center',
    transform: [{translateY: -24}],
    backgroundColor: 'rgba(0,0,0,0.65)',
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 18,
    zIndex: 8,
  },
  osdText: {
    color: '#fff',
    fontSize: 17,
    fontFamily: FONTS.medium,
    letterSpacing: 0.3,
  },
  loaderTrack: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 3,
    zIndex: 30,
    overflow: 'hidden',
  },
  loaderBar: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: '40%',
    backgroundColor: COLORS.accent,
    borderRadius: 2,
    opacity: 0.85,
  },
  transition: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.88)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 19,
    zIndex: 35,
  },
  transitionName: {
    fontSize: 15,
    color: 'rgba(255,255,255,0.85)',
    textAlign: 'center',
    paddingHorizontal: 32,
    fontFamily: FONTS.regular,
  },
  transitionTrack: {
    width: 220,
    height: 3,
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 2,
    overflow: 'hidden',
  },
  transitionFill: {
    height: '100%',
    backgroundColor: COLORS.accent,
    borderRadius: 2,
  },
  episodeEnd: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.88)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 22,
    zIndex: 45,
  },
  episodeEndTitle: {
    fontFamily: FONTS.bebas,
    fontSize: 24,
    letterSpacing: 2,
    color: COLORS.text,
  },
  episodeEndButtons: {
    flexDirection: 'row',
    gap: 11,
    flexWrap: 'wrap',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  infoButton: {
    paddingVertical: 9,
    paddingHorizontal: 20,
    borderRadius: 7,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  infoButtonPlay: {backgroundColor: COLORS.accent},
  infoButtonPlayLabel: {
    color: '#000',
    fontSize: 13.5,
    fontFamily: FONTS.medium,
  },
  infoButtonResume: {
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  infoButtonResumeLabel: {
    color: COLORS.text,
    fontSize: 13.5,
    fontFamily: FONTS.medium,
  },
  centerControls: {
    ...StyleSheet.absoluteFillObject,
    bottom: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 48,
    backgroundColor: 'rgba(0,0,0,0.28)',
    zIndex: 16,
  },
  centerPlayButton: {
    width: 62,
    height: 62,
    borderRadius: 31,
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerSeekButton: {
    width: 50,
    height: 50,
    borderRadius: 25,
    backgroundColor: 'rgba(255,255,255,0.1)',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.28)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  topButtons: {
    position: 'absolute',
    top: 12,
    right: 12,
    zIndex: 25,
    flexDirection: 'row',
    gap: 7,
    alignItems: 'center',
  },
  topButton: {
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.15)',
    borderRadius: 19,
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  controls: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(0,0,0,0.72)',
    paddingTop: 10,
    paddingHorizontal: 14,
    paddingBottom: 12,
    zIndex: 20,
  },
  progressWrap: {
    position: 'relative',
    height: 20,
    justifyContent: 'center',
    marginBottom: 4,
  },
  progressTrack: {
    height: 3,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.18)',
    overflow: 'hidden',
  },
  progressBuffered: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    backgroundColor: 'rgba(255,255,255,0.25)',
  },
  progressPlayed: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    backgroundColor: COLORS.accent,
  },
  controlRow: {flexDirection: 'row', alignItems: 'center', gap: 4},
  controlButton: {
    minWidth: 42,
    minHeight: 42,
    alignItems: 'center',
    justifyContent: 'center',
    opacity: 0.88,
  },
  timeLabel: {
    fontSize: 11.5,
    color: 'rgba(255,255,255,0.8)',
    fontFamily: FONTS.regular,
    marginHorizontal: 3,
  },
  centerInfo: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
    paddingHorizontal: 6,
  },
  centerInfoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: '100%',
  },
  episodeLabel: {
    fontSize: 11.5,
    color: 'rgba(255,255,255,0.55)',
    fontFamily: FONTS.regular,
    flexShrink: 1,
  },
  bufferDot: {width: 7, height: 7, borderRadius: 4},
  speedLabel: {
    fontSize: 9.5,
    color: 'rgba(255,255,255,0.45)',
    letterSpacing: 0.3,
    fontFamily: FONTS.regular,
  },
  menuAnchor: {position: 'relative'},
  trackMenu: {
    position: 'absolute',
    bottom: 48,
    right: 0,
    backgroundColor: 'rgba(12,12,12,0.96)',
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 7,
    minWidth: 230,
    zIndex: 50,
    paddingBottom: 6,
  },
  menuHeader: {
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 2,
    fontSize: 10,
    color: COLORS.muted,
    letterSpacing: 1.8,
    fontFamily: FONTS.regular,
  },
  menuOption: {paddingVertical: 8, paddingHorizontal: 14},
  menuOptionLabel: {
    fontSize: 13,
    color: COLORS.muted,
    fontFamily: FONTS.regular,
  },
  menuEmpty: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    fontSize: 11.5,
    color: COLORS.muted,
    fontFamily: FONTS.regular,
  },
  menuDivider: {height: 1, backgroundColor: COLORS.border, marginVertical: 4},
  // celular: menu em linha (lista | config); colunas + divisor vertical
  trackMenuRow: {flexDirection: 'row', minWidth: 500, alignItems: 'flex-start'},
  subColList: {flex: 1, minWidth: 190},
  subColConfig: {width: 220},
  subDividerV: {
    width: 1,
    alignSelf: 'stretch',
    backgroundColor: COLORS.border,
    marginHorizontal: 6,
  },
  // flechas ▲/▼ da lista de legenda (rolam ~5 itens por clique)
  subArrow: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 5,
    marginHorizontal: 8,
    marginVertical: 2,
    borderRadius: 5,
    backgroundColor: 'rgba(255,255,255,0.06)',
  },
  menuSettingRow: {paddingHorizontal: 14, paddingVertical: 5, gap: 4},
  menuSettingLabel: {
    fontSize: 11.5,
    color: 'rgba(255,255,255,0.5)',
    fontFamily: FONTS.regular,
  },
  colorPicks: {flexDirection: 'row', gap: 6, flexWrap: 'wrap', paddingTop: 2},
  colorPick: {width: 20, height: 20, borderRadius: 10},
  colorPickActive: {
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.75)',
  },
  episodeList: {flex: 1, backgroundColor: '#000'},
  seasonHeader: {
    paddingVertical: 7,
    paddingHorizontal: 20,
    backgroundColor: COLORS.surface2,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  seasonHeaderLabel: {
    fontSize: 11,
    fontFamily: FONTS.medium,
    letterSpacing: 1.5,
    color: COLORS.accent,
  },
  episodeItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 9,
    paddingVertical: 9,
    paddingHorizontal: 20,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    minHeight: 44,
  },
  episodeItemActive: {backgroundColor: 'rgba(232,200,74,0.05)'},
  episodeItemName: {
    fontSize: 13,
    color: COLORS.muted,
    fontFamily: FONTS.regular,
  },
  episodeProgressTrack: {
    height: 2,
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 1,
    marginTop: 5,
    overflow: 'hidden',
  },
  episodeProgressFill: {height: '100%', backgroundColor: COLORS.accent},
  episodeRemaining: {
    fontSize: 10,
    color: COLORS.accent,
    marginTop: 3,
    fontFamily: FONTS.regular,
  },
});
