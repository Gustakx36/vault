import React, { useEffect, useRef, useState } from 'react';
import { Animated, Image, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { COLORS, FONTS, pct } from '../../theme';
import { CONTINUE_WATCHING_HOLD_MS } from '../../constants/playback';
import { playerController } from '../../controllers/playerBridge';
import { removeFromContinueWatching } from '../../controllers/progressController';
import { apiUrl } from '../../services/apiClient';
import { vaultAppState, type ContinueWatchingEntry } from '../../models/vaultAppState';
import { confirmDialog } from '../common/VaultDialog';
import { displayTitleOf, formatPlaybackTime } from '../../utils/formatters';
import { registerScrollContainer, useFocusable } from '../../tv/tvNavigation';
import { displayEpisodeNumber } from '../../utils/episodeNumber';
import type { Rect as SpatialRect } from '../../tv/spatial';

function continueWatchingEpisodeTag(entry: ContinueWatchingEntry): string {
  const item = vaultAppState.libraryByKey[entry.item_key];
  if (!item || item.episodes.length <= 1) return '';
  const episodeIndex = item.episodes.findIndex((episode) => episode.url === entry.episode_url);
  if (episodeIndex < 0) return '';
  const episode = item.episodes[episodeIndex];
  if (episode.season) {
    const seasonNumber = String(episode.season).replace(/\D/g, '') || episode.season;
    const seasonEpisodes = item.episodes.filter((candidate) => candidate.season === episode.season);
    const numberInSeason = displayEpisodeNumber(
      episode,
      seasonEpisodes.findIndex((candidate) => candidate.url === entry.episode_url),
    );
    return `T${seasonNumber} · EP ${numberInSeason}`;
  }
  return `EP ${displayEpisodeNumber(episode, episodeIndex)}`;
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

function ContinueWatchingCard({ entry, index }: { entry: ContinueWatchingEntry; index: number }) {
  // sem useVaultState: o pai (CatalogSections) já re-renderiza a fileira a cada
  // notify; assinatura própria por card só duplicava renders
  const state = vaultAppState;
  const { width: screenWidth } = useWindowDimensions();
  const [imageFailed, setImageFailed] = useState(false);
  const removeAnim = useRef(new Animated.Value(1)).current;
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heldRef = useRef(false);

  const cardWidth = screenWidth <= 870 ? 190 : 240;
  const item = state.libraryByKey[entry.item_key];
  const progressRatio = entry.duration > 0 ? Math.min(1, entry.position / entry.duration) : 0;
  const backdropSrc = item?.backdrop ? apiUrl(item.backdrop) : null;
  const posterSrc = item?.poster ? apiUrl(item.poster) : entry.item_poster ? apiUrl(entry.item_poster) : null;
  const imageSrc = backdropSrc || posterSrc;
  const cardTitle = displayTitleOf(item || { title: entry.item_title, pt_title: entry.item_title });
  const episodeTag = continueWatchingEpisodeTag(entry);
  const episodeName = continueWatchingEpisodeName(entry);

  function openFromContinueWatching() {
    const libraryItem = state.libraryByKey[entry.item_key];
    if (libraryItem) {
      playerController()?.openPlayer(libraryItem, { episodeUrl: entry.episode_url, position: entry.position });
    }
  }

  async function deleteEntryWithAnimation() {
    const removed = await removeFromContinueWatching(entry.item_key, entry.episode_url);
    if (!removed) return;
    // animação de saída (scale-out) e o notify remonta a lista sem o card
    Animated.timing(removeAnim, { toValue: 0, duration: 200, useNativeDriver: true }).start(() => {
      setTimeout(() => state.notify(), 60);
    });
  }

  async function confirmDelete() {
    if (
      await confirmDialog({
        title: 'Remover de Continuar Assistindo?',
        text: cardTitle,
        confirmText: 'Remover',
        danger: true,
      })
    ) {
      await deleteEntryWithAnimation();
    }
  }

  const { focused, ref } = useFocusable({
    id: `cw:${entry.episode_url}`,
    container: 'cw-row',
    restoreKey: { kind: 'cw', idx: index },
    onPress: openFromContinueWatching,
    onHold: () => void confirmDelete(),
    onBackDelete: () => void deleteEntryWithAnimation(),
  });

  const cancelHold = () => {
    if (holdTimer.current) clearTimeout(holdTimer.current);
  };
  useEffect(() => cancelHold, []);

  return (
    // altura auto + alignItems:stretch da fileira → cards com a altura do mais alto
    <View ref={ref} collapsable={false}>
      <Animated.View style={{ flex: 1, transform: [{ scale: removeAnim }], opacity: removeAnim }}>
        <Pressable
          style={{ flex: 1 }}
          onPressIn={() => {
            heldRef.current = false;
            cancelHold();
            holdTimer.current = setTimeout(() => {
              heldRef.current = true;
              void confirmDelete();
            }, CONTINUE_WATCHING_HOLD_MS);
          }}
          onPressOut={cancelHold}
          onPress={() => {
            if (heldRef.current) {
              heldRef.current = false;
              return; // foi long-press → não abre o vídeo
            }
            openFromContinueWatching();
          }}
        >
          <View style={[styles.card, { width: cardWidth }, focused && styles.cardFocused]}>
            <View style={styles.posterWrap}>
              {imageSrc && !imageFailed ? (
                <Image
                  source={{ uri: imageSrc }}
                  style={styles.poster}
                  resizeMode="cover"
                  onError={() => setImageFailed(true)}
                />
              ) : (
                <View style={[styles.poster, styles.posterPlaceholder]}>
                  <Svg width={28} height={28} viewBox="0 0 24 24" opacity={0.4}>
                    <Rect x={2} y={2} width={20} height={20} rx={2} stroke={COLORS.muted} strokeWidth={1.5} fill="none" />
                  </Svg>
                </View>
              )}
              <TouchableOpacity style={styles.deleteButton} onPress={() => void deleteEntryWithAnimation()}>
                <Svg width={13} height={13} viewBox="0 0 24 24">
                  <Path
                    d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6h14z"
                    stroke="#fff"
                    strokeWidth={2}
                    fill="none"
                  />
                </Svg>
              </TouchableOpacity>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: pct(progressRatio * 100) }]} />
              </View>
            </View>
            <View style={styles.info}>
              <Text style={styles.title} numberOfLines={1}>
                {cardTitle}
              </Text>
              {Boolean(episodeTag) && <Text style={styles.episodeTag}>{episodeTag}</Text>}
              {Boolean(episodeName) && (
                <Text style={styles.episodeName} numberOfLines={1}>
                  {episodeName}
                </Text>
              )}
              <Text style={styles.remaining}>{formatPlaybackTime(entry.duration - entry.position)} restantes</Text>
            </View>
          </View>
        </Pressable>
      </Animated.View>
    </View>
  );
}

