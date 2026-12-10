import {useEffect, useRef, useState, type RefObject} from 'react';
import {Dimensions, type View} from 'react-native';
import {
  CONTINUE_WATCHING_HOLD_MS,
  HOLD_RELEASE_GRACE_MS,
} from '../constants/playback';
import {addKeyListener, type VaultKeyEvent} from '../native/keyEvents';
import {pickBest, type Direction, type Rect} from './spatial';

// ── TV_NAV — navegação espacial por controle remoto ─────────────────────────────
// Reimplementação fiel do useTvNavigation web sobre a árvore de Views do RN:
// registry de focáveis + containers hierárquicos, mesmo algoritmo espacial,
// mesmas regras (traps de login/info, cw-row preso no eixo X, select do header,
// long-press de OK no card de Continuar Assistindo, memória de foco do grid).

export interface FocusableOptions {
  id: string;
  container: string;
  onPress?: () => void;
  onHold?: () => void; // long-press de OK (cw-card → confirmar exclusão)
  onBackDelete?: () => void; // tecla BACK sobre o item (cw-card → lixeira)
  focusTextInput?: () => void; // OK em campos de texto → abre edição nativa
  onFocused?: () => void; // efeito colateral ao focar (sonda do card expand)
  restoreKey?: {kind: 'grid'; key: string} | {kind: 'cw'; idx: number};
  // posição no grid (linha/coluna) → navegação por índice, sem medição na bridge
  gridPos?: {row: number; col: number};
  // posição na zona do modal de info (ver INFO_ZONE_ORDER) → também por índice
  listPos?: number;
  // zona da info desenhada EMPILHADA (celular: botões de ação em coluna). Sem
  // isso o ↑↓ trocaria de zona e o botão de baixo ficava inalcançável pelo D-pad.
  stackedZone?: boolean;
  focusGroup?: 'tab';
  isActiveTab?: boolean;
  disabled?: boolean;
}

interface FocusableEntry extends FocusableOptions {
  order: number;
  ref: RefObject<View>;
}

interface ScrollAdapter {
  horizontal: boolean;
  scrollToCenterRect(rect: Rect): void;
  scrollToTop(): void;
  // Rola UMA página no sentido pedido. Devolve false quando já está no fim —
  // é o sinal de "esgotou, pode sair da zona" para a navegação por controle.
  scrollPage(step: 1 | -1): boolean;
}

const entries = new Map<string, FocusableEntry>();
// PILHA por container: dois overlays podem registrar o MESMO id de container
// (ex.: duas listas de episódios montadas ao mesmo tempo). Vale sempre o último
// registrado; ao desmontar, o anterior volta a valer — sem a pilha, fechar um
// overlay deixava o outro sem scroll de navegação.
const scrollAdapters = new Map<string, ScrollAdapter[]>();
let orderCounter = 0;

function activeScrollAdapter(containerId: string): ScrollAdapter | undefined {
  const stack = scrollAdapters.get(containerId);
  return stack && stack.length > 0 ? stack[stack.length - 1] : undefined;
}

// ── Estado do foco ───────────────────────────────────────────────────────────────
let tvMode = false;
let focusedId: string | null = null;
let lastMainFocus:
  | {kind: 'grid'; key: string | null}
  | {kind: 'cw'; idx: number}
  | null = null;

const subscribersById = new Map<string, Set<() => void>>();
const modeSubscribers = new Set<() => void>();

function notifyId(id: string | null) {
  if (!id) return;
  subscribersById.get(id)?.forEach(callback => callback());
}

export function isTvMode(): boolean {
  return tvMode;
}

export function getFocusedId(): string | null {
  return focusedId;
}

export function setTvMode(enabled: boolean): void {
  if (tvMode === enabled) return;
  tvMode = enabled;
  if (!enabled) {
    const previous = focusedId;
    focusedId = null;
    notifyId(previous);
  }
  modeSubscribers.forEach(callback => callback());
}

// ── Overlays (traps) ─────────────────────────────────────────────────────────────
const overlayState = {
  login: false,
  info: false,
  selectMenuOpen: false,
};

let infoCloser: (() => void) | null = null;
let selectMenuCloser: (() => void) | null = null;
let preInfoFocus: string | null = null;

export function setLoginOverlayVisible(visible: boolean): void {
  overlayState.login = visible;
}

export function setInfoOverlayVisible(
  visible: boolean,
  closer: (() => void) | null,
): void {
  const wasOpen = overlayState.info;
  overlayState.info = visible;
  infoCloser = closer;
  if (visible && !wasOpen) {
    // foca a primeira ação da info ao abrir (com pequeno delay para montar)
    if (
      !focusedId ||
      !entryContainerChain(entries.get(focusedId!)?.container || '').includes(
        'info-modal',
      )
    ) {
      preInfoFocus = focusedId;
    }
    if (tvMode) setTimeout(() => focusFirst(), 60);
  } else if (!visible && wasOpen && tvMode) {
    setTimeout(() => {
      if (preInfoFocus && entries.has(preInfoFocus)) focusElement(preInfoFocus);
      else if (!restoreMainFocus()) focusFirst();
    }, 30);
  }
}

const selectMenuSubscribers = new Set<() => void>();

export function setSelectMenuState(
  open: boolean,
  closer: (() => void) | null,
): void {
  const changed = overlayState.selectMenuOpen !== open;
  overlayState.selectMenuOpen = open;
  selectMenuCloser = closer;
  if (changed) selectMenuSubscribers.forEach(cb => cb());
}

