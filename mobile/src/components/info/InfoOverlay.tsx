import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BackHandler,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { COLORS, FONTS, pct } from '../../theme';
import { RESUME_MAX_RATIO } from '../../constants/playback';
import { bestProgressOf, firstUnwatchedEpisodeOf, loadContinueWatching } from '../../controllers/libraryController';
import { playerController, registerOpenInfoHandler } from '../../controllers/playerBridge';
import {
  autoCompletePreviousEpisodes,
  isEpisodeWatched,
  setEpisodesWatched,
  toggleEpisodeWatched,
} from '../../controllers/progressController';
import { useVaultState } from '../../hooks/useVaultState';
import { apiFetch, apiUrl } from '../../services/apiClient';
import { loadMediaPreview, type MediaPreviewInfo } from '../../services/mediaPreviewService';
import { displayTitleOf, episodeCountSummary, formatRuntime, languageLabel } from '../../utils/formatters';
import { parseMediaTags, previewToTags, type ParsedMediaTags } from '../../utils/mediaTags';
import { displayEpisodeNumber } from '../../utils/episodeNumber';
import { registerScrollContainer, setInfoOverlayVisible, useFocusable } from '../../tv/tvNavigation';
import Gradient from '../common/Gradient';
import type { Rect as SpatialRect } from '../../tv/spatial';
import type { LibraryDisplayItem, LibraryEpisode } from '../../models/vaultAppState';

const INFO_TYPE_LABELS: Record<string, string> = { filme: 'Filme', anime: 'Anime', serie: 'Série' };

// Detalhes por episódio vindos do banco (nome/sinopse/still cacheado no MinIO).
// `still` chega como rota local ("/still?u=…") — a imagem sai do MinIO com ETag
// e Cache-Control; o app só monta a URL e deixa o cache HTTP/Fresco trabalhar.
type EpisodeDetail = { name: string | null; overview: string | null; still: string | null };
type EpisodeDetailsByUrl = Record<string, EpisodeDetail>;

interface InfoFact {
  key: string;
  label: string;
  value: string;
}

// ── Orçamento vertical da tela de série ─────────────────────────────────────────
// TV box/projetor 720p (ex.: HY320) tem ~540dp de altura útil contra ~810dp do
// emulador 1080p. Com hero/ficha/rodapé em altura FIXA em dp, os blocos fixos
// comiam a coluna inteira e o `flex: 1` da lista de episódios ficava com ZERO —
// a tela de série virava inutilizável no aparelho real. Tudo que é fixo passa a
// ser derivado da altura do modal, em faixas, de modo que SEMPRE sobrem pelo
// menos 2 linhas de episódio (`epListWrap` tem minHeight de 2 linhas e o hero
// tem flexShrink como rede de segurança se a ficha quebrar em mais linhas que o
// previsto — quem "perde" espaço é o backdrop, nunca a lista).
interface SeriesMetrics {
  hero: number;
  overviewLines: number; // 0 = esconde a sinopse da ficha
  thumbWidth: number;
  thumbHeight: number;
  epOverviewLines: number; // 0 = esconde a sinopse do episódio
  epGap: number;
  factsCompact: boolean; // rodapé em 4 colunas de 1 linha em vez de 2x2
  factsBottomGap: number; // respiro do rodapé até a borda do modal
  rowHeight: number; // estimativa usada só para o piso da lista
}

// Respiro do rodapé de infos até a borda do modal. NÃO usar `factsCompact` para
// isto: ele é decisão de LAYOUT (4 colunas x 2x2) e vale para qualquer tela larga
// — inclusive um celular em paisagem (modal ~634dp), que tem espaço de sobra e
// ficava com o rodapé espremido. Só a faixa realmente apertada (HY320, ~508dp)
// paga o respiro menor, porque ali cada dp sai da lista de episódios.
function factsBottomGapFor(modalHeight: number): number {
  if (modalHeight < 520) return 12;
  if (modalHeight < 640) return 24;
  return 28;
}

function seriesMetricsFor(modalHeight: number, isWide: boolean): SeriesMetrics {
  const base =
    modalHeight < 520
      ? // 720p @ tvdpi (HY320): sinopses fora, tudo no menor tamanho legível
        { hero: 104, overviewLines: 0, thumbWidth: 76, thumbHeight: 43, epOverviewLines: 0, epGap: 6, factsCompact: true }
      : modalHeight < 640
        ? { hero: 132, overviewLines: 2, thumbWidth: 96, thumbHeight: 54, epOverviewLines: 1, epGap: 8, factsCompact: isWide }
        : {
            hero: isWide ? 200 : 150,
            overviewLines: isWide ? 3 : 2,
            thumbWidth: isWide ? 124 : 96,
            thumbHeight: isWide ? 70 : 56,
            epOverviewLines: 2,
            epGap: 10,
            factsCompact: false,
          };
  // linha = maior entre o still e o corpo (título + sinopse + barra) + padding
  const bodyHeight = 22 + base.epOverviewLines * 15 + 8;
  return {
    ...base,
    factsBottomGap: factsBottomGapFor(modalHeight),
    rowHeight: Math.max(base.thumbHeight, bodyHeight) + 16,
  };
}

// FILME: mesmo raciocínio de orçamento vertical da série. Com o rodapé de infos
// FIXO, o pôster em dp fixo (200dp = 300dp de altura) comeria a coluna toda numa
// TV 720p e a sinopse ficaria sem espaço para rolar. O pôster encolhe por faixa
// de altura e a sinopse tem piso garantido.
interface MovieMetrics {
  posterWidth: number;
  synopsisMinHeight: number;
  factsCompact: boolean;
  factsBottomGap: number;
}

function movieMetricsFor(modalHeight: number, isWide: boolean): MovieMetrics {
  const factsBottomGap = factsBottomGapFor(modalHeight);
  if (modalHeight < 520) {
    return { posterWidth: isWide ? 96 : 84, synopsisMinHeight: 58, factsCompact: true, factsBottomGap };
  }
  if (modalHeight < 640) {
    return { posterWidth: isWide ? 132 : 110, synopsisMinHeight: 72, factsCompact: isWide, factsBottomGap };
  }
  return { posterWidth: isWide ? 200 : 150, synopsisMinHeight: 96, factsCompact: false, factsBottomGap };
}

