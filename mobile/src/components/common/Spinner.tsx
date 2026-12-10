import React, { useEffect, useRef } from 'react';
import { Animated, Easing } from 'react-native';
import { COLORS } from '../../theme';

// Spinner do app original: anel com topo dourado girando (globals.css .spinner)
export default function Spinner({ size = 20, borderWidth = 2 }: { size?: number; borderWidth?: number }) {
  const rotation = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(rotation, {
        toValue: 1,
        duration: 800,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [rotation]);

  const spin = rotation.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  return (
    <Animated.View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        borderWidth,
        borderColor: COLORS.border,
        borderTopColor: COLORS.accent,
        transform: [{ rotate: spin }],
      }}
    />
  );
}
