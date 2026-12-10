import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { COLORS, FONTS } from '../../theme';
import { RESUME_MAX_RATIO, SUBTITLE_COLORS } from '../../constants/playback';
import { bestProgressOf, isItemFullyWatched, loadContinueWatching, loadProgress } from '../../controllers/libraryController';
import { loadPreferencesFromServer } from '../../controllers/preferencesController';
import { isEpisodeWatched } from '../../controllers/progressController';
import {
  disconnectFromHost,
  persistRemoteAudioChoice,
  persistRemoteSubtitleChoice,
  registerRemoteControlUiHandlers,
  remoteControlState,
  requestConnectToHost,
  sendRemoteCommand,
} from '../../controllers/remoteControlController';
import { apiFetch, apiUrl } from '../../services/apiClient';
import { useVaultState } from '../../hooks/useVaultState';
import { registerRemoteSessionsOpener } from './remoteControlOverlayBridge';
import { formatClockTime, formatPlaybackTime, formatTimeAgo } from '../../utils/formatters';
import Slider from '../common/Slider';
import SelectModal from '../common/SelectModal';
import Spinner from '../common/Spinner';
import { vaultAppState, type LibraryDisplayItem } from '../../models/vaultAppState';

const SESSIONS_POLL_INTERVAL_MS = 5000;
const VOLUME_DEBOUNCE_MS = 300;
const SUB_CONFIG_DEBOUNCE_MS = 150;
// Janela máxima segurando o valor otimista local antes de voltar a confiar no host
// (normalmente o eco do host chega bem antes e limpa o pendente na hora)
const SEEK_ECHO_TIMEOUT_MS = 5000;
const SUB_CONFIG_ECHO_TIMEOUT_MS = 4000;

interface RemoteSessionEntry {
  sessionId: string;
  deviceHint: string;
  // 'app' (React Native) e 'desktop' (Tauri) aceitam controle remoto; 'web'
  // (navegador) não é suportado. Ausente = servidor antigo → assume suportado.
  platform?: 'app' | 'desktop' | 'web';
  lastSeen: number;
  playing: boolean;
}

// Posição salva para retomar (se houver progresso parcial relevante)
function resumePositionOf(episodeUrl: string | null | undefined): number | undefined {
  if (!episodeUrl) return undefined;
  const saved = vaultAppState.progressCache[episodeUrl];
  if (saved && saved.duration > 0 && saved.position > 5 && saved.position / saved.duration < RESUME_MAX_RATIO) {
    return saved.position;
  }
  return undefined;
}

