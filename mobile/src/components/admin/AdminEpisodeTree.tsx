import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { COLORS, FONTS } from '../../theme';
import { apiFetch } from '../../services/apiClient';
import { confirmDialog, vaultAlert } from '../common/VaultDialog';

export interface AdminEpisodeEntry {
  url: string;
  name: string;
  season: string | null;
  tmdb_name: string | null;
}

export default function AdminEpisodeTree({
  itemKey,
  onLibraryChanged,
}: {
  itemKey: string;
  onLibraryChanged: () => void;
}) {
  const [episodes, setEpisodes] = useState<AdminEpisodeEntry[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busyUrl, setBusyUrl] = useState<string | null>(null);
  const [busySeason, setBusySeason] = useState<string | null>(null);

  useEffect(() => {
    apiFetch('/admin/library/episodes?item_key=' + encodeURIComponent(itemKey))
      .then(async (response) => {
        if (!response?.ok) {
          setLoadFailed(true);
          return;
        }
        setEpisodes(await response.json());
      })
      .catch(() => setLoadFailed(true));
  }, [itemKey]);

  if (loadFailed) {
    return (
      <View style={styles.tree}>
        <Text style={styles.empty}>Erro ao carregar</Text>
      </View>
    );
  }
  if (episodes === null) {
    return (
      <View style={styles.tree}>
        <Text style={styles.empty}>Carregando...</Text>
      </View>
    );
  }
  if (!episodes.length) {
    return (
      <View style={styles.tree}>
        <Text style={styles.empty}>Nenhum episódio</Text>
      </View>
    );
  }

  const groups: Record<string, AdminEpisodeEntry[]> = {};
  for (const episode of episodes) {
    const seasonKey = episode.season || '';
    (groups[seasonKey] = groups[seasonKey] || []).push(episode);
  }

  async function refreshEpisodeName(episode: AdminEpisodeEntry) {
    setBusyUrl(episode.url);
    const response = await apiFetch('/admin/library/episode/refresh', {
      method: 'POST',
      body: { item_key: itemKey, episode_url: episode.url },
    });
    const payload = await response?.json().catch(() => ({}));
    setBusyUrl(null);
    if (response?.ok) {
      setEpisodes((current) =>
        (current || []).map((candidate) =>
          candidate.url === episode.url ? { ...candidate, tmdb_name: payload.tmdb_name || candidate.tmdb_name } : candidate,
        ),
      );
    } else {
      void vaultAlert(payload?.error || 'Falha ao reprocessar');
    }
  }

  async function deleteEpisode(episode: AdminEpisodeEntry) {
    const confirmed = await confirmDialog({
      title: `Excluir o episódio "${episode.tmdb_name || episode.name}"?`,
      text: '(reaparece em "Não processados")',
      confirmText: 'Excluir',
      danger: true,
    });
    if (!confirmed) return;
    const response = await apiFetch('/admin/library/episode', {
      method: 'DELETE',
      body: { item_key: itemKey, episode_url: episode.url },
    });
    if (response?.ok) {
      setEpisodes((current) => (current || []).filter((candidate) => candidate.url !== episode.url));
      onLibraryChanged();
    } else {
      void vaultAlert('Falha ao excluir');
    }
  }

  async function deleteSeason(seasonKey: string) {
    const confirmed = await confirmDialog({
      title: `Excluir todos os episódios de "${seasonKey}"?`,
      text: 'Eles voltam para "Não processados".',
      confirmText: 'Excluir temporada',
      danger: true,
    });
    if (!confirmed) return;
    setBusySeason(seasonKey);
    for (const episode of groups[seasonKey]) {
      await apiFetch('/admin/library/episode', {
        method: 'DELETE',
        body: { item_key: itemKey, episode_url: episode.url },
      });
    }
    setBusySeason(null);
    setEpisodes((current) => (current || []).filter((candidate) => (candidate.season || '') !== seasonKey));
    onLibraryChanged();
  }

  return (
    <View style={styles.tree}>
      {Object.keys(groups)
        .sort()
        .map((seasonKey) => (
          <View key={seasonKey || '_flat'}>
            {Boolean(seasonKey) && (
              <View style={styles.seasonRow}>
                <Text style={styles.seasonLabel}>{seasonKey.toUpperCase()}</Text>
                <TouchableOpacity
                  style={styles.deleteButton}
                  disabled={busySeason === seasonKey}
                  onPress={() => void deleteSeason(seasonKey)}
                >
                  <Text style={styles.deleteLabel}>
                    {busySeason === seasonKey ? '...' : 'Excluir temporada'}
                  </Text>
                </TouchableOpacity>
              </View>
            )}
            {groups[seasonKey].map((episode) => (
              <View key={episode.url} style={styles.episodeRow}>
                <Text style={styles.episodeName} numberOfLines={1}>
                  {episode.tmdb_name || episode.name}
                  {!episode.tmdb_name && <Text style={styles.episodeNote}> sem nome TMDB</Text>}
                </Text>
                <TouchableOpacity
                  style={styles.smallButton}
                  disabled={busyUrl === episode.url}
                  onPress={() => void refreshEpisodeName(episode)}
                >
                  <Text style={styles.smallButtonLabel}>{busyUrl === episode.url ? '...' : 'Reprocessar'}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.deleteButton} onPress={() => void deleteEpisode(episode)}>
                  <Text style={styles.deleteLabel}>Excluir</Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        ))}
    </View>
  );
}

const styles = StyleSheet.create({
  tree: {
    marginLeft: 10,
    marginBottom: 10,
    paddingLeft: 10,
    borderLeftWidth: 2,
    borderLeftColor: COLORS.border,
  },
  seasonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 6,
  },
  seasonLabel: {
    fontSize: 10.5,
    fontFamily: FONTS.bold,
    color: COLORS.muted,
    letterSpacing: 0.5,
  },
  episodeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  episodeName: { flex: 1, fontSize: 12.5, color: COLORS.text, fontFamily: FONTS.regular },
  episodeNote: { color: COLORS.muted, fontSize: 11 },
  smallButton: {
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 5,
    paddingHorizontal: 9,
    borderRadius: 5,
  },
  smallButtonLabel: { color: COLORS.text, fontSize: 11.5, fontFamily: FONTS.regular },
  deleteButton: {
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 5,
    paddingHorizontal: 9,
    borderRadius: 5,
  },
  deleteLabel: { color: COLORS.red, fontSize: 11.5, fontFamily: FONTS.regular },
  empty: {
    color: COLORS.muted,
    fontSize: 13,
    textAlign: 'center',
    padding: 12,
    fontFamily: FONTS.regular,
  },
});
