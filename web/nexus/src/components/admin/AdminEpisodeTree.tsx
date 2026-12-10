'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/services/apiClient';
import { confirmDialog, messageDialog } from '@/utils/confirmDialog';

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

  if (loadFailed) return <div className="admin-ep-tree"><div className="admin-empty">Erro ao carregar</div></div>;
  if (episodes === null) return <div className="admin-ep-tree"><div className="admin-empty">Carregando...</div></div>;
  if (!episodes.length) return <div className="admin-ep-tree"><div className="admin-empty">Nenhum episódio</div></div>;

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
      alert(payload?.error || 'Falha ao reprocessar');
    }
  }

  async function deleteEpisode(episode: AdminEpisodeEntry) {
    const confirmed = await confirmDialog({
      title: `Excluir o episódio "${episode.tmdb_name || episode.name}"?`,
      text: 'O arquivo volta para o NotRead e aparece em "Não processados".',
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
      const payload = await response?.json().catch(() => ({}));
      await messageDialog({ title: 'Nada foi excluído', text: payload?.error || 'Falha ao excluir', icon: 'warning' });
    }
  }

  async function deleteSeason(seasonKey: string) {
    const confirmed = await confirmDialog({
      title: `Excluir todos os episódios de "${seasonKey}"?`,
      text: 'Os arquivos voltam para o NotRead e aparecem em "Não processados".',
      confirmText: 'Excluir temporada',
      danger: true,
    });
    if (!confirmed) return;
    setBusySeason(seasonKey);
    const removedUrls = new Set<string>();
    let failure: string | null = null;
    for (const episode of groups[seasonKey]) {
      const response = await apiFetch('/admin/library/episode', {
        method: 'DELETE',
        body: { item_key: itemKey, episode_url: episode.url },
      });
      if (!response?.ok) {
        const payload = await response?.json().catch(() => ({}));
        failure = `${episode.tmdb_name || episode.name}\n\n${payload?.error || 'Falha ao excluir'}`;
        break; // para no primeiro problema — o resto fica como está
      }
      removedUrls.add(episode.url);
    }
    setBusySeason(null);
    setEpisodes((current) => (current || []).filter((candidate) => !removedUrls.has(candidate.url)));
    if (removedUrls.size) onLibraryChanged();
    if (failure) await messageDialog({ title: 'Parou no episódio', text: failure, icon: 'warning' });
  }

  return (
    <div className="admin-ep-tree">
      {Object.keys(groups)
        .sort()
        .map((seasonKey) => (
          <div key={seasonKey || '_flat'}>
            {seasonKey && (
              <div
                className="admin-ep-season"
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}
              >
                <span>{seasonKey}</span>
                <button
                  className="admin-del"
                  style={{ fontSize: '0.7rem' }}
                  disabled={busySeason === seasonKey}
                  onClick={() => void deleteSeason(seasonKey)}
                >
                  {busySeason === seasonKey ? '...' : 'Excluir temporada'}
                </button>
              </div>
            )}
            {groups[seasonKey].map((episode) => (
              <div key={episode.url} className="admin-ep-row">
                <div className="admin-ep-name">
                  {episode.tmdb_name || episode.name}
                  {!episode.tmdb_name && <small> sem nome TMDB</small>}
                </div>
                <button
                  className="admin-vid-btn"
                  disabled={busyUrl === episode.url}
                  onClick={() => void refreshEpisodeName(episode)}
                >
                  {busyUrl === episode.url ? '...' : 'Reprocessar'}
                </button>
                <button className="admin-del" onClick={() => void deleteEpisode(episode)}>
                  Excluir
                </button>
              </div>
            ))}
          </div>
        ))}
    </div>
  );
}