// Reativo: o App desliga o toque do catálogo enquanto o select (dropdown de
// categorias) está aberto — senão, no Android, o catálogo atrás rouba o scroll do
// menu (zIndex muda o desenho, não a ordem de toque).
export function useSelectMenuOpen(): boolean {
  const [open, setOpen] = useState(overlayState.selectMenuOpen);
  useEffect(() => {
    const cb = () => setOpen(overlayState.selectMenuOpen);
    selectMenuSubscribers.add(cb);
    cb();
    return () => {
      selectMenuSubscribers.delete(cb);
    };
  }, []);
  return open;
}

export function isInfoOverlayOpen(): boolean {
  return overlayState.info;
}

// Player: enquanto aberto, a navegação principal não processa teclas (o player
// registra o próprio listener). Registrado pelo PlayerModal.
let playerOpen = false;
export function setPlayerOpen(open: boolean): void {
  playerOpen = open;
}

// Diálogo de confirmação aberto → as teclas são do diálogo. Abrir o diálogo
// zera o estado de hold do OK: o release do Enter que abriu o diálogo vai
// para o listener do diálogo e nunca chegaria aqui (o hold ficava armado e
// reabria o diálogo sozinho no tap seguinte).
let dialogOpen = false;
export function setDialogOpen(open: boolean): void {
  dialogOpen = open;
  if (open) clearOkHoldState();
}

// ── Containers ───────────────────────────────────────────────────────────────────
// Árvore (folha → raiz). 'info-modal' e 'login-box' são armadilhas (trap).
function containerParent(containerId: string): string | null {
  if (containerId === 'cw-row') return 'main';
  if (containerId.startsWith('grid:')) return 'main';
  if (containerId === 'header' || containerId === 'main') return 'body';
  if (containerId === 'select-menu') return 'header';
  if (
    containerId === 'info-actions' ||
    containerId === 'info-seasons' ||
    containerId === 'info-eplist' ||
    containerId === 'info-close'
  ) {
    return 'info-modal';
  }
  if (containerId === 'login-box' || containerId === 'info-modal') return null; // trap
  if (containerId === 'body') return null;
  return 'body';
}

function entryContainerChain(containerId: string): string[] {
  const chain: string[] = [];
  let node: string | null = containerId;
  while (node) {
    chain.push(node);
    node = containerParent(node);
  }
  return chain;
}

function isEntryInContainer(
  entry: FocusableEntry,
  containerId: string,
): boolean {
  return entryContainerChain(entry.container).includes(containerId);
}

// Overlay ativo (login/info) engole o foco: fora dele a navegação não vale
function activeOverlayTrapOf(entry: FocusableEntry | null): string | null {
  if (overlayState.login) {
    return entry && isEntryInContainer(entry, 'login-box') ? null : 'login-box';
  }
  if (overlayState.info) {
    return entry && isEntryInContainer(entry, 'info-modal')
      ? null
      : 'info-modal';
  }
  return null;
}

// ── Medição ─────────────────────────────────────────────────────────────────────
function measureEntry(entry: FocusableEntry): Promise<Rect | null> {
  return new Promise(resolve => {
    const node = entry.ref.current;
    if (!node) return resolve(null);
    try {
      node.measureInWindow((x, y, width, height) => {
        if (!isFinite(x) || width < 1 || height < 1) return resolve(null);
        resolve({left: x, top: y, right: x + width, bottom: y + height});
      });
    } catch {
      resolve(null);
    }
  });
}

async function measureMany(list: FocusableEntry[]): Promise<Map<string, Rect>> {
  const rects = new Map<string, Rect>();
  await Promise.all(
    list.map(async entry => {
      const rect = await measureEntry(entry);
      if (rect) rects.set(entry.id, rect);
    }),
  );
  return rects;
}

// ── Foco ────────────────────────────────────────────────────────────────────────
function rememberMainFocus(entry: FocusableEntry): void {
  if (entry.restoreKey?.kind === 'grid')
    lastMainFocus = {kind: 'grid', key: entry.restoreKey.key};
  else if (entry.restoreKey?.kind === 'cw')
    lastMainFocus = {kind: 'cw', idx: entry.restoreKey.idx};
  else lastMainFocus = null;
}

export function focusElement(id: string | null, knownRect?: Rect): void {
  if (!id || !entries.has(id)) return;
  const previous = focusedId;
  focusedId = id;
  notifyId(previous);
  notifyId(id);
  const entry = entries.get(id)!;
  rememberMainFocus(entry);
  entry.onFocused?.();
  void ensureVisible(entry, knownRect);
}

async function ensureVisible(
  entry: FocusableEntry,
  knownRect?: Rect,
): Promise<void> {
  const chain = entryContainerChain(entry.container);
  // Item do select aberto: rola o PRÓPRIO menu para centralizar (não a página)
  if (chain.includes('select-menu')) {
    const rect = knownRect ?? (await measureEntry(entry));
    if (rect) activeScrollAdapter('select-menu')?.scrollToCenterRect(rect);
    return;
  }
  // Header: volta ao topo da página (paridade com o web)
  if (chain.includes('header')) {
    activeScrollAdapter('main')?.scrollToTop();
    return;
  }
  // Zona rolável (sinopse do filme): o focável É a zona inteira — centralizá-lo
  // jogaria o texto para o meio ao receber o foco. Quem rola aqui são as setas
  // (scrollPage), preservando onde a leitura parou.
  if (INFO_SCROLL_ZONES.has(entry.container)) return;
  // Card do grid: scroll determinístico por ÍNDICE de linha (layout real da
  // célula na FlatList). measureInWindow de linha virtualizada fora da tela
  // devolve rect podre e o scroll ia pro lado errado — nunca usar rect aqui.
  if (entry.container.startsWith('grid:') && entry.gridPos && gridRowScroller) {
    if (gridRowScroller(entry.container, entry.gridPos.row)) return;
  }
  // reaproveita o rect já medido pelo move() (evita mais um round-trip na bridge)
  const rect = knownRect ?? (await measureEntry(entry));
  if (!rect) return;
  for (const containerId of chain) {
    activeScrollAdapter(containerId)?.scrollToCenterRect(rect);
  }
}

