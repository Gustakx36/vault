import React, { useEffect, useState } from 'react';
import {
  BackHandler,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { COLORS, FONTS } from '../../theme';
import { apiFetch } from '../../services/apiClient';
import { useVaultState } from '../../hooks/useVaultState';
import { registerImagePickerOpener } from './imagePickerBridge';
import { vaultAlert } from '../common/VaultDialog';
import Spinner from '../common/Spinner';

interface TmdbImageOption {
  url: string;
  full: string;
  lang: string | null;
}

interface ImagePickerData {
  posters: TmdbImageOption[];
  backdrops: TmdbImageOption[];
}

type PickerTab = 'poster' | 'backdrop';

export default function ImagePickerModal() {
  const state = useVaultState();
  const { width } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const [itemKey, setItemKey] = useState('');
  const [title, setTitle] = useState('Escolher imagem');
  const [activeTab, setActiveTab] = useState<PickerTab>('poster');
  const [pickerData, setPickerData] = useState<ImagePickerData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingUrl, setSavingUrl] = useState<string | null>(null);

  useEffect(() => {
    registerImagePickerOpener(({ itemKey: requestedKey, itemTitle }) => {
      setItemKey(requestedKey);
      setTitle(itemTitle || 'Escolher imagem');
      setActiveTab('poster');
      setPickerData(null);
      setLoadError(null);
      setOpen(true);

      apiFetch(`/admin/library/images?item_key=${encodeURIComponent(requestedKey)}`)
        .then((response) => response?.json())
        .then((payload) => {
          if (!payload || payload.error) {
            setLoadError(payload?.error || 'Sem imagens disponíveis');
            return;
          }
          setPickerData(payload);
        })
        .catch(() => setLoadError('Erro ao buscar imagens'));
    });
    return () => registerImagePickerOpener(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setOpen(false);
      return true;
    });
    return () => subscription.remove();
  }, [open]);

  async function saveImage(image: TmdbImageOption) {
    setSavingUrl(image.url);
    const response = await apiFetch('/admin/library/set-image', {
      method: 'POST',
      body: { item_key: itemKey, kind: activeTab, url: image.full || image.url },
    });
    const payload = await response?.json().catch(() => ({}));
    setSavingUrl(null);

    if (response?.ok) {
      const patch = activeTab === 'poster' ? { poster: payload.url } : { backdrop: payload.url };
      state.patchLibraryItem(itemKey, patch);
      setOpen(false);
    } else {
      void vaultAlert(payload?.error || 'Erro ao salvar imagem');
    }
  }

  if (!open) return null;

  const images = pickerData ? (activeTab === 'poster' ? pickerData.posters : pickerData.backdrops) : [];
  const columns = activeTab === 'poster' ? Math.max(2, Math.floor(width / 130)) : Math.max(1, Math.floor(width / 240));
  const modalWidth = Math.min(860, width * 0.95);
  const imageWidth = (modalWidth - 40 - (columns - 1) * 10) / columns;

  return (
    <View style={styles.overlay}>
      <Pressable style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} />
      <View style={[styles.modal, { width: modalWidth }]}>
        <View style={styles.header}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          <TouchableOpacity style={styles.closeButton} onPress={() => setOpen(false)}>
            <Svg width={16} height={16} viewBox="0 0 24 24">
              <Path d="M18 6 6 18M6 6l12 12" stroke={COLORS.muted} strokeWidth={2.5} />
            </Svg>
          </TouchableOpacity>
        </View>
        <View style={styles.tabs}>
          <TouchableOpacity
            style={[styles.tab, activeTab === 'poster' && styles.tabActive]}
            onPress={() => setActiveTab('poster')}
          >
            <Text style={[styles.tabLabel, activeTab === 'poster' && { color: '#000' }]}>POSTER</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.tab, activeTab === 'backdrop' && styles.tabActive]}
            onPress={() => setActiveTab('backdrop')}
          >
            <Text style={[styles.tabLabel, activeTab === 'backdrop' && { color: '#000' }]}>BACKDROP</Text>
          </TouchableOpacity>
        </View>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.body}>
          {loadError && <Text style={styles.empty}>{loadError}</Text>}
          {!loadError && !pickerData && (
            <View style={styles.loadingBox}>
              <Spinner />
              <Text style={styles.empty}>Buscando imagens...</Text>
            </View>
          )}
          {!loadError && pickerData && !images.length && <Text style={styles.empty}>Nenhuma imagem encontrada</Text>}
          {!loadError && pickerData && images.length > 0 && (
            <View style={styles.grid}>
              {images.map((image) => (
                <TouchableOpacity
                  key={image.url}
                  style={[styles.imageItem, { width: imageWidth }]}
                  onPress={() => void saveImage(image)}
                >
                  <Image
                    source={{ uri: image.url }}
                    style={[styles.image, { aspectRatio: activeTab === 'poster' ? 2 / 3 : 16 / 9 }]}
                    resizeMode="cover"
                  />
                  {image.lang && (
                    <View style={styles.langBadge}>
                      <Text style={styles.langLabel}>{image.lang.toUpperCase()}</Text>
                    </View>
                  )}
                  {savingUrl === image.url && (
                    <View style={styles.savingOverlay}>
                      <Spinner size={18} />
                    </View>
                  )}
                </TouchableOpacity>
              ))}
            </View>
          )}
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 700,
    elevation: 13,
    backgroundColor: 'rgba(0,0,0,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modal: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    height: '85%', // altura definida: sem ela o ScrollView do corpo (flex:1) colapsa
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  title: { fontSize: 15, fontFamily: FONTS.bold, color: COLORS.text, flex: 1 },
  closeButton: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabs: { flexDirection: 'row', gap: 8, paddingHorizontal: 20, paddingTop: 12 },
  tab: {
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 20,
  },
  tabActive: { backgroundColor: COLORS.accent },
  tabLabel: {
    fontSize: 12,
    fontFamily: FONTS.bold,
    color: COLORS.muted,
    letterSpacing: 0.3,
  },
  body: { padding: 20 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 20, justifyContent: 'center' },
  imageItem: {
    position: 'relative',
    borderRadius: 6,
    overflow: 'hidden',
  },
  image: { width: '100%', backgroundColor: COLORS.surface2 },
  langBadge: {
    position: 'absolute',
    bottom: 4,
    right: 4,
    backgroundColor: 'rgba(0,0,0,0.7)',
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 3,
  },
  langLabel: { color: '#fff', fontSize: 9, fontFamily: FONTS.bold, letterSpacing: 0.5 },
  savingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingBox: { alignItems: 'center', gap: 8, padding: 24 },
  empty: {
    textAlign: 'center',
    color: COLORS.muted,
    padding: 16,
    fontSize: 13.5,
    fontFamily: FONTS.regular,
  },
});
