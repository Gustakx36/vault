'use client';

import { memo, useRef, useState } from 'react';
import { openInfoOverlay } from '@/controllers/playerBridge';
import { loadMediaPreview, type MediaPreviewInfo } from '@/services/mediaPreviewService';
import { episodeCountSummary, formatRuntime } from '@/utils/formatters';
import { parseMediaTags, previewToTags } from '@/utils/mediaTags';
import type { LibraryDisplayItem } from '@/models/vaultAppState';

// Props derivadas ficam a cargo do CatalogSections: o card NÃO assina o estado global.
// Assim um notify() (progresso, metadado de outro item, etc.) não re-renderiza a grade inteira.
export interface MediaCardProps {
  item: LibraryDisplayItem;
  title: string;
  poster: string | null;
  overview: string | null;
  tags: string | null;
  streamType: string;
  typeLabel: string;
  episodeCount: number;
  watchedEpisodeCount: number;
  progressRatio: number;
  watched: boolean;
}

function previewChips(tagsValue: string | null, episodeCount: number, preview: MediaPreviewInfo | null): React.ReactNode {
  // Tags do banco (script/painel) têm prioridade; senão, cai na sondagem ao vivo
  const tagged = parseMediaTags(tagsValue) ?? (preview ? previewToTags(preview) : null);
  const chips: React.ReactNode[] = [];

  if (preview?.durationSeconds) {
    chips.push(
      <span key="dur" className="chip chip-accent">
        {formatRuntime(preview.durationSeconds)}
        {episodeCount > 1 ? ' /ep' : ''}
      </span>,
    );
  }

  if (tagged?.audio) chips.push(<span key="dub" className="chip">{tagged.audio}</span>);
  for (const label of tagged?.legendas || []) {
    chips.push(<span key={'sub-' + label} className="chip chip-sub">{label}</span>);
  }
  return chips.length > 0 ? <div className="card-expand-chips">{chips}</div> : null;
}

function MediaCard({
  item,
  title,
  poster,
  overview,
  tags,
  streamType,
  typeLabel,
  episodeCount,
  watchedEpisodeCount,
  progressRatio,
  watched,
}: MediaCardProps) {
  const [posterFailed, setPosterFailed] = useState(false);
  const [preview, setPreview] = useState<MediaPreviewInfo | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const probedRef = useRef(false);

  const handleEnter = () => {
    // origem do zoom: cards na borda expandem "para dentro" (como na Netflix).
    // Estilo inline direto no DOM — um setState aqui faria o React reescrever o
    // className e apagar o .tv-focus que o hook de navegação adiciona por fora.
    const card = cardRef.current;
    if (card) {
      const rect = card.getBoundingClientRect();
      const margin = rect.width * 0.3;
      card.style.transformOrigin =
        rect.left < margin ? 'left center' : rect.right > window.innerWidth - margin ? 'right center' : '';
    }
    if (probedRef.current) return;
    probedRef.current = true;
    loadMediaPreview(item).then(setPreview);
  };

  return (
    <div
      ref={cardRef}
      tabIndex={0}
      className={'card' + (watched ? ' watched' : '')}
      data-key={item.key}
      onClick={() => openInfoOverlay(item)}
      onMouseEnter={handleEnter}
      onFocus={handleEnter}
    >
      <div className="card-poster-wrap">
        {poster && !posterFailed && (
          <img
            className="card-poster"
            src={poster}
            alt={title}
            loading="lazy"
            decoding="async"
            onError={() => setPosterFailed(true)}
          />
        )}
        <div className="card-poster-placeholder" style={poster && !posterFailed ? { display: 'none' } : undefined}>
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <rect x="2" y="2" width="20" height="20" rx="2" />
          </svg>
          <span>{title}</span>
        </div>
        {watched && (
          <div className="card-watched" title="Assistido">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </div>
        )}
        {progressRatio > 0 && (
          <div className="card-prog">
            <div className="card-prog-fill" style={{ width: `${(progressRatio * 100).toFixed(1)}%` }} />
          </div>
        )}
      </div>
      <div className="badge">{typeLabel}</div>
      <div className="card-expand">
        <div className="card-expand-title">{title}</div>
        {previewChips(tags, episodeCount, preview)}
        {overview && <div className="card-expand-synopsis">{overview}</div>}
      </div>
      <div className="card-info">
        <div className="card-title">
          <span
            className={'fmt-dot ' + (streamType === 'hls' ? 'fmt-hls' : 'fmt-mp4')}
            title={streamType === 'hls' ? 'HLS' : 'MP4'}
          />
          <span className="card-title-text">{title}</span>
        </div>
        {episodeCount > 1 && watchedEpisodeCount !== episodeCount && (
          <div className="card-meta">
            {episodeCountSummary(item)}{' '}
            {watchedEpisodeCount > 0 && (
              <span className="card-meta-eye">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
                {watchedEpisodeCount}/{episodeCount}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default memo(MediaCard);
