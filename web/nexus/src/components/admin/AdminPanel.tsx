'use client';

import { useEffect, useState } from 'react';
import { registerAdminPanelOpener } from '@/components/admin/adminPanelBridge';
import AdminUsersPane from '@/components/admin/AdminUsersPane';
import AdminMediaPane from '@/components/admin/AdminMediaPane';
import ImagePickerModal from '@/components/admin/ImagePickerModal';
import { lockScroll, unlockScroll } from '@/utils/scrollLock';

export default function AdminPanel() {
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'users' | 'media'>('users');

  useEffect(() => {
    registerAdminPanelOpener(() => {
      setActiveTab('users');
      setOpen(true);
      lockScroll();
    });
    return () => registerAdminPanelOpener(null);
  }, []);

  function closePanel() {
    setOpen(false);
    unlockScroll();
  }

  return (
    <>
      <div
        className={'admin-overlay' + (open ? ' open' : '')}
        id="adminOverlay"
        onClick={(event) => {
          if (event.target === event.currentTarget) closePanel();
        }}
      >
        <div className="admin-modal">
          <div className="admin-title">
            Painel{' '}
            <button className="admin-close" id="adminClose" onClick={closePanel}>
              ✕
            </button>
          </div>
          <div className="admin-tabs">
            <button
              className={'admin-tab' + (activeTab === 'users' ? ' active' : '')}
              data-tab="users"
              onClick={() => setActiveTab('users')}
            >
              Usuários
            </button>
            <button
              className={'admin-tab' + (activeTab === 'media' ? ' active' : '')}
              data-tab="media"
              onClick={() => setActiveTab('media')}
            >
              Mídia
            </button>
          </div>
          <div className="admin-tab-body">
            {open && activeTab === 'users' && <AdminUsersPane />}
            {open && activeTab === 'media' && <AdminMediaPane />}
          </div>
        </div>
      </div>
      <ImagePickerModal />
    </>
  );
}