export default function ContinueWatchingRow({ entries }: { entries: ContinueWatchingEntry[] }) {
  const scrollRef = useRef<ScrollView>(null);
  const offsetRef = useRef(0);
  const contentWidthRef = useRef(0);
  const viewportRef = useRef<SpatialRect | null>(null);
  const containerRef = useRef<View>(null);

  useEffect(() => {
    return registerScrollContainer('cw-row', scrollRef, true, () => ({
      offset: offsetRef.current,
      viewport: viewportRef.current,
      contentLength: contentWidthRef.current,
    }));
  }, []);

  return (
    <View
      ref={containerRef}
      collapsable={false}
      onLayout={() => {
        containerRef.current?.measureInWindow((x, y, width, height) => {
          viewportRef.current = { left: x, top: y, right: x + width, bottom: y + height };
        });
      }}
    >
      <ScrollView
        ref={scrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        onScroll={(event) => {
          offsetRef.current = event.nativeEvent.contentOffset.x;
        }}
        onContentSizeChange={(width) => {
          contentWidthRef.current = width;
        }}
        scrollEventThrottle={32}
        contentContainerStyle={styles.row}
      >
        {entries.map((entry, index) => (
          <ContinueWatchingCard key={entry.episode_url} entry={entry} index={index} />
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 12,
    paddingBottom: 12,
    paddingHorizontal: 4,
    paddingTop: 4,
  },
  card: {
    flex: 1,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    overflow: 'hidden',
  },
  cardFocused: {
    borderColor: COLORS.green,
    shadowColor: COLORS.green,
    shadowOpacity: 0.35,
    shadowRadius: 16,
    elevation: 12,
  },
  posterWrap: { position: 'relative' },
  poster: {
    width: '100%',
    aspectRatio: 16 / 9,
    backgroundColor: COLORS.surface2,
  },
  posterPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  deleteButton: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
    opacity: 0.85,
  },
  progressTrack: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 3,
    backgroundColor: 'rgba(255,255,255,0.15)',
  },
  progressFill: { height: '100%', backgroundColor: COLORS.accent },
  info: { paddingVertical: 8, paddingHorizontal: 10 },
  title: { fontSize: 12, fontFamily: FONTS.medium, color: COLORS.text },
  episodeTag: {
    fontSize: 10,
    fontFamily: FONTS.bold,
    color: COLORS.accent,
    marginTop: 3,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  episodeName: { fontSize: 10, color: COLORS.muted, marginTop: 1, fontFamily: FONTS.regular },
  remaining: { fontSize: 10, color: COLORS.accent, marginTop: 2, fontFamily: FONTS.regular },
});
