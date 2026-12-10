import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BackHandler,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { COLORS, FONTS } from '../../theme';
import { HOLD_RELEASE_GRACE_MS } from '../../constants/playback';
import { loadContinueWatching, isItemFullyWatched } from '../../controllers/libraryController';
import { isEpisodeWatched, setEpisodesWatched } from '../../controllers/progressController';
import { vaultAppState, type LibraryDisplayItem, type LibraryEpisode } from '../../models/vaultAppState';
import { displayTitleOf } from '../../utils/formatters';
import { addKeyListener } from '../../native/keyEvents';
import { setDialogOpen, useTvMode } from '../../tv/tvNavigation';
import { confirmDialog, vaultAlert } from '../common/VaultDialog';
import { displayEpisodeNumber } from '../../utils/episodeNumber';

// ── Marcar como visto (long-press OK num card do catálogo) ──────────────────────
// Filme (episódio único): confirmação simples (VaultDialog).
// Série: overlay de tela inteira para selecionar episódios — UMA temporada por
// vez (séries longas): ◀ na borda esquerda volta a temporada, ▶ na borda
// direita avança (nada acontece nos extremos). Item selecionado fica com borda
// amarela e fundo amarelo claro; "Salvar" aplica a seleção (marca selecionados
// e desmarca deselecionados). A seleção é preservada ao trocar de temporada.
// Overlay NA MESMA janela (nada de <Modal>: outra Window mata as teclas na TV).
// Scroll SEMPRE instantâneo (regra da navegação por controle).

let openOverlay: ((item: LibraryDisplayItem) => void) | null = null;

async function refreshCatalogAfterSave(): Promise<void> {
  await loadContinueWatching().catch(() => {});
  vaultAppState.notify();
}

export async function promptMarkWatched(item: LibraryDisplayItem): Promise<void> {
  if (item.episodes.length > 1) {
    openOverlay?.(item);
    return;
  }
  const watched = isItemFullyWatched(item);
  const confirmed = await confirmDialog({
    title: watched ? 'Remover marcação de visto?' : 'Definir como Visto?',
    text: displayTitleOf(item),
    confirmText: watched ? 'Remover Visto' : 'Definir como Visto',
    cancelText: 'Cancelar',
  });
  if (!confirmed) return;
  const saved = await setEpisodesWatched(item, item.episodes, !watched);
  if (!saved) {
    await vaultAlert('Erro', 'Não foi possível salvar. Tente novamente.');
    return;
  }
  await refreshCatalogAfterSave();
}

// Etiqueta curta do episódio (T1 · EP 2 quando há temporadas; EP n em série flat)
function episodeTagOf(item: LibraryDisplayItem, episode: LibraryEpisode, globalIndex: number): string {
  if (episode.season) {
    const seasonNumber = String(episode.season).replace(/\D/g, '') || episode.season;
    const seasonEpisodes = item.episodes.filter((candidate) => candidate.season === episode.season);
    const numberInSeason = displayEpisodeNumber(
      episode,
      seasonEpisodes.findIndex((candidate) => candidate.url === episode.url),
    );
    return `T${seasonNumber} · EP ${numberInSeason}`;
  }
  return `EP ${displayEpisodeNumber(episode, globalIndex)}`;
}

interface SeasonEpisode {
  episode: LibraryEpisode;
  globalIndex: number;
}
interface SeasonGroup {
  season: string | null;
  episodes: SeasonEpisode[];
}

// Mesma regra de agrupamento do PlayerModal (temporadas distintas na ordem)
function seasonGroupsOf(item: LibraryDisplayItem): SeasonGroup[] {
  const indexed = item.episodes.map((episode, globalIndex) => ({ episode, globalIndex }));
  const hasSeasons = item.episodes.some((episode) => episode.season);
  if (!hasSeasons) return [{ season: null, episodes: indexed }];
  const seasons = [...new Set(item.episodes.map((episode) => episode.season ?? null))];
  return seasons.map((season) => ({
    season,
    episodes: indexed.filter((entry) => (entry.episode.season ?? null) === season),
  }));
}

