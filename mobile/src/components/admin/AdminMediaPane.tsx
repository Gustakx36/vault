import React, { useCallback, useEffect, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { COLORS, FONTS } from '../../theme';
import { apiFetch, apiUrl } from '../../services/apiClient';
import { useVaultState } from '../../hooks/useVaultState';
import { loadLibrary } from '../../controllers/libraryController';
import { confirmDialog, vaultAlert } from '../common/VaultDialog';
import { openImagePicker } from './imagePickerBridge';
import AdminEpisodeTree from './AdminEpisodeTree';
import Spinner from '../common/Spinner';

interface AdminLibraryEntry {
  item_key: string;
  title: string;
  pt_title: string | null;
  original_title: string | null;
  type: string;
  poster: string | null;
  year: string | null;
  episode_count: number;
  use_original_title: number | boolean;
  tmdb_id: number | null;
  image_version: number;
  tags: string | null;
}

interface UnprocessedItemSummary {
  item_key: string;
  title: string;
  type: string;
  total_episodes: number;
  new_episodes: number;
  in_library: boolean;
}

function MediaItemInfo({ entry, typeLabels }: { entry: AdminLibraryEntry; typeLabels: Record<string, string> }) {
  return (
    <View style={styles.itemInfoRow}>
      {entry.poster ? (
        <Image source={{ uri: apiUrl(entry.poster) }} style={styles.itemPoster} resizeMode="cover" />
      ) : (
        <View style={styles.itemPoster} />
      )}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1}>
          <Text style={styles.itemTitle}>{entry.pt_title || entry.title}</Text>
          {entry.pt_title ? <Text style={styles.itemOriginal}> | {entry.original_title} |</Text> : null}
        </Text>
        <Text style={styles.itemMeta}>
          {typeLabels[entry.type] || entry.type}
          {entry.year ? ' · ' + entry.year : ''}
          {entry.episode_count > 1 ? ' · ' + entry.episode_count + ' ep' : ''}
        </Text>
      </View>
    </View>
  );
}