function entriesList(): FocusableEntry[] {
  return [...entries.values()].filter(entry => !entry.disabled);
}

function focusFirst(): void {
  const all = entriesList().sort((a, b) => a.order - b.order);
  if (overlayState.login) {
    const loginEntry = all.find(entry =>
      isEntryInContainer(entry, 'login-box'),
    );
    if (loginEntry) {
      focusElement(loginEntry.id);
      return;
    }
    // trap marcado como ativo mas sem focáveis montados → cai na seleção padrão
  }
  if (overlayState.info) {
    const actionEntry =
      all.find(entry => entry.container === 'info-actions') ||
      all.find(entry => entry.container === 'info-close') ||
      all.find(entry => isEntryInContainer(entry, 'info-modal'));
    if (actionEntry) {
      focusElement(actionEntry.id);
      return;
    }
  }
  const activeTab = all.find(
    entry => entry.focusGroup === 'tab' && entry.isActiveTab,
  );
  const anyTab = all.find(entry => entry.focusGroup === 'tab');
  // sem abas (layout com select), o trigger do select é o alvo visível equivalente;
  // sem ele, o primeiro card — nunca o logo (era invisível demais e parecia que a
  // primeira tecla não tinha ativado o modo TV)
  const selectTrigger = all.find(entry => entry.id === 'tabs-select-trigger');
  const firstCard = all.find(entry => entry.restoreKey);
  const target = activeTab || anyTab || selectTrigger || firstCard || all[0];
  if (target) focusElement(target.id);
}

function restoreMainFocus(): boolean {
  if (!lastMainFocus) return false;
  const all = entriesList();
  if (lastMainFocus.kind === 'grid') {
    const wantedKey = lastMainFocus.key;
    const match =
      (wantedKey != null &&
        all.find(
          entry =>
            entry.restoreKey?.kind === 'grid' &&
            entry.restoreKey.key === wantedKey,
        )) ||
      all.find(entry => entry.restoreKey?.kind === 'grid');
    if (match) {
      focusElement(match.id);
      return true;
    }
  } else {
    const cwEntries = all
      .filter(entry => entry.restoreKey?.kind === 'cw')
      .sort(
        (a, b) =>
          (a.restoreKey as {idx: number}).idx -
          (b.restoreKey as {idx: number}).idx,
      );
    if (cwEntries.length) {
      const index = Math.min(
        Math.max(0, lastMainFocus.idx),
        cwEntries.length - 1,
      );
      focusElement(cwEntries[index].id);
      return true;
    }
  }
  return false;
}

// ── Movimento ───────────────────────────────────────────────────────────────────
// Segurar a tecla REPETE o movimento no ritmo do throttle; o guard `moving`
// descarta teclas durante um move em andamento (nada de fila acumulada).
const MOVE_THROTTLE_MS = 20;
let moving = false;
let lastMoveAt = 0;

async function move(direction: Direction): Promise<void> {
  if (moving) return;
  moving = true;
  try {
    await moveOnce(direction);
  } finally {
    moving = false;
  }
}

// ── Escolha por geometria (zonas do corpo principal) ────────────────────────────
type Candidate = {entry: FocusableEntry; rect: Rect};

const centerXOf = (rect: Rect) => (rect.left + rect.right) / 2;

function nearestByCenterX(
  currentRect: Rect,
  candidates: Candidate[],
): Candidate | null {
  if (!candidates.length) return null;
  const cx = centerXOf(currentRect);
  let best = candidates[0];
  for (const candidate of candidates) {
    if (
      Math.abs(centerXOf(candidate.rect) - cx) <
      Math.abs(centerXOf(best.rect) - cx)
    )
      best = candidate;
  }
  return best;
}

// Mede a lista, escolhe pelo critério e foca. Retorna false se não há alvo.
// ATENÇÃO: só usar com itens ADJACENTES/visíveis — measureInWindow devolve
// rect podre (y≈0) para linhas montadas pela virtualização fora da tela, e uma
// medição em massa dos grids fazia o foco "sumir" num card invisível.
async function focusMeasured(
  currentRect: Rect,
  list: FocusableEntry[],
  choose: (candidates: Candidate[]) => Candidate | null,
): Promise<boolean> {
  if (!list.length) return false;
  const rects = await measureMany(list);
  const candidates: Candidate[] = [];
  for (const entry of list) {
    const rect = rects.get(entry.id);
    if (rect) candidates.push({entry, rect});
  }
  const best = choose(candidates);
  if (!best) return false;
  focusElement(best.entry.id, best.rect);
  return true;
}

const headerEntries = () =>
  entriesList().filter(entry => entry.container === 'header');
const cwEntries = () =>
  entriesList().filter(entry => entry.container === 'cw-row');

// ── Ordem visual das seções do grid ─────────────────────────────────────────────
// Registrada pelo catálogo a cada render: transição entre seções é por ÍNDICE
// (container vizinho + coluna mais próxima), sem medir nada na bridge.
let gridSectionOrder: string[] = [];
export function setGridSectionOrder(order: string[]): void {
  gridSectionOrder = order;
}

// ── Scroll do catálogo por ÍNDICE de linha ──────────────────────────────────────
// O catálogo registra um scroller que posiciona a FlatList numa linha do grid
// pelo layout REAL da célula (content offset), sem measureInWindow: rect de linha
// virtualizada fora da tela vem podre (y≈0) e o scroll ia pro lugar errado — era
// o bug de "não alcançar" a seção de baixo na TV box/projetor e no celular.
export type GridRowTarget = number | 'first' | 'last';
let gridRowScroller: ((container: string, row: GridRowTarget) => boolean) | null =
  null;

