import React from 'react';
import { StyleSheet, type ViewStyle } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

// Gradiente vertical (substitui linear-gradient do CSS) — usado nos overlays
export default function Gradient({
  colors,
  style,
  pointerEvents = 'none',
}: {
  colors: Array<{ offset: string; color: string; opacity: number }>;
  style?: ViewStyle | ViewStyle[];
  pointerEvents?: 'none' | 'auto';
}) {
  return (
    <Svg style={[StyleSheet.absoluteFill, style as ViewStyle]} pointerEvents={pointerEvents} preserveAspectRatio="none" viewBox="0 0 1 1">
      <Defs>
        <LinearGradient id="grad" x1="0" y1="0" x2="0" y2="1">
          {colors.map((stop, index) => (
            <Stop key={index} offset={stop.offset} stopColor={stop.color} stopOpacity={stop.opacity} />
          ))}
        </LinearGradient>
      </Defs>
      <Rect x="0" y="0" width="1" height="1" fill="url(#grad)" />
    </Svg>
  );
}
