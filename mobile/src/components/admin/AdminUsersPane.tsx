import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { COLORS, FONTS } from '../../theme';
import { apiFetch, apiUrl } from '../../services/apiClient';
import { useVaultState } from '../../hooks/useVaultState';
import { confirmDialog, vaultAlert, vaultPrompt } from '../common/VaultDialog';
import Checkbox from '../common/Checkbox';
import type { LibraryDisplayItem } from '../../models/vaultAppState';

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
    const folders = adminFolders
      .map(([folderType]) => folderType)
      .filter((folderType) => (folderType === type ? enabled : user.folders.includes(folderType)));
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
      void saveAccess(
        [...user.folders],
        user.videos.filter((key) => key !== item.key),
      );
    }
  }

  const totalChecked = allItems.filter(hasItemAccess).length;
  const filterLower = filterQuery.toLowerCase();

  return (
    <View style={styles.accessWrap}>
      <View style={styles.foldersRow}>
        {adminFolders.map(([type, label]) => (
          <Checkbox
            key={type}
            label={label}
            checked={user.folders.includes(type)}
            onChange={(checked) => setFolderAccess(type, checked)}
          />
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: 7 }}>
        <TouchableOpacity style={styles.outlineButton} onPress={() => setPanelOpen(!panelOpen)}>
          <Text style={styles.outlineButtonLabel}>Vídeos ({totalChecked})</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.deleteButton}
          onPress={async () => {
            if (
              !(await confirmDialog({
                title: `Excluir o usuário "${user.username}"?`,
                confirmText: 'Excluir',
                danger: true,
              }))
            ) {
              return;
            }
            const response = await apiFetch(`/admin/users/${user.id}`, { method: 'DELETE' });
            if (response?.ok) onUserDeleted();
          }}
        >
          <Text style={styles.deleteButtonLabel}>Excluir</Text>
        </TouchableOpacity>
      </View>
      {panelOpen && (
        <View style={styles.videosPanel}>
          <TextInput
            style={styles.filterInput}
            placeholder="Filtrar títulos..."
            placeholderTextColor={COLORS.muted}
            value={filterQuery}
            onChangeText={setFilterQuery}
            autoCorrect={false}
          />
          <ScrollView style={{ maxHeight: 220 }} nestedScrollEnabled>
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
                <View key={type}>
                  <View style={styles.treeHeader}>
                    <Checkbox
                      label={`${label} (${items.filter(hasItemAccess).length}/${items.length})`}
                      checked={user.folders.includes(type)}
                      onChange={(checked) => setFolderAccess(type, checked)}
                      bold
                      accent
                    />
                  </View>
                  {items.map((item) => (
                    <View key={item.key} style={styles.treeItem}>
                      <Checkbox
                        label={item.pt_title || item.title}
                        checked={hasItemAccess(item)}
                        onChange={(checked) => setItemAccess(item, checked)}
                      />
                    </View>
                  ))}
                </View>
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
            ) && <Text style={styles.empty}>Nada encontrado</Text>}
          </ScrollView>
        </View>
      )}
    </View>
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
      void vaultAlert('Preencha nome e senha');
      return;
    }
    const response = await fetch(apiUrl('/auth/register'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: newPassword }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      void vaultAlert(payload.error || 'Erro ao criar usuário');
      return;
    }
    setNewUsername('');
    setNewPassword('');
    void loadUsers();
  }

  async function changePassword(user: AdminUserEntry) {
    const password = await vaultPrompt(`Nova senha para "${user.username}":`, { secure: true });
    if (password === null) return;
    const response = await apiFetch(`/admin/users/${user.id}/password`, { method: 'POST', body: { password } });
    const payload = await response?.json().catch(() => ({}));
    void vaultAlert(response?.ok ? 'Senha alterada' : payload?.error || 'Erro ao alterar senha');
  }

  const allItems = Object.values(state.library).flat();

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.createRow}>
        <TextInput
          style={styles.createInput}
          placeholder="Nome do usuário"
          placeholderTextColor={COLORS.muted}
          value={newUsername}
          onChangeText={setNewUsername}
          autoCapitalize="none"
          autoCorrect={false}
        />
        <TextInput
          style={styles.createInput}
          placeholder="Senha"
          placeholderTextColor={COLORS.muted}
          value={newPassword}
          onChangeText={setNewPassword}
          secureTextEntry
        />
        <TouchableOpacity style={styles.createButton} onPress={() => void createUser()}>
          <Text style={styles.createButtonLabel}>Criar</Text>
        </TouchableOpacity>
      </View>
      <ScrollView style={{ flex: 1 }}>
        {loadFailed && <Text style={styles.empty}>Erro ao carregar</Text>}
        {!loadFailed && users === null && <Text style={styles.empty}>Carregando...</Text>}
        {users !== null && users.length === 0 && <Text style={styles.empty}>Nenhum usuário</Text>}
        {(users || []).map((user) => (
          <View key={user.id} style={styles.userCard}>
            <View style={styles.userNameRow}>
              <Text style={styles.userName}>
                {user.username}{' '}
                <Text style={styles.userMeta}>
                  {user.role === 'admin' ? 'admin' : user.videos.length ? `${user.videos.length} vídeo(s)` : ''}
                </Text>
              </Text>
              <TouchableOpacity style={styles.outlineButton} onPress={() => void changePassword(user)}>
                <Text style={styles.outlineButtonLabel}>Senha</Text>
              </TouchableOpacity>
            </View>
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
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  // linha única (sem wrap): o wrap fazia o botão sobrepor o card de usuário abaixo
  createRow: { flexDirection: 'row', gap: 7, marginBottom: 14, alignItems: 'center' },
  createInput: {
    flex: 1,
    minWidth: 0,
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 5,
    color: COLORS.text,
    paddingVertical: 7,
    paddingHorizontal: 10,
    fontSize: 13,
    fontFamily: FONTS.regular,
  },
  createButton: {
    backgroundColor: COLORS.accent,
    paddingVertical: 7,
    paddingHorizontal: 15,
    borderRadius: 5,
    justifyContent: 'center',
  },
  createButtonLabel: { color: '#000', fontSize: 13, fontFamily: FONTS.bold },
  userCard: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    padding: 13,
    marginBottom: 11,
    gap: 9,
  },
  userNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  userName: { fontSize: 14, fontFamily: FONTS.bold, color: COLORS.text, flex: 1 },
  userMeta: { color: COLORS.muted, fontFamily: FONTS.regular, fontSize: 12 },
  accessWrap: { gap: 9 },
  foldersRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 13 },
  outlineButton: {
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 5,
  },
  outlineButtonLabel: { color: COLORS.text, fontSize: 12.5, fontFamily: FONTS.regular },
  deleteButton: {
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 5,
  },
  deleteButtonLabel: { color: COLORS.red, fontSize: 12.5, fontFamily: FONTS.regular },
  videosPanel: {
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingTop: 10,
    marginTop: 5,
  },
  filterInput: {
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 5,
    color: COLORS.text,
    paddingVertical: 6,
    paddingHorizontal: 10,
    fontSize: 12.5,
    marginBottom: 8,
    fontFamily: FONTS.regular,
  },
  treeHeader: {
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    marginBottom: 4,
    paddingBottom: 3,
    paddingTop: 7,
  },
  treeItem: { paddingLeft: 21 },
  empty: {
    color: COLORS.muted,
    fontSize: 13.5,
    textAlign: 'center',
    padding: 16,
    fontFamily: FONTS.regular,
  },
});