export function registerGridRowScroller(
  scroller: (container: string, row: GridRowTarget) => boolean,
): () => void {
  gridRowScroller = scroller;
  return () => {
    if (gridRowScroller === scroller) gridRowScroller = null;
  };
}

// Foco pendente numa seção ainda NÃO montada (virtualização): o scroller já rolou
// até a linha; quando os cards dela registrarem, o foco cai na coluna mais próxima.
let pendingGridFocus: {
  container: string;
  edge: 'first' | 'last';
  col: number;
  expires: number;
} | null = null;
let pendingFocusSettleTimer: ReturnType<typeof setTimeout> | null = null;

function maybeResolvePendingGridFocus(id: string): void {
  const pending = pendingGridFocus;
  if (!pending) return;
  if (Date.now() > pending.expires) {
    pendingGridFocus = null;
    return;
  }
  const entry = entries.get(id);
  if (!entry || entry.container !== pending.container || !entry.gridPos) return;
  // settle curto: as linhas da seção montam em lotes; espera o lote assentar
  // para a "linha de borda" ser a de verdade (senão focava uma linha do meio)
  if (pendingFocusSettleTimer) clearTimeout(pendingFocusSettleTimer);
  pendingFocusSettleTimer = setTimeout(() => {
    pendingFocusSettleTimer = null;
    const active = pendingGridFocus;
    if (!active || Date.now() > active.expires) {
      pendingGridFocus = null;
      return;
    }
    pendingGridFocus = null;
    focusRowNearestCol(edgeRowOf(active.container, active.edge), active.col);
  }, 120);
}

function gridEntriesOf(container: string): FocusableEntry[] {
  return entriesList().filter(
    entry => entry.container === container && entry.gridPos,
  );
}

// container vizinho (acima/abaixo) que tenha itens montados
function adjacentGridContainer(
  container: string,
  direction: 'up' | 'down',
): string | null {
  const index = gridSectionOrder.indexOf(container);
  if (index < 0) return null;
  const step = direction === 'down' ? 1 : -1;
  for (let i = index + step; i >= 0 && i < gridSectionOrder.length; i += step) {
    if (gridEntriesOf(gridSectionOrder[i]).length) return gridSectionOrder[i];
  }
  return null;
}

// linha de borda (primeira/última) de uma seção
function edgeRowOf(container: string, edge: 'first' | 'last'): FocusableEntry[] {
  const all = gridEntriesOf(container);
  if (!all.length) return [];
  let row = all[0].gridPos!.row;
  for (const entry of all) {
    const r = entry.gridPos!.row;
    if (edge === 'first' ? r < row : r > row) row = r;
  }
  return all.filter(entry => entry.gridPos!.row === row);
}

// foca o item da linha com a COLUNA mais próxima (linha mais curta → último)
function focusRowNearestCol(rowEntries: FocusableEntry[], col: number): boolean {
  if (!rowEntries.length) return false;
  let best = rowEntries[0];
  for (const entry of rowEntries) {
    if (Math.abs(entry.gridPos!.col - col) < Math.abs(best.gridPos!.col - col))
      best = entry;
  }
  focusElement(best.id);
  return true;
}

// desce do cw/header para a primeira linha do catálogo: mede SÓ essa linha
// (adjacente e visível → medição confiável) e escolhe pelo centro X
async function focusFirstGridRow(currentRect: Rect): Promise<boolean> {
  for (const container of gridSectionOrder) {
    const row = edgeRowOf(container, 'first');
    if (!row.length) continue;
    if (await focusMeasured(currentRect, row, c => nearestByCenterX(currentRect, c)))
      return true;
    focusElement(row[0].id); // medição falhou → 1ª coluna (nunca perde o foco)
    return true;
  }
  return false;
}

// ── Modal de info (série/anime): zonas com navegação por ÍNDICE ─────────────────
// A tela tem zonas FIXAS empilhadas (fechar / ações / temporadas) e só a lista de
// episódios rola. Dentro da zona o movimento é por `listPos` e entre zonas é
// determinístico na ordem visual — sem medir nada na bridge: uma temporada tem
// dezenas de episódios e medir todos a cada tecla era a causa da navegação lenta
// na TV (mesma decisão já tomada para o grid do catálogo).
const INFO_ZONE_ORDER = [
  'info-close',
  'info-actions',
  // FILME: a sinopse é a zona rolável do meio (série/anime usa a lista de
  // episódios). Só uma das duas existe por vez — a ausente é pulada.
  'info-synopsis',
  'info-seasons',
  'info-eplist',
];
const INFO_VERTICAL_ZONES = new Set(['info-eplist']);
// Zona de UM item que ROLA no lugar de andar: ↑↓ rolam a sinopse e só saem
// quando ela acaba (é o que dá para ler o texto inteiro com o controle).
const INFO_SCROLL_ZONES = new Set(['info-synopsis']);

function infoZoneEntries(containerId: string): FocusableEntry[] {
  return entriesList()
    .filter(entry => entry.container === containerId && entry.listPos != null)
    .sort((a, b) => a.listPos! - b.listPos!);
}

// entrar numa zona: temporadas caem na aba ATIVA, as demais no primeiro item
function focusInfoZone(containerId: string): boolean {
  const list = infoZoneEntries(containerId);
  if (!list.length) return false;
  focusElement((list.find(entry => entry.isActiveTab) ?? list[0]).id);
  return true;
}