function LibraryMediaRow({
  entry,
  typeLabels,
  onEntryChanged,
  onEntryDeleted,
}: {
  entry: AdminLibraryEntry;
  typeLabels: Record<string, string>;
  onEntryChanged: (patch: Partial<AdminLibraryEntry>) => void;
  onEntryDeleted: () => void;
}) {
  const state = useVaultState();
  const [treeOpen, setTreeOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [tagsDraft, setTagsDraft] = useState(entry.tags || '');
  const [tagsSaving, setTagsSaving] = useState(false);

  async function saveTags() {
    setTagsSaving(true);
    const response = await apiFetch('/admin/library/tags', {
      method: 'PATCH',
      body: { item_key: entry.item_key, tags: tagsDraft.trim() },
    });
    setTagsSaving(false);
    if (response?.ok) {
      const tags = tagsDraft.trim() || null;
      onEntryChanged({ tags });
      state.patchLibraryItem(entry.item_key, { tags });
      setTagsOpen(false);
    } else {
      void vaultAlert('Falha ao salvar tags');
    }
  }

  const usesOriginalTitle = Boolean(entry.use_original_title);
  const isSeries = entry.episode_count > 1;

  async function toggleTitleMode() {
    const nextValue = !usesOriginalTitle;
    onEntryChanged({ use_original_title: nextValue });
    await apiFetch('/admin/library/title-mode', {
      method: 'PATCH',
      body: { item_key: entry.item_key, use_original_title: nextValue },
    });
    state.patchLibraryItem(entry.item_key, { use_original_title: nextValue });
  }

  async function refreshMetadata() {
    setRefreshing(true);
    const response = await apiFetch('/admin/library/refresh', { method: 'POST', body: { item_key: entry.item_key } });
    const payload = await response?.json().catch(() => ({}));
    setRefreshing(false);
    if (response?.ok) {
      const patch = {
        pt_title: payload.pt_title || entry.pt_title,
        poster: payload.poster || entry.poster,
        year: payload.year || entry.year,
      };
      onEntryChanged(patch);
      state.patchLibraryItem(entry.item_key, patch);
    } else {
      void vaultAlert(payload?.error || 'Falha ao reprocessar');
    }
  }

  async function deleteFromLibrary() {
    const confirmed = await confirmDialog({
      title: `Excluir "${entry.pt_title || entry.title}" da biblioteca?`,
      confirmText: 'Excluir',
      danger: true,
    });
    if (!confirmed) return;
    const response = await apiFetch('/admin/library', { method: 'DELETE', body: { item_key: entry.item_key } });
    if (response?.ok) {
      state.removeLibraryItem(entry.item_key);
      onEntryDeleted();
    } else {
      void vaultAlert('Falha ao excluir');
    }
  }

  return (
    <View>
      <View style={styles.mediaItem}>
        <MediaItemInfo entry={entry} typeLabels={typeLabels} />
        <View style={styles.buttonsRow}>
          {(entry.pt_title || entry.original_title) && (
            <TouchableOpacity style={styles.titleToggle} onPress={() => void toggleTitleMode()}>
              <View style={[styles.titleToggleOpt, !usesOriginalTitle && styles.titleToggleActive]}>
                <Text style={[styles.titleToggleLabel, !usesOriginalTitle && { color: '#000' }]}>PT</Text>
              </View>
              <View style={[styles.titleToggleOpt, usesOriginalTitle && styles.titleToggleActive]}>
                <Text style={[styles.titleToggleLabel, usesOriginalTitle && { color: '#000' }]}>Original</Text>
              </View>
            </TouchableOpacity>
          )}
          {isSeries && (
            <TouchableOpacity style={styles.smallButton} onPress={() => setTreeOpen(!treeOpen)}>
              <Text style={styles.smallButtonLabel}>Episódios</Text>
            </TouchableOpacity>
          )}
          {entry.tmdb_id && (
            <TouchableOpacity
              style={styles.smallButton}
              onPress={() => openImagePicker({ itemKey: entry.item_key, itemTitle: entry.pt_title || entry.title })}
            >
              <Text style={styles.smallButtonLabel}>Imagens</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={styles.smallButton} onPress={() => setTagsOpen(!tagsOpen)}>
            <Text style={[styles.smallButtonLabel, entry.tags ? { color: COLORS.accent } : null]}>Tags</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.smallButton} disabled={refreshing} onPress={() => void refreshMetadata()}>
            <Text style={styles.smallButtonLabel}>{refreshing ? '...' : 'Reprocessar'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.smallButton} onPress={() => void deleteFromLibrary()}>
            <Text style={[styles.smallButtonLabel, { color: COLORS.red }]}>Excluir</Text>
          </TouchableOpacity>
        </View>
      </View>
      {tagsOpen && (
        <View style={styles.tagsEditor}>
          <TextInput
            style={styles.tagsInput}
            value={tagsDraft}
            placeholder="Dublado<audio>,Leg EN<legenda>,Leg PT<legenda>"
            placeholderTextColor={COLORS.muted}
            onChangeText={setTagsDraft}
            onSubmitEditing={() => void saveTags()}
            autoCorrect={false}
            autoCapitalize="none"
          />
          <TouchableOpacity style={styles.smallButton} disabled={tagsSaving} onPress={() => void saveTags()}>
            <Text style={styles.smallButtonLabel}>{tagsSaving ? '...' : 'Salvar'}</Text>
          </TouchableOpacity>
        </View>
      )}
      {isSeries && treeOpen && (
        <AdminEpisodeTree
          itemKey={entry.item_key}
          onLibraryChanged={() => {
            void loadLibrary().then(() => state.notify());
          }}
        />
      )}
    </View>
  );
}

export default function AdminMediaPane() {
  const state = useVaultState();
  const [libraryEntries, setLibraryEntries] = useState<AdminLibraryEntry[] | null>(null);
  const [unprocessedEntries, setUnprocessedEntries] = useState<UnprocessedItemSummary[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [processingKey, setProcessingKey] = useState<string | null>(null);

  const loadMediaLists = useCallback(async () => {
    // Carrega biblioteca e não-processados em paralelo, mas renderiza assim que biblioteca chega
    setUnprocessedEntries(null);
    const unprocessedPromise = apiFetch('/admin/library/unprocessed');

    const libraryResponse = await apiFetch('/admin/library');
    if (!libraryResponse?.ok) {
      setLoadFailed(true);
      return;
    }
    setLibraryEntries(await libraryResponse.json());
    setLoadFailed(false);

    unprocessedPromise
      .then(async (response) => setUnprocessedEntries(response?.ok ? await response.json() : []))
      .catch(() => setUnprocessedEntries([]));
  }, []);

  useEffect(() => {
    void loadMediaLists();
  }, [loadMediaLists]);

  async function processItem(pending: UnprocessedItemSummary) {
    setProcessingKey(pending.item_key);
    const response = await apiFetch('/admin/library/process', { method: 'POST', body: { item_key: pending.item_key } });
    const payload = await response?.json().catch(() => ({}));
    setProcessingKey(null);
    if (response?.ok) {
      setUnprocessedEntries((current) => (current || []).filter((candidate) => candidate.item_key !== pending.item_key));
      if (payload.merged) {
        setLibraryEntries((current) =>
          (current || []).map((candidate) =>
            candidate.item_key === pending.item_key ? { ...candidate, episode_count: payload.episode_count } : candidate,
          ),
        );
      } else {
        setLibraryEntries((current) => [
          ...(current || []),
          {
            item_key: payload.item_key,
            title: payload.title,
            pt_title: payload.pt_title,
            original_title: null,
            type: payload.type,
            poster: payload.poster,
            year: payload.year,
            episode_count: payload.episode_count,
            use_original_title: 0,
            tmdb_id: null,
            image_version: 0,
            tags: null,
          },
        ]);
      }
      void loadLibrary().then(() => state.notify()); // reflete no catálogo geral
    } else {
      void vaultAlert(payload?.error || 'Falha ao processar');
    }
  }

  const typeLabels = Object.fromEntries(state.categories.map((category) => [category.type, category.label]));
  const query = searchQuery.toLowerCase();
  const matchesQuery = (entry: { pt_title?: string | null; title: string }) =>
    !query || (entry.pt_title || entry.title).toLowerCase().includes(query) || entry.title.toLowerCase().includes(query);

  if (loadFailed) return <Text style={styles.empty}>Erro ao carregar</Text>;
  if (libraryEntries === null) return <Text style={styles.empty}>Carregando...</Text>;

  const pendingFiltered = (unprocessedEntries || []).filter(matchesQuery);
  const libraryFiltered = libraryEntries.filter(matchesQuery);

  return (
    <View style={{ flex: 1 }}>
      <TextInput
        style={styles.searchInput}
        placeholder="Filtrar títulos..."
        placeholderTextColor={COLORS.muted}
        value={searchQuery}
        onChangeText={setSearchQuery}
        autoCorrect={false}
      />
      <ScrollView style={{ flex: 1 }}>
        {unprocessedEntries === null && (
          <>
            <Text style={styles.sectionLabel}>NÃO PROCESSADOS</Text>
            <View style={styles.checkingRow}>
              <Spinner size={14} />
              <Text style={styles.empty}>Verificando arquivos...</Text>
            </View>
          </>
        )}
        {pendingFiltered.length > 0 && (
          <>
            <Text style={styles.sectionLabel}>NÃO PROCESSADOS ({pendingFiltered.length})</Text>
            {pendingFiltered.map((pending) => (
              <View key={pending.item_key} style={styles.mediaItem}>
                <View style={styles.itemInfoRow}>
                  <View style={styles.itemPoster} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.itemTitle} numberOfLines={1}>
                      {pending.title}
                    </Text>
                    <Text style={styles.itemMeta}>
                      {typeLabels[pending.type] || pending.type} ·{' '}
                      {pending.in_library
                        ? `${pending.new_episodes} ep novo${pending.new_episodes > 1 ? 's' : ''}`
                        : pending.total_episodes > 1
                          ? `${pending.total_episodes} ep`
                          : 'filme'}
                    </Text>
                  </View>
                </View>
                <View style={styles.buttonsRow}>
                  <TouchableOpacity
                    style={styles.smallButton}
                    disabled={processingKey === pending.item_key}
                    onPress={() => void processItem(pending)}
                  >
                    <Text style={styles.smallButtonLabel}>
                      {processingKey === pending.item_key
                        ? '...'
                        : pending.in_library
                          ? `Processar ${pending.new_episodes} novo${pending.new_episodes > 1 ? 's' : ''}`
                          : 'Processar'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))}
          </>
        )}
        {libraryFiltered.length > 0 && (
          <>
            <Text style={styles.sectionLabel}>NA BIBLIOTECA ({libraryFiltered.length})</Text>
            {libraryFiltered.map((entry) => (
              <LibraryMediaRow
                key={entry.item_key}
                entry={entry}
                typeLabels={typeLabels}
                onEntryChanged={(patch) =>
                  setLibraryEntries((current) =>
                    (current || []).map((candidate) =>
                      candidate.item_key === entry.item_key ? { ...candidate, ...patch } : candidate,
                    ),
                  )
                }
                onEntryDeleted={() =>
                  setLibraryEntries((current) =>
                    (current || []).filter((candidate) => candidate.item_key !== entry.item_key),
                  )
                }
              />
            ))}
          </>
        )}
        {unprocessedEntries !== null && !pendingFiltered.length && !libraryFiltered.length && (
          <Text style={styles.empty}>Nada encontrado</Text>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  searchInput: {
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 5,
    color: COLORS.text,
    paddingVertical: 7,
    paddingHorizontal: 10,
    fontSize: 13,
    marginBottom: 12,
    fontFamily: FONTS.regular,
  },
  sectionLabel: {
    fontSize: 10.5,
    fontFamily: FONTS.bold,
    color: COLORS.muted,
    letterSpacing: 0.8,
    paddingVertical: 6,
  },
  checkingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 8 },
  mediaItem: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingVertical: 9,
    paddingHorizontal: 12,
    marginBottom: 8,
    gap: 9,
  },
  itemInfoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
  itemPoster: {
    width: 38,
    height: 56,
    borderRadius: 4,
    backgroundColor: COLORS.surface2,
  },
  itemTitle: { fontSize: 13.5, fontFamily: FONTS.bold, color: COLORS.text },
  itemOriginal: { color: COLORS.muted, fontSize: 11, fontFamily: FONTS.regular },
  itemMeta: { color: COLORS.muted, fontSize: 11.5, marginTop: 2, fontFamily: FONTS.regular },
  buttonsRow: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  smallButton: {
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 6,
    paddingHorizontal: 9,
    borderRadius: 5,
  },
  smallButtonLabel: { color: COLORS.text, fontSize: 12, fontFamily: FONTS.regular },
  titleToggle: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 20,
    padding: 2,
    overflow: 'hidden',
  },
  titleToggleOpt: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 16,
    overflow: 'hidden',
  },
  // borderRadius repetido: no Android, trocar só o background em re-render
  // pode descartar o raio herdado — declarar junto garante a pílula redonda
  titleToggleActive: { backgroundColor: COLORS.accent, borderRadius: 16 },
  titleToggleLabel: {
    fontSize: 11,
    fontFamily: FONTS.bold,
    color: COLORS.muted,
    letterSpacing: 0.3,
  },
  tagsEditor: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    paddingVertical: 7,
    paddingHorizontal: 9,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    marginBottom: 8,
  },
  tagsInput: {
    flex: 1,
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 5,
    color: COLORS.text,
    paddingVertical: 6,
    paddingHorizontal: 10,
    fontSize: 12,
    fontFamily: FONTS.regular,
  },
  empty: {
    color: COLORS.muted,
    fontSize: 13.5,
    textAlign: 'center',
    padding: 16,
    fontFamily: FONTS.regular,
  },
});
