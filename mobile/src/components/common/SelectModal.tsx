import React, { useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { COLORS, FONTS } from '../../theme';

// Substitui <select> (usado nos seletores de legenda/áudio do controle remoto)
export interface SelectOption {
  value: string;
  label: string;
}

export default function SelectModal({
  label,
  options,
  value,
  disabled = false,
  onChange,
}: {
  label: string;
  options: SelectOption[];
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value);

  return (
    <View style={styles.wrap}>
      <Text style={styles.label}>{label}</Text>
      <TouchableOpacity
        style={[styles.trigger, disabled && { opacity: 0.4 }]}
        disabled={disabled}
        onPress={() => setOpen(true)}
      >
        <Text style={styles.triggerText} numberOfLines={1}>
          {selected?.label || options[0]?.label || '—'}
        </Text>
        <Text style={styles.chevron}>▾</Text>
      </TouchableOpacity>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={() => setOpen(false)}>
          <View style={styles.menu}>
            <Text style={styles.menuTitle}>{label}</Text>
            <ScrollView style={{ maxHeight: 320 }}>
              {options.map((option) => (
                <TouchableOpacity
                  key={option.value}
                  style={styles.option}
                  onPress={() => {
                    setOpen(false);
                    onChange(option.value);
                  }}
                >
                  <Text style={[styles.optionText, option.value === value && styles.optionActive]}>
                    {option.value === value ? '✓ ' : '   '}
                    {option.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, gap: 3 },
  label: { fontSize: 10.5, color: COLORS.muted, fontFamily: FONTS.regular },
  trigger: {
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  triggerText: { flex: 1, color: COLORS.text, fontSize: 12.5, fontFamily: FONTS.regular },
  chevron: { color: COLORS.muted, fontSize: 11 },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  menu: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    width: '100%',
    maxWidth: 340,
    paddingVertical: 8,
  },
  menuTitle: {
    color: COLORS.muted,
    fontSize: 10,
    letterSpacing: 1.8,
    textTransform: 'uppercase',
    paddingHorizontal: 14,
    paddingVertical: 6,
    fontFamily: FONTS.regular,
  },
  option: { paddingVertical: 10, paddingHorizontal: 14 },
  optionText: { color: COLORS.muted, fontSize: 13.5, fontFamily: FONTS.regular },
  optionActive: { color: COLORS.accent },
});
