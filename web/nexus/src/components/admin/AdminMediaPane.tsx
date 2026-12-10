'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/services/apiClient';
import { useVaultState } from '@/hooks/useVaultState';
import { loadLibrary } from '@/controllers/libraryController';
import { confirmDialog, messageDialog } from '@/utils/confirmDialog';
import { openImagePicker } from '@/components/admin/imagePickerBridge';
import AdminEpisodeTree from '@/components/admin/AdminEpisodeTree';
import type { UnprocessedItemSummary } from '@/types/library';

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

function MediaItemInfo({ entry, typeLabels }: { entry: AdminLibraryEntry; typeLabels: Record<string, string> }) {
  return (
    <>
      {entry.poster ? <img className="admin-media-poster" src={entry.poster} alt="" /> : <div className="admin-media-poster" />}
      <div className="admin-media-info">
        <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          <b>{entry.pt_title || entry.title}</b>
          {entry.pt_title && (
            <small style={{ color: 'var(--muted)' }}> | {entry.original_title} |</small>
          )}
        </div>
        <small>
          {typeLabels[entry.type] || entry.type}
          {entry.year ? ' · ' + entry.year : ''}
          {entry.episode_count > 1 ? ' · ' + entry.episode_count + ' ep' : ''}
        </small>
      </div>
    </>
  );
}

function LibraryMediaRow({
  entry,
  typeLabels,
  onEntryChanged,
  onEntryDeleted,
  onInboxChanged,
}: {
  entry: AdminLibraryEntry;
  typeLabels: Record<string, string>;
  onEntryChanged: (patch: Partial<AdminLibraryEntry>) => void;
  onEntryDeleted: () => void;
  onInboxChanged: () => void;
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
      alert('Falha ao salvar tags');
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
      alert(payload?.error || 'Falha ao reprocessar');
    }
  }

  async function deleteFromLibrary() {
    const confirmed = await confirmDialog({
      title: `Excluir "${entry.pt_title || entry.title}" da biblioteca?`,
      text: 'A pasta volta para o NotRead e aparece em "Não processados".',
      confirmText: 'Excluir',
      danger: true,
    });
    if (!confirmed) return;
    const response = await apiFetch('/admin/library', { method: 'DELETE', body: { item_key: entry.item_key } });
    if (response?.ok) {
      state.removeLibraryItem(entry.item_key);
      onEntryDeleted();
      onInboxChanged();
    } else {
      const payload = await response?.json().catch(() => ({}));
      await messageDialog({ title: 'Nada foi excluído', text: payload?.error || 'Falha ao excluir', icon: 'warning' });
    }
  }

  return (
    <div>
      <div className="admin-media-item">
        <MediaItemInfo entry={entry} typeLabels={typeLabels} />
        <div className="admin-media-btns">
          {(entry.pt_title || entry.original_title) && (
            <div className="title-toggle" title="Alternar título exibido" onClick={() => void toggleTitleMode()}>
              <span className={'title-toggle-opt' + (!usesOriginalTitle ? ' active' : '')}>PT</span>
              <span className={'title-toggle-opt' + (usesOriginalTitle ? ' active' : '')}>Original</span>
            </div>
          )}
          {isSeries && (
            <button className="admin-vid-btn" onClick={() => setTreeOpen(!treeOpen)}>
              Episódios
            </button>
          )}
          {entry.tmdb_id && (
            <button
              className="admin-vid-btn"
              onClick={() => openImagePicker({ itemKey: entry.item_key, itemTitle: entry.pt_title || entry.title })}
            >
              Imagens
            </button>
          )}
          <button
            className="admin-vid-btn"
            style={entry.tags ? { color: 'var(--accent)' } : undefined}
            onClick={() => setTagsOpen(!tagsOpen)}
          >
            Tags
          </button>
          <button className="admin-vid-btn" disabled={refreshing} onClick={() => void refreshMetadata()}>
            {refreshing ? '...' : 'Reprocessar'}
          </button>
          <button className="admin-del" onClick={() => void deleteFromLibrary()}>
            Excluir
          </button>
        </div>
      </div>
      {tagsOpen && (
        <div className="admin-tags-editor">
          <input
            type="text"
            value={tagsDraft}
            spellCheck={false}
            placeholder="Dublado<audio>,Leg EN<legenda>,Leg PT<legenda>"
            onChange={(event) => setTagsDraft(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && void saveTags()}
          />
          <button className="admin-vid-btn" disabled={tagsSaving} onClick={() => void saveTags()}>
            {tagsSaving ? '...' : 'Salvar'}
          </button>
        </div>
      )}
      {isSeries && treeOpen && (
        <AdminEpisodeTree
          itemKey={entry.item_key}
          onLibraryChanged={() => {
            void loadLibrary().then(() => state.notify());
            onInboxChanged();
          }}
        />
      )}
    </div>
  );
}

