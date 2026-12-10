'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { RESUME_MAX_RATIO, SUBTITLE_COLORS } from '@/constants/playback';
import { bestProgressOf, isItemFullyWatched, loadContinueWatching, loadProgress } from '@/controllers/libraryController';
import { loadPreferencesFromServer } from '@/controllers/preferencesController';
import { isEpisodeWatched } from '@/controllers/progressController';
import {
  disconnectFromHost,
  persistRemoteAudioChoice,
  persistRemoteSubtitleChoice,
  registerRemoteControlUiHandlers,
  remoteControlState,
  requestConnectToHost,
  sendRemoteCommand,
} from '@/controllers/remoteControlController';
import { apiFetch } from '@/services/apiClient';
import { useVaultState } from '@/hooks/useVaultState';
import { registerRemoteSessionsOpener } from '@/components/remote/remoteControlOverlayBridge';
import { formatClockTime, formatPlaybackTime, formatTimeAgo } from '@/utils/formatters';
import { lockScroll, unlockScroll } from '@/utils/scrollLock';
import { vaultAppState, type LibraryDisplayItem } from '@/models/vaultAppState';

const SESSIONS_POLL_INTERVAL_MS = 5000;
const VOLUME_DEBOUNCE_MS = 300;
const SUB_CONFIG_DEBOUNCE_MS = 150;
// Eco otimista: quanto tempo o valor local "segura" à espera do eco do host
const SEEK_ECHO_TOLERANCE_SECONDS = 4;
const SEEK_PENDING_TIMEOUT_MS = 5000;
const SUB_CONFIG_ECHO_SIZE_TOLERANCE = 0.05;
const SUB_CONFIG_ECHO_POS_TOLERANCE = 1;
const SUB_CONFIG_PENDING_TIMEOUT_MS = 4000;

type PendingSubConfig = { subColor?: string; subSize?: number; subPos?: number };

interface RemoteSessionEntry {
  sessionId: string;
  deviceHint: string;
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

// <img> com fallback: poster que falha (cache indisponível, item sem imagem) vira placeholder
function RcPosterImg({ src, className, placeholderClassName }: { src?: string | null; className: string; placeholderClassName: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (!src || failed) {
    return (
      <div className={placeholderClassName}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="2" y="2" width="20" height="20" rx="2" />
        </svg>
      </div>
    );
  }
  return <img className={className} src={src} alt="" loading="lazy" onError={() => setFailed(true)} />;
}

export default function RemoteControlOverlay() {
  const state = useVaultState();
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
  // Eco otimista: valores locais exibidos por cima do hostState até o host ecoar
  const [pendingSeekTarget, setPendingSeekTarget] = useState<number | null>(null);
  const [pendingSubConfig, setPendingSubConfig] = useState<PendingSubConfig>({});

  const openRef = useRef(false);
  const screenRef = useRef<1 | 2 | 3>(1);
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const volumeDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seekPendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const subConfigDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const subConfigSendBuffer = useRef<PendingSubConfig>({});
  const subConfigPendingTimers = useRef<Partial<Record<keyof PendingSubConfig, ReturnType<typeof setTimeout>>>>({});
  const seekBarRef = useRef<HTMLDivElement>(null);
  const seekDragging = useRef(false);
  const autoSubtitleApplied = useRef<string | null>(null);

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
    if (!openRef.current) {
      setOpen(true);
      lockScroll();
    }
    void loadSessions();
    startPolling();
  }, [loadSessions, startPolling]);

  const openControllerScreen = useCallback(() => {
    setScreen(3);
    if (!openRef.current) {
      setOpen(true);
      lockScroll();
    }
    sendRemoteCommand('get_state');
  }, []);

