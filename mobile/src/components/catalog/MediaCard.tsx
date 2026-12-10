import React, { useRef, useState } from 'react';
import { Animated, Image, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { COLORS, FONTS, pct } from '../../theme';
import { CONTINUE_WATCHING_HOLD_MS } from '../../constants/playback';
import { openInfoOverlay } from '../../controllers/playerBridge';
import { promptMarkWatched } from './MarkWatchedOverlay';
import { loadMediaPreview, type MediaPreviewInfo } from '../../services/mediaPreviewService';
import { apiUrl } from '../../services/apiClient';
import { displayTitleOf, episodeCountSummary, formatRuntime } from '../../utils/formatters';
import { parseMediaTags, previewToTags } from '../../utils/mediaTags';
import { useFocusable } from '../../tv/tvNavigation';
import Gradient from '../common/Gradient';
import type { LibraryDisplayItem } from '../../models/vaultAppState';

function PreviewChips({ item, preview }: { item: LibraryDisplayItem; preview: MediaPreviewInfo | null }) {
  // Tags do banco (script/painel) têm prioridade; senão, cai na sondagem ao vivo
  const tagged = parseMediaTags(item.tags) ?? (preview ? previewToTags(preview) : null);
  const chips: React.ReactNode[] = [];

  if (preview?.durationSeconds) {
    chips.push(
      <View key="dur" style={[styles.chip, styles.chipAccent]}>
        <Text style={[styles.chipLabel, { color: COLORS.accent }]}>
          {formatRuntime(preview.durationSeconds)}
          {item.episodes.length > 1 ? ' /ep' : ''}
        </Text>
      </View>,
    );
  }
  if (tagged?.audio) {
    chips.push(
      <View key="dub" style={styles.chip}>
        <Text style={styles.chipLabel}>{tagged.audio}</Text>
      </View>,
    );
  }
  for (const label of tagged?.legendas || []) {
    chips.push(
      <View key={'sub-' + label} style={[styles.chip, styles.chipSub]}>
        <Text style={[styles.chipLabel, { color: COLORS.green }]}>{label}</Text>
      </View>,
    );
  }
  return chips.length > 0 ? <View style={styles.chipRow}>{chips}</View> : null;
}

interface MediaCardProps {
  item: LibraryDisplayItem;
  width: number;
  watched: boolean;
  progressRatio: number;
  watchedEpisodeCount: number;
  gridRow: number;
  gridCol: number;
}

// Memoizado: o catálogo re-renderiza inteiro a cada notify() do estado global;
// os dados derivados (progresso/assistido) chegam como props calculadas no pai,
// então cada card só re-renderiza quando os PRÓPRIOS dados mudam.
function MediaCard({ item, width, watched, progressRatio, watchedEpisodeCount, gridRow, gridCol }: MediaCardProps) {
  const { width: screenWidth } = useWindowDimensions();
  const [posterFailed, setPosterFailed] = useState(false);
  const [preview, setPreview] = useState<MediaPreviewInfo | null>(null);
  const probedRef = useRef(false);
  const probeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scaleAnim = useRef(new Animated.Value(1)).current;
  const shiftAnim = useRef(new Animated.Value(0)).current;

  const title = displayTitleOf(item);

  const { focused, ref } = useFocusable({
    id: `card:${item.key}`,
    container: `grid:${item.type}`,
    restoreKey: { kind: 'grid', key: item.key },
    gridPos: { row: gridRow, col: gridCol },
    onPress: () => openInfoOverlay(item),
    // segurar OK no card → marcar como visto (filme: confirmação; série: seletor)
    onHold: () => void promptMarkWatched(item),
    onFocused: () => {
      // expansão estilo Netflix: cards na borda deslocam "para dentro"
      ref.current?.measureInWindow((x, _y, measuredWidth) => {
        const margin = measuredWidth * 0.3;
        const grow = (measuredWidth * 0.15) / 2;
        let shift = 0;
        if (x < margin) shift = grow;
        else if (x + measuredWidth > screenWidth - margin) shift = -grow;
        shiftAnim.setValue(shift);
      });
      Animated.timing(scaleAnim, { toValue: 1.15, duration: 280, useNativeDriver: true }).start();
      // sonda só depois de 300ms de foco sustentado: passar o foco por cima do
      // card durante a navegação não dispara requests (era parte da lentidão)
      if (!probedRef.current && !probeTimerRef.current) {
        probeTimerRef.current = setTimeout(() => {
          probeTimerRef.current = null;
          probedRef.current = true;
          loadMediaPreview(item).then(setPreview);
        }, 300);
      }
    },
  });

  // volta ao tamanho normal quando perde o foco
  React.useEffect(() => {
    if (!focused) {
      Animated.timing(scaleAnim, { toValue: 1, duration: 220, useNativeDriver: true }).start();
      shiftAnim.setValue(0);
      if (probeTimerRef.current) {
        clearTimeout(probeTimerRef.current);
        probeTimerRef.current = null;
      }
    }
  }, [focused, scaleAnim, shiftAnim]);

  React.useEffect(
    () => () => {
      if (probeTimerRef.current) clearTimeout(probeTimerRef.current);
    },
    [],
  );

  const posterUri = item.poster ? apiUrl(item.poster) : null;

  return (
    // altura auto + alignItems:stretch do grid → todos os cards da linha ficam
    // com a altura do mais alto (mesmo comportamento do CSS grid do web)
    <View ref={ref} collapsable={false} style={{ width, zIndex: focused ? 20 : 0 }}>
      <Animated.View style={{ flex: 1, transform: [{ translateX: shiftAnim }, { scale: scaleAnim }] }}>
        <Pressable
          style={{ flex: 1 }}
          onPress={() => openInfoOverlay(item)}
          // toque longo (celular) = mesmo fluxo do hold de OK na TV
          onLongPress={() => void promptMarkWatched(item)}
          delayLongPress={CONTINUE_WATCHING_HOLD_MS}
        >
          <View style={[styles.card, focused && styles.cardFocused, watched && !focused && { opacity: 0.6 }]}>
            <View style={styles.posterWrap}>
              {posterUri && !posterFailed ? (
                <Image
                  source={{ uri: posterUri }}
                  style={[styles.poster, watched && !focused && { opacity: 0.35 }]}
                  resizeMode="cover"
                  onError={() => setPosterFailed(true)}
                />
              ) : (
                <View style={styles.posterPlaceholder}>
                  <Svg width={32} height={32} viewBox="0 0 24 24" opacity={0.3}>
                    <Rect x={2} y={2} width={20} height={20} rx={2} stroke={COLORS.muted} strokeWidth={1.5} fill="none" />
                  </Svg>
                  <Text style={styles.posterPlaceholderLabel} numberOfLines={3}>
                    {title}
                  </Text>
                </View>
              )}
              {watched && (
                <View style={styles.watchedBadge}>
                  <Svg width={13} height={13} viewBox="0 0 24 24">
                    <Path
                      d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"
                      stroke={COLORS.green}
                      strokeWidth={2}
                      fill="none"
                    />
                    <Circle cx={12} cy={12} r={3} stroke={COLORS.green} strokeWidth={2} fill="none" />
                  </Svg>
                </View>
              )}
              {progressRatio > 0 && (
                <View style={styles.progressTrack}>
                  <View style={[styles.progressFill, { width: pct(progressRatio * 100) }]} />
                </View>
              )}
              <View style={styles.badge}>
                <Text style={styles.badgeLabel}>{item.type.toUpperCase()}</Text>
              </View>
              {/* card-expand: sinopse/chips sobre o poster quando focado */}
              {focused && (
                <View style={styles.expand}>
                  <Gradient
                    colors={[
                      { offset: '0', color: '#0a0a0a', opacity: 0 },
                      { offset: '0.38', color: '#0a0a0a', opacity: 0.99 },
                      { offset: '1', color: '#0a0a0a', opacity: 0.99 },
                    ]}
                  />
                  <View style={styles.expandContent}>
                    <Text style={styles.expandTitle} numberOfLines={2}>
                      {title}
                    </Text>
                    <PreviewChips item={item} preview={preview} />
                    {Boolean(item.overview) && (
                      <Text style={styles.expandSynopsis} numberOfLines={3}>
                        {item.overview}
                      </Text>
                    )}
                  </View>
                </View>
              )}
            </View>
            <View style={styles.info}>
              <View style={styles.titleRow}>
                <View
                  style={[styles.fmtDot, { backgroundColor: item.stream_type === 'hls' ? COLORS.green : COLORS.blue }]}
                />
                <Text style={[styles.title, watched && { opacity: 0.5 }]} numberOfLines={2}>
                  {title}
                </Text>
              </View>
              {item.episodes.length > 1 && watchedEpisodeCount !== item.episodes.length && (
                <View style={styles.metaRow}>
                  <Text style={styles.meta}>{episodeCountSummary(item)}</Text>
                  {watchedEpisodeCount > 0 && (
                    <View style={styles.metaEye}>
                      <Svg width={10} height={10} viewBox="0 0 24 24">
                        <Path
                          d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"
                          stroke={COLORS.green}
                          strokeWidth={2.5}
                          fill="none"
                        />
                        <Circle cx={12} cy={12} r={3} stroke={COLORS.green} strokeWidth={2.5} fill="none" />
                      </Svg>
                      <Text style={styles.metaEyeLabel}>
                        {watchedEpisodeCount}/{item.episodes.length}
                      </Text>
                    </View>
                  )}
                </View>
              )}
            </View>
          </View>
        </Pressable>
      </Animated.View>
    </View>
  );
}

export default React.memo(MediaCard);

const styles = StyleSheet.create({
  card: {
    flex: 1,
    backgroundColor: COLORS.surface,
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  cardFocused: {
    borderColor: COLORS.green,
    shadowColor: COLORS.green,
    shadowOpacity: 0.35,
    shadowRadius: 20,
    elevation: 16,
  },
  posterWrap: { position: 'relative' },
  poster: {
    width: '100%',
    aspectRatio: 2 / 3,
    backgroundColor: COLORS.surface2,
  },
  posterPlaceholder: {
    width: '100%',
    aspectRatio: 2 / 3,
    backgroundColor: COLORS.surface2,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    padding: 16,
  },
  posterPlaceholderLabel: {
    color: COLORS.muted,
    fontSize: 11,
    textAlign: 'center',
    fontFamily: FONTS.regular,
  },
  watchedBadge: {
    position: 'absolute',
    top: 8,
    left: 8,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.75)',
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  progressTrack: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 3,
    backgroundColor: 'rgba(0,0,0,0.4)',
  },
  progressFill: { height: '100%', backgroundColor: COLORS.accent },
  badge: {
    position: 'absolute',
    top: 8,
    right: 8,
    backgroundColor: 'rgba(0,0,0,0.75)',
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 3,
  },
  badgeLabel: {
    color: COLORS.accent,
    fontSize: 9.5,
    fontFamily: FONTS.medium,
    letterSpacing: 0.5,
  },
  expand: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: 48,
    zIndex: 3,
  },
  expandContent: { paddingHorizontal: 11, paddingBottom: 10 },
  expandTitle: {
    fontSize: 13,
    fontFamily: FONTS.bold,
    color: '#fff',
    lineHeight: 17,
    marginBottom: 5,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginBottom: 6 },
  chip: {
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: 'rgba(26,26,26,0.9)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  chipAccent: { borderColor: 'rgba(232,200,74,0.45)' },
  chipSub: { borderColor: 'rgba(74,232,122,0.35)' },
  chipLabel: {
    fontSize: 9,
    fontFamily: FONTS.medium,
    letterSpacing: 0.4,
    color: COLORS.text,
  },
  expandSynopsis: {
    fontSize: 10.5,
    color: 'rgba(255,255,255,0.68)',
    lineHeight: 15,
    fontFamily: FONTS.regular,
  },
  info: { paddingVertical: 9, paddingHorizontal: 11 },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  fmtDot: { width: 7, height: 7, borderRadius: 4 },
  title: {
    fontSize: 12.5,
    fontFamily: FONTS.medium,
    color: COLORS.text,
    lineHeight: 16,
    textAlign: 'center',
    flexShrink: 1,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
    gap: 6,
  },
  meta: { fontSize: 11, color: COLORS.muted, fontFamily: FONTS.regular },
  metaEye: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderWidth: 1,
    borderColor: COLORS.green,
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 5,
  },
  metaEyeLabel: { fontSize: 10, color: COLORS.green, fontFamily: FONTS.regular },
});
