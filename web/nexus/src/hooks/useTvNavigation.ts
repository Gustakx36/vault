'use client';

import { useEffect } from 'react';
import { CONTINUE_WATCHING_HOLD_MS } from '@/constants/playback';
import { isConfirmDialogVisible } from '@/utils/confirmDialog';

const BACK_KEY_CODES = [8, 461, 10009];
const FOCUS_CLASS = 'tv-focus';
const SUBPIXEL_TOLERANCE_PX = 2;
const SCROLL_BEHAVIOR: ScrollBehavior = 'smooth';

const FOCUSABLE_SELECTOR = [
  '.login-box input',
  '.login-box .btn-login',
  '.login-box .login-toggle',
  '#routeTag',
  '#search',
  '#tabs .tab',
  '#btnAdmin',
  '#btnStorage',
  '#btnSessions',
  '#btnClearCache',
  '#btnLogout',
  '.cw-row .cw-card',
  '.grid .card:not(.watched-divider)',
  '#infoCloseBtn',
  '#infoActions .info-btn',
  '.info-ep-item',
  '.sr-season',
  '.sr-ep',
  '#tabsSelectTrigger',
  '.tabs-select-item',
].join(',');

// Árvore de containers (folha → raiz). '.info-modal' e '.login-overlay' são
// armadilhas (trap): com o overlay aberto a busca não sobe além dele.
const CONTAINER_SELECTORS = ['.cw-row', '.grid', '.info-modal', '.sr-modal', '.sr-eps', '.sr-seasons', '.login-box', '.login-overlay', 'header', '#main', 'body', '.sub-menu'];

const DIRECTION_BY_KEY_CODE: Record<number, string> = { 37: 'left', 38: 'up', 39: 'right', 40: 'down' };
const TV_KEY_CODES = new Set([13, 37, 38, 39, 40, ...BACK_KEY_CODES]);

interface ContinueWatchingCardElement extends HTMLElement {
  _cwOpen?: () => void;
  _cwConfirmDelete?: () => Promise<void>;
}

