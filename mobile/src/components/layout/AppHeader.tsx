import React, {useEffect, useRef, useState} from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import Svg, {Circle, Path} from 'react-native-svg';
import {COLORS, FONTS} from '../../theme';
import {useVaultState} from '../../hooks/useVaultState';
import {authController} from '../../controllers/authController';
import {reloadApp} from '../../controllers/appReloadBridge';
import {
  getUpdateStatus,
  startAppUpdate,
  subscribeUpdateStatus,
  type UpdateStatus,
} from '../../controllers/appUpdateController';
import {toggleStreamRoute} from '../../controllers/streamRouteController';
import {confirmDialog, vaultAlert} from '../common/VaultDialog';
import {openRemoteSessions} from '../remote/remoteControlOverlayBridge';
import {openAdminPanel} from '../admin/adminPanelBridge';
import {
  focusElement,
  isTvMode,
  registerScrollContainer,
  setSelectMenuState,
  useFocusable,
} from '../../tv/tvNavigation';
import type {Rect as SpatialRect} from '../../tv/spatial';

const SEARCH_DEBOUNCE_MS = 250;

function HeaderButton({
  focusId,
  label,
  onPress,
}: {
  focusId: string;
  label: string;
  onPress: () => void;
}) {
  const {focused, ref} = useFocusable({
    id: focusId,
    container: 'header',
    onPress,
  });
  return (
    <View ref={ref} collapsable={false}>
      <TouchableOpacity
        style={[styles.actionButton, focused && styles.tvFocus]}
        onPress={onPress}>
        <Text style={styles.actionLabel}>{label}</Text>
      </TouchableOpacity>
    </View>
  );
}

// Recarrega os dados do app (equivalente ao Limpar Cache do web): ícone ↻
// compacto para não estourar a fileira de ações do header.
function ReloadButton() {
  const [busy, setBusy] = useState(false);
  const onPress = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await reloadApp();
    } finally {
      setBusy(false);
    }
  };
  const {focused, ref} = useFocusable({
    id: 'btnReload',
    container: 'header',
    onPress: () => void onPress(),
  });
  return (
    <View ref={ref} collapsable={false}>
      <TouchableOpacity
        style={[styles.iconButton, focused && styles.tvFocus, busy && {opacity: 0.5}]}
        onPress={() => void onPress()}
        disabled={busy}>
        <Svg width={15} height={15} viewBox="0 0 24 24">
          <Path
            d="M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"
            fill={COLORS.muted}
          />
        </Svg>
      </TouchableOpacity>
    </View>
  );
}

// Pill de auto-update: fica junto da versão, embaixo da logo (fora da fileira
// de ações — lá estourava o overflow). Só existe quando o servidor tem versão
// mais nova. Progresso do download vem por assinatura própria (não pelo notify
// global — atualizar % via notify re-renderizava o catálogo inteiro a cada tick).
function UpdatePill({version}: {version: string}) {
  const [status, setStatus] = useState<UpdateStatus>(getUpdateStatus());
  useEffect(() => subscribeUpdateStatus(setStatus), []);

  const busy = status.phase !== 'idle';
  const label =
    status.phase === 'downloading'
      ? status.progress >= 0
        ? `${Math.round(status.progress * 100)}%`
        : 'Baixando…'
      : status.phase === 'installing'
        ? 'Instalando…'
        : `Atualizar v${version}`;

  const onPress = async () => {
    if (busy) return;
    const confirmed = await confirmDialog({
      title: `Atualizar para v${version}?`,
      text: 'O download começa agora e o instalador do Android abre ao terminar.',
      confirmText: 'Atualizar',
    });
    if (!confirmed) return;
    const result = await startAppUpdate();
    if (result === 'needs-permission') {
      await vaultAlert(
        'Permissão necessária',
        'Autorize o VAULT a instalar atualizações na tela de ajustes que abriu. Ao voltar, o download continua sozinho.',
      );
    } else if (result === 'error') {
      await vaultAlert('Falha ao atualizar', 'Não foi possível baixar a atualização. Tente novamente.');
    }
  };

  const {focused, ref} = useFocusable({
    id: 'btnUpdate',
    container: 'header',
    onPress: () => void onPress(),
  });
  return (
    <View ref={ref} collapsable={false}>
      <TouchableOpacity
        style={[styles.updatePill, focused && styles.tvFocus]}
        onPress={() => void onPress()}>
        <Text style={styles.updatePillLabel}>{label}</Text>
      </TouchableOpacity>
    </View>
  );
}

