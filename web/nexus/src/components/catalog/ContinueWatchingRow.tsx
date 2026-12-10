'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CONTINUE_WATCHING_HOLD_MS } from '@/constants/playback';
import { playerController } from '@/controllers/playerBridge';
import { removeFromContinueWatching } from '@/controllers/progressController';
import { useVaultState } from '@/hooks/useVaultState';
import { vaultAppState, type ContinueWatchingEntry } from '@/models/vaultAppState';
import { confirmDialog } from '@/utils/confirmDialog';
import { displayTitleOf, formatPlaybackTime } from '@/utils/formatters';

const SWIPE_CANCEL_THRESHOLD_PX = 8;
// Quanto cada toque nas setas anda, em fração da largura visível da fileira
const ARROW_SCROLL_FRACTION = 0.8;

interface ContinueWatchingCardElement extends HTMLDivElement {
  _cwOpen?: () => void;
  _cwConfirmDelete?: () => Promise<void>;
}

function continueWatchingEpisodeTag(entry: ContinueWatchingEntry): string {
  const item = vaultAppState.libraryByKey[entry.item_key];
  if (!item || item.episodes.length <= 1) return '';
  const episodeIndex = item.episodes.findIndex((episode) => episode.url === entry.episode_url);
  if (episodeIndex < 0) return '';
  const episode = item.episodes[episodeIndex];
  if (episode.season) {
    const seasonNumber = String(episode.season).replace(/\D/g, '') || episode.season;
    const seasonEpisodes = item.episodes.filter((candidate) => candidate.season === episode.season);
    const positionInSeason = seasonEpisodes.findIndex((candidate) => candidate.url === entry.episode_url) + 1;
    return `T${seasonNumber} · EP ${positionInSeason}`;
  }
  return `EP ${episodeIndex + 1}`;
}

function continueWatchingEpisodeName(entry: ContinueWatchingEntry): string {
  const item = vaultAppState.libraryByKey[entry.item_key];
  if (!item || item.episodes.length <= 1) return '';
  const episodeIndex = item.episodes.findIndex((episode) => episode.url === entry.episode_url);
  if (episodeIndex >= 0) {
    const episode = item.episodes[episodeIndex];
    return episode.tmdb_name || episode.name || entry.episode_name || '';
  }
  return entry.episode_name || '';
}

