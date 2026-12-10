import React, { useEffect, useRef } from 'react';
import {
  Dimensions,
  FlatList,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type CellRendererProps,
  type LayoutChangeEvent,
} from 'react-native';
import { COLORS, FONTS } from '../../theme';
import { useVaultState } from '../../hooks/useVaultState';
import { bestProgressOf, isCategoryReady, isItemFullyWatched } from '../../controllers/libraryController';
import { isEpisodeWatched } from '../../controllers/progressController';
import { displayTitleOf, normalizeForSearch } from '../../utils/formatters';
import MediaCard from './MediaCard';
import ContinueWatchingRow from './ContinueWatchingRow';
import Spinner from '../common/Spinner';
import {
  registerGridRowScroller,
  registerScrollContainer,
  setGridSectionOrder,
  useContainsFocus,
  type GridRowTarget,
  type ScrollTarget,
} from '../../tv/tvNavigation';
import type { Rect as SpatialRect } from '../../tv/spatial';
import type { ContinueWatchingEntry, LibraryDisplayItem } from '../../models/vaultAppState';

// Cache de filtro+ordenação por categoria: o sort com normalização de acentos é
// O(n log n) caro e rodava em TODO re-render do catálogo (busca, aba, progresso…).
// A lista só muda quando o array da categoria (recarga da biblioteca) ou a busca mudam.
const sectionItemsCache = new Map<string, { source: LibraryDisplayItem[]; query: string; result: LibraryDisplayItem[] }>();

function filteredSortedItems(type: string, allItems: LibraryDisplayItem[], query: string): LibraryDisplayItem[] {
  const cached = sectionItemsCache.get(type);
  if (cached && cached.source === allItems && cached.query === query) return cached.result;
  const result = allItems
    .filter(
      (item) =>
        !query ||
        normalizeForSearch(item.title).includes(query) ||
        normalizeForSearch(item.pt_title || '').includes(query),
    )
    .sort((a, b) => normalizeForSearch(displayTitleOf(a)).localeCompare(normalizeForSearch(displayTitleOf(b))));
  sectionItemsCache.set(type, { source: allItems, query, result });
  return result;
}

// grid-template-columns: repeat(auto-fill, minmax(min, 1fr)) — mesmos breakpoints do CSS
function useGridMetrics() {
  const { width } = useWindowDimensions();
  const horizontalPadding = width <= 870 ? 16 : 24;
  const gap = width <= 870 ? 12 : 16;
  const minCard = width <= 550 ? 100 : width <= 870 ? 120 : 150;
  const available = width - horizontalPadding * 2;
  const columns = Math.max(1, Math.floor((available + gap) / (minCard + gap)));
  const cardWidth = Math.floor((available - (columns - 1) * gap) / columns);
  return { columns, cardWidth, gap, horizontalPadding };
}

// ── Catálogo VIRTUALIZADO: uma FlatList única cujos itens são LINHAS ────────────
// (título de seção, fileira de N cards, divisor…). Só as linhas perto da viewport
// ficam montadas — biblioteca grande deixa de pesar na montagem e na memória.
type CatalogRow =
  | { key: string; kind: 'cw'; entries: ContinueWatchingEntry[]; ready: boolean }
  | { key: string; kind: 'title'; label: string }
  | { key: string; kind: 'sectionLoading' }
  | { key: string; kind: 'divider' }
  | { key: string; kind: 'cards'; items: LibraryDisplayItem[]; section: string; gridRow: number; watched: boolean }
  | { key: string; kind: 'empty' }
  | { key: string; kind: 'spacer'; height: number };

// Layout REAL (content offset) de cada célula montada da FlatList, por key da
// linha. Alimenta o scroll por índice da navegação de TV: nunca depende de
// measureInWindow (que devolve rect podre para linha virtualizada fora da tela).
const cellLayouts = new Map<string, { y: number; height: number }>();

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < list.length; index += size) out.push(list.slice(index, index + size));
  return out;
}