function moveToInfoZone(fromZone: number, direction: 'up' | 'down'): boolean {
  const step = direction === 'down' ? 1 : -1;
  for (let i = fromZone + step; i >= 0 && i < INFO_ZONE_ORDER.length; i += step) {
    if (focusInfoZone(INFO_ZONE_ORDER[i])) return true;
  }
  return false;
}

function stepInInfoZone(current: FocusableEntry, step: number): boolean {
  const list = infoZoneEntries(current.container);
  const index = list.findIndex(entry => entry.id === current.id);
  const target = list[index + step];
  if (!target) return false;
  focusElement(target.id);
  return true;
}

function moveInInfoZone(current: FocusableEntry, direction: Direction): void {
  const zone = INFO_ZONE_ORDER.indexOf(current.container);

  // Zona rolável (sinopse do filme): ↑↓ rolam o texto; só quando não há mais
  // para onde rolar é que o foco sai para a zona vizinha. ←→ não fazem nada.
  if (INFO_SCROLL_ZONES.has(current.container)) {
    if (direction === 'left' || direction === 'right') return;
    const step = direction === 'down' ? 1 : -1;
    if (activeScrollAdapter(current.container)?.scrollPage(step)) return;
    moveToInfoZone(zone, direction === 'down' ? 'down' : 'up');
    return;
  }

  // empilhada (celular) conta como vertical: ↑↓ andam entre os botões e só saem
  // da zona no extremo — igual à lista de episódios
  const vertical =
    INFO_VERTICAL_ZONES.has(current.container) || Boolean(current.stackedZone);
  const step = direction === 'down' || direction === 'right' ? 1 : -1;
  const alongAxis = vertical
    ? direction === 'up' || direction === 'down'
    : direction === 'left' || direction === 'right';

  if (alongAxis) {
    if (stepInInfoZone(current, step)) return;
    // extremo: fileira TRAVA; lista vertical sai para a zona vizinha
    if (vertical) moveToInfoZone(zone, step === 1 ? 'down' : 'up');
    return;
  }
  // eixo cruzado: ←→ na lista de episódios não fazem nada
  if (vertical) return;
  // ↑↓ numa fileira trocam de zona; sem zona vizinha, anda na PRÓPRIA fileira
  // (no celular as ações ficam empilhadas — o ↓ tem que alcançar o botão de baixo)
  if (!moveToInfoZone(zone, step === 1 ? 'down' : 'up')) stepInInfoZone(current, step);
}

