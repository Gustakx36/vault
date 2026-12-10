'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/services/apiClient';
import { useVaultState } from '@/hooks/useVaultState';
import { confirmDialog } from '@/utils/confirmDialog';
import type { LibraryDisplayItem } from '@/models/vaultAppState';

interface AdminUserEntry {
  id: number;
  username: string;
  role: string;
  created_at: string;
  folders: string[];
  videos: string[];
}

function AccessControls({
  user,
  allItems,
  adminFolders,
  onUserChanged,
  onUserDeleted,
}: {
  user: AdminUserEntry;
  allItems: LibraryDisplayItem[];
  adminFolders: Array<[string, string]>;
  onUserChanged: (updated: Pick<AdminUserEntry, 'folders' | 'videos'>) => void;
  onUserDeleted: () => void;
}) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');

  const keysOfType = (type: string) => allItems.filter((item) => item.type === type).map((item) => item.key);
  const hasItemAccess = (item: LibraryDisplayItem) => user.folders.includes(item.type) || user.videos.includes(item.key);

  async function saveAccess(folders: string[], videos: string[]) {
    const response = await apiFetch(`/admin/users/${user.id}/access`, { method: 'POST', body: { folders, videos } });
    if (response?.ok) onUserChanged({ folders, videos });
  }

  // Marca pasta inteira: vira acesso de pasta e limpa os avulsos daquele tipo
  function setFolderAccess(type: string, enabled: boolean) {
    const remainingVideos = user.videos.filter((key) => !keysOfType(type).includes(key));
    const folders = adminFolders.map(([folderType]) => folderType).filter((folderType) =>
      folderType === type ? enabled : user.folders.includes(folderType),
    );
    void saveAccess(folders, remainingVideos);
  }

  function setItemAccess(item: LibraryDisplayItem, enabled: boolean) {
    const type = item.type;
    if (enabled) {
      const videos = [...user.videos, item.key];
      // Todos do tipo marcados → promove para acesso de pasta
      if (keysOfType(type).every((key) => videos.includes(key))) {
        setFolderAccess(type, true);
        return;
      }
      void saveAccess([...user.folders], videos);
    } else if (user.folders.includes(type)) {
      // Tinha a pasta inteira → desce para avulsos menos este
      const folders = user.folders.filter((folderType) => folderType !== type);
      const videos = [
        ...user.videos.filter((key) => !keysOfType(type).includes(key)),
        ...keysOfType(type).filter((key) => key !== item.key),
      ];
      void saveAccess(folders, videos);
    } else {
      void saveAccess([...user.folders], user.videos.filter((key) => key !== item.key));
    }
  }

  const totalChecked = allItems.filter(hasItemAccess).length;
  const filterLower = filterQuery.toLowerCase();

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.7rem', alignItems: 'center', flex: 1 }}>
      <div className="admin-folders">
        {adminFolders.map(([type, label]) => (
          <label key={type}>
            <input
              type="checkbox"
              checked={user.folders.includes(type)}
              onChange={(event) => setFolderAccess(type, event.target.checked)}
            />
            {label}
          </label>
        ))}
      </div>
      <button className="admin-vid-btn" onClick={() => setPanelOpen(!panelOpen)}>
        Vídeos ({totalChecked})
      </button>
      <button
        className="admin-del"
        onClick={async () => {
          if (!(await confirmDialog({ title: `Excluir o usuário "${user.username}"?`, confirmText: 'Excluir', danger: true }))) return;
          const response = await apiFetch(`/admin/users/${user.id}`, { method: 'DELETE' });
          if (response?.ok) onUserDeleted();
        }}
      >
        Excluir
      </button>
      {panelOpen && (
        <div className="admin-videos">
          <input
            type="text"
            placeholder="Filtrar títulos..."
            value={filterQuery}
            onChange={(event) => setFilterQuery(event.target.value)}
          />
          <div>
            {adminFolders.map(([type, label]) => {
              const items = allItems.filter(
                (item) =>
                  item.type === type &&
                  (!filterLower ||
                    (item.pt_title || item.title).toLowerCase().includes(filterLower) ||
                    item.title.toLowerCase().includes(filterLower)),
              );
              if (!items.length) return null;
              return (
                <div key={type}>
                  <label className="admin-tree-header">
                    <input
                      type="checkbox"
                      checked={user.folders.includes(type)}
                      onChange={(event) => setFolderAccess(type, event.target.checked)}
                    />
                    {`${label} (${items.filter(hasItemAccess).length}/${items.length})`}
                  </label>
                  {items.map((item) => (
                    <label key={item.key} className="admin-video-item admin-tree-item">
                      <input
                        type="checkbox"
                        checked={hasItemAccess(item)}
                        onChange={(event) => setItemAccess(item, event.target.checked)}
                      />
                      {item.pt_title || item.title}
                    </label>
                  ))}
                </div>
              );
            })}
            {adminFolders.every(
              ([type]) =>
                !allItems.filter(
                  (item) =>
                    item.type === type &&
                    (!filterLower ||
                      (item.pt_title || item.title).toLowerCase().includes(filterLower) ||
                      item.title.toLowerCase().includes(filterLower)),
                ).length,
            ) && <div className="admin-empty">Nada encontrado</div>}
          </div>
        </div>
      )}
    </div>
  );
}

