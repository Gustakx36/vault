'use client';

import { useEffect, useRef, useState } from 'react';
import { useVaultState } from '@/hooks/useVaultState';
import { authController } from '@/controllers/authController';
import { toggleStreamRoute } from '@/controllers/streamRouteController';
import { openAdminPanel } from '@/components/admin/adminPanelBridge';
import { apiFetch } from '@/services/apiClient';

const SEARCH_DEBOUNCE_MS = 250;

export default function AppHeader() {
  const state = useVaultState();
  const [searchText, setSearchText] = useState('');
  const [selectOpen, setSelectOpen] = useState(false);
  const selectRef = useRef<HTMLDivElement>(null);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const closeSelectOnOutsideClick = (event: MouseEvent) => {
      if (selectRef.current && !selectRef.current.contains(event.target as Node)) setSelectOpen(false);
    };
    document.addEventListener('click', closeSelectOnOutsideClick);
    return () => document.removeEventListener('click', closeSelectOnOutsideClick);
  }, []);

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

  async function openStorageConsole() {
    const response = await apiFetch('/admin/storage/console-access', { method: 'POST' }).catch(() => null);
    if (!response?.ok) return;
    const { gate_url: gateUrl } = await response.json();
    window.open(gateUrl, '_blank', 'noopener');
  }

  async function clearCacheAndReload() {
    if ('caches' in window) {
      const cacheKeys = await caches.keys();
      await Promise.all(cacheKeys.map((key) => caches.delete(key)));
    }
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((registration) => registration.unregister()));
    }
    location.reload();
  }

  const currentTabLabel =
    state.currentTab === 'all'
      ? 'Todos'
      : state.categories.find((category) => category.type === state.currentTab)?.label || 'Todos';

  return (
    <header>
      <div className="logo" onClick={toggleStreamRoute}>
        VAULT
        <span className="logo-version">
          <span id="appVersion">{state.appVersion}</span>{' '}
          <span
            className="route-tag"
            id="routeTag"
            style={{ display: state.streamRouteLabel ? 'inline-block' : 'none' }}
          >
            {state.streamRouteLabel}
          </span>
        </span>
      </div>
      <div className="search-wrap">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.35-4.35" />
        </svg>
        <input
          type="text"
          id="search"
          placeholder="Buscar..."
          value={searchText}
          onChange={(event) => applySearch(event.target.value)}
        />
      </div>
      <div className="header-right">
        <div className="tabs" id="tabs">
          <button className={'tab' + (state.currentTab === 'all' ? ' active' : '')} data-tab="all" onClick={() => selectTab('all')}>
            Todos
          </button>
          {state.categories.map((category) => (
            <button
              key={category.type}
              className={'tab' + (state.currentTab === category.type ? ' active' : '')}
              data-tab={category.type}
              onClick={() => selectTab(category.type)}
            >
              {category.label}
            </button>
          ))}
        </div>
        <div
          className={'tabs-select' + (selectOpen ? ' open' : '')}
          id="tabsSelect"
          ref={selectRef}
          role="listbox"
          aria-label="Categoria"
        >
          <div className="tabs-select-trigger" id="tabsSelectTrigger" onClick={() => setSelectOpen(!selectOpen)}>
            <span id="tabsSelectLabel">{currentTabLabel}</span>
            <svg className="tabs-select-chevron" width="10" height="6" viewBox="0 0 10 6" fill="currentColor">
              <path d="M0 0l5 6 5-6z" />
            </svg>
          </div>
          <ul className="tabs-select-menu" id="tabsSelectMenu">
            <li
              className={'tabs-select-item' + (state.currentTab === 'all' ? ' selected' : '')}
              data-value="all"
              onClick={() => {
                setSelectOpen(false);
                selectTab('all');
              }}
            >
              Todos
            </li>
            {state.categories.map((category) => (
              <li
                key={category.type}
                className={'tabs-select-item' + (state.currentTab === category.type ? ' selected' : '')}
                data-value={category.type}
                onClick={() => {
                  setSelectOpen(false);
                  selectTab(category.type);
                }}
              >
                {category.label}
              </li>
            ))}
          </ul>
        </div>
        <div className="header-actions">
          {state.isAdmin && (
            <button className="btn-logout" id="btnAdmin" onClick={openAdminPanel}>
              Painel
            </button>
          )}
          {state.isAdmin && (
            <button className="btn-logout" id="btnStorage" title="Arquivos no SFTPGo (Home > Vault)" onClick={() => void openStorageConsole()}>
              Storage
            </button>
          )}
          {/* Controle remoto na web é somente receptor (host): quem comanda é o app .apk.
              O botão Sessões (lado controller) fica desabilitado em todas as plataformas web. */}
          <button className="btn-logout" id="btnClearCache" title="Limpar cache do app" onClick={() => void clearCacheAndReload()}>
            ↺ Cache
          </button>
          <button className="btn-logout" id="btnLogout" onClick={() => authController.logout()}>
            Sair
          </button>
        </div>
      </div>
    </header>
  );
}