  const openSelectScreen = useCallback(() => {
    setScreen(2);
    setEpisodeListItem(null);
    if (!openRef.current) {
      setOpen(true);
      lockScroll();
    }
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
    unlockScroll();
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

  // Auto-aplica a legenda preferida se o host está com 'off' mas o vídeo a tem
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

  function percentFromPointer(event: React.PointerEvent): number {
    const bar = seekBarRef.current;
    if (!bar) return 0;
    const rect = bar.getBoundingClientRect();
    return Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  }

  const durationSeconds = hostState.duration || 0;
  const positionSeconds = hostState.position || 0;

  // Seek otimista: envia o comando e segura o alvo na UI até o host ecoar (ou failsafe)
  const sendSeekOptimistic = useCallback(
    (targetSeconds: number) => {
      const duration = remoteControlState.hostState.duration || 0;
      const target = Math.max(0, duration > 0 ? Math.min(duration, targetSeconds) : targetSeconds);
      setPendingSeekTarget(target);
      if (seekPendingTimer.current) clearTimeout(seekPendingTimer.current);
      seekPendingTimer.current = setTimeout(() => setPendingSeekTarget(null), SEEK_PENDING_TIMEOUT_MS);
      sendRemoteCommand('seek', { position: target });
    },
    [],
  );

  // Limpa o alvo pendente quando o eco do host chega perto o suficiente
  useEffect(() => {
    if (pendingSeekTarget === null) return;
    if (Math.abs(positionSeconds - pendingSeekTarget) <= SEEK_ECHO_TOLERANCE_SECONDS) {
      if (seekPendingTimer.current) clearTimeout(seekPendingTimer.current);
      setPendingSeekTarget(null);
    }
  }, [positionSeconds, pendingSeekTarget]);

  // Config de legenda otimista: coalesce num único set_sub_config debounçado
  // (cor envia imediato); cada chave fica pendente até o eco ou failsafe de 4s.
  const queueSubConfig = useCallback((patch: PendingSubConfig, immediate = false) => {
    setPendingSubConfig((current) => ({ ...current, ...patch }));
    Object.assign(subConfigSendBuffer.current, patch);
    (Object.keys(patch) as Array<keyof PendingSubConfig>).forEach((key) => {
      const existing = subConfigPendingTimers.current[key];
      if (existing) clearTimeout(existing);
      subConfigPendingTimers.current[key] = setTimeout(() => {
        setPendingSubConfig((current) => {
          if (!(key in current)) return current;
          const next = { ...current };
          delete next[key];
          return next;
        });
      }, SUB_CONFIG_PENDING_TIMEOUT_MS);
    });
    if (subConfigDebounce.current) clearTimeout(subConfigDebounce.current);
    const flush = () => {
      subConfigDebounce.current = null;
      const payload = subConfigSendBuffer.current;
      subConfigSendBuffer.current = {};
      if (Object.keys(payload).length) sendRemoteCommand('set_sub_config', payload);
    };
    if (immediate) flush();
    else subConfigDebounce.current = setTimeout(flush, SUB_CONFIG_DEBOUNCE_MS);
  }, []);

  // Limpa cada chave pendente quando o host ecoa valor igual (com tolerância)
  useEffect(() => {
    setPendingSubConfig((current) => {
      const next = { ...current };
      let changed = false;
      if (next.subColor !== undefined && hostState.subColor === next.subColor) {
        delete next.subColor;
        changed = true;
      }
      if (
        next.subSize !== undefined &&
        hostState.subSize !== undefined &&
        Math.abs(Number(hostState.subSize) - next.subSize) <= SUB_CONFIG_ECHO_SIZE_TOLERANCE
      ) {
        delete next.subSize;
        changed = true;
      }
      if (
        next.subPos !== undefined &&
        hostState.subPos !== undefined &&
        Math.abs(Number(hostState.subPos) - next.subPos) <= SUB_CONFIG_ECHO_POS_TOLERANCE
      ) {
        delete next.subPos;
        changed = true;
      }
      return changed ? next : current;
    });
  }, [hostState.subColor, hostState.subSize, hostState.subPos]);

  // Posição EXIBIDA: arrasto > alvo pendente > eco do host. Os botões ±10s partem
  // dela, senão toques rápidos seguidos brigam com a posição defasada do host.
  const displayedPositionSeconds =
    dragPercent !== null ? durationSeconds * dragPercent : pendingSeekTarget ?? positionSeconds;
  const seekPercent =
    dragPercent !== null
      ? dragPercent * 100
      : durationSeconds > 0
        ? Math.max(0, Math.min(100, (displayedPositionSeconds / durationSeconds) * 100))
        : 0;

  const availableSubtitles = [{ lang: 'off', label: 'Desligado' }, ...(hostState.availableSubs || [])];
  const availableAudios = hostState.availableAudios || [];
  const preferredSubtitle = state.userPrefs.subLang && state.userPrefs.subLang !== 'off' ? state.userPrefs.subLang : null;
  const hostSubtitle = hostState.subtitle && hostState.subtitle !== 'off' ? hostState.subtitle : null;
  const subtitleSelectValue =
    hostSubtitle || (preferredSubtitle && availableSubtitles.some((subtitle) => subtitle.lang === preferredSubtitle) ? preferredSubtitle : 'off');
  const preferredAudio = state.userPrefs.audioLang || '';
  const audioSelectValue =
    hostState.audio ||
    (preferredAudio && availableAudios.some((audio) => audio.lang === preferredAudio) ? preferredAudio : availableAudios[0]?.lang || '');

  // pendente (local não-ecoado) SEMPRE vence o hostState — evita o slider "saltar de volta"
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
      <div
        key={item.key}
        className={'rc-cat-row' + (watched ? ' watched' : '')}
        onClick={() => {
          if (isSeries) setEpisodeListItem(item);
          else openItemOnHost(item.key, item.episodes[0]?.url);
        }}
      >
        <div className="rc-cat-row-poster-wrap">
          <RcPosterImg src={item.poster} className="rc-cat-row-poster" placeholderClassName="rc-cat-row-poster-ph" />
          {watched && (
            <div className="rc-row-watched" title="Assistido">
              <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5">
                <path d="M20 6 9 17l-5-5" />
              </svg>
            </div>
          )}
          {progress && (
            <div className="rc-row-prog">
              <div className="rc-row-prog-fill" style={{ width: `${(progressRatio * 100).toFixed(1)}%` }} />
            </div>
          )}
        </div>
        <div className="rc-cat-row-text">
          <span className="rc-cat-row-title">{item.pt_title || item.title}</span>
          {metaLine && <span className={'rc-cat-row-meta' + (watched ? ' watched' : '')}>{metaLine}</span>}
        </div>
        <span className="rc-cat-row-sub">{isSeries ? `${item.episodes.length} ep ›` : '›'}</span>
      </div>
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

  return (
    <div
      className={'rc-overlay' + (open ? ' open' : '')}
      id="rcOverlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) closeOverlay();
      }}
    >
      <div className="rc-modal">
        {/* Tela 1: lista de sessões */}
        <div className={'rc-view' + (screen === 1 ? ' active' : '')} id="rcScreen1">
          <div className="rc-header">
            <span style={{ fontFamily: "'Bebas Neue',sans-serif", fontSize: '1.1rem', color: 'var(--accent)', letterSpacing: 2, flex: 1 }}>
              VAULT
            </span>
            <span className={'ws-status-dot' + (remoteControlState.socketConnected ? ' connected' : '')} id="wsStatusDot" />
            <span id="wsStatusText" style={{ fontSize: '0.7rem', color: 'var(--muted)', marginRight: '0.4rem' }}>
              {remoteControlState.socketConnected ? 'Conectado' : 'Desconectado'}
            </span>
            <button className="rc-close-btn" id="rcClose" onClick={closeOverlay}>
              ✕
            </button>
          </div>
          <div className="rc-section-label">Dispositivos ativos</div>
          <div className="rc-sessions-list" id="rcSessionsList">
            {sessionsError && !sessions?.length && <div className="admin-empty">Erro ao carregar</div>}
            {!sessionsError && sessions === null && <div className="admin-empty">Carregando...</div>}
            {sessions !== null && !sessions.length && (
              <div className="admin-empty">
                Nenhuma outra sessão ativa.
                <br />
                Abra o VAULT em outro dispositivo.
              </div>
            )}
            {(sessions || []).map((session) => {
              const isConnected = remoteControlState.connectedTo === session.sessionId;
              return (
                <div key={session.sessionId} className={'rc-session-card' + (session.playing ? ' playing' : '')}>
                  <div className={'rc-session-dot ' + (session.playing ? 'playing' : 'online')} />
                  <div className="rc-session-info">
                    <div className="rc-session-name">{session.deviceHint}</div>
                    <div className="rc-session-sub">
                      {session.playing ? 'Reproduzindo agora' : `Ocioso · ${formatTimeAgo(session.lastSeen)}`}
                    </div>
                  </div>
                  <button
                    className={'rc-connect-btn' + (isConnected || session.playing ? '' : ' outline')}
                    disabled={connectingSessionId === session.sessionId}
                    onClick={() => {
                      setDeviceName(session.deviceHint);
                      if (isConnected) {
                        if (remoteControlState.hostState.item_key || remoteControlState.hostState.playing) openControllerScreen();
                        else openSelectScreen();
                        return;
                      }
                      setConnectingSessionId(session.sessionId);
                      requestConnectToHost(session.sessionId, (connected) => {
                        if (!connected) setConnectingSessionId(null);
                      });
                    }}
                  >
                    {connectingSessionId === session.sessionId ? '...' : isConnected ? 'Conectado ✓' : 'Conectar'}
                  </button>
                </div>
              );
            })}
          </div>
          <div style={{ padding: '0.75rem 1rem', color: 'var(--muted)', fontSize: '0.72rem', textAlign: 'center', flexShrink: 0 }}>
            Abra o VAULT em outro dispositivo com o mesmo login para controlar remotamente
          </div>
        </div>

        {/* Tela 2: seleção de vídeo */}
        <div className={'rc-view' + (screen === 2 ? ' active' : '')} id="rcScreen2">
          <div className="rc-header">
            <button
              className="rc-back-btn"
              id="rcSelectBack"
              onClick={() => {
                if (remoteControlState.connectedTo && (hostState.item_key || hostState.playing)) openControllerScreen();
                else openSessionsScreen();
              }}
            >
              ←
            </button>
            <span className="rc-header-title" id="rcSelectTitle">
              {deviceName ? `Selecionar vídeo — ${deviceName}` : 'Selecionar vídeo'}
            </span>
          </div>
          {(hostState.item_key || hostState.playing) && (
            <div className="rc-now-bar" id="rcNowBar">
              {hostState.item_poster && (
                <img
                  key={hostState.item_poster}
                  className="rc-now-thumb"
                  id="rcNowThumb"
                  src={hostState.item_poster}
                  alt=""
                  onError={(event) => {
                    event.currentTarget.style.display = 'none';
                  }}
                />
              )}
              <div className="rc-now-info">
                <div className="rc-now-title">Reproduzindo agora</div>
                <div className="rc-now-sub" id="rcNowSub">
                  {hostState.episode_name
                    ? hostState.episode_name + (positionSeconds > 0 ? ' · ' + formatClockTime(positionSeconds) : '')
                    : '—'}
                </div>
              </div>
              <button
                className="rc-connect-btn outline"
                style={{ fontSize: '0.72rem', padding: '0.25rem 0.6rem' }}
                id="rcNowBackBtn"
                onClick={openControllerScreen}
              >
                Voltar
              </button>
            </div>
          )}
          <div className="rc-search-wrap">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.35-4.35" />
            </svg>
            <input
              type="text"
              id="rcSearch"
              placeholder="Buscar..."
              spellCheck={false}
              value={selectSearch}
              onChange={(event) => setSelectSearch(event.target.value)}
            />
          </div>
          <div className="rc-select-body" id="rcSelectBody">
            {!episodeListItem && !searchQuery && continueWatchingEntries.length > 0 && (
              <>
                <div className="rc-section-label">Continuar assistindo</div>
                <div className="rc-cw-row">
                  {continueWatchingEntries.map((entry) => {
                    const item = state.libraryByKey[entry.item_key];
                    const ratio = entry.duration > 0 ? Math.min(1, entry.position / entry.duration) : 0;
                    const isSeries = (item?.episodes.length || 0) > 1;
                    return (
                      <div
                        key={entry.episode_url}
                        className="rc-cw-card"
                        onClick={() => openItemOnHost(entry.item_key, entry.episode_url, entry.position)}
                      >
                        <div className="rc-cw-poster-wrap">
                          <RcPosterImg
                            src={item?.poster || entry.item_poster}
                            className="rc-cw-poster"
                            placeholderClassName="rc-cw-poster-ph"
                          />
                          <div className="rc-cw-play">
                            <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor">
                              <path d="M8 5v14l11-7z" />
                            </svg>
                          </div>
                          <div className="rc-cw-prog">
                            <div className="rc-cw-prog-fill" style={{ width: `${(ratio * 100).toFixed(1)}%` }} />
                          </div>
                        </div>
                        <div className="rc-cw-title">{item ? item.pt_title || item.title : entry.item_title}</div>
                        <div className="rc-cw-sub">
                          {isSeries && entry.episode_name
                            ? entry.episode_name
                            : `${formatPlaybackTime(entry.duration - entry.position)} restantes`}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="rc-section-label">Biblioteca</div>
              </>
            )}
            {!episodeListItem && (
              <div className="rc-lib-grid" id="rcLibGrid">
                {searchQuery ? (
                  flatSearchResults.length ? (
                    flatSearchResults.map(renderLibraryRow)
                  ) : (
                    <div className="admin-empty">Nenhum resultado</div>
                  )
                ) : (
                  state.categories.map(({ type, label }) => {
                    const items = (state.library[type] || [])
                      .slice()
                      .sort((a, b) => (a.pt_title || a.title).localeCompare(b.pt_title || b.title, 'pt'));
                    if (!items.length) return null;
                    const isOpen = openCategories.has(type);
                    return (
                      <div key={type}>
                        <div
                          className={'rc-cat-hdr' + (isOpen ? ' open' : '')}
                          onClick={() =>
                            setOpenCategories((current) => {
                              const next = new Set(current);
                              if (next.has(type)) next.delete(type);
                              else next.add(type);
                              return next;
                            })
                          }
                        >
                          <span className="rc-cat-arrow">▶</span>
                          <span>{label}</span>
                          <span className="rc-cat-count">{items.length}</span>
                        </div>
                        <div className="rc-cat-items" style={isOpen ? { display: 'block' } : undefined}>
                          {items.map(renderLibraryRow)}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}
            {episodeListItem && (
              <div className="rc-ep-list" id="rcEpList" style={{ display: 'block' }}>
                <div className="rc-ep-back" onClick={() => setEpisodeListItem(null)}>
                  ← <span style={{ marginLeft: '0.3rem' }}>{episodeListItem.pt_title || episodeListItem.title}</span>
                </div>
                {Object.entries(episodesBySeason).map(([seasonKey, episodes]) => (
                  <div key={seasonKey || '_flat'}>
                    {seasonKey && <div className="rc-ep-season">{seasonKey}</div>}
                    {episodes.map((episode) => {
                      const episodeWatched = isEpisodeWatched(episode.url);
                      const saved = state.progressCache[episode.url];
                      const episodeRatio = !episodeWatched && saved && saved.duration > 0 ? saved.position / saved.duration : 0;
                      const inProgress = episodeRatio > 0.03 && episodeRatio < RESUME_MAX_RATIO;
                      return (
                        <div
                          key={episode.url}
                          className={'rc-ep-item' + (episodeWatched ? ' watched' : '')}
                          onClick={() => openItemOnHost(episodeListItem.key, episode.url)}
                        >
                          <div className="rc-ep-item-main">
                            <span className="rc-ep-item-name">{episode.name}</span>
                            {episodeWatched && (
                              <svg className="rc-ep-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                                <path d="M20 6 9 17l-5-5" />
                              </svg>
                            )}
                            {inProgress && saved && (
                              <span className="rc-ep-item-left">{formatPlaybackTime(saved.duration - saved.position)}</span>
                            )}
                          </div>
                          {inProgress && (
                            <div className="rc-row-prog rc-ep-prog">
                              <div className="rc-row-prog-fill" style={{ width: `${Math.min(100, episodeRatio * 100).toFixed(1)}%` }} />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="rc-footer" />
        </div>

        {/* Tela 3: controller */}
        <div className={'rc-view' + (screen === 3 ? ' active' : '')} id="rcScreen3">
          <div className="rc-header">
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: '0.84rem', fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} id="rcCtrlDevice">
                {deviceName ? `Controlando: ${deviceName}` : 'Controlando'}
              </div>
              <div style={{ fontSize: '0.7rem', color: 'var(--muted)' }} id="rcCtrlStatus">
                {hostState.playing && <span className="rc-dot-live" id="rcCtrlLive" />}
                <span id="rcCtrlStatusText">{hostState.playing ? 'Reproduzindo agora' : 'Parado'}</span>
              </div>
            </div>
            <button className="rc-close-btn" id="rcCtrlClose" onClick={closeOverlay}>
              ✕
            </button>
          </div>
          <div className={'rc-ctrl-body' + (isLoading ? ' rc-loading' : '')}>
            <div className="rc-ctrl-info">
              {hostState.item_poster && (
                <img
                  key={hostState.item_poster}
                  className="rc-ctrl-thumb"
                  id="rcCtrlThumb"
                  src={hostState.item_poster}
                  alt=""
                  onError={(event) => {
                    event.currentTarget.style.display = 'none';
                  }}
                />
              )}
              <div className="rc-ctrl-text">
                <div className="rc-ctrl-title" id="rcCtrlTitle">
                  {hostState.episode_name || hostState.item_key || '—'}
                </div>
                <div className="rc-ctrl-sub" id="rcCtrlSub">
                  {hostState.item_key ? hostState.item_key.split(':')[0].toUpperCase() : ''}
                </div>
              </div>
            </div>
            <div className={'rc-ctrl-loading' + (isLoading ? ' active' : '')} id="rcCtrlLoading">
              <div className="spinner" style={{ width: 14, height: 14, borderWidth: 2 }} />
              Carregando...
            </div>
            <div className="rc-seek-wrap">
              <div
                className="rc-seekbar"
                id="rcSeekBar"
                ref={seekBarRef}
                onPointerDown={(event) => {
                  if (remoteControlState.role !== 'controller') return;
                  seekDragging.current = true;
                  remoteControlState.seekDragging = true;
                  seekBarRef.current?.setPointerCapture(event.pointerId);
                  setDragPercent(percentFromPointer(event));
                  event.preventDefault();
                }}
                onPointerMove={(event) => {
                  if (!seekDragging.current) return;
                  setDragPercent(percentFromPointer(event));
                }}
                onPointerUp={(event) => {
                  if (!seekDragging.current) return;
                  seekDragging.current = false;
                  remoteControlState.seekDragging = false;
                  const percent = percentFromPointer(event);
                  setDragPercent(null);
                  sendSeekOptimistic(durationSeconds * percent);
                }}
                onPointerCancel={() => {
                  seekDragging.current = false;
                  remoteControlState.seekDragging = false;
                  setDragPercent(null);
                }}
              >
                <div className="rc-seekbar-fill" id="rcSeekFill" style={{ width: `${seekPercent.toFixed(2)}%` }} />
                <div className="rc-seekbar-thumb" id="rcSeekThumb" style={{ left: `${seekPercent.toFixed(2)}%` }} />
              </div>
              <div className="rc-seek-times">
                <span id="rcSeekCurrent">{formatClockTime(displayedPositionSeconds)}</span>
                <span id="rcSeekDuration">{formatClockTime(durationSeconds)}</span>
              </div>
            </div>
            <div className="rc-ctrl-btns">
              <div className="rc-btn" id="rcBtn10Back" onClick={() => sendSeekOptimistic(displayedPositionSeconds - 10)}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M11.99 5V1l-5 5 5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6h-2c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z" />
                  <text x="12" y="15.5" textAnchor="middle" fontSize="4.5" fontFamily="sans-serif" fill="currentColor">10</text>
                </svg>
                <span className="rc-btn-label">-10s</span>
              </div>
              <div
                className={'rc-btn' + (hostState.playing ? ' primary' : '')}
                id="rcBtnPlayPause"
                onClick={() => sendRemoteCommand(hostState.playing ? 'pause' : 'play')}
              >
                <span id="rcPlayPauseIcon">
                  {hostState.playing ? (
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                    </svg>
                  ) : (
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M8 5v14l11-7z" />
                    </svg>
                  )}
                </span>
                <span className="rc-btn-label" id="rcPlayPauseLabel">
                  {hostState.playing ? 'Pausar' : 'Retomar'}
                </span>
              </div>
              <div className="rc-btn" id="rcBtn10Fwd" onClick={() => sendSeekOptimistic(displayedPositionSeconds + 10)}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12.01 5V1l5 5-5 5V7c-3.31 0-6 2.69-6 6s2.69 6 6 6 6-2.69 6-6h2c0 4.42-3.58 8-8 8s-8-3.58-8-8 3.58-8 8-8z" />
                  <text x="12" y="15.5" textAnchor="middle" fontSize="4.5" fontFamily="sans-serif" fill="currentColor">10</text>
                </svg>
                <span className="rc-btn-label">+10s</span>
              </div>
              <div className="rc-btn" id="rcBtnSelectVideo" onClick={openSelectScreen}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M4 8h4V4H4v4zm6 12h4v-4h-4v4zm-6 0h4v-4H4v4zm0-6h4v-4H4v4zm6 0h4v-4h-4v4zm6-10v4h4V4h-4zm-6 4h4V4h-4v4zm6 6h4v-4h-4v4zm0 6h4v-4h-4v4z" />
                </svg>
                <span className="rc-btn-label">Trocar vídeo</span>
              </div>
            </div>
            <div className="rc-ctrl-btns-secondary">
              <div
                className="rc-btn"
                id="rcBtnFullscreen"
                onClick={() => sendRemoteCommand(hostState.fullscreen ? 'exit_fullscreen' : 'fullscreen', {})}
              >
                <span id="rcFullscreenIcon">
                  {hostState.fullscreen ? (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z" />
                    </svg>
                  ) : (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z" />
                    </svg>
                  )}
                </span>
                <span className="rc-btn-label" id="rcFullscreenLabel">
                  {hostState.fullscreen ? 'Sair tela cheia' : 'Tela cheia'}
                </span>
              </div>
              <div
                className="rc-btn"
                id="rcBtnCloseVideo"
                onClick={async () => {
                  sendRemoteCommand('close_player', {});
                  await Promise.all([loadProgress(), loadContinueWatching(), loadPreferencesFromServer()]);
                  state.notify();
                  openSelectScreen();
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
                <span className="rc-btn-label">Fechar vídeo</span>
              </div>
            </div>
            <div className="rc-vol-wrap">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" className="rc-vol-icon">
                <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z" />
              </svg>
              <input
                type="range"
                className="rc-vol-slider"
                id="rcVolSlider"
                min={0}
                max={100}
                defaultValue={100}
                onInput={(event) => {
                  const volumePercent = Number((event.target as HTMLInputElement).value);
                  const label = document.getElementById('rcVolLabel');
                  if (label) label.textContent = String(volumePercent);
                  if (volumeDebounce.current) clearTimeout(volumeDebounce.current);
                  volumeDebounce.current = setTimeout(
                    () => sendRemoteCommand('set_volume', { volume: volumePercent / 100 }),
                    VOLUME_DEBOUNCE_MS,
                  );
                }}
              />
              <span className="rc-vol-label" id="rcVolLabel">
                100
              </span>
            </div>
            <div className="rc-extra-row">
              <div className="rc-select-wrap">
                <span className="rc-select-label">Legenda</span>
                <select
                  className="rc-select"
                  id="rcCCSelect"
                  value={subtitleSelectValue}
                  onChange={(event) => {
                    sendRemoteCommand('set_subtitle', { lang: event.target.value });
                    persistRemoteSubtitleChoice(event.target.value);
                  }}
                >
                  {availableSubtitles.map((subtitle) => (
                    <option key={subtitle.lang} value={subtitle.lang}>
                      {subtitle.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="rc-select-wrap">
                <span className="rc-select-label">Áudio</span>
                <select
                  className="rc-select"
                  id="rcAudioSelect"
                  disabled={availableAudios.length < 2}
                  value={audioSelectValue}
                  onChange={(event) => {
                    sendRemoteCommand('set_audio', { lang: event.target.value });
                    persistRemoteAudioChoice(event.target.value);
                  }}
                >
                  {availableAudios.length ? (
                    availableAudios.map((audio) => (
                      <option key={audio.lang} value={audio.lang}>
                        {audio.label}
                      </option>
                    ))
                  ) : (
                    <option value="">Padrão</option>
                  )}
                </select>
              </div>
            </div>
            <div className="rc-sub-cfg">
              <div className={'rc-sub-cfg-hdr' + (subConfigOpen ? ' open' : '')} id="rcSubCfgHdr" onClick={() => setSubConfigOpen(!subConfigOpen)}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
                Configurações de legenda
                <span className="rc-sub-cfg-arrow">›</span>
              </div>
              <div className="rc-sub-cfg-body" style={subConfigOpen ? { display: 'block' } : undefined}>
                <div className="rc-sub-cfg-srow">
                  <div className="rc-sub-cfg-lbl">Cor</div>
                  <div className="rc-sub-color-picks" id="rcSubColors">
                    {SUBTITLE_COLORS.map(([colorValue]) => (
                      <button
                        key={colorValue}
                        className={'color-pick' + (subColor === colorValue ? ' active' : '')}
                        style={{ background: colorValue }}
                        data-color={colorValue}
                        onClick={() => queueSubConfig({ subColor: colorValue }, true)}
                      />
                    ))}
                  </div>
                </div>
                <div className="rc-sub-cfg-srow">
                  <div className="rc-sub-cfg-lbl">
                    Tamanho <span id="rcSubSzVal">{Number(subSize).toFixed(1)}x</span>
                  </div>
                  <input
                    type="range"
                    className="rc-sub-cfg-slider"
                    id="rcSubSzSlider"
                    min={0.8}
                    max={3.5}
                    step={0.1}
                    value={subSize}
                    onChange={(event) => queueSubConfig({ subSize: parseFloat(event.target.value) })}
                  />
                </div>
                <div className="rc-sub-cfg-srow">
                  <div className="rc-sub-cfg-lbl">
                    Posição <small>↑ cima · baixo ↓</small>
                  </div>
                  <input
                    type="range"
                    className="rc-sub-cfg-slider"
                    id="rcSubPosSlider"
                    min={10}
                    max={92}
                    step={2}
                    value={subPosition}
                    onChange={(event) => queueSubConfig({ subPos: parseInt(event.target.value) })}
                  />
                </div>
              </div>
            </div>
            <button
              className="rc-disc-btn"
              id="rcBtnDisconnect"
              onClick={() => {
                disconnectFromHost();
                closeOverlay();
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
                <line x1="12" y1="2" x2="12" y2="12" />
              </svg>
              Desconectar
            </button>
          </div>
          <div className="rc-footer" />
        </div>
      </div>
    </div>
  );
}