async function moveOnce(direction: Direction): Promise<void> {
  pendingGridFocus = null; // nova tecla sobrepõe qualquer foco pendente de seção
  const current = focusedId ? entries.get(focusedId) : null;
  if (!current || current.disabled || activeOverlayTrapOf(current)) {
    focusFirst();
    return;
  }

  // Modal de info: zonas por índice, sem nenhuma medição (ver INFO_ZONE_ORDER)
  if (current.listPos != null && INFO_ZONE_ORDER.includes(current.container)) {
    moveInInfoZone(current, direction);
    return;
  }

  const currentRect = await measureEntry(current);
  if (!currentRect) {
    if (!restoreMainFocus()) focusFirst();
    return;
  }

  // SELECT ABERTO: ↓ no trigger entra no primeiro item; ↑←→ fecham e seguem normal
  if (overlayState.selectMenuOpen && current.id === 'tabs-select-trigger') {
    if (direction === 'down') {
      const items = entriesList()
        .filter(entry => entry.container === 'select-menu')
        .sort((a, b) => a.order - b.order);
      if (items.length) {
        focusElement(items[0].id);
        return;
      }
    }
    selectMenuCloser?.();
  }

  // SELECT ABERTO: ↑↓ navega no menu; ↑ no primeiro volta ao trigger; ←→ sai para o header
  if (current.container === 'select-menu') {
    const items = entriesList()
      .filter(entry => entry.container === 'select-menu')
      .sort((a, b) => a.order - b.order);
    const index = items.findIndex(entry => entry.id === current.id);

    if (direction === 'left' || direction === 'right') {
      selectMenuCloser?.();
      const headerEntries = entriesList().filter(
        entry =>
          isEntryInContainer(entry, 'header') &&
          entry.container !== 'select-menu' &&
          entry.id !== current.id,
      );
      const rects = await measureMany(headerEntries);
      const best = pickBest(
        currentRect,
        headerEntries
          .filter(entry => rects.has(entry.id))
          .map(entry => ({entry, rect: rects.get(entry.id)!})),
        direction,
      );
      if (best) focusElement(best.entry.id, best.rect);
      return;
    }
    if (direction === 'up') {
      if (index > 0) focusElement(items[index - 1].id);
      else if (entries.has('tabs-select-trigger'))
        focusElement('tabs-select-trigger');
      return;
    }
    if (direction === 'down') {
      if (index < items.length - 1) focusElement(items[index + 1].id);
      return;
    }
  }

  // ── Zonas do corpo principal: regras DETERMINÍSTICAS (não espaciais) ────────
  // header: ↑ trava; ↓ vai SEMPRE pro Continuar Assistindo (sem cw, 1ª linha do
  // grid); ←→ navegam só entre itens do header e travam nos extremos
  if (current.container === 'header') {
    if (direction === 'up') return;
    if (direction === 'down') {
      const cw = cwEntries();
      if (await focusMeasured(currentRect, cw, c => nearestByCenterX(currentRect, c))) return;
      if (cw.length) {
        focusElement(cw[0].id); // medição falhou → 1º card (nunca perde o foco)
        return;
      }
      await focusFirstGridRow(currentRect);
      return;
    }
    const others = headerEntries().filter(entry => entry.id !== current.id);
    const rects = await measureMany(others);
    const best = pickBest(
      currentRect,
      others.filter(entry => rects.has(entry.id)).map(entry => ({entry, rect: rects.get(entry.id)!})),
      direction,
    );
    if (best) focusElement(best.entry.id, best.rect);
    return; // extremo do header → trava
  }

  // CONTINUE WATCHING: ←→ por índice, travando nos extremos; ↑ volta pro item
  // mais próximo do header; ↓ cai na linha de grid mais próxima
  if (current.container === 'cw-row') {
    if (direction === 'left' || direction === 'right') {
      if (current.restoreKey?.kind === 'cw') {
        const wantedIdx =
          current.restoreKey.idx + (direction === 'right' ? 1 : -1);
        const target = entriesList().find(
          entry =>
            entry.container === 'cw-row' && entry.restoreKey?.kind === 'cw' && entry.restoreKey.idx === wantedIdx,
        );
        if (target) focusElement(target.id);
      }
      return;
    }
    if (direction === 'up') {
      await focusMeasured(currentRect, headerEntries(), c => nearestByCenterX(currentRect, c));
      return;
    }
    await focusFirstGridRow(currentRect);
    return;
  }

  // GRID: ←→ por índice dentro da linha, TRAVANDO nos extremos (antes o
  // espacial "vazava" e o foco sumia no primeiro/último item). ↑↓ por índice
  // dentro da seção; na borda, linha visual mais próxima da seção vizinha
  // (linha mais curta → cai no último item dela); topo do catálogo sobe pro
  // Continuar Assistindo (ou header).
  if (current.container.startsWith('grid:') && current.gridPos) {
    const {row, col} = current.gridPos;
    const sameGrid = entriesList().filter(
      entry => entry.container === current.container && entry.gridPos && entry.id !== current.id,
    );
    if (direction === 'left' || direction === 'right') {
      const wantedCol = col + (direction === 'right' ? 1 : -1);
      const target = sameGrid.find(
        entry => entry.gridPos!.row === row && entry.gridPos!.col === wantedCol,
      );
      if (target) focusElement(target.id);
      return; // extremo da linha → trava
    }
    const wantedRow = row + (direction === 'down' ? 1 : -1);
    const target = sameGrid
      .filter(entry => entry.gridPos!.row === wantedRow)
      .sort(
        (a, b) => Math.abs(a.gridPos!.col - col) - Math.abs(b.gridPos!.col - col),
      )[0];
    if (target) {
      focusElement(target.id);
      return;
    }
    // borda da seção → seção vizinha por ÍNDICE (coluna mais próxima; linha
    // mais curta cai no último item). Sem medição: measure de card
    // virtualizado fora da tela devolve rect podre e o foco "sumia".
    // Seção vizinha ainda NÃO montada (virtualização) → rola até a linha de
    // borda dela e deixa o foco PENDENTE (resolve quando os cards montarem).
    const edge = direction === 'down' ? 'first' : 'last';
    const sectionIndex = gridSectionOrder.indexOf(current.container);
    if (sectionIndex >= 0) {
      const step = direction === 'down' ? 1 : -1;
      for (
        let i = sectionIndex + step;
        i >= 0 && i < gridSectionOrder.length;
        i += step
      ) {
        const section = gridSectionOrder[i];
        if (gridEntriesOf(section).length) {
          if (focusRowNearestCol(edgeRowOf(section, edge), col)) return;
        }
        if (gridRowScroller?.(section, edge)) {
          pendingGridFocus = {
            container: section,
            edge,
            col,
            expires: Date.now() + 2500,
          };
          return;
        }
        // seção sem linhas conhecidas (não deveria acontecer) → tenta a próxima
      }
    } else {
      // fallback sem ordem registrada: comportamento antigo (seção montada)
      const neighbor = adjacentGridContainer(current.container, direction);
      if (neighbor && focusRowNearestCol(edgeRowOf(neighbor, edge), col)) return;
    }
    if (direction === 'up') {
      // topo do catálogo → cw (medição do cw é confiável: linha adjacente)
      const cw = cwEntries();
      if (await focusMeasured(currentRect, cw, c => nearestByCenterX(currentRect, c))) return;
      if (cw.length) {
        focusElement(cw[0].id);
        return;
      }
      await focusMeasured(currentRect, headerEntries(), c => nearestByCenterX(currentRect, c));
    }
    return; // fim do catálogo → trava
  }

  // NAVEGAÇÃO NORMAL: sobe na árvore de containers até achar candidato.
  // Medição LAZY por nível: começa medindo só o container atual (o caso comum —
  // ex.: mover dentro do grid) e só mede o resto da tela se precisar subir.
  // Antes media TODOS os focáveis do app a cada tecla (centenas de round-trips
  // na bridge), a principal causa da navegação lenta na TV.
  const chain = entryContainerChain(current.container);
  const scopeEntries = entriesList().filter(entry => entry.id !== current.id);
  const rects = new Map<string, Rect>();
  const alreadyMeasured = new Set<string>();
  for (const containerId of chain) {
    const levelEntries = scopeEntries.filter(entry =>
      isEntryInContainer(entry, containerId),
    );
    const toMeasure = levelEntries.filter(
      entry => !alreadyMeasured.has(entry.id),
    );
    toMeasure.forEach(entry => alreadyMeasured.add(entry.id));
    const measured = await measureMany(toMeasure);
    measured.forEach((rect, id) => rects.set(id, rect));
    const candidates = levelEntries
      .filter(entry => rects.has(entry.id))
      .map(entry => ({entry, rect: rects.get(entry.id)!}));
    const best = pickBest(currentRect, candidates, direction);
    if (best) {
      focusElement(best.entry.id, best.rect);
      return;
    }
    // trap não deixa a busca subir além dele
    if (containerId === 'login-box' || containerId === 'info-modal') break;
  }
  // nada encontrado mantém foco atual
}

