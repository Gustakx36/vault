import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { COLORS, FONTS } from '../../theme';

// Checkbox estilizado (RN não tem nativo) — usado no painel admin
export default function Checkbox({
  checked,
  label,
  onChange,
  bold = false,
  accent = false,
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
  bold?: boolean;
  accent?: boolean;
}) {
  return (
    <TouchableOpacity style={styles.row} onPress={() => onChange(!checked)} activeOpacity={0.7}>
      <View style={[styles.box, checked && styles.boxChecked]}>
        {checked && <Text style={styles.mark}>✓</Text>}
      </View>
      <Text
        style={[
          styles.label,
          bold && { fontFamily: FONTS.bold },
          accent && { color: COLORS.accent },
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingVertical: 4,
  },
  box: {
    width: 18,
    height: 18,
    borderRadius: 3,
    borderWidth: 1.5,
    borderColor: COLORS.muted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxChecked: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  mark: {
    color: '#000',
    fontSize: 12,
    fontWeight: 'bold',
    lineHeight: 14,
  },
  label: {
    color: COLORS.text,
    fontSize: 13,
    fontFamily: FONTS.regular,
    flexShrink: 1,
  },
});
