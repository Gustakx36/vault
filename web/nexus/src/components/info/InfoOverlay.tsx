'use client';

import { useEffect, useMemo, useState } from 'react';
import { RESUME_MAX_RATIO } from '@/constants/playback';
import { bestProgressOf, firstUnwatchedEpisodeOf, loadContinueWatching } from '@/controllers/libraryController';
import { playerController, registerOpenInfoHandler } from '@/controllers/playerBridge';
import {
  autoCompletePreviousEpisodes,
  isEpisodeWatched,
  setEpisodesWatched,
  toggleEpisodeWatched,
} from '@/controllers/progressController';
import { useVaultState } from '@/hooks/useVaultState';
import { apiFetch } from '@/services/apiClient';
import { loadMediaPreview, type MediaPreviewInfo } from '@/services/mediaPreviewService';
import { displayTitleOf, episodeCountSummary, episodeNumberOf, formatRuntime, languageLabel } from '@/utils/formatters';
import { parseMediaTags, previewToTags, type ParsedMediaTags } from '@/utils/mediaTags';
import { lockScroll, unlockScroll } from '@/utils/scrollLock';
import type { LibraryDisplayItem, LibraryEpisode } from '@/models/vaultAppState';

const INFO_TYPE_LABELS: Record<string, string> = { filme: 'Filme', anime: 'Anime', serie: 'Série' };

// Detalhes por episódio vindos do banco (nome/sinopse/still cacheado no storage)
type EpisodeDetail = { name: string | null; overview: string | null; still: string | null };
type EpisodeDetailsByUrl = Record<string, EpisodeDetail>;

// Rótulos de legenda ("Leg PT") viram nomes de idioma ("Português") na grade de fatos
function subtitleNamesOf(langTags: ParsedMediaTags | null): string | null {
  if (!langTags || langTags.legendas.length === 0) return null;
  const names = langTags.legendas.map((label) => {
    const match = label.match(/^leg\s+(.+)$/i);
    return match ? languageLabel(match[1]) || match[1] : label;
  });
  return [...new Set(names)].join(', ');
}