export default function RemoteControlOverlay() {
  const state = useVaultState();
  const { width: windowWidth } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const [screen, setScreen] = useState<1 | 2 | 3>(1);
  const [sessions, setSessions] = useState<RemoteSessionEntry[] | null>(null);
  const [sessionsError, setSessionsError] = useState(false);
  const [connectingSessionId, setConnectingSessionId] = useState<string | null>(null);
  const [deviceName, setDeviceName] = useState('');
  const [selectSearch, setSelectSearch] = useState('');
  const [openCategories, setOpenCategories] = useState<Set<string>>(new Set());
  const [episodeListItem, setEpisodeListItem] = useState<LibraryDisplayItem | null>(null);
  const [subConfigOpen, setSubConfigOpen] = useState(false);
  const [dragPercent, setDragPercent] = useState<number | null>(null);
  const [volumePercent, setVolumePercent] = useState(100);
  // Eco otimista: valores recém-enviados ao host, exibidos localmente até o host
  // confirmar no próximo 'state' (senão o slider saltava de volta ao valor velho)
  const [pendingSeekTarget, setPendingSeekTarget] = useState<number | null>(null);
  const [pendingSubConfig, setPendingSubConfig] = useState<{
    subColor?: string;
    subSize?: number;
    subPos?: number;
  }>({});

  const openRef = useRef(false);
  const screenRef = useRef<1 | 2 | 3>(1);
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const volumeDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSeekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const subConfigSendBuffer = useRef<{ subColor?: string; subSize?: number; subPos?: number }>({});
  const subConfigSendTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const subConfigEchoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  openRef.current = open;
  screenRef.current = screen;

  const hostState = remoteControlState.hostState;

  const loadSessions = useCallback(async () => {
    const response = await apiFetch('/api/sessions').catch(() => null);
    if (!response?.ok) {
      setSessionsError(true);
      return;
    }
    const allSessions: RemoteSessionEntry[] = await response.json();
    setSessions(allSessions.filter((session) => session.sessionId !== remoteControlState.sessionId));
    setSessionsError(false);
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimer.current) clearInterval(pollTimer.current);
    pollTimer.current = null;
  }, []);

  const startPolling = useCallback(() => {
    stopPolling();
    pollTimer.current = setInterval(() => {
      if (openRef.current && screenRef.current === 1) void loadSessions();
      else stopPolling();
    }, SESSIONS_POLL_INTERVAL_MS);
  }, [loadSessions, stopPolling]);

  const openSessionsScreen = useCallback(() => {
    setScreen(1);
    if (!openRef.current) setOpen(true);
    void loadSessions();
    startPolling();
  }, [loadSessions, startPolling]);

  const openControllerScreen = useCallback(() => {
    setScreen(3);
    if (!openRef.current) setOpen(true);
    sendRemoteCommand('get_state');
  }, []);

  const openSelectScreen = useCallback(() => {
    setScreen(2);
    setEpisodeListItem(null);
    if (!openRef.current) setOpen(true);
    // Atualiza progresso/continue watching para os indicadores refletirem outros aparelhos
    void Promise.all([loadProgress(), loadContinueWatching()]).then(() => vaultAppState.notify());
  }, []);

  // Abre um item no host retomando de onde parou (posição explícita ou progresso salvo)
  const openItemOnHost = useCallback(
    (itemKey: string, episodeUrl?: string | null, position?: number) => {
      sendRemoteCommand('open_item', {
        item_key: itemKey,
        episode_url: episodeUrl || undefined,
        position: position ?? resumePositionOf(episodeUrl),
      });
      openControllerScreen();
    },
    [openControllerScreen],
  );

  const closeOverlay = useCallback(() => {
    if (!openRef.current) return;
    setOpen(false);
    stopPolling();
  }, [stopPolling]);

  useEffect(() => {
    registerRemoteSessionsOpener(openSessionsScreen);
    registerRemoteControlUiHandlers({
      onConnectedAsController: () => {
        setConnectingSessionId(null);
        const host = remoteControlState.hostState;
        if (host.playing || host.item_key) openControllerScreen();
        else openSelectScreen();
      },
      onHostClosed: closeOverlay,
      onSessionsUpdate: () => {
        if (openRef.current && screenRef.current === 1) void loadSessions();
      },
    });
    return () => registerRemoteSessionsOpener(null);
  }, [closeOverlay, loadSessions, openControllerScreen, openSelectScreen, openSessionsScreen]);

  // botão físico de voltar fecha o overlay
  useEffect(() => {
    if (!open) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (episodeListItem) {
        setEpisodeListItem(null);
        return true;
      }
      closeOverlay();
      return true;
    });
    return () => subscription.remove();
  }, [open, episodeListItem, closeOverlay]);

  // Auto-aplica a legenda preferida se o host está com 'off' mas o vídeo a tem
  const autoSubtitleApplied = useRef<string | null>(null);
  useEffect(() => {
    if (remoteControlState.role !== 'controller' || !hostState.episode_url) return;
    const preferredSubtitle =
      state.userPrefs.subLang && state.userPrefs.subLang !== 'off' ? state.userPrefs.subLang : null;
    const hostSubtitle = hostState.subtitle && hostState.subtitle !== 'off' ? hostState.subtitle : null;
    const availableSubtitles = hostState.availableSubs || [];
    if (
      !hostSubtitle &&
      preferredSubtitle &&
      availableSubtitles.some((subtitle) => subtitle.lang === preferredSubtitle) &&
      autoSubtitleApplied.current !== hostState.episode_url
    ) {
      autoSubtitleApplied.current = hostState.episode_url;
      sendRemoteCommand('set_subtitle', { lang: preferredSubtitle });
    }
  }, [hostState.episode_url, hostState.subtitle, hostState.availableSubs, state.userPrefs.subLang]);

  const durationSeconds = hostState.duration || 0;
  const positionSeconds = hostState.position || 0;

  // ── Seek com eco otimista ─────────────────────────────────────────────────
  const queueSeek = useCallback((targetSeconds: number) => {
    setPendingSeekTarget(targetSeconds);
    if (pendingSeekTimer.current) clearTimeout(pendingSeekTimer.current);
    pendingSeekTimer.current = setTimeout(() => setPendingSeekTarget(null), SEEK_ECHO_TIMEOUT_MS);
    sendRemoteCommand('seek', { position: targetSeconds });
  }, []);

  // host confirmou (posição ecoada perto do alvo) → volta a seguir o hostState
  useEffect(() => {
    if (pendingSeekTarget === null) return;
    if (Math.abs(positionSeconds - pendingSeekTarget) <= 4) {
      if (pendingSeekTimer.current) clearTimeout(pendingSeekTimer.current);
      setPendingSeekTarget(null);
    }
  }, [positionSeconds, pendingSeekTarget]);

  // ── Config de legenda com eco otimista + envio coalescido ─────────────────
  const queueSubConfig = useCallback(
    (patch: { subColor?: string; subSize?: number; subPos?: number }, immediate = false) => {
      setPendingSubConfig((current) => ({ ...current, ...patch }));
      Object.assign(subConfigSendBuffer.current, patch);
      if (subConfigSendTimer.current) clearTimeout(subConfigSendTimer.current);
      const flush = () => {
        sendRemoteCommand('set_sub_config', subConfigSendBuffer.current);
        subConfigSendBuffer.current = {};
      };
      if (immediate) flush();
      else subConfigSendTimer.current = setTimeout(flush, SUB_CONFIG_DEBOUNCE_MS);
      if (subConfigEchoTimer.current) clearTimeout(subConfigEchoTimer.current);
      subConfigEchoTimer.current = setTimeout(() => setPendingSubConfig({}), SUB_CONFIG_ECHO_TIMEOUT_MS);
    },
    [],
  );

  // limpa cada chave pendente quando o host ecoa o mesmo valor
  useEffect(() => {
    setPendingSubConfig((current) => {
      if (!Object.keys(current).length) return current;
      const next = { ...current };
      const host = remoteControlState.hostState;
      if (next.subColor !== undefined && host.subColor === next.subColor) delete next.subColor;
      if (next.subSize !== undefined && Math.abs((host.subSize ?? -1) - next.subSize) < 0.05) delete next.subSize;
      if (next.subPos !== undefined && Math.abs((host.subPos ?? -1) - next.subPos) < 1) delete next.subPos;
      return Object.keys(next).length === Object.keys(current).length ? current : next;
    });
  }, [hostState.subColor, hostState.subSize, hostState.subPos]);

  // posição exibida: arrasto em curso > alvo pendente > posição do host
  const displayedPosition =
    dragPercent !== null ? durationSeconds * dragPercent : pendingSeekTarget !== null ? pendingSeekTarget : positionSeconds;
  const seekPercent = durationSeconds > 0 ? (displayedPosition / durationSeconds) * 100 : 0;

  const availableSubtitles = [{ lang: 'off', label: 'Desligado' }, ...(hostState.availableSubs || [])];
  const availableAudios = hostState.availableAudios || [];
  const preferredSubtitle = state.userPrefs.subLang && state.userPrefs.subLang !== 'off' ? state.userPrefs.subLang : null;
  const hostSubtitle = hostState.subtitle && hostState.subtitle !== 'off' ? hostState.subtitle : null;
  const subtitleSelectValue =
    hostSubtitle ||
    (preferredSubtitle && availableSubtitles.some((subtitle) => subtitle.lang === preferredSubtitle)
      ? preferredSubtitle
      : 'off');
  const preferredAudio = state.userPrefs.audioLang || '';
  const audioSelectValue =
    hostState.audio ||
    (preferredAudio && availableAudios.some((audio) => audio.lang === preferredAudio)
      ? preferredAudio
      : availableAudios[0]?.lang || '');

  const subColor = pendingSubConfig.subColor ?? hostState.subColor ?? state.userPrefs.subColor;
  const subSize = pendingSubConfig.subSize ?? hostState.subSize ?? state.userPrefs.subSize;
  const subPosition = pendingSubConfig.subPos ?? hostState.subPos ?? state.userPrefs.subPos;
  const isLoading = Boolean(hostState.loading);

  function renderLibraryRow(item: LibraryDisplayItem) {
    const isSeries = (item.episodes?.length || 0) > 1;
    const watched = isItemFullyWatched(item);
    const progress = watched ? null : bestProgressOf(item);
    const progressRatio = progress ? Math.min(1, progress.position / progress.duration) : 0;
    const watchedEpisodes = isSeries ? item.episodes.filter((episode) => isEpisodeWatched(episode.url)).length : 0;
    let metaLine = '';
    if (watched) metaLine = 'Assistido';
    else if (isSeries && watchedEpisodes > 0) metaLine = `${watchedEpisodes} de ${item.episodes.length} ep assistidos`;
    else if (progress) metaLine = `${formatPlaybackTime(progress.duration - progress.position)} restantes`;
    return (
      <TouchableOpacity
        key={item.key}
        style={styles.catRow}
        onPress={() => {
          if (isSeries) setEpisodeListItem(item);
          else openItemOnHost(item.key, item.episodes[0]?.url);
        }}
      >
        <View style={styles.catRowPosterWrap}>
          {item.poster ? (
            <Image source={{ uri: apiUrl(item.poster) }} style={styles.catRowPoster} resizeMode="cover" />
          ) : (
            <View style={styles.catRowPosterPh}>
              <Svg width={16} height={16} viewBox="0 0 24 24">
                <Rect x={2} y={2} width={20} height={20} rx={2} stroke={COLORS.border} strokeWidth={1.5} fill="none" />
              </Svg>
            </View>
          )}
          {watched && <View style={styles.catRowPosterDim} pointerEvents="none" />}
          {watched && (
            <View style={styles.rowWatchedBadge}>
              <Svg width={9} height={9} viewBox="0 0 24 24">
                <Path d="M20 6 9 17l-5-5" stroke={COLORS.green} strokeWidth={3.5} fill="none" />
              </Svg>
            </View>
          )}
          {progress && (
            <View style={styles.rowProg}>
              <View style={[styles.rowProgFill, { width: `${progressRatio * 100}%` }]} />
            </View>
          )}
        </View>
        <View style={styles.catRowText}>
          <Text style={[styles.catRowTitle, watched && { color: COLORS.muted }]} numberOfLines={1}>
            {item.pt_title || item.title}
          </Text>
          {Boolean(metaLine) && (
            <Text style={[styles.catRowMeta, watched && { color: COLORS.green }]} numberOfLines={1}>
              {metaLine}
            </Text>
          )}
        </View>
        <Text style={styles.catRowSub}>{isSeries ? `${item.episodes.length} ep ›` : '›'}</Text>
      </TouchableOpacity>
    );
  }

  const continueWatchingEntries = state.continueWatchingItems.filter((entry) => state.libraryByKey[entry.item_key]);

  const searchQuery = selectSearch.toLowerCase().trim();
  const flatSearchResults = searchQuery
    ? Object.values(state.library)
        .flat()
        .filter((item) => (item.pt_title || item.title).toLowerCase().includes(searchQuery))
        .sort((a, b) => (a.pt_title || a.title).localeCompare(b.pt_title || b.title, 'pt'))
    : [];

  const episodesBySeason: Record<string, LibraryDisplayItem['episodes']> = {};
  if (episodeListItem) {
    episodeListItem.episodes.forEach((episode) => {
      const seasonKey = episode.season || '';
      (episodesBySeason[seasonKey] = episodesBySeason[seasonKey] || []).push(episode);
    });
  }

  if (!open) return null;

  const compact = windowWidth <= 600;

  return (
    <View style={[styles.overlay, compact && { justifyContent: 'flex-end' }]}>
      <Pressable style={StyleSheet.absoluteFill} onPress={closeOverlay} />
      <View style={[styles.modal, compact && styles.modalCompact]}>
        {/* ── Tela 1: lista de sessões ─────────────────────────────────────── */}
        {screen === 1 && (
          <View style={{ flex: 1 }}>
            <View style={styles.header}>
              <Text style={styles.headerLogo}>VAULT</Text>
              <View style={{ flex: 1 }} />
              <View
                style={[styles.wsDot, remoteControlState.socketConnected && { backgroundColor: COLORS.green }]}
              />
              <Text style={styles.wsStatusText}>
                {remoteControlState.socketConnected ? 'Conectado' : 'Desconectado'}
              </Text>
              <TouchableOpacity style={styles.closeButton} onPress={closeOverlay}>
                <Text style={styles.closeLabel}>✕</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.sectionLabel}>DISPOSITIVOS ATIVOS</Text>
            <ScrollView style={styles.sessionsList}>
              {sessionsError && !sessions?.length && <Text style={styles.empty}>Erro ao carregar</Text>}
              {!sessionsError && sessions === null && <Text style={styles.empty}>Carregando...</Text>}
              {sessions !== null && !sessions.length && (
                <Text style={styles.empty}>
                  Nenhuma outra sessão ativa.{'\n'}Abra o VAULT em outro dispositivo.
                </Text>
              )}
              {(sessions || []).map((session) => {
                const isConnected = remoteControlState.connectedTo === session.sessionId;
                const isUnsupported = session.platform === 'web';
                return (
                  <View
                    key={session.sessionId}
                    style={[styles.sessionCard, session.playing && { borderColor: COLORS.accent }]}
                  >
                    <View
                      style={[
                        styles.sessionDot,
                        { backgroundColor: session.playing ? COLORS.accent : COLORS.green },
                      ]}
                    />
                    <View style={styles.sessionInfo}>
                      <Text style={styles.sessionName}>{session.deviceHint}</Text>
                      <Text style={styles.sessionSub}>
                        {session.playing ? 'Reproduzindo agora' : `Ocioso · ${formatTimeAgo(session.lastSeen)}`}
                      </Text>
                    </View>
                    <TouchableOpacity
                      style={[
                        styles.connectButton,
                        !(isConnected || session.playing) && styles.connectButtonOutline,
                        isUnsupported && styles.connectButtonUnsupported,
                      ]}
                      disabled={isUnsupported || connectingSessionId === session.sessionId}
                      onPress={() => {
                        setDeviceName(session.deviceHint);
                        if (isConnected) {
                          if (remoteControlState.hostState.item_key || remoteControlState.hostState.playing) {
                            openControllerScreen();
                          } else {
                            openSelectScreen();
                          }
                          return;
                        }
                        setConnectingSessionId(session.sessionId);
                        requestConnectToHost(session.sessionId, (connected) => {
                          if (!connected) setConnectingSessionId(null);
                        });
                      }}
                    >
                      <Text
                        style={[
                          styles.connectLabel,
                          !(isConnected || session.playing) && { color: COLORS.accent },
                          isUnsupported && { color: COLORS.red },
                        ]}
                      >
                        {isUnsupported
                          ? 'Não suportado'
                          : connectingSessionId === session.sessionId
                            ? '...'
                            : isConnected
                              ? 'Conectado ✓'
                              : 'Conectar'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                );
              })}
            </ScrollView>
            <Text style={styles.footerHint}>
              Abra o VAULT em outro dispositivo com o mesmo login para controlar remotamente
            </Text>
          </View>
        )}

        {/* ── Tela 2: seleção de vídeo ─────────────────────────────────────── */}
        {screen === 2 && (
          <View style={{ flex: 1 }}>
            <View style={styles.header}>
              <TouchableOpacity
                style={styles.closeButton}
                onPress={() => {
                  if (remoteControlState.connectedTo && (hostState.item_key || hostState.playing)) {
                    openControllerScreen();
                  } else {
                    openSessionsScreen();
                  }
                }}
              >
                <Text style={styles.closeLabel}>←</Text>
              </TouchableOpacity>
              <Text style={styles.headerTitle} numberOfLines={1}>
                {deviceName ? `Selecionar vídeo — ${deviceName}` : 'Selecionar vídeo'}
              </Text>
            </View>
            {(hostState.item_key || hostState.playing) && (
              <View style={styles.nowBar}>
                {hostState.item_poster && (
                  <Image source={{ uri: hostState.item_poster }} style={styles.nowThumb} resizeMode="cover" />
                )}
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.nowTitle}>Reproduzindo agora</Text>
                  <Text style={styles.nowSub} numberOfLines={1}>
                    {hostState.episode_name
                      ? hostState.episode_name + (positionSeconds > 0 ? ' · ' + formatClockTime(positionSeconds) : '')
                      : '—'}
                  </Text>
                </View>
                <TouchableOpacity
                  style={[styles.connectButton, styles.connectButtonOutline]}
                  onPress={openControllerScreen}
                >
                  <Text style={[styles.connectLabel, { color: COLORS.accent }]}>Voltar</Text>
                </TouchableOpacity>
              </View>
            )}
            <View style={styles.searchWrap}>
              <Svg width={13} height={13} viewBox="0 0 24 24">
                <Circle cx={11} cy={11} r={8} stroke={COLORS.muted} strokeWidth={2} fill="none" />
                <Path d="m21 21-4.35-4.35" stroke={COLORS.muted} strokeWidth={2} />
              </Svg>
              <TextInput
                style={styles.searchInput}
                placeholder="Buscar..."
                placeholderTextColor={COLORS.muted}
                value={selectSearch}
                onChangeText={setSelectSearch}
                autoCorrect={false}
              />
            </View>
            <ScrollView style={{ flex: 1 }}>
              {!episodeListItem && !searchQuery && continueWatchingEntries.length > 0 && (
                <View>
                  <Text style={styles.cwSectionLabel}>CONTINUAR ASSISTINDO</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cwRow}>
                    {continueWatchingEntries.map((entry) => {
                      const cwItem = state.libraryByKey[entry.item_key];
                      const ratio = entry.duration > 0 ? Math.min(1, entry.position / entry.duration) : 0;
                      const isSeries = (cwItem?.episodes.length || 0) > 1;
                      const posterSrc = cwItem?.poster || entry.item_poster;
                      return (
                        <TouchableOpacity
                          key={entry.episode_url}
                          style={styles.cwCard}
                          onPress={() => openItemOnHost(entry.item_key, entry.episode_url, entry.position)}
                        >
                          <View style={styles.cwPosterWrap}>
                            {posterSrc ? (
                              <Image source={{ uri: apiUrl(posterSrc) }} style={styles.cwPoster} resizeMode="cover" />
                            ) : (
                              <View style={[styles.cwPoster, styles.cwPosterPh]}>
                                <Svg width={16} height={16} viewBox="0 0 24 24">
                                  <Rect x={2} y={2} width={20} height={20} rx={2} stroke={COLORS.border} strokeWidth={1.5} fill="none" />
                                </Svg>
                              </View>
                            )}
                            <View style={styles.cwPlay}>
                              <Svg width={26} height={26} viewBox="0 0 24 24">
                                <Path d="M8 5v14l11-7z" fill="#fff" />
                              </Svg>
                            </View>
                            <View style={styles.cwProg}>
                              <View style={[styles.cwProgFill, { width: `${ratio * 100}%` }]} />
                            </View>
                          </View>
                          <Text style={styles.cwTitle} numberOfLines={1}>
                            {cwItem ? cwItem.pt_title || cwItem.title : entry.item_title}
                          </Text>
                          <Text style={styles.cwSub} numberOfLines={1}>
                            {isSeries && entry.episode_name
                              ? entry.episode_name
                              : `${formatPlaybackTime(entry.duration - entry.position)} restantes`}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                  <Text style={styles.cwSectionLabel}>BIBLIOTECA</Text>
                </View>
              )}
              {!episodeListItem && (
                <View>
                  {searchQuery ? (
                    flatSearchResults.length ? (
                      flatSearchResults.map(renderLibraryRow)
                    ) : (
                      <Text style={styles.empty}>Nenhum resultado</Text>
                    )
                  ) : (
                    state.categories.map(({ type, label }) => {
                      const items = (state.library[type] || [])
                        .slice()
                        .sort((a, b) => (a.pt_title || a.title).localeCompare(b.pt_title || b.title, 'pt'));
                      if (!items.length) return null;
                      const isOpen = openCategories.has(type);
                      return (
                        <View key={type}>
                          <TouchableOpacity
                            style={styles.catHeader}
                            onPress={() =>
                              setOpenCategories((current) => {
                                const next = new Set(current);
                                if (next.has(type)) next.delete(type);
                                else next.add(type);
                                return next;
                              })
                            }
                          >
                            <Text style={[styles.catArrow, isOpen && { transform: [{ rotate: '90deg' }] }]}>▶</Text>
                            <Text style={styles.catLabel}>{label}</Text>
                            <Text style={styles.catCount}>{items.length}</Text>
                          </TouchableOpacity>
                          {isOpen && <View>{items.map(renderLibraryRow)}</View>}
                        </View>
                      );
                    })
                  )}
                </View>
              )}
              {episodeListItem && (
                <View style={styles.episodeList}>
                  <TouchableOpacity style={styles.episodeBack} onPress={() => setEpisodeListItem(null)}>
                    <Text style={styles.episodeBackLabel}>
                      ←  {episodeListItem.pt_title || episodeListItem.title}
                    </Text>
                  </TouchableOpacity>
                  {Object.entries(episodesBySeason).map(([seasonKey, episodes]) => (
                    <View key={seasonKey || '_flat'}>
                      {Boolean(seasonKey) && <Text style={styles.episodeSeason}>{seasonKey.toUpperCase()}</Text>}
                      {episodes.map((episode) => {
                        const episodeWatched = isEpisodeWatched(episode.url);
                        const saved = state.progressCache[episode.url];
                        const episodeRatio =
                          !episodeWatched && saved && saved.duration > 0 ? saved.position / saved.duration : 0;
                        const inProgress = episodeRatio > 0.03 && episodeRatio < RESUME_MAX_RATIO;
                        return (
                          <TouchableOpacity
                            key={episode.url}
                            style={styles.episodeItem}
                            onPress={() => openItemOnHost(episodeListItem.key, episode.url)}
                          >
                            <View style={styles.episodeItemMain}>
                              <Text
                                style={[styles.episodeItemLabel, episodeWatched && { color: COLORS.muted }]}
                                numberOfLines={1}
                              >
                                {episode.name}
                              </Text>
                              {episodeWatched && (
                                <Svg width={13} height={13} viewBox="0 0 24 24">
                                  <Path d="M20 6 9 17l-5-5" stroke={COLORS.green} strokeWidth={3} fill="none" />
                                </Svg>
                              )}
                              {inProgress && saved && (
                                <Text style={styles.episodeItemLeft}>
                                  {formatPlaybackTime(saved.duration - saved.position)}
                                </Text>
                              )}
                            </View>
                            {inProgress && (
                              <View style={styles.episodeProg}>
                                <View style={[styles.rowProgFill, { width: `${Math.min(100, episodeRatio * 100)}%` }]} />
                              </View>
                            )}
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  ))}
                </View>
              )}
            </ScrollView>
          </View>
        )}

        {/* ── Tela 3: controller ───────────────────────────────────────────── */}
        {screen === 3 && (
          <View style={{ flex: 1 }}>
            <View style={styles.header}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.ctrlDevice} numberOfLines={1}>
                  {deviceName ? `Controlando: ${deviceName}` : 'Controlando'}
                </Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                  {hostState.playing && <View style={styles.liveDot} />}
                  <Text style={styles.ctrlStatus}>{hostState.playing ? 'Reproduzindo agora' : 'Parado'}</Text>
                </View>
              </View>
              <TouchableOpacity style={styles.closeButton} onPress={closeOverlay}>
                <Text style={styles.closeLabel}>✕</Text>
              </TouchableOpacity>
            </View>
            <ScrollView contentContainerStyle={styles.ctrlBody}>
              <View style={styles.ctrlInfo}>
                {hostState.item_poster && (
                  <Image source={{ uri: hostState.item_poster }} style={styles.ctrlThumb} resizeMode="cover" />
                )}
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.ctrlTitle} numberOfLines={1}>
                    {hostState.episode_name || hostState.item_key || '—'}
                  </Text>
                  <Text style={styles.ctrlSub}>
                    {hostState.item_key ? hostState.item_key.split(':')[0].toUpperCase() : ''}
                  </Text>
                </View>
              </View>

              {isLoading && (
                <View style={styles.loadingRow}>
                  <Spinner size={14} />
                  <Text style={styles.loadingLabel}>Carregando...</Text>
                </View>
              )}

              <View style={[isLoading && styles.dimmed]}>
                <View style={{ gap: 7 }}>
                  <Slider
                    min={0}
                    max={1}
                    step={0.001}
                    value={seekPercent / 100}
                    fillColor={COLORS.accent}
                    trackColor={COLORS.border}
                    thumbColor={COLORS.accent}
                    onValueChange={(percent) => {
                      remoteControlState.seekDragging = true;
                      setDragPercent(percent);
                    }}
                    onSlidingComplete={(percent) => {
                      remoteControlState.seekDragging = false;
                      setDragPercent(null);
                      queueSeek(durationSeconds * percent);
                    }}
                  />
                  <View style={styles.seekTimes}>
                    <Text style={styles.seekTimeLabel}>{formatClockTime(displayedPosition)}</Text>
                    <Text style={styles.seekTimeLabel}>{formatClockTime(durationSeconds)}</Text>
                  </View>
                </View>

                <View style={styles.buttonGrid}>
                  <TouchableOpacity
                    style={styles.rcButton}
                    onPress={() => queueSeek(Math.max(0, displayedPosition - 10))}
                  >
                    <Svg width={20} height={20} viewBox="0 0 24 24">
                      <Path
                        d="M11.99 5V1l-5 5 5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6h-2c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"
                        fill={COLORS.text}
                      />
                    </Svg>
                    <Text style={styles.rcButtonLabel}>-10s</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.rcButton, hostState.playing && styles.rcButtonPrimary]}
                    onPress={() => sendRemoteCommand(hostState.playing ? 'pause' : 'play')}
                  >
                    {hostState.playing ? (
                      <Svg width={22} height={22} viewBox="0 0 24 24">
                        <Path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" fill={COLORS.accent} />
                      </Svg>
                    ) : (
                      <Svg width={22} height={22} viewBox="0 0 24 24">
                        <Path d="M8 5v14l11-7z" fill={COLORS.text} />
                      </Svg>
                    )}
                    <Text style={styles.rcButtonLabel}>{hostState.playing ? 'Pausar' : 'Retomar'}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.rcButton}
                    onPress={() => queueSeek(Math.min(durationSeconds || Infinity, displayedPosition + 10))}
                  >
                    <Svg width={20} height={20} viewBox="0 0 24 24">
                      <Path
                        d="M12.01 5V1l5 5-5 5V7c-3.31 0-6 2.69-6 6s2.69 6 6 6 6-2.69 6-6h2c0 4.42-3.58 8-8 8s-8-3.58-8-8 3.58-8 8-8z"
                        fill={COLORS.text}
                      />
                    </Svg>
                    <Text style={styles.rcButtonLabel}>+10s</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.rcButton} onPress={openSelectScreen}>
                    <Svg width={18} height={18} viewBox="0 0 24 24">
                      <Path
                        d="M4 8h4V4H4v4zm6 12h4v-4h-4v4zm-6 0h4v-4H4v4zm0-6h4v-4H4v4zm6 0h4v-4h-4v4zm6-10v4h4V4h-4zm-6 4h4V4h-4v4zm6 6h4v-4h-4v4zm0 6h4v-4h-4v4z"
                        fill={COLORS.text}
                      />
                    </Svg>
                    <Text style={styles.rcButtonLabel}>Trocar vídeo</Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.buttonGrid}>
                  <TouchableOpacity
                    style={styles.rcButton}
                    onPress={() => sendRemoteCommand(hostState.fullscreen ? 'exit_fullscreen' : 'fullscreen', {})}
                  >
                    <Svg width={18} height={18} viewBox="0 0 24 24">
                      {hostState.fullscreen ? (
                        <Path
                          d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"
                          fill={COLORS.text}
                        />
                      ) : (
                        <Path
                          d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"
                          fill={COLORS.text}
                        />
                      )}
                    </Svg>
                    <Text style={styles.rcButtonLabel}>
                      {hostState.fullscreen ? 'Sair tela cheia' : 'Tela cheia'}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.rcButton}
                    onPress={async () => {
                      sendRemoteCommand('close_player', {});
                      await Promise.all([loadProgress(), loadContinueWatching(), loadPreferencesFromServer()]);
                      state.notify();
                      openSelectScreen();
                    }}
                  >
                    <Svg width={18} height={18} viewBox="0 0 24 24">
                      <Path d="M18 6 6 18M6 6l12 12" stroke={COLORS.text} strokeWidth={2.5} fill="none" />
                    </Svg>
                    <Text style={styles.rcButtonLabel}>Fechar vídeo</Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.volumeWrap}>
                  <Svg width={16} height={16} viewBox="0 0 24 24">
                    <Path
                      d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z"
                      fill={COLORS.muted}
                    />
                  </Svg>
                  <View style={{ flex: 1 }}>
                    <Slider
                      min={0}
                      max={100}
                      step={1}
                      value={volumePercent}
                      onValueChange={(newPercent) => {
                        setVolumePercent(Math.round(newPercent));
                        if (volumeDebounce.current) clearTimeout(volumeDebounce.current);
                        volumeDebounce.current = setTimeout(
                          () => sendRemoteCommand('set_volume', { volume: newPercent / 100 }),
                          VOLUME_DEBOUNCE_MS,
                        );
                      }}
                    />
                  </View>
                  <Text style={styles.volumeLabel}>{volumePercent}</Text>
                </View>

                <View style={styles.selectRow}>
                  <SelectModal
                    label="Legenda"
                    options={availableSubtitles.map((subtitle) => ({ value: subtitle.lang, label: subtitle.label }))}
                    value={subtitleSelectValue}
                    onChange={(lang) => {
                      sendRemoteCommand('set_subtitle', { lang });
                      persistRemoteSubtitleChoice(lang);
                    }}
                  />
                  <SelectModal
                    label="Áudio"
                    options={
                      availableAudios.length
                        ? availableAudios.map((audio) => ({ value: audio.lang, label: audio.label }))
                        : [{ value: '', label: 'Padrão' }]
                    }
                    value={audioSelectValue}
                    disabled={availableAudios.length < 2}
                    onChange={(lang) => {
                      sendRemoteCommand('set_audio', { lang });
                      persistRemoteAudioChoice(lang);
                    }}
                  />
                </View>

                {/* Configurações de legenda */}
                <View style={styles.subConfig}>
                  <TouchableOpacity style={styles.subConfigHeader} onPress={() => setSubConfigOpen(!subConfigOpen)}>
                    <Svg width={13} height={13} viewBox="0 0 24 24">
                      <Path
                        d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"
                        stroke={subConfigOpen ? COLORS.text : COLORS.muted}
                        strokeWidth={2}
                        fill="none"
                      />
                    </Svg>
                    <Text style={[styles.subConfigLabel, subConfigOpen && { color: COLORS.text }]}>
                      Configurações de legenda
                    </Text>
                    <Text style={[styles.subConfigArrow, subConfigOpen && { transform: [{ rotate: '90deg' }] }]}>
                      ›
                    </Text>
                  </TouchableOpacity>
                  {subConfigOpen && (
                    <View style={styles.subConfigBody}>
                      <View style={styles.subConfigRow}>
                        <Text style={styles.subConfigRowLabel}>Cor</Text>
                        <View style={styles.colorPicks}>
                          {SUBTITLE_COLORS.map(([colorValue]) => (
                            <TouchableOpacity
                              key={colorValue}
                              style={[
                                styles.colorPick,
                                { backgroundColor: colorValue },
                                subColor === colorValue && styles.colorPickActive,
                              ]}
                              onPress={() => queueSubConfig({ subColor: colorValue }, true)}
                            />
                          ))}
                        </View>
                      </View>
                      <View style={styles.subConfigRow}>
                        <Text style={styles.subConfigRowLabel}>
                          Tamanho <Text style={{ color: COLORS.text }}>{Number(subSize).toFixed(1)}x</Text>
                        </Text>
                        <Slider
                          min={0.8}
                          max={3.5}
                          step={0.1}
                          value={subSize}
                          onValueChange={(newSize) => queueSubConfig({ subSize: +newSize.toFixed(1) })}
                        />
                      </View>
                      <View style={styles.subConfigRow}>
                        <Text style={styles.subConfigRowLabel}>Posição ↑ cima · baixo ↓</Text>
                        <Slider
                          min={10}
                          max={92}
                          step={2}
                          value={subPosition}
                          onValueChange={(newPosition) => queueSubConfig({ subPos: Math.round(newPosition) })}
                        />
                      </View>
                    </View>
                  )}
                </View>

                <TouchableOpacity
                  style={styles.disconnectButton}
                  onPress={() => {
                    disconnectFromHost();
                    closeOverlay();
                  }}
                >
                  <Svg width={14} height={14} viewBox="0 0 24 24">
                    <Path d="M18.36 6.64a9 9 0 1 1-12.73 0" stroke={COLORS.red} strokeWidth={2} fill="none" />
                    <Path d="M12 2v10" stroke={COLORS.red} strokeWidth={2} />
                  </Svg>
                  <Text style={styles.disconnectLabel}>Desconectar</Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 900,
    elevation: 14,
    backgroundColor: 'rgba(0,0,0,0.82)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modal: {
    backgroundColor: COLORS.surface,
    width: '100%',
    maxWidth: 400,
    maxHeight: '92%',
    height: 700,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    overflow: 'hidden',
  },
  modalCompact: {
    maxWidth: undefined,
    height: '96%',
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  headerLogo: {
    fontFamily: FONTS.bebas,
    fontSize: 18,
    color: COLORS.accent,
    letterSpacing: 2,
  },
  headerTitle: {
    flex: 1,
    fontSize: 13.5,
    color: COLORS.muted,
    fontFamily: FONTS.regular,
  },
  wsDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: COLORS.muted },
  wsStatusText: { fontSize: 11, color: COLORS.muted, marginRight: 6, fontFamily: FONTS.regular },
  closeButton: { padding: 4 },
  closeLabel: { color: COLORS.muted, fontSize: 17 },
  sectionLabel: {
    color: COLORS.muted,
    fontSize: 11,
    letterSpacing: 1.5,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 6,
    fontFamily: FONTS.regular,
  },
  sessionsList: { flex: 1, paddingHorizontal: 11 },
  empty: {
    color: COLORS.muted,
    fontSize: 13.5,
    textAlign: 'center',
    padding: 16,
    fontFamily: FONTS.regular,
  },
  sessionCard: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 14,
    marginBottom: 7,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  sessionDot: { width: 8, height: 8, borderRadius: 4 },
  sessionInfo: { flex: 1, minWidth: 0 },
  sessionName: { fontSize: 13.5, fontFamily: FONTS.medium, color: COLORS.text },
  sessionSub: { fontSize: 11.5, color: COLORS.muted, marginTop: 2, fontFamily: FONTS.regular },
  connectButton: {
    backgroundColor: COLORS.accent,
    paddingVertical: 5,
    paddingHorizontal: 12,
    borderRadius: 5,
  },
  connectButtonOutline: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: 'rgba(232,200,74,0.5)',
  },
  connectButtonUnsupported: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: 'rgba(232,74,74,0.5)',
  },
  connectLabel: { fontSize: 12, fontFamily: FONTS.bold, color: '#000' },
  footerHint: {
    padding: 13,
    color: COLORS.muted,
    fontSize: 11.5,
    textAlign: 'center',
    fontFamily: FONTS.regular,
  },
  nowBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 11,
    marginTop: 8,
    paddingVertical: 9,
    paddingHorizontal: 12,
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
  },
  nowThumb: { width: 30, height: 44, borderRadius: 4, backgroundColor: COLORS.surface },
  nowTitle: { fontSize: 11, color: COLORS.muted, fontFamily: FONTS.regular },
  nowSub: { fontSize: 12, color: COLORS.text, fontFamily: FONTS.regular },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginHorizontal: 11,
    marginVertical: 6,
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 7,
    paddingHorizontal: 10,
  },
  searchInput: {
    flex: 1,
    color: COLORS.text,
    fontSize: 13,
    paddingVertical: 7,
    fontFamily: FONTS.regular,
  },
  cwSectionLabel: {
    color: COLORS.muted,
    fontSize: 10.5,
    letterSpacing: 1.5,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 6,
    fontFamily: FONTS.regular,
  },
  cwRow: { paddingHorizontal: 14, gap: 9 },
  cwCard: { width: 92 },
  cwPosterWrap: { position: 'relative' },
  cwPoster: { width: 92, height: 138, borderRadius: 6, backgroundColor: COLORS.surface2 },
  cwPosterPh: { alignItems: 'center', justifyContent: 'center' },
  cwPlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.25)',
    borderRadius: 6,
  },
  cwProg: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 3,
    backgroundColor: 'rgba(255,255,255,0.22)',
    borderBottomLeftRadius: 6,
    borderBottomRightRadius: 6,
    overflow: 'hidden',
  },
  cwProgFill: { height: '100%', backgroundColor: COLORS.accent },
  cwTitle: { fontSize: 11.5, color: COLORS.text, marginTop: 5, fontFamily: FONTS.medium },
  cwSub: { fontSize: 10, color: COLORS.muted, marginTop: 1, fontFamily: FONTS.regular },
  catHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  catArrow: { fontSize: 9, color: COLORS.muted },
  catLabel: { fontSize: 13, fontFamily: FONTS.bold, color: COLORS.text },
  catCount: { fontSize: 11, color: COLORS.muted, marginLeft: 'auto', fontFamily: FONTS.regular },
  catRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 6,
    paddingLeft: 19,
    paddingRight: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    minHeight: 56,
  },
  catRowPosterWrap: {
    width: 38,
    height: 57,
    borderRadius: 4,
    overflow: 'hidden',
    backgroundColor: COLORS.surface2,
    position: 'relative',
  },
  catRowPoster: { width: '100%', height: '100%' },
  catRowPosterPh: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  catRowPosterDim: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.55)' },
  rowWatchedBadge: {
    position: 'absolute',
    top: 3,
    right: 3,
    width: 15,
    height: 15,
    borderRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowProg: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 3,
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  rowProgFill: { height: '100%', backgroundColor: COLORS.accent },
  catRowText: { flex: 1, minWidth: 0, gap: 2 },
  catRowTitle: { fontSize: 13, color: COLORS.text, fontFamily: FONTS.regular },
  catRowMeta: { fontSize: 10.5, color: COLORS.muted, fontFamily: FONTS.regular },
  catRowSub: { fontSize: 11, color: COLORS.muted, fontFamily: FONTS.regular },
  episodeList: { paddingHorizontal: 11, paddingBottom: 11 },
  episodeBack: { paddingVertical: 7, marginBottom: 5 },
  episodeBackLabel: { color: COLORS.muted, fontSize: 13, fontFamily: FONTS.regular },
  episodeSeason: {
    fontSize: 10.5,
    color: COLORS.muted,
    letterSpacing: 0.5,
    paddingTop: 8,
    paddingBottom: 3,
    fontFamily: FONTS.regular,
  },
  episodeItem: {
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  episodeItemMain: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  episodeItemLabel: { flex: 1, minWidth: 0, fontSize: 13, color: COLORS.text, fontFamily: FONTS.regular },
  episodeItemLeft: { fontSize: 10.5, color: COLORS.accent, fontFamily: FONTS.regular },
  episodeProg: {
    height: 3,
    marginTop: 6,
    borderRadius: 2,
    overflow: 'hidden',
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  ctrlDevice: { fontSize: 13.5, fontFamily: FONTS.medium, color: COLORS.text },
  ctrlStatus: { fontSize: 11, color: COLORS.muted, fontFamily: FONTS.regular },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: COLORS.green },
  ctrlBody: { padding: 14, gap: 11 },
  ctrlInfo: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  ctrlThumb: { width: 42, height: 60, borderRadius: 5, backgroundColor: COLORS.surface2 },
  ctrlTitle: { fontSize: 14, fontFamily: FONTS.bold, color: COLORS.text },
  ctrlSub: { fontSize: 11.5, color: COLORS.muted, marginTop: 2, fontFamily: FONTS.regular },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    padding: 6,
  },
  loadingLabel: { fontSize: 12.5, color: COLORS.muted, fontFamily: FONTS.regular },
  dimmed: { opacity: 0.35 },
  seekTimes: { flexDirection: 'row', justifyContent: 'space-between' },
  seekTimeLabel: { fontSize: 11, color: COLORS.muted, fontFamily: FONTS.regular },
  buttonGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
    marginTop: 11,
  },
  rcButton: {
    flexBasis: '48%',
    flexGrow: 1,
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    gap: 5,
  },
  rcButtonPrimary: {
    borderColor: COLORS.accent,
    backgroundColor: 'rgba(232,200,74,0.07)',
  },
  rcButtonLabel: { fontSize: 11, color: COLORS.muted, fontFamily: FONTS.regular },
  volumeWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingVertical: 6,
    paddingHorizontal: 13,
    marginTop: 11,
  },
  volumeLabel: {
    fontSize: 11,
    color: COLORS.muted,
    width: 26,
    textAlign: 'right',
    fontFamily: FONTS.regular,
  },
  selectRow: { flexDirection: 'row', gap: 7, marginTop: 11 },
  subConfig: {
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    marginTop: 11,
  },
  subConfigHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingVertical: 9,
    paddingHorizontal: 12,
  },
  subConfigLabel: { fontSize: 12, color: COLORS.muted, fontFamily: FONTS.regular },
  subConfigArrow: { marginLeft: 'auto', color: COLORS.muted, fontSize: 14 },
  subConfigBody: {
    paddingHorizontal: 12,
    paddingTop: 9,
    paddingBottom: 10,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    gap: 10,
  },
  subConfigRow: { gap: 4 },
  subConfigRowLabel: { fontSize: 11, color: COLORS.muted, fontFamily: FONTS.regular },
  colorPicks: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  colorPick: { width: 20, height: 20, borderRadius: 10 },
  colorPickActive: { borderWidth: 2, borderColor: 'rgba(255,255,255,0.75)' },
  disconnectButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    borderWidth: 1,
    borderColor: 'rgba(232,74,74,0.3)',
    borderRadius: 8,
    paddingVertical: 9,
    marginTop: 11,
  },
  disconnectLabel: { color: COLORS.red, fontSize: 12.5, fontFamily: FONTS.regular },
});