export default function AdminUsersPane() {
  const state = useVaultState();
  const [users, setUsers] = useState<AdminUserEntry[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const loadUsers = useCallback(async () => {
    const response = await apiFetch('/admin/users');
    if (!response?.ok) {
      setLoadFailed(true);
      return;
    }
    setUsers(await response.json());
    setLoadFailed(false);
  }, []);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  async function createUser() {
    const username = newUsername.trim();
    if (!username || !newPassword) {
      alert('Preencha nome e senha');
      return;
    }
    const response = await fetch('/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: newPassword }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      alert(payload.error || 'Erro ao criar usuário');
      return;
    }
    setNewUsername('');
    setNewPassword('');
    void loadUsers();
  }

  async function changePassword(user: AdminUserEntry) {
    const password = prompt(`Nova senha para "${user.username}":`);
    if (password === null) return;
    const response = await apiFetch(`/admin/users/${user.id}/password`, { method: 'POST', body: { password } });
    const payload = await response?.json().catch(() => ({}));
    alert(response?.ok ? 'Senha alterada' : payload?.error || 'Erro ao alterar senha');
  }

  const allItems = Object.values(state.library).flat();

  return (
    <div className="admin-pane" id="adminPaneUsers">
      <div className="admin-create">
        <input
          type="text"
          id="adminNewUser"
          placeholder="Nome do usuário"
          spellCheck={false}
          value={newUsername}
          onChange={(event) => setNewUsername(event.target.value)}
        />
        <input
          type="password"
          id="adminNewPass"
          placeholder="Senha"
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
        />
        <button id="adminCreateBtn" onClick={() => void createUser()}>
          Criar
        </button>
      </div>
      <div id="adminUserList">
        {loadFailed && <div className="admin-empty">Erro ao carregar</div>}
        {!loadFailed && users === null && <div className="admin-empty">Carregando...</div>}
        {users !== null && users.length === 0 && <div className="admin-empty">Nenhum usuário</div>}
        {(users || []).map((user) => (
          <div key={user.id} className="admin-user">
            <div className="admin-user-name">
              {user.username}
              <small>{user.role === 'admin' ? 'admin' : user.videos.length ? `${user.videos.length} vídeo(s)` : ''}</small>
            </div>
            <button className="admin-vid-btn" onClick={() => void changePassword(user)}>
              Senha
            </button>
            {user.role !== 'admin' && (
              <AccessControls
                user={user}
                allItems={allItems}
                adminFolders={state.adminFolders}
                onUserChanged={(updated) =>
                  setUsers((currentUsers) =>
                    (currentUsers || []).map((candidate) =>
                      candidate.id === user.id ? { ...candidate, ...updated } : candidate,
                    ),
                  )
                }
                onUserDeleted={() =>
                  setUsers((currentUsers) => (currentUsers || []).filter((candidate) => candidate.id !== user.id))
                }
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