// TV_NAV — navegação por controle remoto com FLUXO FIXO entre zonas:
//
//   HEADER ⇄ CONTINUAR ASSISTINDO ⇄ GRID (seções na ordem do DOM)
//
//   • Dentro de cada linha/fileira a navegação é por ÍNDICE (linha/coluna
//     conhecidas) e TRAVA nos extremos — o foco nunca sai da zona por ←→ nem
//     "vaza" por proximidade geométrica.
//   • As linhas do grid são derivadas por índice: nº de colunas vem do
//     grid-template-columns resolvido e o divisor "Assistidos" (grid-column
//     1/-1) fecha a linha corrente — numeração contínua entre os blocos.
//   • Geometria (getBoundingClientRect) SÓ ao cruzar zonas adjacentes e
//     visíveis: escolher o alvo de centro X mais próximo. Toda travessia tem
//     fallback determinístico (primeiro candidato) — o foco nunca termina um
//     keypress sem dono ou em elemento invisível.
//   • A busca espacial (frustum + Minkowski) permanece apenas para overlays
//     (info/login) e para a API __tvSpatial consumida pelo player.
export function useTvNavigation(): void {
  useEffect(() => {
    const isTrapContainer = (container: Element) => container.matches('.info-modal, .login-overlay');
    const isInfoOpen = () => document.getElementById('infoOverlay')?.classList.contains('open') ?? false;
    const isPlayerOpen = () => document.getElementById('modalOverlay')?.classList.contains('open') ?? false;
    const loginOverlay = () => document.getElementById('loginOverlay');

    let tvMode = false;
    let current: HTMLElement | null = null;
    let lastMainFocus: { type: 'grid'; key: string | null } | { type: 'cw'; idx: number } | null = null;

    function isVisible(element: Element | null): boolean {
      if (!element || !element.isConnected) return false;
      const rect = element.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return false;
      const style = getComputedStyle(element);
      if (element.classList.contains('tabs-select-item')) {
        const select = element.closest('.tabs-select');
        if (!select?.classList.contains('open')) return false;
      }
      if (element.id === 'infoCloseBtn' && !isInfoOpen()) return false;
      return style.visibility !== 'hidden' && +style.opacity !== 0;
    }

    // Cards do cw fora da área visível do scroll horizontal SÃO alvos válidos:
    // a navegação é por índice e o scroll acompanha o foco (ensureVisible).
    const focusablesIn = (root: Element): HTMLElement[] =>
      [...root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(isVisible);

    function leafContainer(element: Element): Element {
      for (let node = element.parentElement; node; node = node.parentElement) {
        if (CONTAINER_SELECTORS.some((selector) => node!.matches(selector))) return node;
      }
      return document.body;
    }

    function parentContainer(container: Element): Element | null {
      if (isTrapContainer(container)) return null;
      for (let node = container.parentElement; node; node = node.parentElement) {
        if (CONTAINER_SELECTORS.some((selector) => node!.matches(selector))) return node;
      }
      return null;
    }

    // Rect de LAYOUT do elemento, ignorando o transform dele próprio (o card
    // focado escala 1.35x; medir o rect escalado sobrepõe vizinhos, zera o gap
    // transversal e empata o score → pulos na diagonal). Soma a cadeia de
    // offsetParent (coords de documento) e desconta scroll de ancestrais.
    function layoutRect(element: HTMLElement): DOMRect {
      if (getComputedStyle(element).transform === 'none') return element.getBoundingClientRect();
      let left = 0;
      let top = 0;
      for (let node: Element | null = element; node instanceof HTMLElement; node = node.offsetParent) {
        left += node.offsetLeft;
        top += node.offsetTop;
      }
      for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
        left -= node.scrollLeft;
        top -= node.scrollTop;
      }
      return new DOMRect(left - window.scrollX, top - window.scrollY, element.offsetWidth, element.offsetHeight);
    }

    // gap 1D entre dois intervalos (0 se há sobreposição)
    function gap1D(aMin: number, aMax: number, bMin: number, bMax: number): number {
      if (aMax < bMin) return bMin - aMax;
      if (bMax < aMin) return aMin - bMax;
      return 0;
    }

    // Pontuação espacial do candidato C relativo à referência R na direção dir.
    // Retorna Infinity se fora do frustum; senão o comprimento do menor vetor da
    // origem até a Minkowski difference box (distância real entre as bordas).
    function score(reference: DOMRect, candidate: DOMRect, direction: string): number {
      const minkowskiLeft = candidate.left - reference.right;
      const minkowskiRight = candidate.right - reference.left;
      const minkowskiTop = candidate.top - reference.bottom;
      const minkowskiBottom = candidate.bottom - reference.top;
      let primary: number;
      let cross: number;
      let crossSize: number;
      // Filtro direcional por CENTRO (robusto a sobreposição): o header sticky cobre a
      // 1ª linha de cards; comparar centros mantém a barra alcançável ao subir.
      const referenceCenterX = (reference.left + reference.right) / 2;
      const referenceCenterY = (reference.top + reference.bottom) / 2;
      const candidateCenterX = (candidate.left + candidate.right) / 2;
      const candidateCenterY = (candidate.top + candidate.bottom) / 2;
      if (direction === 'right') {
        if (candidateCenterX <= referenceCenterX + SUBPIXEL_TOLERANCE_PX) return Infinity;
        primary = Math.max(0, minkowskiLeft);
        cross = gap1D(reference.top, reference.bottom, candidate.top, candidate.bottom);
        crossSize = reference.bottom - reference.top;
      } else if (direction === 'left') {
        if (candidateCenterX >= referenceCenterX - SUBPIXEL_TOLERANCE_PX) return Infinity;
        primary = Math.max(0, -minkowskiRight);
        cross = gap1D(reference.top, reference.bottom, candidate.top, candidate.bottom);
        crossSize = reference.bottom - reference.top;
      } else if (direction === 'down') {
        if (candidateCenterY <= referenceCenterY + SUBPIXEL_TOLERANCE_PX) return Infinity;
        primary = Math.max(0, minkowskiTop);
        cross = gap1D(reference.left, reference.right, candidate.left, candidate.right);
        crossSize = reference.right - reference.left;
      } else {
        if (candidateCenterY >= referenceCenterY - SUBPIXEL_TOLERANCE_PX) return Infinity;
        primary = Math.max(0, -minkowskiBottom);
        cross = gap1D(reference.left, reference.right, candidate.left, candidate.right);
        crossSize = reference.right - reference.left;
      }
      // Frustum: cone que nasce na dimensão do elemento e abre ~45° na direção.
      if (cross > primary + crossSize + SUBPIXEL_TOLERANCE_PX) return Infinity;
      // Menor vetor origem→box + leve peso no desalinhamento (prefere itens alinhados).
      return Math.hypot(primary, cross) + cross;
    }

    function pickBest(reference: DOMRect, candidates: HTMLElement[], direction: string): HTMLElement | null {
      let best: HTMLElement | null = null;
      let bestScore = Infinity;
      for (const candidate of candidates) {
        const candidateScore = score(reference, candidate.getBoundingClientRect(), direction);
        if (candidateScore < bestScore) {
          bestScore = candidateScore;
          best = candidate;
        }
      }
      return best;
    }

    function hideFocus() {
      document.querySelectorAll('.' + FOCUS_CLASS).forEach((node) => node.classList.remove(FOCUS_CLASS));
    }

    // Container rolável mais próximo (ex.: lista de episódios do modal)
    function scrollableAncestorOf(element: HTMLElement): HTMLElement | null {
      for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) return node;
        if (/(auto|scroll)/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1) return node;
      }
      return null;
    }

    // Centraliza o elemento dentro do container — o máximo que o scroll permitir
    // (nas pontas o clamp segura, igual ao `block: 'center'` do catálogo)
    function centerInScroller(element: HTMLElement, scroller: HTMLElement) {
      const elementRect = element.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      const top =
        scroller.scrollTop + (elementRect.top - scrollerRect.top) - (scroller.clientHeight - elementRect.height) / 2;
      const left =
        scroller.scrollLeft + (elementRect.left - scrollerRect.left) - (scroller.clientWidth - elementRect.width) / 2;
      scroller.scrollTo({
        top: Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight)),
        left: Math.max(0, Math.min(left, scroller.scrollWidth - scroller.clientWidth)),
        behavior: SCROLL_BEHAVIOR,
      });
    }

    // rola só o necessário p/ o elemento ficar 100% visível — nested-safe
    function ensureVisible(element: HTMLElement) {
      // Overlay aberto = página travada (body fixed): o window não rola, mas o
      // container interno sim — sem isso o foco some atrás do rodapé de infos.
      if (document.body.style.position === 'fixed') {
        const scroller = scrollableAncestorOf(element);
        if (scroller) centerInScroller(element, scroller);
        return;
      }
      if (element.closest('header')) {
        window.scrollTo({ top: 0, behavior: SCROLL_BEHAVIOR });
        return;
      }
      try {
        element.scrollIntoView({ block: 'center', inline: 'center', behavior: SCROLL_BEHAVIOR });
      } catch {
        element.scrollIntoView(false);
      }
    }

    function focusElement(element: HTMLElement | null) {
      if (!element) return;
      hideFocus();
      element.classList.add(FOCUS_CLASS);
      // cards têm tabIndex: foco nativo dispara o onFocus do React (sonda do expand)
      if (element.matches('.grid .card')) element.focus({ preventScroll: true });
      current = element;
      // memoriza como restaurar o foco após o React reconstruir o #main
      if (element.matches('.grid .card')) lastMainFocus = { type: 'grid', key: element.dataset.key || null };
      else if (element.matches('.cw-card')) {
        lastMainFocus = { type: 'cw', idx: [...document.querySelectorAll('.cw-row .cw-card')].indexOf(element) };
      } else lastMainFocus = null;
      ensureVisible(element);
    }

    // Em telas estreitas as abas viram o select: cai no gatilho, nunca em aba oculta
    const firstTab = () => {
      const tab =
        document.querySelector<HTMLElement>('#tabs .tab.active') || document.querySelector<HTMLElement>('#tabs .tab');
      if (tab && isVisible(tab)) return tab;
      const trigger = document.getElementById('tabsSelectTrigger');
      return trigger && isVisible(trigger) ? trigger : tab;
    };

    // Overlay ativo (login/info) engole o foco: fora dele a navegação não vale
    function activeOverlayOf(element: HTMLElement | null): Element | null {
      const login = loginOverlay();
      if (login) return element?.closest('#loginOverlay') ? null : login;
      if (isInfoOpen() && !element?.closest('.info-modal, .sr-modal')) return document.getElementById('infoOverlay');
      return null;
    }

    function focusFirst() {
      const login = loginOverlay();
      if (login) {
        const loginFocusable = focusablesIn(login)[0];
        if (loginFocusable) focusElement(loginFocusable);
        return;
      }
      if (isInfoOpen()) {
        const infoButton =
          document.querySelector<HTMLElement>('#infoActions .info-btn') || document.getElementById('infoCloseBtn');
        if (infoButton && isVisible(infoButton)) {
          focusElement(infoButton);
          return;
        }
      }
      const tab = firstTab();
      if (tab && isVisible(tab)) {
        focusElement(tab);
        return;
      }
      const anyFocusable = focusablesIn(document.body)[0];
      if (anyFocusable) focusElement(anyFocusable);
    }

    function restoreMainFocus(): boolean {
      if (!lastMainFocus) return false;
      let element: HTMLElement | null = null;
      if (lastMainFocus.type === 'grid') {
        const escapedKey =
          lastMainFocus.key != null && window.CSS && CSS.escape ? CSS.escape(lastMainFocus.key) : lastMainFocus.key;
        element =
          (lastMainFocus.key != null && document.querySelector<HTMLElement>(`.grid .card[data-key="${escapedKey}"]`)) ||
          document.querySelector<HTMLElement>('.grid .card:not(.watched-divider)');
      } else if (lastMainFocus.type === 'cw') {
        const cards = [...document.querySelectorAll<HTMLElement>('.cw-row .cw-card')];
        element = cards[Math.min(Math.max(0, lastMainFocus.idx), cards.length - 1)] || cards[0];
      }
      if (element && isVisible(element)) {
        focusElement(element);
        return true;
      }
      return false;
    }

    // ── Zonas determinísticas (header / continuar assistindo / grid) ─────────

    const tabsSelectTrigger = () => document.getElementById('tabsSelectTrigger');
    const isTabsSelectOpen = () => document.getElementById('tabsSelect')?.classList.contains('open') ?? false;
    const closeTabsSelect = () => document.getElementById('tabsSelect')?.classList.remove('open');
    const tabsSelectItems = () =>
      [...document.querySelectorAll<HTMLElement>('#tabsSelectMenu .tabs-select-item')].filter(isVisible);

    const headerItems = (): HTMLElement[] => {
      const header = document.querySelector('header');
      return header ? focusablesIn(header) : [];
    };
    const continueWatchingCards = (): HTMLElement[] =>
      [...document.querySelectorAll<HTMLElement>('.cw-row .cw-card')].filter(isVisible);
    // Ordem visual das seções = ordem do DOM (seções vazias/filtradas não renderizam)
    const catalogGrids = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('#main .grid')];

    // Linhas do grid por ÍNDICE: nº de colunas vem do grid-template-columns
    // resolvido (auto-fill mantém as tracks mesmo com poucos itens) e o divisor
    // "Assistidos" (grid-column: 1/-1) fecha a linha corrente — numeração de
    // linha contínua entre os blocos não assistidos/assistidos. Zero geometria.
    function gridRows(grid: HTMLElement): HTMLElement[][] {
      const columnCount = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').length);
      const rows: HTMLElement[][] = [];
      let row: HTMLElement[] = [];
      for (const child of grid.children) {
        if (!(child instanceof HTMLElement)) continue;
        if (child.classList.contains('watched-divider')) {
          if (row.length) {
            rows.push(row);
            row = [];
          }
          continue;
        }
        if (!child.classList.contains('card')) continue;
        row.push(child);
        if (row.length === columnCount) {
          rows.push(row);
          row = [];
        }
      }
      if (row.length) rows.push(row);
      return rows;
    }

    // Geometria SÓ para cruzar zonas adjacentes visíveis: alvo com centro X mais
    // próximo do foco atual. Se a medição não decidir, o fallback é o primeiro
    // candidato — o foco nunca termina sem dono.
    function nearestByCenterX(reference: HTMLElement, candidates: HTMLElement[]): HTMLElement | null {
      if (!candidates.length) return null;
      const referenceRect = layoutRect(reference);
      const referenceCenterX = (referenceRect.left + referenceRect.right) / 2;
      let best = candidates[0];
      let bestDistance = Infinity;
      for (const candidate of candidates) {
        const rect = layoutRect(candidate);
        const distance = Math.abs((rect.left + rect.right) / 2 - referenceCenterX);
        if (Number.isFinite(distance) && distance < bestDistance) {
          bestDistance = distance;
          best = candidate;
        }
      }
      return best;
    }

    // ↓ do header/cw para o catálogo: primeira linha do PRIMEIRO grid, item de
    // centro X mais próximo (geometria só sobre os itens DESSA linha). Sem grid → trava.
    function descendToFirstGridRow(from: HTMLElement) {
      const grids = catalogGrids();
      if (!grids.length) return;
      const firstRow = gridRows(grids[0])[0];
      if (!firstRow?.length) return;
      focusElement(nearestByCenterX(from, firstRow) ?? firstRow[0]);
    }

    // SELECT ABERTO: ↑↓ por índice no menu; ↑ no primeiro volta ao gatilho;
    // ←→ fecham o menu e devolvem o foco ao gatilho (não navegam o header).
    function moveInSelectMenu(direction: string) {
      const trigger = tabsSelectTrigger();
      if (direction === 'left' || direction === 'right') {
        closeTabsSelect();
        if (trigger && isVisible(trigger)) focusElement(trigger);
        return;
      }
      const items = tabsSelectItems();
      const index = items.indexOf(current!);
      if (direction === 'up') {
        const previous = index > 0 ? items[index - 1] : null;
        if (previous) {
          focusElement(previous);
          previous.scrollIntoView({ block: 'nearest', behavior: SCROLL_BEHAVIOR });
        } else if (trigger && isVisible(trigger)) {
          focusElement(trigger);
        }
        return;
      }
      const next = items[index + 1];
      if (next) {
        focusElement(next);
        next.scrollIntoView({ block: 'nearest', behavior: SCROLL_BEHAVIOR });
      }
    }

    // HEADER: ↑ trava; ←→ por índice entre os itens do próprio header, travando
    // nos extremos; ↓ SEMPRE cai no card do Continuar Assistindo de centro X
    // mais próximo (sem cw → primeira linha do grid; sem nada → trava).
    function moveInHeader(direction: string) {
      if (direction === 'up') return;
      if (direction === 'down') {
        if (current === tabsSelectTrigger() && isTabsSelectOpen()) {
          const firstItem = tabsSelectItems()[0];
          if (firstItem) focusElement(firstItem);
          return;
        }
        const cwCards = continueWatchingCards();
        if (cwCards.length) {
          focusElement(nearestByCenterX(current!, cwCards) ?? cwCards[0]);
          return;
        }
        descendToFirstGridRow(current!);
        return;
      }
      if (isTabsSelectOpen()) closeTabsSelect();
      const items = headerItems();
      const index = items.indexOf(current!);
      if (index === -1) {
        if (items[0]) focusElement(items[0]);
        return;
      }
      const target = items[index + (direction === 'right' ? 1 : -1)];
      if (target) focusElement(target);
    }

    // CONTINUAR ASSISTINDO: ←→ por índice na fileira, travando no primeiro/último;
    // ↑ item do header de centro X mais próximo; ↓ primeira linha do grid.
    function moveInContinueWatching(direction: string) {
      if (direction === 'left' || direction === 'right') {
        const cards = continueWatchingCards();
        const index = cards.indexOf(current!);
        if (index === -1) {
          if (cards[0]) focusElement(cards[0]);
          return;
        }
        const target = cards[index + (direction === 'right' ? 1 : -1)];
        if (target) focusElement(target);
        return;
      }
      if (direction === 'up') {
        const items = headerItems();
        if (items.length) focusElement(nearestByCenterX(current!, items) ?? items[0]);
        return;
      }
      descendToFirstGridRow(current!);
    }

    // GRID: ←→ por índice na LINHA, travando nos extremos; ↑↓ por índice entre
    // linhas e seções — mesma coluna se existir, senão a coluna clampada (em
    // linha mais curta, o último item). Topo do catálogo → cw (centro X mais
    // próximo); sem cw → header. Fim do catálogo → trava.
    function moveInGrid(direction: string) {
      const grid = current!.closest<HTMLElement>('.grid')!;
      const rows = gridRows(grid);
      let rowIndex = -1;
      let columnIndex = -1;
      for (let r = 0; r < rows.length && rowIndex === -1; r++) {
        const c = rows[r].indexOf(current!);
        if (c !== -1) {
          rowIndex = r;
          columnIndex = c;
        }
      }
      if (rowIndex === -1) {
        // fail-safe: foco fora do modelo de linhas → primeiro card do grid
        const firstCard = rows[0]?.[0];
        if (firstCard) focusElement(firstCard);
        return;
      }
      if (direction === 'left' || direction === 'right') {
        const target = rows[rowIndex][columnIndex + (direction === 'right' ? 1 : -1)];
        if (target) focusElement(target);
        return;
      }
      const clampToRow = (targetRow: HTMLElement[]) => targetRow[Math.min(columnIndex, targetRow.length - 1)];
      const grids = catalogGrids();
      const gridIndex = grids.indexOf(grid);
      if (direction === 'down') {
        if (rowIndex + 1 < rows.length) {
          focusElement(clampToRow(rows[rowIndex + 1]));
          return;
        }
        const nextRows = gridIndex !== -1 && grids[gridIndex + 1] ? gridRows(grids[gridIndex + 1]) : [];
        if (nextRows[0]?.length) focusElement(clampToRow(nextRows[0]));
        return;
      }
      if (rowIndex > 0) {
        focusElement(clampToRow(rows[rowIndex - 1]));
        return;
      }
      const previousRows = gridIndex > 0 ? gridRows(grids[gridIndex - 1]) : [];
      const lastRow = previousRows[previousRows.length - 1];
      if (lastRow?.length) {
        focusElement(clampToRow(lastRow));
        return;
      }
      const cwCards = continueWatchingCards();
      if (cwCards.length) {
        focusElement(nearestByCenterX(current!, cwCards) ?? cwCards[0]);
        return;
      }
      const items = headerItems();
      if (items.length) focusElement(nearestByCenterX(current!, items) ?? items[0]);
    }

    // Overlays (info/login): busca espacial subindo na árvore de containers
    function moveSpatial(direction: string) {
      const referenceRect = layoutRect(current!);
      let container: Element | null = leafContainer(current!);
      while (container) {
        const best = pickBest(referenceRect, focusablesIn(container).filter((element) => element !== current), direction);
        if (best) {
          focusElement(best);
          return;
        }
        container = parentContainer(container);
      }
      // nada encontrado mantém foco atual
    }

    // núcleo: roteia a direção para a zona do foco atual (fluxo fixo)
    function move(direction: string) {
      if (!document.querySelector('.' + FOCUS_CLASS)) {
        current = null;
        focusFirst();
        return;
      }
      if (!current || !current.isConnected || !isVisible(current)) {
        focusFirst();
        return;
      }
      // foco ficou atrás de um overlay (info aberta via mouse, login) → entra nele
      if (activeOverlayOf(current)) {
        focusFirst();
        return;
      }

      if (current.closest('#tabsSelectMenu')) return moveInSelectMenu(direction);
      if (current.closest('header')) return moveInHeader(direction);
      if (current.closest('.cw-row')) return moveInContinueWatching(direction);
      if (current.closest('.grid')) return moveInGrid(direction);
      moveSpatial(direction);
    }

    // Liga/desliga o modo controle remoto. Ao ligar, o cursor some e o mouse fica
    // inativo (classe 'tv-nav-active' no body); ao desligar, volta ao normal.
    function setTvMode(enabled: boolean) {
      if (tvMode === enabled) return;
      tvMode = enabled;
      document.body.classList.toggle('tv-nav-active', enabled);
      if (!enabled) hideFocus();
    }

    // Mouse só reativa quando REALMENTE se move (ignora o mousemove sintético que o
    // scroll dispara durante a navegação por setas). Clique também reativa.
    let lastMouseX: number | null = null;
    let lastMouseY: number | null = null;
    const onMouseMove = (event: MouseEvent) => {
      const reallyMoved =
        lastMouseX !== null && (Math.abs(event.clientX - lastMouseX) > 2 || Math.abs(event.clientY - lastMouseY!) > 2);
      lastMouseX = event.clientX;
      lastMouseY = event.clientY;
      if (tvMode && reallyMoved) setTvMode(false);
    };
    const onMouseDown = () => setTvMode(false);

    // Estado do OK sobre um cw-card. Segurar → o modal aparece JÁ (segurando).
    // Enquanto o Enter continua segurado, engolimos o auto-repeat e o keyup do release em
    // fase de CAPTURA (roda ANTES do SweetAlert), pra o modal não fechar sozinho.
    let heldContinueWatchingCard: ContinueWatchingCardElement | null = null;
    let continueWatchingHoldTimer: ReturnType<typeof setTimeout> | null = null;
    let swallowEnter = false;
    const isEnterKey = (event: KeyboardEvent) => event.keyCode === 13 || event.key === 'Enter';

    const captureKeyDown = (event: KeyboardEvent) => {
      if (swallowEnter && isEnterKey(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    const captureKeyUp = (event: KeyboardEvent) => {
      if (swallowEnter && isEnterKey(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        swallowEnter = false;
      }
    };

    // keyup normal (toque curto): soltou antes do hold → abre o vídeo
    const onDocumentKeyUp = (event: KeyboardEvent) => {
      if (event.keyCode !== 13 || !heldContinueWatchingCard) return;
      if (continueWatchingHoldTimer) clearTimeout(continueWatchingHoldTimer);
      const card = heldContinueWatchingCard;
      heldContinueWatchingCard = null;
      card._cwOpen?.();
    };

    const onDocumentClick = (event: MouseEvent) => {
      const focusable = (event.target as HTMLElement).closest<HTMLElement>(FOCUSABLE_SELECTOR);
      if (focusable && isVisible(focusable)) current = focusable;
    };

    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (isConfirmDialogVisible()) return; // modal aberto → as teclas são do modal
      const keyCode = event.keyCode;

      // Player aberto: apenas BACK fecha; o resto é do próprio player
      if (isPlayerOpen()) {
        if (BACK_KEY_CODES.includes(keyCode)) {
          document.getElementById('modalClose')?.click();
          event.preventDefault();
        }
        return;
      }

      // Login em edição: Enter confirma e volta à navegação (no usuário, pula pra
      // senha; na senha o React já submete); Esc/Back(vazio) cancela a edição
      const activeLoginInput =
        tvMode && document.activeElement instanceof HTMLInputElement && document.activeElement.closest('.login-box')
          ? document.activeElement
          : null;
      if (activeLoginInput) {
        if (keyCode === 13) {
          activeLoginInput.blur();
          const nextField = activeLoginInput.id === 'loginUser' ? document.getElementById('loginPass') : activeLoginInput;
          focusElement(nextField || activeLoginInput);
          event.preventDefault();
        } else if (keyCode === 27 || (BACK_KEY_CODES.includes(keyCode) && activeLoginInput.value === '')) {
          activeLoginInput.blur();
          focusElement(activeLoginInput);
          event.preventDefault();
        }
        return;
      }

      // Busca em edição: Enter confirma e volta à navegação; Esc/Back(vazio) cancela
      if (document.activeElement?.id === 'search') {
        const searchInput = document.getElementById('search') as HTMLInputElement;
        if (keyCode === 13) {
          searchInput.blur();
          setTvMode(true);
          focusElement(searchInput);
          event.preventDefault();
        } else if (keyCode === 27 || (BACK_KEY_CODES.includes(keyCode) && searchInput.value === '')) {
          searchInput.blur();
          setTvMode(true);
          focusElement(searchInput);
          event.preventDefault();
        }
        return;
      }

      // Primeira tecla de controle liga o modo TV e só revela a borda de foco
      if (TV_KEY_CODES.has(keyCode) && !tvMode) {
        if (keyCode === 8 && (document.activeElement as HTMLElement)?.tagName === 'INPUT') return;
        setTvMode(true);
        if (!current || !isVisible(current) || activeOverlayOf(current)) {
          focusFirst();
          event.preventDefault();
          return;
        }
      }
      if (!tvMode) return;

      // OK / Enter → aciona o elemento focado
      if (keyCode === 13) {
        const element = current;
        if (!element) {
          event.preventDefault();
          return;
        }
        // cw-card: NÃO abre no keydown — abre no keyup; segurar → confirmar exclusão
        const continueWatchingCard = element.closest<ContinueWatchingCardElement>('.cw-card');
        if (continueWatchingCard) {
          event.preventDefault();
          if (heldContinueWatchingCard) return; // já armado / auto-repeat → ignora
          heldContinueWatchingCard = continueWatchingCard;
          if (continueWatchingHoldTimer) clearTimeout(continueWatchingHoldTimer);
          continueWatchingHoldTimer = setTimeout(() => {
            heldContinueWatchingCard = null; // long-press consumiu o OK (o keyup não abre o vídeo)
            swallowEnter = true; // engole o Enter ainda segurado até soltar
            continueWatchingCard._cwConfirmDelete?.();
          }, CONTINUE_WATCHING_HOLD_MS);
          return;
        }
        if (element.id === 'search' || element instanceof HTMLInputElement) {
          element.focus();
        } else if (element.id === 'routeTag') {
          document.querySelector<HTMLElement>('header .logo')?.click();
        } else if (element.matches('.tabs-select-item')) {
          // OK escolhe a categoria; o menu fecha e o item some → foco no gatilho
          element.click();
          const trigger = tabsSelectTrigger();
          if (trigger && isVisible(trigger)) focusElement(trigger);
        } else {
          element.click();
        }
        event.preventDefault();
        return;
      }

      // BACK → contexto: select fecha; info fecha; cw remove; grid volta ao topo
      if (BACK_KEY_CODES.includes(keyCode)) {
        if (isTabsSelectOpen()) {
          closeTabsSelect();
          const trigger = tabsSelectTrigger();
          if (trigger && isVisible(trigger)) focusElement(trigger);
          event.preventDefault();
          return;
        }
        if (isInfoOpen()) {
          document.getElementById('infoCloseBtn')?.click();
          event.preventDefault();
          return;
        }
        const continueWatchingCard = current?.closest('.cw-card');
        if (continueWatchingCard) {
          continueWatchingCard.querySelector<HTMLElement>('.cw-del')?.click();
          event.preventDefault();
          return;
        }
        if (current?.closest('.grid')) {
          const tab = firstTab();
          if (tab) focusElement(tab);
          event.preventDefault();
          return;
        }
        event.preventDefault();
        return;
      }

      // Direções → navegação espacial
      if (DIRECTION_BY_KEY_CODE[keyCode]) {
        move(DIRECTION_BY_KEY_CODE[keyCode]);
        event.preventDefault();
      }
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', captureKeyDown, true);
    window.addEventListener('keyup', captureKeyUp, true);
    document.addEventListener('keyup', onDocumentKeyUp);
    document.addEventListener('click', onDocumentClick);
    document.addEventListener('keydown', onDocumentKeyDown);

    // Info overlay: foca ao abrir; restaura ao fechar
    let preInfoFocus: HTMLElement | null = null;
    let infoObserver: MutationObserver | null = null;
    const infoOverlayElement = document.getElementById('infoOverlay');
    if (infoOverlayElement) {
      infoObserver = new MutationObserver(() => {
        const infoIsOpen = infoOverlayElement.classList.contains('open');
        if (infoIsOpen) {
          if (!current || !current.closest('.info-modal')) preInfoFocus = current;
          if (tvMode) {
            setTimeout(() => {
              const infoButton =
                document.querySelector<HTMLElement>('#infoActions .info-btn') || document.getElementById('infoCloseBtn');
              if (infoButton && isVisible(infoButton)) focusElement(infoButton);
            }, 60);
          }
        } else if (tvMode) {
          setTimeout(() => {
            if (preInfoFocus && isVisible(preInfoFocus)) focusElement(preInfoFocus);
            else if (!restoreMainFocus()) focusFirst();
          }, 30);
        }
      });
      infoObserver.observe(infoOverlayElement, { attributes: true, attributeFilter: ['class'] });
    }

    // Re-aplica foco quando o React reconstrói o #main
    let reflowTimer: ReturnType<typeof setTimeout> | null = null;
    let mainObserver: MutationObserver | null = null;
    const mainElement = document.getElementById('main');
    if (mainElement) {
      mainObserver = new MutationObserver(() => {
        if (!tvMode || isInfoOpen()) return;
        if (reflowTimer) clearTimeout(reflowTimer);
        reflowTimer = setTimeout(() => {
          if (current && current.isConnected && isVisible(current)) {
            focusElement(current);
            return;
          }
          restoreMainFocus();
        }, 30);
      });
      mainObserver.observe(mainElement, { childList: true, subtree: true });
    }

    // ── API espacial reutilizável (usada também pela navegação do player) ────────
    (window as Window & { __tvSpatial?: unknown }).__tvSpatial = {
      isVisible,
      nearest: (fromElement: HTMLElement, candidates: HTMLElement[], direction: string) =>
        pickBest(layoutRect(fromElement), candidates.filter((candidate) => candidate !== fromElement), direction),
      highlight: (element: HTMLElement | null) => {
        hideFocus();
        if (element) {
          element.classList.add(FOCUS_CLASS);
          ensureVisible(element);
        }
      },
      clearHighlight: () => hideFocus(),
    };

    return () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', captureKeyDown, true);
      window.removeEventListener('keyup', captureKeyUp, true);
      document.removeEventListener('keyup', onDocumentKeyUp);
      document.removeEventListener('click', onDocumentClick);
      document.removeEventListener('keydown', onDocumentKeyDown);
      infoObserver?.disconnect();
      mainObserver?.disconnect();
      delete (window as Window & { __tvSpatial?: unknown }).__tvSpatial;
    };
  }, []);
}