function InfoFactsGrid({ facts, className }: { facts: InfoFact[]; className?: string }) {
  if (facts.length === 0) return null;
  return (
    <div className={'info-facts' + (className ? ' ' + className : '')} id="infoFacts">
      {facts.map((fact) => (
        <div key={fact.key} className="info-fact">
          <div className="info-fact-icon">{fact.icon}</div>
          <div className="info-fact-text">
            <div className="info-fact-label">{fact.label}</div>
            <div className="info-fact-value">{fact.value}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

interface InfoFact {
  key: string;
  label: string;
  value: string;
  icon: React.ReactNode;
}

function WatchedMarkIcon({ done, size }: { done: boolean; size: number }) {
  return done ? (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="9" />
      <path d="M15 9l-6 6M9 9l6 6" />
    </svg>
  ) : (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12l3 3 5-6" />
    </svg>
  );
}

function SeasonMarkButton({
  item,
  episodes,
  noun,
}: {
  item: LibraryDisplayItem;
  episodes: LibraryEpisode[];
  noun: string;
}) {
  const state = useVaultState();
  const allDone = episodes.length > 0 && episodes.every((episode) => isEpisodeWatched(episode.url));
  return (
    <button
      className="ep-mark season-mark"
      title={allDone ? `Marcar ${noun} como não vista` : `Marcar ${noun} como vista`}
      onClick={async (event) => {
        event.stopPropagation();
        if (await setEpisodesWatched(item, episodes, !allDone)) state.notify();
      }}
    >
      <WatchedMarkIcon done={allDone} size={15} />
    </button>
  );
}

// ── Lista de episódios (só ela rola): still + nome + sinopse ────────────────────
function SeriesEpisodeList({
  item,
  episodes,
  details,
  onPlayEpisode,
}: {
  item: LibraryDisplayItem;
  episodes: LibraryEpisode[];
  details: EpisodeDetailsByUrl;
  onPlayEpisode: (episode: LibraryEpisode) => void;
}) {
  const state = useVaultState();
  return (
    <div className="sr-eps">
      {episodes.map((episode, index) => {
        const detail = details[episode.url];
        const progress = state.progressCache[episode.url];
        const ratio = progress && progress.duration > 0 ? Math.min(progress.position / progress.duration, 1) : 0;
        const done = isEpisodeWatched(episode.url);
        return (
          <div
            key={episode.url}
            className={'sr-ep' + (done ? ' watched' : '')}
            onClick={() => onPlayEpisode(episode)}
          >
            {detail?.still ? (
              <img className="sr-ep-thumb" src={detail.still} alt="" loading="lazy" decoding="async" />
            ) : (
              <div className="sr-ep-thumb sr-ep-thumb-ph" />
            )}
            <div className="sr-ep-body">
              <div className="sr-ep-title">
                <span className="sr-ep-num">{episodeNumberOf(episode, index + 1)}</span>
                <span className="sr-ep-name">{detail?.name || episode.tmdb_name || episode.name}</span>
              </div>
              {detail?.overview && <div className="sr-ep-ov">{detail.overview}</div>}
              {ratio > 0 && (
                <div className="sr-ep-prog">
                  <div className="sr-ep-prog-fill" style={{ width: `${Math.round(ratio * 100)}%` }} />
                </div>
              )}
            </div>
            <button
              className="ep-mark"
              title={done ? 'Marcar como não visto' : 'Marcar como visto'}
              onClick={async (event) => {
                event.stopPropagation();
                if (await toggleEpisodeWatched(item, episode)) state.notify();
              }}
            >
              <WatchedMarkIcon done={done} size={14} />
            </button>
            <svg className="sr-ep-play" width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          </div>
        );
      })}
    </div>
  );
}

export default function InfoOverlay() {
  const state = useVaultState();
  const [item, setItem] = useState<LibraryDisplayItem | null>(null);
  const [open, setOpen] = useState(false);
  const [probedPreview, setProbedPreview] = useState<MediaPreviewInfo | null>(null);
  const [episodeDetails, setEpisodeDetails] = useState<EpisodeDetailsByUrl>({});
  const [activeSeason, setActiveSeason] = useState<string | null>(null);

  useEffect(() => {
    registerOpenInfoHandler((itemToShow) => {
      setItem(itemToShow);
      setOpen(true);
      setEpisodeDetails({});
      setActiveSeason(null);
      lockScroll();
    });
    return () => registerOpenInfoHandler(null);
  }, []);

  // Sonda ao abrir (cache por item, timeout no serviço): a duração vem sempre
  // daqui; áudio/legenda só quando o item não tem tags no banco.
  useEffect(() => {
    setProbedPreview(null);
    if (open && item) loadMediaPreview(item).then(setProbedPreview);
  }, [open, item]);

  // Séries/animes: nomes + sinopses + stills dos episódios (imagens servidas do storage)
  useEffect(() => {
    if (!open || !item || item.episodes.length <= 1) return;
    let active = true;
    apiFetch(`/api/episodes?key=${encodeURIComponent(item.key)}`)
      .then(async (response) => {
        if (!active || !response?.ok) return;
        const data = (await response.json()) as { episodes: EpisodeDetailsByUrl };
        setEpisodeDetails(data.episodes || {});
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, item]);

  const currentItem = item ? state.libraryByKey[item.key] || item : null;

  // Agrupamento por temporada — a aba ativa define o que a lista mostra
  const seasons = useMemo(() => {
    const grouped: Record<string, LibraryEpisode[]> = {};
    for (const episode of currentItem?.episodes || []) {
      const seasonKey = episode.season || '';
      if (!grouped[seasonKey]) grouped[seasonKey] = [];
      grouped[seasonKey].push(episode);
    }
    return grouped;
  }, [currentItem]);

  const seasonKeys = useMemo(() => Object.keys(seasons).sort(), [seasons]);

  function closeInfo() {
    setOpen(false);
    unlockScroll();
    // Reflete mudanças de visto/não visto feitas na tela de info
    state.notify();
    loadContinueWatching()
      .then(() => state.notify())
      .catch(() => {});
  }

  if (!open || !item || !currentItem) {
    return <div className="info-overlay" id="infoOverlay" />;
  }

  const displayTitle = displayTitleOf(currentItem);
  const originalTitle = currentItem.original_title || currentItem.title;
  const showOriginalTitle =
    !currentItem.use_original_title &&
    Boolean(currentItem.pt_title) &&
    currentItem.pt_title!.toLowerCase() !== originalTitle.toLowerCase();
  const backgroundSrc = currentItem.backdrop || currentItem.poster || '';
  const progress = bestProgressOf(currentItem);
  const unwatchedEpisode = firstUnwatchedEpisodeOf(currentItem);
  const isMultiEpisode = currentItem.episodes.length > 1;
  const typeLabel = INFO_TYPE_LABELS[currentItem.type];

  const metaParts: React.ReactNode[] = [];
  const pushWithDot = (node: React.ReactNode, key: string) => {
    if (metaParts.length) metaParts.push(<span key={`dot-${key}`} className="info-meta-dot">·</span>);
    metaParts.push(node);
  };
  const langTags = parseMediaTags(currentItem.tags) ?? (probedPreview ? previewToTags(probedPreview) : null);

  if (currentItem.year) pushWithDot(<span key="year" className="info-meta-text">{currentItem.year}</span>, 'year');
  if (currentItem.rating) pushWithDot(<span key="rating" className="info-rating">⭐ {currentItem.rating}</span>, 'rating');
  if (typeLabel) pushWithDot(<span key="type" className="info-meta-text">{typeLabel}</span>, 'type');
  if (isMultiEpisode) pushWithDot(<span key="eps" className="info-meta-text">{episodeCountSummary(currentItem)}</span>, 'eps');

  // Grade de fatos: item sem dado não renderiza; sem nenhum, a grade some
  const firstEpisode = currentItem.episodes[0];
  const savedDuration = firstEpisode ? state.progressCache[firstEpisode.url]?.duration : 0;
  const durationSeconds = probedPreview?.durationSeconds ?? (savedDuration > 0 ? savedDuration : null);
  const subtitleNames = subtitleNamesOf(langTags);
  const genreNames = (currentItem.genres || []).join(', ');

  const facts: InfoFact[] = [];
  if (subtitleNames) {
    facts.push({
      key: 'subs',
      label: 'Legendas',
      value: subtitleNames,
      icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="2" y="4" width="20" height="16" rx="2" />
          <path d="M6 15h5M14 15h4" />
        </svg>
      ),
    });
  }
  if (genreNames) {
    facts.push({
      key: 'genre',
      label: 'Gênero',
      value: genreNames,
      icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="2" y="2" width="20" height="20" rx="2" />
          <path d="M7 2v20M17 2v20M2 12h20M2 7h5M2 17h5M17 7h5M17 17h5" />
        </svg>
      ),
    });
  }
  if (durationSeconds) {
    facts.push({
      key: 'duration',
      label: 'Duração',
      value: formatRuntime(durationSeconds) + (isMultiEpisode ? ' /ep' : ''),
      icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="12" cy="12" r="10" />
          <path d="M12 6v6l4 2" />
        </svg>
      ),
    });
  }
  if (langTags?.audiotype) {
    facts.push({
      key: 'audio',
      label: 'Áudio',
      value: langTags.audiotype,
      icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M11 5L6 9H2v6h4l5 4V5z" />
          <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
        </svg>
      ),
    });
  }

  function playEpisodeFromList(episode: LibraryEpisode) {
    const saved = state.progressCache[episode.url];
    const startPosition = saved && saved.duration > 0 && saved.position / saved.duration < RESUME_MAX_RATIO ? saved.position : 0;
    autoCompletePreviousEpisodes(episode, currentItem!);
    closeInfo();
    playerController()?.openPlayer(currentItem!, { episodeUrl: episode.url, position: startPosition });
  }

  const closeButton = (
    <button className="info-close-btn" id="infoCloseBtn" onClick={closeInfo}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
        <path d="M18 6 6 18M6 6l12 12" />
      </svg>
    </button>
  );

  // ── SÉRIE / ANIME: hero + cabeçalho fixo, só a lista de episódios rola,
  //    fatos do vídeo fixos no rodapé ─────────────────────────────────────────────
  if (isMultiEpisode) {
    const multiSeason = seasonKeys.length > 1 || (seasonKeys.length === 1 && seasonKeys[0] !== '');
    const currentSeason = activeSeason !== null && seasons[activeSeason] ? activeSeason : seasonKeys[0] || '';
    const seasonEpisodes = seasons[currentSeason] || [];

    return (
      <div
        className="info-overlay open"
        id="infoOverlay"
        onClick={(event) => {
          if (event.target === event.currentTarget) closeInfo();
        }}
      >
        <div className="sr-modal">
          <div className="sr-hero">
            {backgroundSrc && <img className="sr-hero-img" src={backgroundSrc} alt="" />}
            <div className="sr-hero-fade" />
            {closeButton}
            <div className="sr-hero-titles">
              <h2 className="sr-title">{displayTitle}</h2>
              {showOriginalTitle && <div className="sr-orig">{originalTitle}</div>}
            </div>
          </div>

          <div className="sr-head">
            <div className="info-meta">
              {metaParts}
              {(currentItem.genres || []).map((genre) => (
                <span key={genre} className="info-chip">
                  {genre}
                </span>
              ))}
            </div>
            {currentItem.overview && <p className="sr-overview">{currentItem.overview}</p>}
            <div className="info-actions" id="infoActions">
              {progress && (
                <button
                  className="info-btn info-btn-resume"
                  onClick={() => {
                    closeInfo();
                    playerController()?.openPlayer(currentItem, { episodeUrl: progress.ep.url, position: progress.position });
                  }}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M8 5v14l11-7z" />
                  </svg>{' '}
                  Continuar
                </button>
              )}
              <button
                className="info-btn info-btn-play"
                onClick={() => {
                  const targetEpisode = !progress && unwatchedEpisode ? unwatchedEpisode : currentItem.episodes[0];
                  closeInfo();
                  playerController()?.openPlayer(currentItem, { episodeUrl: targetEpisode.url, position: 0 });
                }}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5v14l11-7z" />
                </svg>{' '}
                {progress
                  ? 'Começar do início'
                  : unwatchedEpisode && unwatchedEpisode !== currentItem.episodes[0]
                    ? `Ep ${currentItem.episodes.indexOf(unwatchedEpisode) + 1}`
                    : 'Assistir'}
              </button>
            </div>
          </div>

          {/* Seleção de temporada — fixa no topo da listagem */}
          <div className="sr-seasons">
            {multiSeason ? (
              seasonKeys.map((seasonKey) => (
                <button
                  key={seasonKey || '_flat'}
                  className={'sr-season' + (seasonKey === currentSeason ? ' active' : '')}
                  onClick={() => setActiveSeason(seasonKey)}
                >
                  {seasonKey || 'Sem temporada'}
                </button>
              ))
            ) : (
              <span className="sr-season-label">Episódios</span>
            )}
            <SeasonMarkButton
              item={currentItem}
              episodes={seasonEpisodes}
              noun={multiSeason && currentSeason ? 'temporada' : 'série'}
            />
          </div>

          <SeriesEpisodeList
            item={currentItem}
            episodes={seasonEpisodes}
            details={episodeDetails}
            onPlayEpisode={playEpisodeFromList}
          />

          {/* Infos do vídeo — fixas no rodapé, fora do scroll dos episódios */}
          <InfoFactsGrid facts={facts} className="sr-facts" />
        </div>
      </div>
    );
  }

  // ── FILME: layout original (pôster + ficha) ─────────────────────────────────
  return (
    <div
      className="info-overlay open"
      id="infoOverlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) closeInfo();
      }}
    >
      <div className="info-modal">
        <div className="info-bg">
          {backgroundSrc && <img id="infoBgImg" className="info-bg-img" src={backgroundSrc} alt="" />}
          <div className="info-bg-fade" />
        </div>
        {closeButton}
        <div className="info-main">
          <div className="info-body">
            <div className="info-img">
              {currentItem.poster ? (
                <img id="infoPosterImg" className="info-poster" src={currentItem.poster} alt="" />
              ) : (
                <div id="infoPosterPh" className="info-poster-ph">
                  <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <rect x="2" y="2" width="20" height="20" rx="2" />
                  </svg>
                </div>
              )}
            </div>
            <div className="info-content">
              <div className="info-pt-title" id="infoPtTitle">
                {displayTitle}
                {currentItem.episodes.length === 1 && (
                <button
                  className="ep-mark info-title-mark"
                  title={isEpisodeWatched(currentItem.episodes[0].url) ? 'Marcar como não visto' : 'Marcar como visto'}
                  onClick={async (event) => {
                    event.stopPropagation();
                    if (await toggleEpisodeWatched(currentItem, currentItem.episodes[0])) state.notify();
                  }}
                >
                  <WatchedMarkIcon done={isEpisodeWatched(currentItem.episodes[0].url)} size={17} />
                </button>
                )}
              </div>
              {showOriginalTitle && (
                <div className="info-orig-title" id="infoOrigTitle">
                  Título original: <strong>{originalTitle}</strong>
                </div>
              )}
              <div className="info-meta" id="infoMeta">
                {metaParts}
                {(currentItem.genres || []).map((genre) => (
                  <span key={genre} className="info-chip">
                    {genre}
                  </span>
                ))}
              </div>
              {currentItem.overview && (
                <div className="info-overview" id="infoOverview">
                  {currentItem.overview}
                </div>
              )}
              <div className="info-actions" id="infoActions">
                {progress && (
                  <button
                    className="info-btn info-btn-resume"
                    onClick={() => {
                      closeInfo();
                      playerController()?.openPlayer(currentItem, { episodeUrl: progress.ep.url, position: progress.position });
                    }}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M8 5v14l11-7z" />
                    </svg>{' '}
                    Continuar
                  </button>
                )}
                <button
                  className="info-btn info-btn-play"
                  onClick={() => {
                    closeInfo();
                    playerController()?.openPlayer(currentItem);
                  }}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M8 5v14l11-7z" />
                  </svg>{' '}
                  {progress ? 'Assistir do início' : 'Assistir'}
                </button>
              </div>
            </div>
          </div>
          <InfoFactsGrid facts={facts} />
        </div>
      </div>
    </div>
  );
}