// Rótulos de legenda ("Leg PT") viram nomes de idioma ("Português") na grade de fatos
function subtitleNamesOf(langTags: ParsedMediaTags | null): string | null {
  if (!langTags || langTags.legendas.length === 0) return null;
  const names = langTags.legendas.map((label) => {
    const match = label.match(/^leg\s+(.+)$/i);
    return match ? languageLabel(match[1]) || match[1] : label;
  });
  return [...new Set(names)].join(', ');
}

// Ícones da grade de fatos (Legendas / Gênero / Duração / Áudio)
function FactIcon({ kind }: { kind: string }) {
  const stroke = COLORS.muted;
  if (kind === 'subs') {
    return (
      <Svg width={16} height={16} viewBox="0 0 24 24">
        <Rect x={2} y={4} width={20} height={16} rx={2} stroke={stroke} strokeWidth={2} fill="none" />
        <Path d="M6 15h5M14 15h4" stroke={stroke} strokeWidth={2} />
      </Svg>
    );
  }
  if (kind === 'genre') {
    return (
      <Svg width={16} height={16} viewBox="0 0 24 24">
        <Rect x={2} y={4} width={20} height={16} rx={2} stroke={stroke} strokeWidth={2} fill="none" />
        <Path d="M7 4v16M17 4v16" stroke={stroke} strokeWidth={2} />
      </Svg>
    );
  }
  if (kind === 'dur') {
    return (
      <Svg width={16} height={16} viewBox="0 0 24 24">
        <Circle cx={12} cy={12} r={9} stroke={stroke} strokeWidth={2} fill="none" />
        <Path d="M12 7v5l3 2" stroke={stroke} strokeWidth={2} fill="none" />
      </Svg>
    );
  }
  return (
    <Svg width={16} height={16} viewBox="0 0 24 24">
      <Path d="M3 9v6h4l5 5V4L7 9H3z" fill={stroke} />
      <Path d="M15.5 8.5a5 5 0 0 1 0 7" stroke={stroke} strokeWidth={2} fill="none" />
    </Svg>
  );
}

function InfoFactsGrid({
  facts,
  footer,
  compact,
  bottomGap,
}: {
  facts: InfoFact[];
  footer?: boolean;
  compact?: boolean;
  bottomGap?: number;
}) {
  if (facts.length === 0) return null;
  return (
    <View
      style={[
        styles.factsGrid,
        footer && styles.factsGridFooter,
        footer && bottomGap != null && { paddingBottom: bottomGap },
      ]}
    >
      {facts.map((fact) => (
        <View key={fact.key} style={[styles.factItem, compact && styles.factItemCompact]}>
          <View style={styles.factIcon}>
            <FactIcon kind={fact.key} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.factLabel}>{fact.label}</Text>
            <Text style={styles.factValue} numberOfLines={compact ? 1 : 2}>
              {fact.value}
            </Text>
          </View>
        </View>
      ))}
    </View>
  );
}

function WatchedMarkIcon({ done, size, color = COLORS.muted }: { done: boolean; size: number; color?: string }) {
  return done ? (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Circle cx={12} cy={12} r={9} stroke={color} strokeWidth={2} fill="none" />
      <Path d="M15 9l-6 6M9 9l6 6" stroke={color} strokeWidth={2} />
    </Svg>
  ) : (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Circle cx={12} cy={12} r={9} stroke={color} strokeWidth={2} fill="none" />
      <Path d="M8 12l3 3 5-6" stroke={color} strokeWidth={2} fill="none" />
    </Svg>
  );
}

function PlayIcon({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M8 5v14l11-7z" fill={color} />
    </Svg>
  );
}

