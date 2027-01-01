// File Name: src/components/DesktopSidebar.jsx
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { signOut } from 'firebase/auth';
import { auth } from '../firebase';
import { Capacitor } from '@capacitor/core';

const LIVE_WEB_URL = 'https://md-habibullah-git.github.io/Student-connect/';
const APK_DOWNLOAD_URL = 'https://github.com/md-habibullah-git/Student-connect/releases/download/v1.0.0/app-debug.apk';

export default function DesktopSidebar({ isAdmin, theme, toggleTheme, onLogout }) {
  const navigate = useNavigate();
  const [showSettingsSub, setShowSettingsSub] = useState(true);

  const itemStyle = {
    width: '100%',
    padding: '11px 14px',
    background: 'none',
    border: 'none',
    borderRadius: '8px',
    color: 'var(--fb-text)',
    fontSize: '14px',
    fontWeight: '600',
    textAlign: 'left',
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '10px'
  };

  return (
    <aside className="desktop-left-sidebar">
      <div className="fb-lite-card" style={{ padding: '10px' }}>
        <div style={{ fontSize: '12px', fontWeight: '700', color: 'var(--fb-text-secondary)', padding: '4px 10px 8px 10px', textTransform: 'uppercase' }}>
          Menu & Settings
        </div>

        <button
          type="button"
          className="desktop-sidebar-btn"
          style={itemStyle}
          onClick={() => navigate('/profile')}
        >
          <span>🪪 My Profile & 3D ID</span>
        </button>

        <button
          type="button"
          className="desktop-sidebar-btn"
          style={itemStyle}
          onClick={() => navigate('/chat/global/Global-Chatroom')}
        >
          <span>🌐 Campus Global Room</span>
        </button>

        {isAdmin && (
          <button
            type="button"
            className="desktop-sidebar-btn"
            style={{ ...itemStyle, color: 'var(--fb-blue)' }}
            onClick={() => navigate('/admin')}
          >
            <span>🛡️ Admin Panel</span>
          </button>
        )}

        <div style={{ borderTop: '1px solid var(--fb-divider)', margin: '6px 0' }} />

        <button
          type="button"
          className="desktop-sidebar-btn"
          style={itemStyle}
          onClick={() => setShowSettingsSub(s => !s)}
        >
          <span>⚙️ Account Settings</span>
          <span style={{ fontSize: '10px', color: 'var(--fb-text-muted)' }}>{showSettingsSub ? '▲' : '▼'}</span>
        </button>

        {showSettingsSub && (
          <div style={{ paddingLeft: '12px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <button
              type="button"
              className="desktop-sidebar-btn"
              style={{ ...itemStyle, fontSize: '13px', color: 'var(--fb-blue)', padding: '8px 12px' }}
              onClick={() => navigate('/edit-profile')}
            >
              <span>📝 Edit ID Card Info</span>
            </button>
            <button
              type="button"
              className="desktop-sidebar-btn"
              style={{ ...itemStyle, fontSize: '13px', color: '#fa383e', padding: '8px 12px' }}
              onClick={() => navigate('/change-password')}
            >
              <span>🔒 Change Password</span>
            </button>
          </div>
        )}

        <button
          type="button"
          className="desktop-sidebar-btn"
          style={itemStyle}
          onClick={toggleTheme}
        >
          <span>{theme === 'light' ? '🌙 Dark Mode' : '☀️ Light Mode'}</span>
        </button>

        {(Capacitor.isNativePlatform() || (typeof window !== 'undefined' && Boolean(window.AndroidAudio))) ? (
          <button
            type="button"
            className="desktop-sidebar-btn"
            style={{ ...itemStyle, color: '#2e7d32' }}
            onClick={() => {
              if (window.AndroidAudio?.openExternalBrowser) {
                window.AndroidAudio.openExternalBrowser(LIVE_WEB_URL);
              } else {
                window.open(LIVE_WEB_URL, '_system');
              }
            }}
          >
            <span>🌐 Open Web Version</span>
          </button>
        ) : (
          <a
            href={APK_DOWNLOAD_URL}
            target="_blank"
            rel="noreferrer"
            className="desktop-sidebar-btn"
            style={{ ...itemStyle, textDecoration: 'none', color: '#2e7d32' }}
          >
            <span>📥 Download Android APK</span>
          </a>
        )}

        <div style={{ borderTop: '1px solid var(--fb-divider)', margin: '6px 0' }} />

        <button
          type="button"
          className="desktop-sidebar-btn"
          style={{ ...itemStyle, color: '#fa383e' }}
          onClick={async () => {
            try {
              if (onLogout) {
                await onLogout();
              } else {
                window.localStorage.removeItem('sc_verified_session');
                window.sessionStorage.removeItem('sc_is_confirm_tab');
                await signOut(auth).catch(() => {});
              }
              navigate('/login', { replace: true });
            } catch (err) {
              console.error("Logout Error:", err);
            }
          }}
        >
          <span>🏃‍♂️ Log Out</span>
        </button>
      </div>
    </aside>
  );
}
