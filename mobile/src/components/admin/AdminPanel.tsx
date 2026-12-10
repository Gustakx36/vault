import React, { useEffect, useState } from 'react';
import { BackHandler, Pressable, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { COLORS, FONTS } from '../../theme';
import { registerAdminPanelOpener } from './adminPanelBridge';
import AdminUsersPane from './AdminUsersPane';
import AdminMediaPane from './AdminMediaPane';
import ImagePickerModal from './ImagePickerModal';

export default function AdminPanel() {
  const { width } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'users' | 'media'>('users');

  useEffect(() => {
    registerAdminPanelOpener(() => {
      setActiveTab('users');
      setOpen(true);
    });
    return () => registerAdminPanelOpener(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setOpen(false);
      return true;
    });
    return () => subscription.remove();
  }, [open]);

  if (!open) {
    return <ImagePickerModal />;
  }

  const compact = width <= 600;

  return (
    <>
      <View style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} />
        <View style={[styles.modal, compact && styles.modalCompact]}>
          <View style={styles.titleRow}>
            <Text style={styles.title}>PAINEL</Text>
            <TouchableOpacity style={{ padding: 4 }} onPress={() => setOpen(false)}>
              <Text style={{ color: COLORS.muted, fontSize: 17 }}>✕</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.tabs}>
            <TouchableOpacity style={styles.tab} onPress={() => setActiveTab('users')}>
              <Text style={[styles.tabLabel, activeTab === 'users' && styles.tabLabelActive]}>Usuários</Text>
              {activeTab === 'users' && <View style={styles.tabUnderline} />}
            </TouchableOpacity>
            <TouchableOpacity style={styles.tab} onPress={() => setActiveTab('media')}>
              <Text style={[styles.tabLabel, activeTab === 'media' && styles.tabLabelActive]}>Mídia</Text>
              {activeTab === 'media' && <View style={styles.tabUnderline} />}
            </TouchableOpacity>
          </View>
          <View style={styles.body}>
            {activeTab === 'users' && <AdminUsersPane />}
            {activeTab === 'media' && <AdminMediaPane />}
          </View>
        </View>
      </View>
      <ImagePickerModal />
    </>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 600,
    elevation: 12,
    backgroundColor: 'rgba(0,0,0,0.85)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  modal: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    width: '92%',
    height: '92%',
    padding: 20,
  },
  modalCompact: {
    width: '100%',
    height: '100%',
    borderRadius: 0,
    borderWidth: 0,
    padding: 12,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  title: {
    fontFamily: FONTS.bebas,
    fontSize: 22,
    color: COLORS.accent,
    letterSpacing: 2,
  },
  tabs: {
    flexDirection: 'row',
    gap: 6,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    marginBottom: 14,
  },
  tab: { paddingVertical: 8, paddingHorizontal: 14, alignItems: 'center' },
  tabLabel: { color: COLORS.muted, fontSize: 14, fontFamily: FONTS.regular },
  tabLabelActive: { color: COLORS.accent },
  tabUnderline: {
    position: 'absolute',
    bottom: -1,
    left: 0,
    right: 0,
    height: 2,
    backgroundColor: COLORS.accent,
  },
  body: { flex: 1, minHeight: 0 },
});