function TabButton({
  type,
  label,
  active,
  onPress,
}: {
  type: string;
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  const {focused, ref} = useFocusable({
    id: `tab:${type}`,
    container: 'header',
    onPress,
    focusGroup: 'tab',
    isActiveTab: active,
  });
  return (
    <View ref={ref} collapsable={false}>
      <TouchableOpacity
        style={[
          styles.tab,
          active && styles.tabActive,
          focused && styles.tvFocus,
        ]}
        onPress={onPress}>
        <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
          {label}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

function SelectItem({
  value,
  label,
  selected,
  onSelect,
}: {
  value: string;
  label: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const {focused, ref} = useFocusable({
    id: `tabs-select-item:${value}`,
    container: 'select-menu',
    onPress: onSelect,
  });
  return (
    <View ref={ref} collapsable={false}>
      <TouchableOpacity
        style={[styles.selectItem, focused && styles.tvFocus]}
        onPress={onSelect}>
        <Text
          style={[
            styles.selectItemLabel,
            selected && styles.selectItemSelected,
          ]}>
          {label}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

export default function AppHeader() {
  const state = useVaultState();
  const {width, height: windowHeight} = useWindowDimensions();
  const [searchText, setSearchText] = useState('');
  const [selectOpen, setSelectOpen] = useState(false);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchInputRef = useRef<TextInput>(null);

  const showTabsRow = width >= 1300;
  const compactHeader = width <= 870;

  useEffect(() => {
    setSelectMenuState(
      selectOpen,
      selectOpen ? () => setSelectOpen(false) : null,
    );
    return () => setSelectMenuState(false, null);
  }, [selectOpen]);

  function applySearch(value: string) {
    setSearchText(value);
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      state.searchQuery = value;
      state.notify();
    }, SEARCH_DEBOUNCE_MS);
  }

  function selectTab(type: string) {
    state.currentTab = type;
    state.notify();
  }

  // escolher uma categoria fecha o menu e devolve o foco ao trigger (modo TV)
  function pickTabFromSelect(type: string) {
    setSelectOpen(false);
    selectTab(type);
    if (isTvMode()) focusElement('tabs-select-trigger');
  }

  const currentTabLabel =
    state.currentTab === 'all'
      ? 'Todos'
      : state.categories.find(category => category.type === state.currentTab)
          ?.label || 'Todos';

  // ── Navegação de TV ────────────────────────────────────────────────────────────
  const logoFocus = useFocusable({
    id: 'routeTag',
    container: 'header',
    onPress: toggleStreamRoute,
  });
  const searchFocus = useFocusable({
    id: 'search',
    container: 'header',
    focusTextInput: () => searchInputRef.current?.focus(),
  });
  // Menu do select como overlay NA MESMA janela (nada de <Modal>): o Modal nativo
  // cria outra Window do Android e as teclas do controle param de chegar na
  // MainActivity — a navegação de TV ficava morta dentro do menu.
  const toggleSelectMenu = () => setSelectOpen(open => !open);

  // scroll do menu registrado na navegação de TV (desce/sobe centralizando o item)
  const menuScrollRef = useRef<ScrollView>(null);
  const menuOffsetRef = useRef(0);
  const menuContentHeightRef = useRef(0);
  const menuViewportRef = useRef<SpatialRect | null>(null);
  const menuBoxRef = useRef<View>(null);

  useEffect(() => {
    if (!selectOpen) return;
    return registerScrollContainer('select-menu', menuScrollRef, false, () => ({
      offset: menuOffsetRef.current,
      viewport: menuViewportRef.current,
      contentLength: menuContentHeightRef.current,
    }));
  }, [selectOpen]);

  const selectTriggerFocus = useFocusable({
    id: 'tabs-select-trigger',
    container: 'header',
    onPress: () => toggleSelectMenu(),
    disabled: showTabsRow,
  });

  const logoBlock = (
    <View ref={logoFocus.ref} collapsable={false}>
      <TouchableOpacity
        style={[styles.logoWrap, logoFocus.focused && styles.tvFocus]}
        onPress={toggleStreamRoute}>
        <Text style={styles.logo}>VAULT</Text>
        <View style={styles.logoVersionRow}>
          <Text style={styles.logoVersion}>{state.appVersion}</Text>
          {Boolean(state.streamRouteLabel) && (
            <View style={styles.routeTag}>
              <Text style={styles.routeTagLabel}>{state.streamRouteLabel}</Text>
            </View>
          )}
          {state.isLoggedIn && state.updateAvailableVersion && (
            <UpdatePill version={state.updateAvailableVersion} />
          )}
        </View>
      </TouchableOpacity>
    </View>
  );

  const searchBlock = (
    <View
      ref={searchFocus.ref}
      collapsable={false}
      style={[
        styles.searchWrap,
        compactHeader && styles.searchWrapFull,
        searchFocus.focused && styles.tvFocus,
      ]}>
      <Svg width={14} height={14} viewBox="0 0 24 24" style={styles.searchIcon}>
        <Circle
          cx={11}
          cy={11}
          r={8}
          stroke={COLORS.muted}
          strokeWidth={2}
          fill="none"
        />
        <Path d="m21 21-4.35-4.35" stroke={COLORS.muted} strokeWidth={2} />
      </Svg>
      <TextInput
        ref={searchInputRef}
        style={styles.searchInput}
        placeholder="Buscar..."
        placeholderTextColor={COLORS.muted}
        value={searchText}
        onChangeText={applySearch}
        autoCorrect={false}
        onSubmitEditing={() => searchInputRef.current?.blur()}
      />
    </View>
  );

  const selectBlock = !showTabsRow && (
    <View style={[styles.selectWrap, compactHeader && styles.selectWrapFull]}>
      <View ref={selectTriggerFocus.ref} collapsable={false}>
        <TouchableOpacity
          style={[
            styles.selectTrigger,
            selectOpen && styles.selectTriggerOpen,
            selectTriggerFocus.focused && styles.tvFocus,
          ]}
          onPress={toggleSelectMenu}>
          <Text style={styles.selectLabel}>{currentTabLabel}</Text>
          <Text
            style={[
              styles.selectChevron,
              selectOpen && styles.selectChevronOpen,
            ]}>
            ▾
          </Text>
        </TouchableOpacity>
      </View>
      {selectOpen && (
        <View
          ref={menuBoxRef}
          collapsable={false}
          style={styles.selectMenuOverlay}
          onLayout={() => {
            menuBoxRef.current?.measureInWindow(
              (x, y, measuredWidth, measuredHeight) => {
                menuViewportRef.current = {
                  left: x,
                  top: y,
                  right: x + measuredWidth,
                  bottom: y + measuredHeight,
                };
              },
            );
          }}>
          <ScrollView
            ref={menuScrollRef}
            // altura generosa pra caber todas as categorias sem depender
            // do scroll (que no Android é finicky pra overlay fora dos limites do pai)
            style={[styles.selectMenuScroll, {maxHeight: Math.min(420, windowHeight - 150)}]}
            nestedScrollEnabled
            showsVerticalScrollIndicator
            onScroll={event => {
              menuOffsetRef.current = event.nativeEvent.contentOffset.y;
            }}
            onContentSizeChange={(_width, height) => {
              menuContentHeightRef.current = height;
            }}
            scrollEventThrottle={16}>
            <SelectItem
              value="all"
              label="Todos"
              selected={state.currentTab === 'all'}
              onSelect={() => pickTabFromSelect('all')}
            />
            {state.categories.map(category => (
              <SelectItem
                key={category.type}
                value={category.type}
                label={category.label}
                selected={state.currentTab === category.type}
                onSelect={() => pickTabFromSelect(category.type)}
              />
            ))}
          </ScrollView>
        </View>
      )}
    </View>
  );

  // backdrop: fecha ao tocar fora e impede o catálogo atrás de receber toques
  const selectBackdrop = selectOpen && (
    <Pressable
      style={[styles.selectBackdrop, {width, height: windowHeight * 2}]}
      onPress={() => setSelectOpen(false)}
    />
  );

  const actionsBlock = (
    <View style={styles.actions}>
      {state.isLoggedIn && <ReloadButton />}
      {state.isAdmin && (
        <HeaderButton
          focusId="btnAdmin"
          label="Painel"
          onPress={openAdminPanel}
        />
      )}
      {state.isLoggedIn && (
        <HeaderButton
          focusId="btnSessions"
          label="Sessões"
          onPress={openRemoteSessions}
        />
      )}
      <HeaderButton
        focusId="btnLogout"
        label="Sair"
        onPress={() => authController.logout()}
      />
    </View>
  );

  const tabsBlock = showTabsRow && (
    <View style={styles.tabs}>
      <TabButton
        type="all"
        label="Todos"
        active={state.currentTab === 'all'}
        onPress={() => selectTab('all')}
      />
      {state.categories.map(category => (
        <TabButton
          key={category.type}
          type={category.type}
          label={category.label}
          active={state.currentTab === category.type}
          onPress={() => selectTab(category.type)}
        />
      ))}
    </View>
  );

  if (compactHeader) {
    return (
      <View style={styles.headerCompact}>
        <View style={styles.headerRowCompact}>
          {logoBlock}
          {actionsBlock}
        </View>
        {searchBlock}
        {selectBackdrop}
        {selectBlock}
      </View>
    );
  }

  return (
    <View style={styles.header}>
      {selectBackdrop}
      {logoBlock}
      {searchBlock}
      <View style={styles.headerRight}>
        {tabsBlock}
        {selectBlock}
        {actionsBlock}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    backgroundColor: 'rgba(10,10,10,0.97)',
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    paddingHorizontal: 24,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 20,
    minHeight: 60,
    zIndex: 100,
  },
  headerCompact: {
    backgroundColor: 'rgba(10,10,10,0.97)',
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 8,
    zIndex: 100,
  },
  headerRowCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  // ── Foco de TV sem "pulo" de layout ─────────────────────────────────────────
  // Como no web (outline/border-color): a borda de foco NUNCA nasce no foco —
  // ela já existe (transparente ou na cor base) e o foco só troca a COR.
  // Onde a borda é adicionada, margin negativa igual à borda mantém o box
  // ocupando exatamente o mesmo espaço (net-zero) → nada se move ao navegar.
  logoWrap: {
    flexShrink: 0,
    borderWidth: 2,
    borderColor: 'transparent',
    borderRadius: 6,
    margin: -2,
  },
  logo: {
    fontFamily: FONTS.bebas,
    fontSize: 26,
    color: COLORS.accent,
    letterSpacing: 3,
    lineHeight: 28,
  },
  logoVersionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 1,
  },
  logoVersion: {
    fontSize: 9.5,
    color: COLORS.muted,
    letterSpacing: 0.5,
    fontFamily: FONTS.regular,
  },
  routeTag: {
    backgroundColor: '#d4a017',
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 1,
  },
  routeTagLabel: {
    fontSize: 8.5,
    fontFamily: FONTS.bold,
    color: '#fff',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  searchWrap: {
    flex: 1,
    maxWidth: 480,
    position: 'relative',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'transparent',
    borderRadius: 8,
    margin: -2,
  },
  searchWrapFull: {maxWidth: undefined, flex: undefined, width: '100%'},
  searchIcon: {position: 'absolute', left: 12, zIndex: 1},
  searchInput: {
    width: '100%',
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingVertical: 8,
    paddingLeft: 38,
    paddingRight: 16,
    color: COLORS.text,
    fontSize: 14,
    fontFamily: FONTS.regular,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginLeft: 'auto',
    flexShrink: 0,
  },
  tabs: {flexDirection: 'row', gap: 3, flexWrap: 'wrap'},
  tab: {
    borderWidth: 2,
    borderColor: 'transparent',
    margin: -1,
    paddingVertical: 6,
    paddingHorizontal: 13,
    borderRadius: 5,
  },
  tabActive: {backgroundColor: COLORS.accent, borderColor: COLORS.accent},
  tabLabel: {color: COLORS.muted, fontSize: 13, fontFamily: FONTS.medium},
  tabLabelActive: {color: '#000'},
  selectWrap: {position: 'relative', minWidth: 130, zIndex: 200},
  selectWrapFull: {width: '100%'},
  selectTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 9,
    paddingVertical: 7,
    paddingHorizontal: 12,
    backgroundColor: COLORS.surface2,
    borderWidth: 2,
    borderColor: COLORS.border,
    margin: -1,
    borderRadius: 6,
  },
  selectTriggerOpen: {
    borderColor: COLORS.accent,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    backgroundColor: COLORS.surface,
  },
  selectLabel: {color: COLORS.text, fontSize: 13, fontFamily: FONTS.medium},
  selectChevron: {color: COLORS.muted, fontSize: 10},
  selectChevronOpen: {transform: [{rotate: '180deg'}]},
  selectMenuOverlay: {
    position: 'absolute',
    top: '100%',
    left: 0,
    right: 0,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.accent,
    borderTopWidth: 0,
    borderBottomLeftRadius: 6,
    borderBottomRightRadius: 6,
    paddingVertical: 4,
    elevation: 12,
    zIndex: 300,
  },
  selectMenuScroll: {maxHeight: 220},
  selectBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    zIndex: 150,
  },
  selectItem: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderWidth: 2,
    borderColor: 'transparent',
    borderRadius: 6,
    margin: -2,
  },
  selectItemLabel: {
    color: COLORS.text,
    fontSize: 13,
    fontFamily: FONTS.regular,
  },
  selectItemSelected: {color: COLORS.accent, fontFamily: FONTS.bold},
  actions: {flexDirection: 'row', alignItems: 'center', gap: 6},
  actionButton: {
    borderWidth: 2,
    borderColor: COLORS.border,
    margin: -1,
    paddingVertical: 6,
    paddingHorizontal: 11,
    borderRadius: 5,
  },
  actionLabel: {color: COLORS.muted, fontSize: 12.5, fontFamily: FONTS.regular},
  // botão de ícone compacto (↻): mesma altura dos actionButton sem pesar na fileira
  iconButton: {
    borderWidth: 2,
    borderColor: COLORS.border,
    margin: -1,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // pill de update junto da versão (borda constante — foco só troca a cor)
  updatePill: {
    backgroundColor: 'rgba(232,200,74,0.14)',
    borderWidth: 1,
    borderColor: COLORS.accent,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 1,
  },
  updatePillLabel: {
    color: COLORS.accent,
    fontSize: 9,
    fontFamily: FONTS.bold,
    letterSpacing: 0.5,
  },
  // só troca a cor da borda que JÁ existe — nunca cria borda no foco
  tvFocus: {
    borderColor: COLORS.green,
  },
});