// Célula da FlatList: o zIndex de linha focada tem que ficar AQUI — as células
// são as irmãs que se empilham; zIndex num View interno (filho da célula) não
// muda a ordem entre células e a fileira de baixo desenhava por cima do card
// expandido. Componente estável (module-level) para a FlatList não remontar.
const EMPTY_IDS: string[] = [];
function CatalogCellRenderer({
  item,
  children,
  style,
  onLayout,
  ...props
}: CellRendererProps<CatalogRow>) {
  const ids =
    item && item.kind === 'cards' ? item.items.map((i) => `card:${i.key}`) : EMPTY_IDS;
  const containsFocus = useContainsFocus(ids);
  const rowKey = item?.key;
  useEffect(() => {
    return () => {
      if (rowKey) cellLayouts.delete(rowKey); // só células MONTADAS têm layout confiável
    };
  }, [rowKey]);
  return (
    <View
      {...props}
      onLayout={(event: LayoutChangeEvent) => {
        if (rowKey) {
          cellLayouts.set(rowKey, {
            y: event.nativeEvent.layout.y,
            height: event.nativeEvent.layout.height,
          });
        }
        onLayout?.(event); // a virtualização depende deste callback
      }}
      style={[style, containsFocus && styles.cellRaised]}
    >
      {children}
    </View>
  );
}

// Fileira de cards: linha da FlatList
function CardsRow({
  items,
  gridRow,
  watched,
  cardWidth,
  gap,
}: {
  items: LibraryDisplayItem[];
  gridRow: number;
  watched: boolean;
  cardWidth: number;
  gap: number;
}) {
  return (
    <View style={[styles.cardsRow, { gap, marginBottom: gap }]}>
      {items.map((item, col) => {
        // dados derivados calculados aqui (e não dentro de cada card) para o
        // MediaCard memoizado só re-renderizar quando o progresso DELE muda
        const progress = bestProgressOf(item);
        const progressRatio = progress ? Math.min(1, progress.position / progress.duration) : 0;
        const watchedEpisodeCount =
          item.episodes.length > 1 ? item.episodes.filter((episode) => isEpisodeWatched(episode.url)).length : 0;
        return (
          <MediaCard
            key={item.key}
            item={item}
            width={cardWidth}
            watched={watched}
            progressRatio={progressRatio}
            watchedEpisodeCount={watchedEpisodeCount}
            gridRow={gridRow}
            gridCol={col}
          />
        );
      })}
    </View>
  );
}