function seasonLabelOf(season: string | null): string {
  if (season == null) return 'Episódios';
  const digits = String(season).replace(/\D/g, '');
  return digits ? `Temporada ${digits}` : String(season);
}

const CHIP_HEIGHT = 58;
const CHIP_GAP = 10;
const BAR_BUTTONS = ['all', 'cancel', 'save'] as const;
type OverlayFocus = { zone: 'grid'; index: number } | { zone: 'bar'; index: number };

export default function MarkWatchedOverlay() {
  const { width, height } = useWindowDimensions();
  const tvMode = useTvMode();
  const [item, setItem] = useState<LibraryDisplayItem | null>(null);
  const [seasonIndex, setSeasonIndex] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [focus, setFocus] = useState<OverlayFocus>({ zone: 'grid', index: 0 });
  const scrollRef = useRef<ScrollView>(null);
  const scrollViewportHeight = useRef(0);
  const savingRef = useRef(false);
  savingRef.current = saving;

  const itemRef = useRef<LibraryDisplayItem | null>(null);
  itemRef.current = item;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const focusRef = useRef(focus);
  focusRef.current = focus;

  const seasonGroups = useMemo(() => (item ? seasonGroupsOf(item) : []), [item]);
  const seasonGroupsRef = useRef(seasonGroups);
  seasonGroupsRef.current = seasonGroups;
  const seasonIndexRef = useRef(0);
  seasonIndexRef.current = seasonIndex;

  const columns = width <= 600 ? 2 : width <= 1000 ? 3 : 4;
  const columnsRef = useRef(columns);
  columnsRef.current = columns;

  useEffect(() => {
    openOverlay = (itemToMark: LibraryDisplayItem) => {
      const watchedNow = new Set(
        itemToMark.episodes.filter((episode) => isEpisodeWatched(episode.url)).map((episode) => episode.url),
      );
      setSelected(watchedNow);
      setSaving(false);
      setSeasonIndex(0);
      setFocus({ zone: 'grid', index: 0 });
      setItem(itemToMark);
      setDialogOpen(true); // navegação principal para de processar teclas
    };
    return () => {
      openOverlay = null;
    };
  }, []);

  const close = () => {
    setItem(null);
    setDialogOpen(false);
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  // troca de temporada: foco volta pro primeiro item e o scroll vai pro topo
  const goToSeason = (nextIndex: number) => {
    const groups = seasonGroupsRef.current;
    if (nextIndex < 0 || nextIndex >= groups.length) return; // extremos: nada acontece
    setSeasonIndex(nextIndex);
    setFocus({ zone: 'grid', index: 0 });
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };
  const goToSeasonRef = useRef(goToSeason);
  goToSeasonRef.current = goToSeason;

  const toggleEpisode = (url: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  };

  const hasChanges = useMemo(() => {
    if (!item) return false;
    return item.episodes.some((episode) => selected.has(episode.url) !== isEpisodeWatched(episode.url));
  }, [item, selected]);
  const hasChangesRef = useRef(hasChanges);
  hasChangesRef.current = hasChanges;

  const save = async () => {
    const activeItem = itemRef.current;
    if (!activeItem || savingRef.current || !hasChangesRef.current) return;
    setSaving(true);
    const currentSelection = selectedRef.current;
    const toMark = activeItem.episodes.filter(
      (episode) => currentSelection.has(episode.url) && !isEpisodeWatched(episode.url),
    );
    const toUnmark = activeItem.episodes.filter(
      (episode) => !currentSelection.has(episode.url) && isEpisodeWatched(episode.url),
    );
    let ok = true;
    if (toMark.length) ok = (await setEpisodesWatched(activeItem, toMark, true)) && ok;
    if (toUnmark.length) ok = (await setEpisodesWatched(activeItem, toUnmark, false)) && ok;
    setSaving(false);
    if (!ok) {
      await vaultAlert('Erro', 'Não foi possível salvar. Tente novamente.');
      return;
    }
    closeRef.current();
    await refreshCatalogAfterSave();
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  // "Selecionar temporada": age só na temporada visível (séries longas)
  const toggleSeasonAll = () => {
    const group = seasonGroupsRef.current[seasonIndexRef.current];
    if (!group) return;
    setSelected((current) => {
      const next = new Set(current);
      const allSelected = group.episodes.every((entry) => next.has(entry.episode.url));
      for (const entry of group.episodes) {
        if (allSelected) next.delete(entry.episode.url);
        else next.add(entry.episode.url);
      }
      return next;
    });
  };
  const toggleSeasonAllRef = useRef(toggleSeasonAll);
  toggleSeasonAllRef.current = toggleSeasonAll;

  // centraliza a linha focada — posição DETERMINÍSTICA (altura fixa dos chips),
  // nada de measureInWindow; scroll direto, sem animação
  const scrollToRow = (row: number) => {
    const viewport = scrollViewportHeight.current || height * 0.6;
    const target = Math.max(0, row * (CHIP_HEIGHT + CHIP_GAP) - viewport / 2 + CHIP_HEIGHT / 2);
    scrollRef.current?.scrollTo({ y: target, animated: false });
  };

  const toggleFocused = () => {
    const currentFocus = focusRef.current;
    if (currentFocus.zone === 'grid') {
      const group = seasonGroupsRef.current[seasonIndexRef.current];
      const entry = group?.episodes[currentFocus.index];
      if (entry) toggleEpisode(entry.episode.url);
      return;
    }
    const button = BAR_BUTTONS[currentFocus.index];
    if (button === 'all') toggleSeasonAllRef.current();
    else if (button === 'cancel') closeRef.current();
    else void saveRef.current();
  };
  const toggleFocusedRef = useRef(toggleFocused);
  toggleFocusedRef.current = toggleFocused;

  // ── Teclas do controle (o overlay é dono das teclas enquanto aberto) ──────────
  useEffect(() => {
    if (!item) return;

    const moveFocus = (direction: 'up' | 'down' | 'left' | 'right') => {
      const currentFocus = focusRef.current;
      const cols = columnsRef.current;
      const currentSeason = seasonIndexRef.current;
      const episodeCount = seasonGroupsRef.current[currentSeason]?.episodes.length || 0;

      if (currentFocus.zone === 'bar') {
        if (direction === 'left' || direction === 'right') {
          const nextIndex = currentFocus.index + (direction === 'right' ? 1 : -1);
          if (nextIndex >= 0 && nextIndex < BAR_BUTTONS.length) setFocus({ zone: 'bar', index: nextIndex });
          return;
        }
        if (direction === 'up') {
          const lastIndex = episodeCount - 1;
          setFocus({ zone: 'grid', index: lastIndex });
          scrollToRow(Math.floor(lastIndex / cols));
        }
        return;
      }

      const index = currentFocus.index;
      if (direction === 'left' || direction === 'right') {
        const nextIndex = index + (direction === 'right' ? 1 : -1);
        const withinRow =
          nextIndex >= 0 && nextIndex < episodeCount && Math.floor(nextIndex / cols) === Math.floor(index / cols);
        if (withinRow) {
          setFocus({ zone: 'grid', index: nextIndex });
          return;
        }
        // borda da linha → troca de temporada (◀ volta, ▶ avança; extremos travam)
        goToSeasonRef.current(currentSeason + (direction === 'right' ? 1 : -1));
        return;
      }
      const nextIndex = index + (direction === 'down' ? cols : -cols);
      if (direction === 'down' && nextIndex >= episodeCount) {
        // linha de baixo mais curta → cai no último episódio; já na última → rodapé
        const lastRow = Math.floor((episodeCount - 1) / cols);
        if (Math.floor(index / cols) < lastRow) {
          setFocus({ zone: 'grid', index: episodeCount - 1 });
          scrollToRow(lastRow);
          return;
        }
        setFocus({ zone: 'bar', index: BAR_BUTTONS.length - 1 }); // desce direto no Salvar
        scrollRef.current?.scrollToEnd({ animated: false });
        return;
      }
      if (nextIndex >= 0 && nextIndex < episodeCount) {
        setFocus({ zone: 'grid', index: nextIndex });
        scrollToRow(Math.floor(nextIndex / cols));
      }
    };

    // OK precisa ser "fresco": o Enter seguro que ABRIU o overlay (long-press)
    // ainda manda pares down/up — mesma regra do VaultDialog.
    let sawOkUp = false;
    let lastOkUpAt = 0;
    const removeKeys = addKeyListener((event) => {
      if (event.key === 'ok') {
        if (event.action !== 'down') {
          sawOkUp = true;
          lastOkUpAt = Date.now();
          return true;
        }
        if (event.repeatCount > 0) return true;
        if (!sawOkUp || Date.now() - lastOkUpAt < HOLD_RELEASE_GRACE_MS) return true;
        toggleFocusedRef.current();
        return true;
      }
      if (event.action !== 'down') return true;
      if (event.key === 'up' || event.key === 'down' || event.key === 'left' || event.key === 'right') {
        if (event.repeatCount === 0) moveFocus(event.key);
        return true;
      }
      if (event.key === 'escape') {
        closeRef.current();
        return true;
      }
      return true; // engole todo o resto enquanto aberto
    });

    const backSubscription = BackHandler.addEventListener('hardwareBackPress', () => {
      closeRef.current();
      return true;
    });

    return () => {
      removeKeys();
      backSubscription.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);

  if (!item) return null;

  const title = displayTitleOf(item);
  const chipWidth = (width - 48 - (columns - 1) * CHIP_GAP) / columns;
  const group = seasonGroups[Math.min(seasonIndex, seasonGroups.length - 1)];
  const multiSeason = seasonGroups.length > 1;
  const seasonAllSelected = group.episodes.every((entry) => selected.has(entry.episode.url));

  return (
    <View style={styles.overlay}>
      <View style={styles.header}>
        <Text style={styles.title}>MARCAR COMO VISTO</Text>
        <Text style={styles.subtitle} numberOfLines={1}>
          {title} — {selected.size}/{item.episodes.length} selecionado{selected.size === 1 ? '' : 's'}
        </Text>
        {multiSeason && (
          <View style={styles.seasonRow}>
            <TouchableOpacity
              style={[styles.seasonArrow, seasonIndex === 0 && styles.seasonArrowDisabled]}
              onPress={() => goToSeason(seasonIndex - 1)}
              disabled={seasonIndex === 0}
            >
              <Text style={styles.seasonArrowLabel}>‹</Text>
            </TouchableOpacity>
            <Text style={styles.seasonLabel}>
              {seasonLabelOf(group.season)}
              <Text style={styles.seasonCount}>
                {'  '}
                {seasonIndex + 1}/{seasonGroups.length}
              </Text>
            </Text>
            <TouchableOpacity
              style={[styles.seasonArrow, seasonIndex === seasonGroups.length - 1 && styles.seasonArrowDisabled]}
              onPress={() => goToSeason(seasonIndex + 1)}
              disabled={seasonIndex === seasonGroups.length - 1}
            >
              <Text style={styles.seasonArrowLabel}>›</Text>
            </TouchableOpacity>
            {tvMode && <Text style={styles.seasonHint}>◀ ▶ nas bordas trocam de temporada</Text>}
          </View>
        )}
      </View>
      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        onLayout={(event) => {
          scrollViewportHeight.current = event.nativeEvent.layout.height;
        }}
        contentContainerStyle={styles.gridContent}
      >
        <View style={[styles.grid, { gap: CHIP_GAP }]}>
          {group.episodes.map((entry, index) => {
            const isSelected = selected.has(entry.episode.url);
            const isFocused = tvMode && focus.zone === 'grid' && focus.index === index;
            return (
              <TouchableOpacity
                key={entry.episode.url}
                style={[
                  styles.chip,
                  { width: chipWidth },
                  isSelected && styles.chipSelected,
                  isFocused && styles.chipFocused,
                ]}
                onPress={() => toggleEpisode(entry.episode.url)}
              >
                <Text style={[styles.chipTag, isSelected && styles.chipTagSelected]}>
                  {episodeTagOf(item, entry.episode, entry.globalIndex)}
                </Text>
                <Text style={styles.chipName} numberOfLines={1}>
                  {entry.episode.tmdb_name || entry.episode.name}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </ScrollView>
      <View style={styles.bar}>
        <TouchableOpacity
          style={[styles.barButton, tvMode && focus.zone === 'bar' && focus.index === 0 && styles.barFocused]}
          onPress={toggleSeasonAll}
        >
          <Text style={styles.barLabel}>
            {multiSeason
              ? seasonAllSelected
                ? 'Limpar temporada'
                : 'Selecionar temporada'
              : seasonAllSelected
                ? 'Limpar seleção'
                : 'Selecionar todos'}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.barButton, tvMode && focus.zone === 'bar' && focus.index === 1 && styles.barFocused]}
          onPress={close}
        >
          <Text style={styles.barLabel}>Cancelar</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[
            styles.barButton,
            styles.saveButton,
            !hasChanges && styles.saveDisabled,
            tvMode && focus.zone === 'bar' && focus.index === 2 && styles.barFocused,
          ]}
          onPress={() => void save()}
          disabled={!hasChanges || saving}
        >
          <Text style={[styles.saveLabel, !hasChanges && styles.saveLabelDisabled]}>
            {saving ? 'Salvando…' : 'Salvar'}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(10,10,10,0.97)',
    zIndex: 9000,
    elevation: 20,
  },
  header: {
    paddingHorizontal: 24,
    paddingTop: 20,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  title: {
    fontFamily: FONTS.bebas,
    fontSize: 26,
    letterSpacing: 3,
    color: COLORS.accent,
  },
  subtitle: {
    color: COLORS.muted,
    fontSize: 13.5,
    fontFamily: FONTS.regular,
    marginTop: 2,
  },
  seasonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 10,
  },
  seasonArrow: {
    width: 34,
    height: 30,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  seasonArrowDisabled: { opacity: 0.3 },
  seasonArrowLabel: { color: COLORS.text, fontSize: 18, lineHeight: 20, fontFamily: FONTS.bold },
  seasonLabel: { color: COLORS.text, fontSize: 14.5, fontFamily: FONTS.bold },
  seasonCount: { color: COLORS.muted, fontSize: 12, fontFamily: FONTS.regular },
  seasonHint: {
    color: COLORS.muted,
    fontSize: 11,
    fontFamily: FONTS.regular,
    marginLeft: 'auto',
  },
  scroll: { flex: 1 },
  gridContent: { padding: 24 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  // borda sempre presente (2px) — foco/seleção só trocam a COR (sem "pulo")
  chip: {
    height: CHIP_HEIGHT,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
  chipSelected: {
    borderColor: COLORS.accent,
    backgroundColor: 'rgba(232,200,74,0.16)', // amarelo claro
  },
  chipFocused: { borderColor: COLORS.green },
  chipTag: {
    fontSize: 11,
    fontFamily: FONTS.bold,
    color: COLORS.muted,
    letterSpacing: 0.8,
  },
  chipTagSelected: { color: COLORS.accent },
  chipName: {
    fontSize: 12.5,
    fontFamily: FONTS.regular,
    color: COLORS.text,
    marginTop: 2,
  },
  bar: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    backgroundColor: COLORS.surface,
  },
  // botões dividem a largura no celular (flex + maxWidth) — nada estoura
  barButton: {
    flex: 1,
    maxWidth: 220,
    alignItems: 'center',
    borderRadius: 6,
    borderWidth: 2,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface2,
    paddingVertical: 9,
    paddingHorizontal: 8,
  },
  barFocused: { borderColor: COLORS.green },
  barLabel: { color: COLORS.text, fontSize: 13, fontFamily: FONTS.medium },
  saveButton: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
  saveDisabled: { backgroundColor: COLORS.surface2, borderColor: COLORS.border },
  saveLabel: { color: '#000', fontSize: 13.5, fontFamily: FONTS.bold },
  saveLabelDisabled: { color: COLORS.muted },
});