function ContinueWatchingCard({ entry }: { entry: ContinueWatchingEntry }) {
  const state = useVaultState();
  const [removing, setRemoving] = useState(false);
  const [collapsing, setCollapsing] = useState(false);
  const cardRef = useRef<ContinueWatchingCardElement>(null);
  const pointerStartX = useRef<number | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heldRef = useRef(false);

  const item = state.libraryByKey[entry.item_key];
  const progressRatio = entry.duration > 0 ? Math.min(1, entry.position / entry.duration) : 0;
  const backdropSrc = item?.backdrop || null;
  const posterSrc = item?.poster || entry.item_poster || null;
  const imageSrc = backdropSrc || posterSrc;
  const cardTitle = displayTitleOf(item || { title: entry.item_title, pt_title: entry.item_title });
  const episodeTag = continueWatchingEpisodeTag(entry);
  const episodeName = continueWatchingEpisodeName(entry);

  function openFromContinueWatching() {
    const libraryItem = state.libraryByKey[entry.item_key];
    if (libraryItem) playerController()?.openPlayer(libraryItem, { episodeUrl: entry.episode_url, position: entry.position });
  }

  async function deleteEntryWithAnimation() {
    const removed = await removeFromContinueWatching(entry.item_key, entry.episode_url);
    if (!removed) return;
    setRemoving(true);
  }

  async function confirmDelete() {
    if (await confirmDialog({ title: 'Remover de Continuar Assistindo?', text: cardTitle, confirmText: 'Remover', danger: true })) {
      await deleteEntryWithAnimation();
    }
  }

  const registerTvNavHandlers = (element: ContinueWatchingCardElement | null) => {
    (cardRef as React.MutableRefObject<ContinueWatchingCardElement | null>).current = element;
    if (element) {
      element._cwOpen = openFromContinueWatching;
      element._cwConfirmDelete = confirmDelete;
    }
  };

  const cancelHold = () => {
    if (holdTimer.current) clearTimeout(holdTimer.current);
  };

  return (
    <div
      ref={registerTvNavHandlers}
      className={'cw-card' + (removing ? ' cw-removing' : '')}
      style={
        collapsing
          ? { transition: 'width 0.25s ease, margin 0.25s ease', overflow: 'hidden', width: 0, minWidth: 0, margin: 0 }
          : undefined
      }
      onAnimationEnd={() => {
        if (!removing) return;
        setCollapsing(true);
        setTimeout(() => {
          state.notify();
        }, 260);
      }}
      onPointerDown={(event) => {
        if ((event.target as HTMLElement).closest('.cw-del')) return; // a lixeira cuida de si mesma
        pointerStartX.current = event.clientX;
        heldRef.current = false;
        cancelHold();
        holdTimer.current = setTimeout(() => {
          heldRef.current = true;
          void confirmDelete();
        }, CONTINUE_WATCHING_HOLD_MS);
      }}
      onPointerUp={cancelHold}
      onPointerCancel={cancelHold}
      onPointerLeave={cancelHold}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('.cw-del')) return;
        if (heldRef.current) {
          heldRef.current = false;
          return; // foi long-press → não abre o vídeo
        }
        // Distingue tap de swipe: só abre o player se não arrastou horizontalmente
        if (pointerStartX.current !== null && Math.abs(event.clientX - pointerStartX.current) > SWIPE_CANCEL_THRESHOLD_PX) {
          pointerStartX.current = null;
          return;
        }
        pointerStartX.current = null;
        openFromContinueWatching();
      }}
    >
      <div className="cw-poster-wrap">
        {imageSrc ? (
          <img
            className="cw-poster"
            src={imageSrc}
            alt={entry.item_title}
            loading="lazy"
            onError={(event) => {
              const image = event.currentTarget;
              if (posterSrc && image.src !== posterSrc && backdropSrc) image.src = posterSrc;
              else image.style.display = 'none';
            }}
          />
        ) : (
          <div className="cw-poster" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--muted)' }}>
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
              <rect x="2" y="2" width="20" height="20" rx="2" />
            </svg>
          </div>
        )}
        <button
          className="cw-del"
          title="Remover e limpar progresso"
          onClick={(event) => {
            event.stopPropagation();
            void deleteEntryWithAnimation();
          }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6h14z" />
          </svg>
        </button>
        <div className="cw-prog">
          <div className="cw-prog-fill" style={{ width: `${(progressRatio * 100).toFixed(1)}%` }} />
        </div>
      </div>
      <div className="cw-info">
        <div className="cw-title">{cardTitle}</div>
        {episodeTag && <div className="cw-ep-tag">{episodeTag}</div>}
        {episodeName && <div className="cw-ep-name">{episodeName}</div>}
        <div className="cw-time">{formatPlaybackTime(entry.duration - entry.position)} restantes</div>
      </div>
    </div>
  );
}

// Setas de rolagem: só ficam visíveis no PWA do iPhone (html.ios-pwa, ver globals.css)
export default function ContinueWatchingRow({ entries }: { entries: ContinueWatchingEntry[] }) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateArrows = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    setCanScrollLeft(row.scrollLeft > 4);
    setCanScrollRight(row.scrollLeft + row.clientWidth < row.scrollWidth - 4);
  }, []);

  useEffect(() => {
    updateArrows();
    window.addEventListener('resize', updateArrows);
    return () => window.removeEventListener('resize', updateArrows);
  }, [entries, updateArrows]);

  const scrollRow = (direction: -1 | 1) => {
    const row = rowRef.current;
    if (row) row.scrollBy({ left: direction * row.clientWidth * ARROW_SCROLL_FRACTION, behavior: 'smooth' });
  };

  return (
    <div className="cw-row-wrap">
      <button
        className="cw-arrow cw-arrow-left"
        aria-label="Anterior"
        hidden={!canScrollLeft}
        onClick={() => scrollRow(-1)}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <path d="M15 18l-6-6 6-6" />
        </svg>
      </button>
      <div className="cw-row" ref={rowRef} onScroll={updateArrows}>
        {entries.map((entry) => (
          <ContinueWatchingCard key={entry.episode_url} entry={entry} />
        ))}
      </div>
      <button
        className="cw-arrow cw-arrow-right"
        aria-label="Próximo"
        hidden={!canScrollRight}
        onClick={() => scrollRow(1)}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <path d="M9 18l6-6-6-6" />
        </svg>
      </button>
    </div>
  );
}