// ── Long-press de OK no cw-card ──────────────────────────────────────────────────
// Controles CEC de TV repetem PARES down/up enquanto o OK está seguro: o up só
// vira tap se nenhum down chegar dentro do grace (mesma técnica dos ↑↓ do
// player). Sem isso, o primeiro up do par cancelava o hold e ABRIA O VÍDEO —
// o diálogo de exclusão nunca aparecia em controle de verdade.
let heldEntry: FocusableEntry | null = null;
let holdTimer: ReturnType<typeof setTimeout> | null = null;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;
let holdFired = false;

function clearOkHoldState(): void {
  if (holdTimer) clearTimeout(holdTimer);
  if (releaseTimer) clearTimeout(releaseTimer);
  holdTimer = null;
  releaseTimer = null;
  heldEntry = null;
  holdFired = false;
}

function handleOkDown(): void {
  if (releaseTimer) {
    clearTimeout(releaseTimer);
    releaseTimer = null;
    if (heldEntry) return; // par down/up de CEC → hold contínuo, timer segue
  }
  const entry = focusedId ? entries.get(focusedId) : null;
  if (!entry || entry.disabled || activeOverlayTrapOf(entry)) {
    // OK sem foco válido (ex.: logo depois do login) revela o foco em vez de morrer
    focusFirst();
    return;
  }
  if (entry.onHold) {
    if (heldEntry) return; // já armado / auto-repeat → ignora
    heldEntry = entry;
    holdFired = false;
    holdTimer = setTimeout(() => {
      holdFired = true; // long-press consumiu o OK (o release não abre o vídeo)
      entry.onHold?.();
    }, CONTINUE_WATCHING_HOLD_MS);
    return;
  }
  if (entry.focusTextInput) {
    entry.focusTextInput();
    return;
  }
  entry.onPress?.();
}

function handleOkUp(): void {
  if (!heldEntry) return;
  if (releaseTimer) clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => {
    releaseTimer = null;
    const entry = heldEntry;
    heldEntry = null;
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = null;
    if (holdFired) {
      holdFired = false;
      return; // o long-press já agiu → solta sem abrir o vídeo
    }
    entry?.onPress?.(); // tap de verdade (nenhum down chegou no grace)
  }, HOLD_RELEASE_GRACE_MS);
}

// ── Listener global de teclas (navegação principal) ─────────────────────────────
export function startTvNavigation(): () => void {
  return addKeyListener((event: VaultKeyEvent) => {
    if (dialogOpen) return true; // modal de confirmação cuida das próprias teclas
    if (playerOpen) return false; // player tem listener próprio (registrado acima)

    const isNavKey =
      event.key === 'up' ||
      event.key === 'down' ||
      event.key === 'left' ||
      event.key === 'right' ||
      event.key === 'ok';
    if (!isNavKey) return false;

    // Primeira tecla de controle liga o modo TV e só revela a borda de foco
    if (!tvMode) {
      if (event.action !== 'down') return true;
      setTvMode(true);
      const current = focusedId ? entries.get(focusedId) : null;
      if (!current || activeOverlayTrapOf(current)) {
        // memória de foco: volta ao último card navegado (paridade com o web);
        // sem memória (ou com trap ativo), cai na seleção padrão
        if (activeOverlayTrapOf(null) || !restoreMainFocus()) focusFirst();
        return true;
      }
      if (event.key === 'ok') return true; // primeira tecla apenas revela o foco
    }

    if (event.key === 'ok') {
      if (event.action === 'down') {
        if (event.repeatCount === 0) handleOkDown();
      } else {
        handleOkUp();
      }
      return true;
    }

    if (event.action === 'down') {
      // Segurar a tecla REPETE o movimento: o auto-repeat passa e o throttle
      // dá o ritmo (o guard `moving` + throttle impedem fila de teclas — a
      // causa antiga do "bugava ao segurar" quando os moves eram medidos).
      const now = Date.now();
      if (now - lastMoveAt < MOVE_THROTTLE_MS) return true;
      lastMoveAt = now;
      void move(event.key as Direction);
    }
    return true;
  });
}

// BACK contextual da navegação principal (registrado no BackHandler do app):
// info fecha; cw remove; grid volta ao topo. Retorna true se consumiu.
export function handleTvBack(): boolean {
  if (playerOpen || dialogOpen) return false; // tratados pelos próprios overlays
  if (overlayState.selectMenuOpen) {
    // BACK com o select aberto fecha o menu e devolve o foco ao trigger
    selectMenuCloser?.();
    if (tvMode && entries.has('tabs-select-trigger'))
      focusElement('tabs-select-trigger');
    return true;
  }
  if (overlayState.info) {
    infoCloser?.();
    return true;
  }
  if (!tvMode) return false;
  const current = focusedId ? entries.get(focusedId) : null;
  if (current?.onBackDelete) {
    current.onBackDelete();
    return true;
  }
  if (current && current.container.startsWith('grid:')) {
    const all = entriesList().sort((a, b) => a.order - b.order);
    const tab =
      all.find(entry => entry.focusGroup === 'tab' && entry.isActiveTab) ||
      all.find(entry => entry.focusGroup === 'tab');
    if (tab) focusElement(tab.id);
    return true;
  }
  return false;
}

