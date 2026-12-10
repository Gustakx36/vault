'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/services/apiClient';
import { useVaultState } from '@/hooks/useVaultState';
import { registerImagePickerOpener } from '@/components/admin/imagePickerBridge';

interface TmdbImageOption {
  url: string;
  full: string;
  lang: string | null;
}

interface ImagePickerData {
  posters: TmdbImageOption[];
  backdrops: TmdbImageOption[];
}

type PickerTab = 'poster' | 'backdrop';

export default function ImagePickerModal() {
  const state = useVaultState();
  const [open, setOpen] = useState(false);
  const [itemKey, setItemKey] = useState('');
  const [title, setTitle] = useState('Escolher imagem');
  const [activeTab, setActiveTab] = useState<PickerTab>('poster');
  const [pickerData, setPickerData] = useState<ImagePickerData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingUrl, setSavingUrl] = useState<string | null>(null);

  useEffect(() => {
    registerImagePickerOpener(({ itemKey: requestedKey, itemTitle }) => {
      setItemKey(requestedKey);
      setTitle(itemTitle || 'Escolher imagem');
      setActiveTab('poster');
      setPickerData(null);
      setLoadError(null);
      setOpen(true);

      apiFetch(`/admin/library/images?item_key=${encodeURIComponent(requestedKey)}`)
        .then((response) => response?.json())
        .then((payload) => {
          if (!payload || payload.error) {
            setLoadError(payload?.error || 'Sem imagens disponíveis');
            return;
          }
          setPickerData(payload);
        })
        .catch(() => setLoadError('Erro ao buscar imagens'));
    });
    return () => registerImagePickerOpener(null);
  }, []);

  async function saveImage(image: TmdbImageOption) {
    setSavingUrl(image.url);
    const response = await apiFetch('/admin/library/set-image', {
      method: 'POST',
      body: { item_key: itemKey, kind: activeTab, url: image.full || image.url },
    });
    const payload = await response?.json().catch(() => ({}));
    setSavingUrl(null);

    if (response?.ok) {
      const patch = activeTab === 'poster' ? { poster: payload.url } : { backdrop: payload.url };
      state.patchLibraryItem(itemKey, patch);
      setOpen(false);
    } else {
      alert(payload?.error || 'Erro ao salvar imagem');
    }
  }

  const images = pickerData ? (activeTab === 'poster' ? pickerData.posters : pickerData.backdrops) : [];

  return (
    <div
      className={'img-picker-overlay' + (open ? ' open' : '')}
      id="imgPickerOverlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
    >
      <div className="img-picker-modal">
        <div className="img-picker-header">
          <span className="img-picker-title" id="imgPickerTitle">
            {title}
          </span>
          <button className="img-picker-close" id="imgPickerClose" onClick={() => setOpen(false)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        <div className="img-picker-tabs">
          <button
            className={'img-picker-tab' + (activeTab === 'poster' ? ' active' : '')}
            data-tab="poster"
            onClick={() => setActiveTab('poster')}
          >
            Poster
          </button>
          <button
            className={'img-picker-tab' + (activeTab === 'backdrop' ? ' active' : '')}
            data-tab="backdrop"
            onClick={() => setActiveTab('backdrop')}
          >
            Backdrop
          </button>
        </div>
        <div className="img-picker-body" id="imgPickerBody">
          {loadError && <div className="img-picker-empty">{loadError}</div>}
          {!loadError && !pickerData && (
            <div className="img-picker-empty">
              <div className="spinner" style={{ width: 20, height: 20, margin: '0 auto 0.5rem' }} />
              Buscando imagens...
            </div>
          )}
          {!loadError && pickerData && !images.length && <div className="img-picker-empty">Nenhuma imagem encontrada</div>}
          {!loadError && pickerData && images.length > 0 && (
            <div className={`img-picker-grid ${activeTab}-grid`}>
              {images.map((image) => (
                <div
                  key={image.url}
                  className={`img-picker-item ${activeTab}-item`}
                  onClick={() => void saveImage(image)}
                >
                  <img src={image.url} loading="lazy" alt="" />
                  {image.lang && <span className="img-picker-lang">{image.lang}</span>}
                  {savingUrl === image.url && (
                    <div className="img-picker-saving">
                      <div className="spinner" style={{ width: 18, height: 18, borderWidth: 2 }} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