// ── Aba de temporada (fixa acima da lista) ─────────────────────────────────────
function SeasonTab({
  label,
  listPos,
  active,
  onPress,
}: {
  label: string;
  listPos: number;
  active: boolean;
  onPress: () => void;
}) {
  const { focused, ref } = useFocusable({
    id: `info-season:${listPos}`,
    container: 'info-seasons',
    listPos,
    isActiveTab: active,
    onPress,
  });
  return (
    <View ref={ref} collapsable={false}>
      <TouchableOpacity
        style={[styles.seasonTab, active && styles.seasonTabActive, focused && styles.tvFocus]}
        onPress={onPress}
      >
        <Text style={[styles.seasonTabLabel, active && styles.seasonTabLabelActive]} numberOfLines={1}>
          {label}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

// Marcar a temporada visível inteira como vista / não vista
function SeasonMarkButton({
  item,
  episodes,
  listPos,
}: {
  item: LibraryDisplayItem;
  episodes: LibraryEpisode[];
  listPos: number;
}) {
  const state = useVaultState();
  const allDone = episodes.length > 0 && episodes.every((episode) => isEpisodeWatched(episode.url));
  const apply = useCallback(async () => {
    if (await setEpisodesWatched(item, episodes, !allDone)) state.notify();
  }, [item, episodes, allDone, state]);
  const { focused, ref } = useFocusable({
    id: 'info-season-mark',
    container: 'info-seasons',
    listPos,
    onPress: () => void apply(),
  });
  return (
    <View ref={ref} collapsable={false} style={styles.seasonMarkWrap}>
      <TouchableOpacity style={[styles.seasonMark, focused && styles.tvFocus]} onPress={() => void apply()}>
        <WatchedMarkIcon done={allDone} size={15} color={focused ? COLORS.green : COLORS.muted} />
        <Text style={[styles.seasonMarkLabel, focused && { color: COLORS.green }]}>
          {allDone ? 'Desmarcar' : 'Marcar tudo'}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

// ── Linha de episódio ───────────────────────────────────────────────────────────
// Memoizada com valores PRIMITIVOS calculados pelo pai: um notify() do estado
// global (progresso de outro episódio, metadado de outro item) não redesenha a
// lista inteira — só a linha cujo dado mudou.
interface EpisodeRowProps {
  episode: LibraryEpisode;
  listPos: number;
  number: number;
  name: string;
  overview: string | null;
  still: string | null;
  watched: boolean;
  ratio: number;
  // medidas vêm do orçamento vertical (seriesMetricsFor) como primitivos, para
  // não quebrar o React.memo com um objeto novo a cada render
  thumbWidth: number;
  thumbHeight: number;
  overviewLines: number;
  onPlay: (episode: LibraryEpisode) => void;
  onToggleWatched: (episode: LibraryEpisode) => void;
}

function EpisodeRow({
  episode,
  listPos,
  number,
  name,
  overview,
  still,
  watched,
  ratio,
  thumbWidth,
  thumbHeight,
  overviewLines,
  onPlay,
  onToggleWatched,
}: EpisodeRowProps) {
  // clique no episódio = PLAY DIRETO (sem segunda tela de confirmação)
  const { focused, ref } = useFocusable({
    id: `info-ep:${episode.url}`,
    container: 'info-eplist',
    listPos,
    onPress: () => onPlay(episode),
  });
  const thumbStyle = [styles.epThumb, { width: thumbWidth, height: thumbHeight }];

  return (
    <View ref={ref} collapsable={false}>
      <TouchableOpacity
        style={[styles.epRow, watched && styles.epRowWatched, focused && styles.tvFocus]}
        onPress={() => onPlay(episode)}
      >
        {still ? (
          <Image source={{ uri: apiUrl(still) }} style={thumbStyle} resizeMode="cover" />
        ) : (
          // sem still → placeholder em gradiente (nunca deixa buraco na linha)
          <View style={[thumbStyle, styles.epThumbPlaceholder]}>
            <Gradient
              colors={[
                { offset: '0', color: COLORS.surface, opacity: 1 },
                { offset: '1', color: COLORS.border, opacity: 1 },
              ]}
            />
          </View>
        )}
        <View style={styles.epBody}>
          <View style={styles.epTitleRow}>
            <View style={styles.epNumBadge}>
              <Text style={styles.epNumLabel}>{number}</Text>
            </View>
            <Text style={styles.epName} numberOfLines={1}>
              {name}
            </Text>
          </View>
          {Boolean(overview) && overviewLines > 0 && (
            <Text style={styles.epOverview} numberOfLines={overviewLines}>
              {overview}
            </Text>
          )}
          {ratio > 0 && (
            <View style={styles.epProgressTrack}>
              <View style={[styles.epProgressFill, { width: pct(ratio * 100) }]} />
            </View>
          )}
        </View>
        <TouchableOpacity
          style={styles.epMark}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          onPress={() => onToggleWatched(episode)}
        >
          <WatchedMarkIcon done={watched} size={15} />
        </TouchableOpacity>
        <PlayIcon size={20} color={focused ? COLORS.accent : COLORS.muted} />
      </TouchableOpacity>
    </View>
  );
}

const MemoEpisodeRow = React.memo(EpisodeRow);

// ── Botão de ação (Continuar / Assistir) ────────────────────────────────────────
function InfoActionButton({
  focusId,
  listPos,
  primary,
  label,
  onPress,
  stretch,
}: {
  focusId: string;
  listPos: number;
  primary: boolean;
  label: string;
  onPress: () => void;
  stretch?: boolean;
}) {
  // stretch = botões empilhados (celular): o ↑↓ tem que andar ENTRE eles antes de
  // sair da zona; no layout largo eles ficam lado a lado e o ↑↓ troca de zona
  const { focused, ref } = useFocusable({
    id: focusId,
    container: 'info-actions',
    listPos,
    onPress,
    stackedZone: stretch,
  });
  return (
    <View ref={ref} collapsable={false} style={stretch && { alignSelf: 'stretch' }}>
      <TouchableOpacity
        style={[
          styles.actionButton,
          primary ? styles.actionPlay : styles.actionResume,
          stretch && { justifyContent: 'center' },
          focused && styles.tvFocus,
        ]}
        onPress={onPress}
      >
        <PlayIcon size={13} color={primary ? '#000' : COLORS.text} />
        <Text style={[styles.actionLabel, { color: primary ? '#000' : COLORS.text }]}>{label}</Text>
      </TouchableOpacity>
    </View>
  );
}

// ── Lista de episódios: ÚNICO bloco rolável da tela de série ────────────────────
function SeriesEpisodeList({
  seasonKey,
  episodes,
  details,
  onPlay,
  onToggleWatched,
  isWide,
  metrics,
}: {
  seasonKey: string;
  episodes: LibraryEpisode[];
  details: EpisodeDetailsByUrl;
  onPlay: (episode: LibraryEpisode) => void;
  onToggleWatched: (episode: LibraryEpisode) => void;
  isWide: boolean;
  metrics: SeriesMetrics;
}) {
  const state = useVaultState();
  const scrollRef = useRef<ScrollView>(null);
  const offsetRef = useRef(0);
  const contentHeightRef = useRef(0);
  const viewportRef = useRef<SpatialRect | null>(null);
  const wrapRef = useRef<View>(null);

  // O foco do D-pad centraliza o episódio DENTRO deste container (o viewport é a
  // área visível da lista, não a janela) — sem isso a linha focada ficava atrás
  // do rodapé fixo de infos. O clamp (0 no topo, máximo no fim) é do scrollTo
  // nativo: primeiro e último episódio encostam nas bordas.
  useEffect(() => {
    return registerScrollContainer('info-eplist', scrollRef, false, () => ({
      offset: offsetRef.current,
      viewport: viewportRef.current,
      contentLength: contentHeightRef.current,
    }));
  }, []);

  // trocar de temporada troca só a lista — e ela volta ao topo
  useEffect(() => {
    offsetRef.current = 0;
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [seasonKey]);

  const measureViewport = useCallback(() => {
    wrapRef.current?.measureInWindow((x, y, width, height) => {
      if (width > 0 && height > 0) {
        viewportRef.current = { left: x, top: y, right: x + width, bottom: y + height };
      }
    });
  }, []);

  return (
    <View
      ref={wrapRef}
      collapsable={false}
      // piso de 2 linhas: se os blocos fixos passarem do orçamento, quem cede é
      // o hero (flexShrink), não a lista
      style={[styles.epListWrap, { minHeight: metrics.rowHeight * 2 + metrics.epGap }]}
      onLayout={measureViewport}
    >
      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={[
          styles.epListContent,
          { paddingHorizontal: isWide ? 24 : 16, gap: metrics.epGap },
        ]}
        onScroll={(event) => {
          offsetRef.current = event.nativeEvent.contentOffset.y;
        }}
        onContentSizeChange={(_width, height) => {
          contentHeightRef.current = height;
          measureViewport(); // rede de segurança: layout que assentou depois do onLayout
        }}
        scrollEventThrottle={16}
      >
        {episodes.map((episode, index) => {
          const detail = details[episode.url];
          const progress = state.progressCache[episode.url];
          const ratio = progress && progress.duration > 0 ? Math.min(progress.position / progress.duration, 1) : 0;
          return (
            <MemoEpisodeRow
              key={episode.url}
              episode={episode}
              listPos={index}
              number={displayEpisodeNumber(episode, index)}
              // nome: detalhe do TMDB > nome do banco > nome do arquivo
              name={detail?.name || episode.tmdb_name || episode.name}
              overview={detail?.overview || null}
              still={detail?.still || null}
              watched={isEpisodeWatched(episode.url)}
              ratio={ratio}
              thumbWidth={metrics.thumbWidth}
              thumbHeight={metrics.thumbHeight}
              overviewLines={metrics.epOverviewLines}
              onPlay={onPlay}
              onToggleWatched={onToggleWatched}
            />
          );
        })}
        {episodes.length === 0 && <Text style={styles.emptyNote}>Sem episódios nesta temporada.</Text>}
      </ScrollView>
    </View>
  );
}

// ── SÉRIE / ANIME ───────────────────────────────────────────────────────────────
// Coluna de altura fixa: hero, ficha, ações e temporadas FIXOS; só a lista de
// episódios rola; grade de infos fixa no rodapé.
function SeriesInfoBody({
  item,
  details,
  facts,
  metaLine,
  displayTitle,
  originalTitle,
  showOriginalTitle,
  backgroundSrc,
  isWide,
  metrics,
  onClose,
}: {
  item: LibraryDisplayItem;
  details: EpisodeDetailsByUrl;
  facts: InfoFact[];
  metaLine: string;
  displayTitle: string;
  originalTitle: string;
  showOriginalTitle: boolean;
  backgroundSrc: string;
  isWide: boolean;
  metrics: SeriesMetrics;
  onClose: () => void;
}) {
  const state = useVaultState();
  const [activeSeason, setActiveSeason] = useState<string | null>(null);

  const seasons = useMemo(() => {
    const grouped: Record<string, LibraryEpisode[]> = {};
    for (const episode of item.episodes) {
      const seasonKey = episode.season || '';
      if (!grouped[seasonKey]) grouped[seasonKey] = [];
      grouped[seasonKey].push(episode);
    }
    return grouped;
  }, [item]);
  const seasonKeys = useMemo(() => Object.keys(seasons).sort(), [seasons]);

  const multiSeason = seasonKeys.length > 1 || (seasonKeys.length === 1 && seasonKeys[0] !== '');
  const currentSeason = activeSeason !== null && seasons[activeSeason] ? activeSeason : seasonKeys[0] || '';
  const seasonEpisodes = seasons[currentSeason] || [];

  const progress = bestProgressOf(item);
  const unwatchedEpisode = firstUnwatchedEpisodeOf(item);

  const playEpisode = useCallback(
    (episode: LibraryEpisode) => {
      const saved = state.progressCache[episode.url];
      const startPosition =
        saved && saved.duration > 0 && saved.position / saved.duration < RESUME_MAX_RATIO ? saved.position : 0;
      autoCompletePreviousEpisodes(episode, item);
      onClose();
      playerController()?.openPlayer(item, { episodeUrl: episode.url, position: startPosition });
    },
    [item, onClose, state],
  );

  const toggleWatched = useCallback(
    (episode: LibraryEpisode) => {
      void toggleEpisodeWatched(item, episode).then((changed) => {
        if (changed) state.notify();
      });
    },
    [item, state],
  );

  const sidePadding = isWide ? 24 : 16;

  return (
    <>
      {/* hero: backdrop + título (fixo) */}
      <View style={[styles.hero, { height: metrics.hero }]}>
        {Boolean(backgroundSrc) && (
          <Image source={{ uri: apiUrl(backgroundSrc) }} style={StyleSheet.absoluteFill} resizeMode="cover" />
        )}
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <Gradient
            colors={[
              { offset: '0', color: '#000000', opacity: 0.35 },
              { offset: '0.35', color: COLORS.surface, opacity: 0.1 },
              { offset: '0.8', color: COLORS.surface, opacity: 0.85 },
              { offset: '1', color: COLORS.surface, opacity: 1 },
            ]}
          />
        </View>
        <View style={[styles.heroTitles, { paddingHorizontal: sidePadding }]}>
          {/* hero baixo (TV 720p): título menor e em 1 linha, senão ele sozinho
              já estoura a altura do bloco */}
          <Text
            style={[
              styles.heroTitle,
              metrics.hero <= 120 ? { fontSize: 24, lineHeight: 27 } : !isWide && { fontSize: 27, lineHeight: 30 },
            ]}
            numberOfLines={metrics.hero <= 120 ? 1 : 2}
          >
            {displayTitle}
          </Text>
          {showOriginalTitle && (
            <Text style={styles.heroOriginal} numberOfLines={1}>
              {originalTitle}
            </Text>
          )}
        </View>
      </View>

      {/* ficha + ações (fixo) */}
      <View style={[styles.head, { paddingHorizontal: sidePadding }]}>
        <View style={styles.metaRow}>
          {Boolean(metaLine) && <Text style={styles.metaText}>{metaLine}</Text>}
          {(item.genres || []).map((genre) => (
            <View key={genre} style={styles.genreChip}>
              <Text style={styles.genreLabel}>{genre}</Text>
            </View>
          ))}
        </View>
        {Boolean(item.overview) && metrics.overviewLines > 0 && (
          <Text style={styles.overview} numberOfLines={metrics.overviewLines}>
            {item.overview}
          </Text>
        )}
        <View style={styles.actions}>
          {progress && (
            <InfoActionButton
              focusId="info-btn-continue"
              listPos={0}
              primary={false}
              label="Continuar"
              onPress={() => {
                onClose();
                playerController()?.openPlayer(item, { episodeUrl: progress.ep.url, position: progress.position });
              }}
            />
          )}
          <InfoActionButton
            focusId="info-btn-play"
            listPos={progress ? 1 : 0}
            primary
            label={
              progress
                ? 'Começar do início'
                : unwatchedEpisode && unwatchedEpisode !== item.episodes[0]
                  ? `Ep ${displayEpisodeNumber(unwatchedEpisode, item.episodes.indexOf(unwatchedEpisode))}`
                  : 'Assistir'
            }
            onPress={() => {
              const targetEpisode = !progress && unwatchedEpisode ? unwatchedEpisode : item.episodes[0];
              onClose();
              playerController()?.openPlayer(item, { episodeUrl: targetEpisode.url, position: 0 });
            }}
          />
        </View>
      </View>

      {/* temporadas (fixo) — trocar de aba troca SÓ a lista */}
      <View style={[styles.seasonsBar, { paddingHorizontal: sidePadding }]}>
        {multiSeason ? (
          seasonKeys.map((seasonKey, index) => (
            <SeasonTab
              key={seasonKey || '_flat'}
              label={seasonKey || 'Sem temporada'}
              listPos={index}
              active={seasonKey === currentSeason}
              onPress={() => setActiveSeason(seasonKey)}
            />
          ))
        ) : (
          <Text style={styles.seasonsLabel}>Episódios</Text>
        )}
        <SeasonMarkButton
          item={item}
          episodes={seasonEpisodes}
          listPos={multiSeason ? seasonKeys.length : 0}
        />
      </View>

      {/* episódios (ÚNICO scroll) */}
      <SeriesEpisodeList
        seasonKey={currentSeason}
        episodes={seasonEpisodes}
        details={details}
        onPlay={playEpisode}
        onToggleWatched={toggleWatched}
        isWide={isWide}
        metrics={metrics}
      />

      {/* infos do vídeo (fixo no rodapé, fora do scroll) */}
      <View style={{ paddingHorizontal: sidePadding }}>
        <InfoFactsGrid facts={facts} footer compact={metrics.factsCompact} bottomGap={metrics.factsBottomGap} />
      </View>
    </>
  );
}

// ── FILME: sinopse é a ÚNICA zona rolável (espelha a lista de episódios da
// série). Focável de um item só: ↑↓ rolam o texto pelo `scrollPage` do
// tvNavigation e só saem da zona quando a leitura chega ao fim.
function MovieSynopsisPane({
  overview,
  isWide,
  minHeight,
}: {
  overview: string;
  isWide: boolean;
  minHeight: number;
}) {
  const scrollRef = useRef<ScrollView>(null);
  const offsetRef = useRef(0);
  const contentHeightRef = useRef(0);
  const viewportRef = useRef<SpatialRect | null>(null);
  const wrapRef = useRef<View>(null);

  useEffect(() => {
    return registerScrollContainer('info-synopsis', scrollRef, false, () => ({
      offset: offsetRef.current,
      viewport: viewportRef.current,
      contentLength: contentHeightRef.current,
    }));
  }, []);

  const { focused, ref } = useFocusable({
    id: 'info-synopsis-text',
    container: 'info-synopsis',
    listPos: 0,
  });

  const sidePadding = isWide ? 24 : 16;

  return (
    <View
      ref={wrapRef}
      collapsable={false}
      style={[styles.synopsisWrap, { minHeight }]}
      onLayout={() => {
        wrapRef.current?.measureInWindow((x, y, width, height) => {
          if (width > 0 && height > 0) {
            viewportRef.current = { left: x, top: y, right: x + width, bottom: y + height };
          }
        });
      }}
    >
      {/* a borda já existe transparente no estilo base: o foco só troca a COR
          (borda criada no foco faria o layout pular a cada tecla) */}
      <View ref={ref} collapsable={false} style={[styles.synopsisBox, focused && styles.synopsisBoxFocused]}>
        <ScrollView
          ref={scrollRef}
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingHorizontal: sidePadding, paddingVertical: 10 }}
          onScroll={(event) => {
            offsetRef.current = event.nativeEvent.contentOffset.y;
          }}
          onContentSizeChange={(_width, contentHeight) => {
            contentHeightRef.current = contentHeight;
          }}
          scrollEventThrottle={32}
          showsVerticalScrollIndicator={false}
        >
          <Text style={styles.overview}>{overview}</Text>
        </ScrollView>
      </View>
    </View>
  );
}

export default function InfoOverlay() {
  const state = useVaultState();
  const { width, height } = useWindowDimensions();
  const [item, setItem] = useState<LibraryDisplayItem | null>(null);
  const [open, setOpen] = useState(false);
  const [probedPreview, setProbedPreview] = useState<MediaPreviewInfo | null>(null);
  const [episodeDetails, setEpisodeDetails] = useState<EpisodeDetailsByUrl>({});

  const isWide = width > 800;

  useEffect(() => {
    registerOpenInfoHandler((itemToShow) => {
      setItem(itemToShow);
      setOpen(true);
      setEpisodeDetails({});
    });
    return () => registerOpenInfoHandler(null);
  }, []);

  // Sonda ao vivo sempre que abre: além do fallback de áudio/legenda (quando o
  // item não tem tags no banco), é dela que vem a DURAÇÃO da grade de fatos.
  useEffect(() => {
    setProbedPreview(null);
    if (open && item) {
      loadMediaPreview(item).then(setProbedPreview);
    }
  }, [open, item]);

  // Série/anime: nome, sinopse e still de cada episódio — UMA chamada por
  // abertura. O still já vem como rota local servida do MinIO; o app nunca
  // conversa com o TMDB.
  useEffect(() => {
    if (!open || !item || item.episodes.length <= 1) return;
    let active = true;
    apiFetch(`/api/episodes?key=${encodeURIComponent(item.key)}`)
      .then(async (response) => {
        if (!active || !response?.ok) return;
        const data = (await response.json()) as { episodes?: EpisodeDetailsByUrl };
        if (active) setEpisodeDetails(data.episodes || {});
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, item]);

  const closeInfo = useCallback(() => {
    setOpen(false);
    // Reflete mudanças de visto/não visto feitas na tela de info
    state.notify();
    loadContinueWatching()
      .then(() => state.notify())
      .catch(() => {});
  }, [state]);

  // trap da navegação de TV + botão físico de voltar
  useEffect(() => {
    setInfoOverlayVisible(open, open ? closeInfo : null);
    if (!open) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      closeInfo();
      return true;
    });
    return () => subscription.remove();
  }, [open, closeInfo]);

  const closeFocus = useFocusable({
    id: 'infoCloseBtn',
    container: 'info-close',
    listPos: 0,
    onPress: closeInfo,
    disabled: !open,
  });

  if (!open || !item) return null;

  const currentItem = state.libraryByKey[item.key] || item;
  const displayTitle = displayTitleOf(currentItem);
  const originalTitle = currentItem.original_title || currentItem.title;
  const showOriginalTitle =
    !currentItem.use_original_title &&
    Boolean(currentItem.pt_title) &&
    currentItem.pt_title!.toLowerCase() !== originalTitle.toLowerCase();
  const backgroundSrc = currentItem.backdrop || currentItem.poster || '';
  const progress = bestProgressOf(currentItem);
  const isMultiEpisode = currentItem.episodes.length > 1;
  const typeLabel = INFO_TYPE_LABELS[currentItem.type];
  const langTags = parseMediaTags(currentItem.tags) ?? (probedPreview ? previewToTags(probedPreview) : null);

  const metaParts: string[] = [];
  if (currentItem.year) metaParts.push(String(currentItem.year));
  if (currentItem.rating) metaParts.push(`⭐ ${currentItem.rating}`);
  if (typeLabel) metaParts.push(typeLabel);
  if (isMultiEpisode) metaParts.push(episodeCountSummary(currentItem));
  const metaLine = metaParts.join('  ·  ');

  // ── Grade de fatos (Legendas / Gênero / Duração / Áudio) ─────────────────────
  // duração: sonda de mídia (mvhd/EXTINF); fallback = duração do progresso salvo
  const durationSeconds =
    probedPreview?.durationSeconds ||
    state.progressCache[currentItem.episodes[0]?.url]?.duration ||
    null;
  const runtimeLabel = durationSeconds
    ? formatRuntime(durationSeconds) + (isMultiEpisode ? ' /ep' : '')
    : null;
  const subtitleNames = subtitleNamesOf(langTags);
  const facts = [
    subtitleNames ? { key: 'subs', label: 'Legendas', value: subtitleNames } : null,
    currentItem.genres?.length ? { key: 'genre', label: 'Gênero', value: currentItem.genres.join(', ') } : null,
    runtimeLabel ? { key: 'dur', label: 'Duração', value: runtimeLabel } : null,
    langTags?.audiotype ? { key: 'audio', label: 'Áudio', value: langTags.audiotype } : null,
  ].filter(Boolean) as InfoFact[];

  // Modal: ~88% da tela no layout largo; tela cheia (com folga mínima) no celular.
  // Em tela baixa (TV 720p) a moldura de 12% custa caro — sobe para 94%.
  // Celular: 24dp de folga em cima e embaixo (o modal é centralizado). Com os
  // 8dp antigos ele encostava na borda da tela e a barra de gestos do Android
  // vinha logo abaixo — o rodapé de infos parecia colado por causa DISSO, não só
  // do padding interno. Telas de celular são altas; 48dp não apertam a lista.
  const modalHeight = isWide ? height * (height < 700 ? 0.94 : 0.88) : height - 48;
  const modalWidth = isWide ? Math.min(860, width * 0.94) : width - 16;
  // objeto simples (sem memo): só chega em componentes não memoizados — a linha
  // de episódio recebe primitivos e continua com o React.memo intacto
  const seriesMetrics = seriesMetricsFor(modalHeight, isWide);

  const closeButton = (
    <View ref={closeFocus.ref} collapsable={false} style={styles.closeWrap}>
      <TouchableOpacity style={[styles.closeButton, closeFocus.focused && styles.tvFocus]} onPress={closeInfo}>
        <Svg width={16} height={16} viewBox="0 0 24 24">
          <Path d="M18 6 6 18M6 6l12 12" stroke="rgba(255,255,255,0.8)" strokeWidth={2.5} />
        </Svg>
      </TouchableOpacity>
    </View>
  );

  // ── SÉRIE / ANIME: hero + ficha + temporadas fixos, só episódios rolam ───────
  if (isMultiEpisode) {
    return (
      <View style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={closeInfo} />
        <View style={[styles.modal, { width: modalWidth, height: modalHeight }]}>
          <SeriesInfoBody
            key={currentItem.key}
            item={currentItem}
            details={episodeDetails}
            facts={facts}
            metaLine={metaLine}
            displayTitle={displayTitle}
            originalTitle={originalTitle}
            showOriginalTitle={showOriginalTitle}
            backgroundSrc={backgroundSrc}
            isWide={isWide}
            metrics={seriesMetrics}
            onClose={closeInfo}
          />
          {closeButton}
        </View>
      </View>
    );
  }

  // ── FILME: pôster/ficha fixos, sinopse rolável, infos fixas no rodapé ───────
  const movieMetrics = movieMetricsFor(modalHeight, isWide);
  const posterStyle = { width: movieMetrics.posterWidth };
  const posterBlock = (
    <View style={[styles.posterBox, !isWide && { alignSelf: 'center' }]}>
      {currentItem.poster ? (
        <Image
          source={{ uri: apiUrl(currentItem.poster) }}
          style={[styles.poster, posterStyle]}
          resizeMode="cover"
        />
      ) : (
        <View style={[styles.poster, posterStyle, styles.posterPlaceholder]}>
          <Svg width={36} height={36} viewBox="0 0 24 24" opacity={0.4}>
            <Rect x={2} y={2} width={20} height={20} rx={2} stroke={COLORS.muted} strokeWidth={1.5} fill="none" />
          </Svg>
        </View>
      )}
    </View>
  );

  const headerBlock = (
    <>
      <View style={styles.titleRow}>
        <Text style={[styles.title, !isWide && { textAlign: 'center', fontSize: 28 }]}>{displayTitle}</Text>
        <TouchableOpacity
          style={{ marginLeft: 9, marginTop: 6 }}
          onPress={async () => {
            if (await toggleEpisodeWatched(currentItem, currentItem.episodes[0])) state.notify();
          }}
        >
          <WatchedMarkIcon done={isEpisodeWatched(currentItem.episodes[0].url)} size={17} />
        </TouchableOpacity>
      </View>
      {showOriginalTitle && (
        <Text style={styles.originalTitle}>
          Título original: <Text style={{ fontFamily: FONTS.bold, color: COLORS.text }}>{originalTitle}</Text>
        </Text>
      )}
      <View style={[styles.metaRow, !isWide && { justifyContent: 'center' }]}>
        <Text style={styles.metaText}>{metaLine}</Text>
        {(currentItem.genres || []).map((genre) => (
          <View key={genre} style={styles.genreChip}>
            <Text style={styles.genreLabel}>{genre}</Text>
          </View>
        ))}
      </View>
    </>
  );

  const actionsBlock = (
    <View style={[styles.actions, !isWide && styles.actionsNarrow]}>
      {progress && (
        <InfoActionButton
          focusId="info-btn-continue"
          listPos={0}
          primary={false}
          stretch={!isWide}
          label="Continuar"
          onPress={() => {
            closeInfo();
            playerController()?.openPlayer(currentItem, { episodeUrl: progress.ep.url, position: progress.position });
          }}
        />
      )}
      <InfoActionButton
        focusId="info-btn-play"
        listPos={progress ? 1 : 0}
        primary
        stretch={!isWide}
        label={progress ? 'Assistir do início' : 'Assistir'}
        onPress={() => {
          closeInfo();
          playerController()?.openPlayer(currentItem);
        }}
      />
    </View>
  );

  return (
    <View style={styles.overlay}>
      <Pressable style={StyleSheet.absoluteFill} onPress={closeInfo} />
      <View style={[styles.modal, { width: modalWidth, height: modalHeight }]}>
        {/* fundo: backdrop desfocado + fade */}
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          {Boolean(backgroundSrc) && (
            <Image
              source={{ uri: apiUrl(backgroundSrc) }}
              style={[StyleSheet.absoluteFill, { opacity: isWide ? 0.13 : 0.22 }]}
              blurRadius={8}
              resizeMode="cover"
            />
          )}
          <Gradient
            colors={[
              { offset: '0', color: COLORS.surface, opacity: 0 },
              { offset: '0.7', color: COLORS.surface, opacity: 1 },
            ]}
          />
        </View>

        {/* Mesma anatomia da série/anime: pôster+ficha+ações FIXOS no topo, só a
            sinopse rola no meio, e a grade de infos (Legendas/Gênero/Duração/
            Áudio) FIXA no rodapé — sem precisar rolar para ver dublado/legendado */}
        {isWide ? (
          <>
            <View style={styles.movieTop}>
              {posterBlock}
              <View style={styles.content}>
                {headerBlock}
                {actionsBlock}
              </View>
            </View>
            {Boolean(currentItem.overview) && (
              <MovieSynopsisPane
                overview={currentItem.overview!}
                isWide
                minHeight={movieMetrics.synopsisMinHeight}
              />
            )}
            {/* marginTop auto: com sinopse (flex:1) não sobra espaço e vira 0;
                sem sinopse, empurra a grade para o rodapé em vez de deixá-la solta */}
            <View style={{ paddingHorizontal: 24, marginTop: 'auto' }}>
              <InfoFactsGrid facts={facts} footer compact={movieMetrics.factsCompact} bottomGap={movieMetrics.factsBottomGap} />
            </View>
          </>
        ) : (
          <>
            <View style={styles.movieTopNarrow}>
              {posterBlock}
              <View style={[styles.content, { flex: undefined, alignItems: 'center', paddingTop: 0 }]}>
                {headerBlock}
              </View>
              {actionsBlock}
            </View>
            {Boolean(currentItem.overview) && (
              <MovieSynopsisPane
                overview={currentItem.overview!}
                isWide={false}
                minHeight={movieMetrics.synopsisMinHeight}
              />
            )}
            <View style={{ paddingHorizontal: 16, marginTop: 'auto' }}>
              <InfoFactsGrid facts={facts} footer compact={movieMetrics.factsCompact} bottomGap={movieMetrics.factsBottomGap} />
            </View>
          </>
        )}

        {closeButton}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 500,
    elevation: 10,
    backgroundColor: 'rgba(0,0,0,0.8)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modal: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    overflow: 'hidden',
  },
  closeWrap: { position: 'absolute', top: 14, right: 14, zIndex: 2 },
  closeButton: {
    backgroundColor: 'rgba(0,0,0,0.55)',
    // tamanho fixo: a borda cresce para dentro, então 2px constante não mexe nada
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.12)',
    borderRadius: 18,
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // ── SÉRIE / ANIME ───────────────────────────────────────────────────────────
  // flexShrink: rede de segurança do orçamento vertical — se a ficha quebrar em
  // mais linhas que o previsto, o backdrop cede altura antes da lista
  hero: { justifyContent: 'flex-end', backgroundColor: COLORS.surface2, flexShrink: 1 },
  heroTitles: { paddingBottom: 8 },
  heroTitle: {
    fontFamily: FONTS.bebas,
    fontSize: 34,
    letterSpacing: 1.5,
    color: '#fff',
    lineHeight: 37,
  },
  heroOriginal: { fontSize: 12, color: 'rgba(255,255,255,0.65)', fontFamily: FONTS.regular, marginTop: 1 },
  head: { paddingTop: 4, paddingBottom: 10, gap: 7 },
  seasonsBar: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    paddingVertical: 9,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  seasonsLabel: {
    fontSize: 10.5,
    fontFamily: FONTS.bold,
    color: COLORS.muted,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  seasonTab: {
    paddingVertical: 5,
    paddingHorizontal: 13,
    borderRadius: 20,
    backgroundColor: COLORS.surface2,
    // borda pré-alocada: o foco só troca a COR (nada se move ao navegar)
    borderWidth: 2,
    borderColor: COLORS.border,
    margin: -1,
  },
  seasonTabActive: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  seasonTabLabel: { fontSize: 12, color: COLORS.muted, fontFamily: FONTS.medium },
  seasonTabLabelActive: { color: '#000', fontFamily: FONTS.bold },
  seasonMarkWrap: { marginLeft: 'auto' },
  seasonMark: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: 20,
    borderWidth: 2,
    borderColor: 'transparent',
    margin: -2,
  },
  seasonMarkLabel: { fontSize: 11.5, color: COLORS.muted, fontFamily: FONTS.medium },
  epListWrap: { flex: 1 },
  // o gap vem do orçamento vertical; 2px de margin negativa de cada linha
  // (borda de foco pré-alocada) já saem dele
  epListContent: { paddingTop: 8, paddingBottom: 10 },
  epRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 8,
    borderRadius: 10,
    backgroundColor: COLORS.surface2,
    // borda de foco pré-alocada (transparente): o foco só troca a cor,
    // margin negativa compensa o espaço — nada se move ao navegar
    borderWidth: 2,
    borderColor: 'transparent',
    margin: -2,
  },
  epRowWatched: { opacity: 0.55 },
  // largura/altura vêm do orçamento vertical (seriesMetricsFor)
  epThumb: { borderRadius: 6, backgroundColor: COLORS.surface, overflow: 'hidden' },
  epThumbPlaceholder: { borderWidth: 1, borderColor: COLORS.border },
  epBody: { flex: 1, minWidth: 0 },
  epTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  epNumBadge: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: 4,
    borderRadius: 5,
    backgroundColor: COLORS.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  epNumLabel: { fontSize: 11.5, color: COLORS.accent, fontFamily: FONTS.bold },
  epName: { flex: 1, fontSize: 13.5, color: COLORS.text, fontFamily: FONTS.medium },
  epOverview: { fontSize: 11.5, color: COLORS.muted, fontFamily: FONTS.regular, marginTop: 3, lineHeight: 15 },
  epProgressTrack: {
    height: 2,
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 1,
    marginTop: 6,
  },
  epProgressFill: { height: '100%', backgroundColor: COLORS.accent, borderRadius: 1 },
  epMark: { padding: 4 },
  emptyNote: { fontSize: 12, color: COLORS.muted, fontFamily: FONTS.regular, textAlign: 'center', paddingVertical: 18 },

  // ── FILME ───────────────────────────────────────────────────────────────────
  // topo FIXO (pôster + ficha + ações); flexShrink para que, se a ficha quebrar
  // em mais linhas que o previsto, quem cede seja o pôster e não a sinopse
  movieTop: {
    flexDirection: 'row',
    gap: 28,
    paddingHorizontal: 32,
    paddingTop: 40,
    paddingBottom: 12,
    flexShrink: 1,
  },
  movieTopNarrow: {
    paddingTop: 56,
    paddingHorizontal: 20,
    paddingBottom: 10,
    gap: 12,
    flexShrink: 1,
  },
  // sinopse: ÚNICA zona que rola (flex:1 come a sobra entre topo e rodapé)
  synopsisWrap: { flex: 1, paddingHorizontal: 8, paddingBottom: 6 },
  synopsisBox: {
    flex: 1,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: 'transparent',
    margin: -2, // compensa a borda: net-zero no layout
  },
  synopsisBoxFocused: { borderColor: COLORS.green },
  posterBox: { justifyContent: 'flex-start', alignItems: 'center' },
  poster: {
    aspectRatio: 2 / 3,
    borderRadius: 8,
  },
  posterPlaceholder: {
    backgroundColor: COLORS.surface2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: { flex: 1, gap: 8, paddingTop: 8, minWidth: 0 },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', flexWrap: 'wrap' },
  title: {
    fontFamily: FONTS.bebas,
    fontSize: 32,
    letterSpacing: 2,
    color: COLORS.text,
    lineHeight: 36,
    flexShrink: 1,
  },
  originalTitle: { fontSize: 11.5, color: COLORS.muted, fontFamily: FONTS.regular },

  // ── comuns ──────────────────────────────────────────────────────────────────
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginVertical: 2,
  },
  metaText: { fontSize: 12.5, color: 'rgba(255,255,255,0.5)', fontFamily: FONTS.regular },
  genreChip: {
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 20,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  genreLabel: { fontSize: 10.5, color: 'rgba(255,255,255,0.5)', fontFamily: FONTS.regular },
  factsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignSelf: 'stretch',
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    marginTop: 18,
    paddingTop: 8,
  },
  // rodapé fixo (filme e série): colado na lista em cima (sem margem no topo),
  // mas com respiro embaixo — encostado na borda do modal ficava sufocado
  // (o factItem já tem paddingVertical 8; isto é o respiro ATÉ a borda do modal)
  factsGridFooter: { marginTop: 0, paddingTop: 4, paddingBottom: 24 },
  factItem: {
    width: '50%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    paddingRight: 12,
  },
  // tela baixa: 4 colunas de uma linha só (metade da altura do 2x2)
  factItemCompact: { width: '25%', gap: 7, paddingVertical: 4, paddingRight: 8 },
  factIcon: {
    width: 34,
    height: 28,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  factLabel: { fontSize: 10.5, color: COLORS.muted, fontFamily: FONTS.regular },
  factValue: { fontSize: 12.5, color: COLORS.text, fontFamily: FONTS.medium, marginTop: 1 },
  overview: {
    fontSize: 13,
    lineHeight: 21,
    color: 'rgba(255,255,255,0.6)',
    fontFamily: FONTS.regular,
  },
  actions: { flexDirection: 'row', gap: 10, marginTop: 8, flexWrap: 'wrap' },
  // celular (filme): botões empilhados ocupando a largura toda
  actionsNarrow: { flexDirection: 'column', alignSelf: 'stretch', marginTop: 2 },
  actionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 9,
    paddingHorizontal: 20,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: 'transparent',
    margin: -2,
  },
  actionPlay: { backgroundColor: COLORS.accent },
  actionResume: {
    backgroundColor: COLORS.surface2,
    borderColor: COLORS.border,
  },
  actionLabel: { fontSize: 13.5, fontFamily: FONTS.medium },
  // só troca a cor da borda que JÁ existe — nunca cria borda no foco
  tvFocus: {
    borderColor: COLORS.green,
  },
});