// ── Hooks para componentes ──────────────────────────────────────────────────────
export function useFocusable(options: FocusableOptions): {
  focused: boolean;
  ref: RefObject<View>;
} {
  const ref = useRef<View>(null);
  const orderRef = useRef(0);
  if (orderRef.current === 0) orderRef.current = ++orderCounter;
  const [, forceRender] = useState(0);

  // registro/atualização a cada render (callbacks sempre frescos)
  entries.set(options.id, {...options, order: orderRef.current, ref});

  useEffect(() => {
    const id = options.id;
    let callbacks = subscribersById.get(id);
    if (!callbacks) {
      callbacks = new Set();
      subscribersById.set(id, callbacks);
    }
    const onChange = () => forceRender(value => value + 1);
    callbacks.add(onChange);
    // seção recém-montada pela virtualização pode ser o alvo de um foco pendente
    maybeResolvePendingGridFocus(id);
    return () => {
      callbacks!.delete(onChange);
      if (callbacks!.size === 0) subscribersById.delete(id);
      entries.delete(id);
      if (focusedId === id) focusedId = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.id]);

  return {focused: tvMode && focusedId === options.id, ref};
}

export function useTvMode(): boolean {
  const [, forceRender] = useState(0);
  useEffect(() => {
    const onChange = () => forceRender(value => value + 1);
    modeSubscribers.add(onChange);
    return () => {
      modeSubscribers.delete(onChange);
    };
  }, []);
  return tvMode;
}

// Fileira (de cards) que contém o foco: usada para elevar o zIndex da linha no
// catálogo virtualizado (o card expandido precisa desenhar por cima das vizinhas)
export function useContainsFocus(ids: readonly string[]): boolean {
  const [, forceRender] = useState(0);
  const key = ids.join('|');
  useEffect(() => {
    const onChange = () => forceRender(value => value + 1);
    const list = key ? key.split('|') : [];
    for (const id of list) {
      let callbacks = subscribersById.get(id);
      if (!callbacks) {
        callbacks = new Set();
        subscribersById.set(id, callbacks);
      }
      callbacks.add(onChange);
    }
    return () => {
      for (const id of list) {
        const callbacks = subscribersById.get(id);
        callbacks?.delete(onChange);
        if (callbacks && callbacks.size === 0) subscribersById.delete(id);
      }
    };
  }, [key]);
  return tvMode && focusedId != null && ids.includes(focusedId);
}

// ── Scroll containers ───────────────────────────────────────────────────────────
// Aceita qualquer alvo com scrollTo (ScrollView ou adaptador de FlatList)
export interface ScrollTarget {
  scrollTo(options: {x?: number; y?: number; animated?: boolean}): void;
}

// Scroll da navegação por controle é SEMPRE instantâneo (animated:false):
// o smooth scroll segurava a resposta das teclas em TV box fraca e, em
// firmwares com escala de animação 0 (ex.: HY320), virava no-op silencioso —
// o watchdog antigo que detectava isso ficou desnecessário e foi removido.
// O mais direto possível = melhor performance na navegação.

export function registerScrollContainer(
  containerId: string,
  scrollRef: RefObject<ScrollTarget>,
  horizontal: boolean,
  getState: () => {offset: number; viewport: Rect | null; contentLength?: number},
): () => void {
  const scroll = (target: number) => {
    scrollRef.current?.scrollTo(
      horizontal ? {x: target, animated: false} : {y: target, animated: false},
    );
  };

  const adapter: ScrollAdapter = {
    horizontal,
    scrollToCenterRect(rect: Rect) {
      const {offset, viewport} = getState();
      if (!scrollRef.current) return;
      // viewport ainda não medida (onLayout/measure falhou ou atrasou no
      // firmware) → usa a janela inteira; centralizar por ela é quase igual
      // e nunca deixa o scroll mudo
      const screen = Dimensions.get('window');
      const view =
        viewport ??
        ({left: 0, top: 0, right: screen.width, bottom: screen.height} as Rect);
      const viewportStart = horizontal ? view.left : view.top;
      const viewportEnd = horizontal ? view.right : view.bottom;
      const viewportCenter = (viewportStart + viewportEnd) / 2;
      const rectCenter = horizontal
        ? (rect.left + rect.right) / 2
        : (rect.top + rect.bottom) / 2;
      // sem clamp em JS no fim do conteúdo: o contentLength medido pode estar
      // DEFASADO (conteúdo ainda montando) e cortava o scroll antes do máximo
      // real — o scrollTo nativo clampa overscroll sozinho, no tamanho atual
      const target = Math.max(0, offset + (rectCenter - viewportCenter));
      if (Math.abs(target - offset) < 1) return;
      scroll(target);
    },
    scrollToTop() {
      scroll(0);
    },
    scrollPage(step: 1 | -1): boolean {
      const {offset, viewport, contentLength} = getState();
      if (!scrollRef.current) return false;
      const screen = Dimensions.get('window');
      const view =
        viewport ??
        ({left: 0, top: 0, right: screen.width, bottom: screen.height} as Rect);
      const extent = horizontal ? view.right - view.left : view.bottom - view.top;
      if (extent <= 0) return false;
      // 85%: sobra um pedaço da linha anterior como âncora de leitura
      const page = extent * 0.85;
      const maxOffset = Math.max(0, (contentLength ?? 0) - extent);
      // conteúdo cabe inteiro na viewport → não há o que rolar
      if (maxOffset <= 1) return false;
      const target = Math.max(0, Math.min(maxOffset, offset + page * step));
      if (Math.abs(target - offset) < 1) return false; // já está no extremo
      scroll(target);
      return true;
    },
  };
  const stack = scrollAdapters.get(containerId) ?? [];
  stack.push(adapter);
  scrollAdapters.set(containerId, stack);
  return () => {
    const current = scrollAdapters.get(containerId);
    if (!current) return;
    const index = current.indexOf(adapter);
    if (index >= 0) current.splice(index, 1);
    if (current.length === 0) scrollAdapters.delete(containerId);
  };
}

export {measureEntry as _measureEntryForPlayer};