export default function AdminMediaPane() {
  const state = useVaultState();
  const [libraryEntries, setLibraryEntries] = useState<AdminLibraryEntry[] | null>(null);
  const [unprocessedEntries, setUnprocessedEntries] = useState<UnprocessedItemSummary[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [processingKey, setProcessingKey] = useState<string | null>(null);

  // "Não processados" = conteúdo do NotRead (lido no servidor só dessa pasta)
  const loadUnprocessed = useCallback(() => {
    apiFetch('/admin/library/unprocessed')
      .then(async (response) => setUnprocessedEntries(response?.ok ? await response.json() : []))
      .catch(() => setUnprocessedEntries([]));
  }, []);

  const loadMediaLists = useCallback(async () => {
    // Carrega biblioteca e não-processados em paralelo, mas renderiza assim que biblioteca chega
    setUnprocessedEntries(null);
    loadUnprocessed();

    const libraryResponse = await apiFetch('/admin/library');
    if (!libraryResponse?.ok) {
      setLoadFailed(true);
      return;
    }
    setLibraryEntries(await libraryResponse.json());
    setLoadFailed(false);
  }, [loadUnprocessed]);

  useEffect(() => {
    void loadMediaLists();
  }, [loadMediaLists]);

  // Move a pasta do NotRead para a biblioteca e registra. Se já existir no destino, o servidor
  // não move nada e devolve 409 com a lista do que conflitou.
  async function processItem(pending: UnprocessedItemSummary) {
    setProcessingKey(pending.source);
    const response = await apiFetch('/admin/library/process', { method: 'POST', body: { source: pending.source } });
    const payload = await response?.json().catch(() => ({}));
    setProcessingKey(null);
    if (response?.ok) {
      setUnprocessedEntries((current) => (current || []).filter((candidate) => candidate.source !== pending.source));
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
      await messageDialog({ title: 'Nada foi processado', text: payload?.error || 'Falha ao processar', icon: 'warning' });
      if (response?.status === 404) loadUnprocessed(); // sumiu do NotRead → atualiza a lista
    }
  }

  const typeLabels = Object.fromEntries(state.categories.map((category) => [category.type, category.label]));
  const query = searchQuery.toLowerCase();
  const matchesQuery = (entry: { pt_title?: string | null; title: string }) =>
    !query || (entry.pt_title || entry.title).toLowerCase().includes(query) || entry.title.toLowerCase().includes(query);

  if (loadFailed) {
    return (
      <div className="admin-pane" id="adminPaneMedia">
        <div className="admin-empty">Erro ao carregar</div>
      </div>
    );
  }
  if (libraryEntries === null) {
    return (
      <div className="admin-pane" id="adminPaneMedia">
        <div className="admin-empty">Carregando...</div>
      </div>
    );
  }

  const pendingFiltered = (unprocessedEntries || []).filter(matchesQuery);
  const libraryFiltered = libraryEntries.filter(matchesQuery);

  return (
    <div className="admin-pane" id="adminPaneMedia">
      <div className="admin-create">
        <input
          type="text"
          id="adminMediaSearch"
          placeholder="Filtrar títulos..."
          spellCheck={false}
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
        />
      </div>
      <div id="adminMediaList">
        {unprocessedEntries === null && (
          <>
            <div className="info-ep-season-label">Não processados</div>
            <div
              className="admin-empty"
              style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.6rem 0.55rem' }}
            >
              <div className="spinner" style={{ width: 14, height: 14, borderWidth: 2 }} /> Verificando arquivos...
            </div>
          </>
        )}
        {pendingFiltered.length > 0 && (
          <>
            <div className="info-ep-season-label">Não processados ({pendingFiltered.length})</div>
            {pendingFiltered.map((pending) => (
              <div key={pending.source} className="admin-media-item" title={'NotRead/' + pending.source}>
                <div className="admin-media-poster" />
                <div className="admin-media-info">
                  <b>{pending.title}</b>
                  <small>
                    {typeLabels[pending.type] || pending.type} ·{' '}
                    {pending.in_library
                      ? pending.new_episodes > 0
                        ? `${pending.new_episodes} ep novo${pending.new_episodes > 1 ? 's' : ''}`
                        : 'já na biblioteca'
                      : pending.total_episodes > 1
                        ? `${pending.total_episodes} ep`
                        : 'filme'}
                  </small>
                </div>
                <div className="admin-media-btns">
                  <button
                    className="admin-vid-btn"
                    disabled={processingKey === pending.source}
                    onClick={() => void processItem(pending)}
                  >
                    {processingKey === pending.source
                      ? '...'
                      : pending.in_library && pending.new_episodes > 0
                        ? `Processar ${pending.new_episodes} novo${pending.new_episodes > 1 ? 's' : ''}`
                        : 'Processar'}
                  </button>
                </div>
              </div>
            ))}
          </>
        )}
        {libraryFiltered.length > 0 && (
          <>
            <div className="info-ep-season-label">Na biblioteca ({libraryFiltered.length})</div>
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
                  setLibraryEntries((current) => (current || []).filter((candidate) => candidate.item_key !== entry.item_key))
                }
                onInboxChanged={loadUnprocessed}
              />
            ))}
          </>
        )}
        {unprocessedEntries !== null && !pendingFiltered.length && !libraryFiltered.length && (
          <div className="admin-empty">Nada encontrado</div>
        )}
      </div>
    </div>
  );
}