export default function CatalogSections({ loading }: { loading: boolean }) {
  const state = useVaultState();
  const { columns, cardWidth, gap, horizontalPadding } = useGridMetrics();
  const query = normalizeForSearch(state.searchQuery);

  const listRef = useRef<FlatList<CatalogRow>>(null);
  const offsetRef = useRef(0);
  const contentHeightRef = useRef(0);
  const viewportRef = useRef<SpatialRect | null>(null);
  const outerRef = useRef<View>(null);

  // adaptador scrollTo → scrollToOffset (a navegação de TV centraliza o foco por aqui)
  const scrollTargetRef = useRef<ScrollTarget>({
    scrollTo: (options) => listRef.current?.scrollToOffset({ offset: options.y ?? 0, animated: options.animated }),
  });

  const rowsRef = useRef<CatalogRow[]>([]);

  useEffect(() => {
    return registerScrollContainer('main', scrollTargetRef, false, () => ({
      offset: offsetRef.current,
      viewport: viewportRef.current,
      contentLength: contentHeightRef.current,
    }));
  }, []);

  // Scroll da navegação de TV por ÍNDICE de linha: centraliza a linha do grid
  // pelo layout REAL da célula (cellLayouts). Linha alvo ainda não montada
  // (seção vizinha fora da janela de virtualização) → scrollToIndex, que monta
  // e posiciona; o foco pendente resolve quando os cards registrarem.
  // Sempre SEM animação: scroll direto responde melhor no controle.
  useEffect(() => {
    return registerGridRowScroller((container: string, row: GridRowTarget) => {
      const type = container.startsWith('grid:') ? container.slice(5) : container;
      const rows = rowsRef.current;
      let index = -1;
      if (row === 'first') {
        index = rows.findIndex((r) => r.kind === 'cards' && r.section === type);
      } else if (row === 'last') {
        for (let i = rows.length - 1; i >= 0; i--) {
          const r = rows[i];
          if (r.kind === 'cards' && r.section === type) {
            index = i;
            break;
          }
        }
      } else {
        index = rows.findIndex((r) => r.kind === 'cards' && r.section === type && r.gridRow === row);
      }
      if (index < 0) return false;

      const layout = cellLayouts.get(rows[index].key);
      if (layout) {
        const viewport = viewportRef.current;
        const viewportHeight = viewport
          ? viewport.bottom - viewport.top
          : Dimensions.get('window').height;
        // sem clamp em JS: o contentHeight medido fica DEFASADO quando a seção
        // acabou de montar (conteúdo cresce depois) e cortava o scroll antes do
        // fim real — o nativo clampa overscroll sozinho, no tamanho atual
        const target = Math.max(0, layout.y + layout.height / 2 - viewportHeight / 2);
        if (Math.abs(target - offsetRef.current) < 2) return true; // já está no lugar
        listRef.current?.scrollToOffset({ offset: target, animated: false });
      } else {
        // célula não montada: scrollToIndex monta e centraliza (sem animação —
        // salto longo entre seções; instantâneo é mais confiável no firmware)
        listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
      }
      return true;
    });
  }, []);

  if (!state.isLoggedIn || (loading && !Object.keys(state.library).length && !state.continueWatchingItems.length)) {
    return (
      <View style={styles.loadingScreen}>
        <Spinner />
        <Text style={styles.loadingLabel}>Carregando...</Text>
      </View>
    );
  }

  const seenContinueWatching = new Set<string>();
  const continueWatchingFiltered = state.continueWatchingItems.filter((entry) => {
    if (
      (state.currentTab !== 'all' && entry.item_type !== state.currentTab) ||
      (query && !entry.item_title.toLowerCase().includes(state.searchQuery.toLowerCase()))
    ) {
      return false;
    }
    if (seenContinueWatching.has(entry.item_key)) return false;
    seenContinueWatching.add(entry.item_key);
    return true;
  });

  const continueWatchingReady = continueWatchingFiltered.every((entry) => {
    const item = state.libraryByKey[entry.item_key];
    return item && (item.backdrop || item.poster);
  });

  // ── Monta as linhas da lista ───────────────────────────────────────────────────
  const rows: CatalogRow[] = [];
  let anySection = false;
  const sectionOrder: string[] = []; // ordem VISUAL dos grids p/ navegação de TV

  if (continueWatchingFiltered.length > 0) {
    rows.push({ key: 'cw-title', kind: 'title', label: 'CONTINUAR ASSISTINDO' });
    rows.push({ key: 'cw-row', kind: 'cw', entries: continueWatchingFiltered, ready: continueWatchingReady });
  }

  for (const category of state.categories) {
    if (state.currentTab !== 'all' && state.currentTab !== category.type) continue;
    const allItems = state.library[category.type] || [];
    if (allItems.length === 0) continue;
    // spinner só até a 1ª revelação; depois mantém o grid (itens novos entram como placeholder)
    if (!state.readyTypes.has(category.type) && !isCategoryReady(category.type)) {
      rows.push({ key: `${category.type}:title`, kind: 'title', label: category.label.toUpperCase() });
      rows.push({ key: `${category.type}:loading`, kind: 'sectionLoading' });
      anySection = true;
      continue;
    }
    state.readyTypes.add(category.type);
    const filteredItems = filteredSortedItems(category.type, allItems, query);
    if (filteredItems.length === 0) continue;
    anySection = true;

    rows.push({
      key: `${category.type}:title`,
      kind: 'title',
      label: `${category.label.toUpperCase()} — ${filteredItems.length}`,
    });

    sectionOrder.push(`grid:${category.type}`);
    const unwatched = filteredItems.filter((item) => !isItemFullyWatched(item));
    const watched = filteredItems.filter((item) => isItemFullyWatched(item));
    // gridRow contínuo entre os blocos: ↓ na última linha de não-assistidos cai
    // direto na primeira linha de assistidos (o divisor não é focável)
    let gridRow = 0;
    for (const rowItems of chunk(unwatched, columns)) {
      rows.push({
        key: `${category.type}:u:${gridRow}`,
        kind: 'cards',
        items: rowItems,
        section: category.type,
        gridRow,
        watched: false,
      });
      gridRow++;
    }
    if (unwatched.length > 0 && watched.length > 0) rows.push({ key: `${category.type}:divider`, kind: 'divider' });
    for (const rowItems of chunk(watched, columns)) {
      rows.push({
        key: `${category.type}:w:${gridRow}`,
        kind: 'cards',
        items: rowItems,
        section: category.type,
        gridRow,
        watched: true,
      });
      gridRow++;
    }
    rows.push({ key: `${category.type}:end`, kind: 'spacer', height: 24 });
  }

  if (!anySection && !continueWatchingFiltered.length) rows.push({ key: 'empty', kind: 'empty' });
  rows.push({ key: 'bottom', kind: 'spacer', height: 40 });
  setGridSectionOrder(sectionOrder);
  rowsRef.current = rows;

  const renderRow = ({ item: row }: { item: CatalogRow }) => {
    switch (row.kind) {
      case 'title':
        return <Text style={styles.sectionTitle}>{row.label}</Text>;
      case 'cw':
        return row.ready ? (
          <ContinueWatchingRow entries={row.entries} />
        ) : (
          <View style={styles.loading}>
            <Spinner />
          </View>
        );
      case 'sectionLoading':
        return (
          <View style={styles.loading}>
            <Spinner />
          </View>
        );
      case 'divider':
        return (
          <View style={styles.watchedDivider}>
            <View style={styles.dividerLine} />
            <Text style={styles.dividerLabel}>Assistidos</Text>
            <View style={styles.dividerLine} />
          </View>
        );
      case 'cards':
        return <CardsRow items={row.items} gridRow={row.gridRow} watched={row.watched} cardWidth={cardWidth} gap={gap} />;
      case 'empty':
        return (
          <View style={styles.loading}>
            <Text style={styles.loadingLabel}>Nenhum resultado encontrado.</Text>
          </View>
        );
      case 'spacer':
        return <View style={{ height: row.height }} />;
    }
  };

  return (
    <View
      style={styles.outer}
      ref={outerRef}
      collapsable={false}
      onLayout={() => {
        outerRef.current?.measureInWindow((x, y, width, height) => {
          viewportRef.current = { left: x, top: y, right: x + width, bottom: y + height };
        });
      }}
    >
      <FlatList
        ref={listRef}
        data={rows}
        renderItem={renderRow}
        keyExtractor={(row) => row.key}
        CellRendererComponent={CatalogCellRenderer}
        onScroll={(event) => {
          offsetRef.current = event.nativeEvent.contentOffset.y;
        }}
        onContentSizeChange={(_width, height) => {
          contentHeightRef.current = height;
        }}
        onScrollToIndexFailed={(info) => {
          // alvo fora do range renderizado: aproxima pelo tamanho médio e tenta
          // de novo depois que a virtualização montar a região
          listRef.current?.scrollToOffset({
            offset: Math.max(0, info.averageItemLength * info.index),
            animated: false,
          });
          setTimeout(() => {
            listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.5, animated: false });
          }, 100);
        }}
        scrollEventThrottle={32}
        contentContainerStyle={[styles.main, { paddingHorizontal: horizontalPadding }]}
        initialNumToRender={10}
        maxToRenderPerBatch={8}
        windowSize={9}
        showsVerticalScrollIndicator={false}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  outer: { flex: 1 },
  main: { paddingTop: 8, paddingBottom: 24 },
  loadingScreen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 12,
    minHeight: 200,
  },
  loading: {
    height: 200,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 12,
  },
  loadingLabel: { color: COLORS.muted, fontSize: 14.5, fontFamily: FONTS.regular },
  sectionTitle: {
    fontFamily: FONTS.bebas,
    fontSize: 24,
    letterSpacing: 4,
    color: COLORS.text,
    marginTop: 40,
    marginBottom: 19,
    paddingBottom: 10,
    borderBottomWidth: 2,
    borderBottomColor: COLORS.accent,
  },
  cardsRow: {
    flexDirection: 'row',
    alignItems: 'stretch', // cards da mesma linha com a altura do mais alto
  },
  cellRaised: { zIndex: 30 }, // célula com card focado acima das vizinhas

  watchedDivider: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
    marginBottom: 8,
  },
  dividerLine: { flex: 1, height: 1, backgroundColor: COLORS.border },
  dividerLabel: {
    color: COLORS.muted,
    fontSize: 11,
    letterSpacing: 1.2,
    fontFamily: FONTS.regular,
  },
});
