import React, { useRef, useState } from 'react';
import { View, StyleSheet, type LayoutChangeEvent, type GestureResponderEvent } from 'react-native';
import { COLORS, pct } from '../../theme';

// ── Slider por gesto (substitui <input type="range">) ───────────────────────────
// Usado em: seek/volume do player, sliders de legenda (tamanho/posição) e controle
// remoto. Comportamento igual ao <input type="range"> do web:
//   • toque simples → valor salta para o ponto tocado (onValueChange) e o
//     onSlidingComplete dispara ao soltar (equivale ao 'change');
//   • arrastar → onValueChange contínuo (visual), onSlidingComplete só ao soltar.
// Detalhes de robustez:
//   • usa pageX − esquerda medida da trilha (locationX no Android salta quando o
//     dedo passa sobre filhos — fill/thumb);
//   • onResponderTerminationRequest=false impede o ScrollView pai de roubar o
//     gesto no meio do arrasto (era o motivo dos sliders de legenda não funcionarem).
export interface SliderProps {
  min: number;
  max: number;
  step?: number;
  value: number;
  width?: number | `${number}%`;
  trackColor?: string;
  fillColor?: string;
  thumbColor?: string;
  disabled?: boolean;
  onValueChange?: (value: number) => void; // durante o arrasto (equivale a onInput)
  onSlidingComplete?: (value: number) => void; // ao soltar (equivale a onChange)
  focused?: boolean; // navegação de TV: destaca quando em edição
}

export default function Slider({
  min,
  max,
  step = 0,
  value,
  width = '100%',
  trackColor = 'rgba(255,255,255,0.18)',
  fillColor = COLORS.accent,
  thumbColor = COLORS.accent,
  disabled = false,
  onValueChange,
  onSlidingComplete,
  focused = false,
}: SliderProps) {
  const [trackWidth, setTrackWidth] = useState(0);
  const [dragValue, setDragValue] = useState<number | null>(null);
  const dragging = useRef(false);
  const latestValue = useRef(value);
  const containerRef = useRef<View>(null);
  const trackLeft = useRef<number | null>(null);
  const lastPageX = useRef(0);

  const clampToStep = (raw: number): number => {
    let next = Math.min(max, Math.max(min, raw));
    // quantiza a partir do MIN (offset arredondado + min de volta) — sem somar o
    // min o valor máximo alcançável virava (max − min): o slider nunca chegava ao fim
    if (step > 0) next = Math.min(max, Math.max(min, min + Math.round((next - min) / step) * step));
    return Math.round(next * 1000) / 1000;
  };

  const valueFromPageX = (pageX: number): number => {
    if (trackWidth <= 0 || trackLeft.current === null) return latestValue.current;
    const ratio = Math.min(1, Math.max(0, (pageX - trackLeft.current) / trackWidth));
    return clampToStep(min + ratio * (max - min));
  };

  const applyDrag = (pageX: number) => {
    if (!dragging.current) return; // measure assíncrono pode resolver após o release
    const next = valueFromPageX(pageX);
    if (next !== latestValue.current || dragValue === null) {
      latestValue.current = next;
      setDragValue(next);
      onValueChange?.(next);
    }
  };

  const effective = dragValue !== null ? dragValue : value;
  const ratio = max > min ? (effective - min) / (max - min) : 0;

  return (
    <View
      ref={containerRef}
      collapsable={false}
      style={[styles.touchArea, { width }, disabled && { opacity: 0.4 }]}
      onLayout={(layoutEvent: LayoutChangeEvent) => {
        setTrackWidth(layoutEvent.nativeEvent.layout.width);
        // esquerda absoluta da trilha (pageX do toque é absoluto)
        containerRef.current?.measureInWindow((x) => {
          if (isFinite(x)) trackLeft.current = x;
        });
      }}
      onStartShouldSetResponder={() => !disabled}
      onMoveShouldSetResponder={() => !disabled}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(event: GestureResponderEvent) => {
        dragging.current = true;
        lastPageX.current = event.nativeEvent.pageX;
        // trackLeft já vem do onLayout; aplica de imediato (tap rápido não pode
        // depender de callback assíncrono) e re-mede para o caso de layout movido
        if (trackLeft.current !== null) applyDrag(lastPageX.current);
        containerRef.current?.measureInWindow((x) => {
          if (isFinite(x)) trackLeft.current = x;
          applyDrag(lastPageX.current);
        });
      }}
      onResponderMove={(event: GestureResponderEvent) => {
        if (!dragging.current) return;
        lastPageX.current = event.nativeEvent.pageX;
        applyDrag(lastPageX.current);
      }}
      onResponderRelease={() => {
        // recalcula SÍNCRONO no soltar — o seek final nunca usa valor obsoleto
        if (trackLeft.current !== null) latestValue.current = valueFromPageX(lastPageX.current);
        dragging.current = false;
        setDragValue(null);
        onSlidingComplete?.(latestValue.current);
      }}
      onResponderTerminate={() => {
        if (trackLeft.current !== null) latestValue.current = valueFromPageX(lastPageX.current);
        dragging.current = false;
        setDragValue(null);
        onSlidingComplete?.(latestValue.current);
      }}
    >
      <View style={[styles.track, { backgroundColor: trackColor }, focused && styles.trackFocused]}>
        <View style={[styles.fill, { backgroundColor: fillColor, width: pct(ratio * 100) }]} />
      </View>
      <View
        style={[
          styles.thumb,
          { backgroundColor: thumbColor, left: Math.max(0, ratio * Math.max(0, trackWidth - 14)) },
          focused && styles.thumbFocused,
        ]}
        pointerEvents="none"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  touchArea: {
    height: 28,
    justifyContent: 'center',
  },
  track: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  trackFocused: {
    height: 6,
  },
  fill: {
    height: '100%',
    borderRadius: 2,
  },
  thumb: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderRadius: 7,
    top: 7,
  },
  thumbFocused: {
    borderWidth: 2,
    borderColor: COLORS.green,
    transform: [{ scale: 1.2 }],
  },
});
