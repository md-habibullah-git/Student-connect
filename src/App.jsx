// File Name: src/App.jsx
import React, { useState, useEffect } from 'react';
import { HashRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { auth, db } from './firebase';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { doc, onSnapshot, collection, query, where, getDocs } from 'firebase/firestore';

import Navbar from './components/Navbar';
import DesktopSidebar from './components/DesktopSidebar';
import AdminPanel from './components/AdminPanel';
import GlobalAlerts from './components/GlobalAlerts';
import Login from './pages/Login';
import Home from './pages/Home';
import Messenger from './pages/Messenger'; 
import Profile from './pages/Profile';
import PersonalChat from './pages/PersonalChat'; 
import EditProfile from './pages/EditProfile';
import GlobalChat from './pages/GlobalChat';
import ChangePassword from './pages/ChangePassword';

export default function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isApproved, setIsApproved] = useState(false);
  const [isBlocked, setIsBlocked] = useState(false);

  // Core Theme State setup
  const [theme, setTheme] = useState(() => {
    const savedTheme = localStorage.getItem('theme');
    if (savedTheme) return savedTheme;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  useEffect(() => {
    let unsubscribeUser = null;
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      if (unsubscribeUser) {
        unsubscribeUser();
        unsubscribeUser = null;
      }
      let verifiedSession = null;
      const isConfirmActionUrl = window.location.href.includes('action=yes') || window.location.href.includes('action=no');
      const isConfirmTab = isConfirmActionUrl || window.sessionStorage.getItem('sc_is_confirm_tab') === '1';
      if (!isConfirmTab) {
        try {
          const raw = window.localStorage.getItem('sc_verified_session');
          if (raw) verifiedSession = JSON.parse(raw);
        } catch { /* ignore */ }
      }

      if (currentUser || (verifiedSession && verifiedSession.uid)) {
        const targetUid = verifiedSession?.uid || currentUser.uid;
        const targetEmail = (verifiedSession?.email || currentUser?.email || '').toLowerCase().trim();
        const activeUser = currentUser
          ? (verifiedSession?.uid ? { ...currentUser, uid: verifiedSession.uid, email: targetEmail } : currentUser)
          : { uid: targetUid, email: targetEmail, displayName: targetEmail.split('@')[0], isVerifiedSessionOnly: true };

        setUser(activeUser);

        // Check blocked_users immediately
        const contactCandidates = [
          targetEmail,
          currentUser?.phoneNumber?.trim()
        ].filter(Boolean);

        if (contactCandidates.length > 0) {
          try {
            const blockedSnap = await getDocs(
              query(collection(db, "blocked_users"), where("contact", "in", contactCandidates))
            );
            if (!blockedSnap.empty) {
              window.localStorage.removeItem('sc_verified_session');
              setUser(null);
              setIsBlocked(true);
              setIsAdmin(false);
              setIsApproved(false);
              setLoading(false);
              await signOut(auth).catch(() => {});
              alert("🚫 Your account has been blocked by an administrator.");
              return;
            }
          } catch {
            // ignore query error
          }
        }

        const userRef = doc(db, "users", targetUid);
        let sawExistingDoc = false;
        unsubscribeUser = onSnapshot(userRef, (docSnap) => {
          if (docSnap.exists()) {
            sawExistingDoc = true;
            const userData = docSnap.data();
            const userIsBlocked = userData.blocked === true || userData.approved === "deleted";
            if (userIsBlocked) {
              window.localStorage.removeItem('sc_verified_session');
              setUser(null);
              setIsBlocked(true);
              setIsAdmin(false);
              setIsApproved(false);
              signOut(auth).catch(() => {});
            } else {
              setIsBlocked(false);
              setIsAdmin(userData.role === "admin" || String(userData.role).toLowerCase().trim() === "admin");
              setIsApproved(true); // Instant login — no admin approval queue
            }
          } else {
            if (sawExistingDoc) {
              // User doc was deleted (e.g. blocked by admin while logged in) -> force logout immediately
              window.localStorage.removeItem('sc_verified_session');
              setUser(null);
              setIsBlocked(true);
              setIsAdmin(false);
              setIsApproved(false);
              signOut(auth).catch(() => {});
            } else {
              setIsAdmin(false);
              setIsApproved(false);
            }
          }
          setLoading(false);
        }, (error) => {
          console.error("Error fetching user role:", error);
          setLoading(false);
        });
      } else {
        setUser(null);
        setIsAdmin(false);
        setIsApproved(false);
        setIsBlocked(false);
        setLoading(false);
      }
    });
    return () => {
      if (unsubscribeUser) unsubscribeUser();
      unsubscribe();
    };
  }, []);
  
  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    localStorage.setItem('theme', theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme(prev => (prev === 'light' ? 'dark' : 'light'));
  };

  const handleLogout = async () => {
    try {
      window.localStorage.removeItem('sc_verified_session');
      window.sessionStorage.removeItem('sc_is_confirm_tab');
    } catch { /* ignore */ }
    setUser(null);
    setIsAdmin(false);
    setIsApproved(false);
    setIsBlocked(false);
    await signOut(auth).catch(() => {});
    window.location.hash = '#/login';
  };

  // Safeguard loading state layout
  if (loading) {
    return (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        height: '100vh',
        backgroundColor: '#1877f2',
        color: '#ffffff',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        gap: '12px'
      }}>
        <div style={{
          width: '54px',
          height: '54px',
          borderRadius: '12px',
          background: '#ffffff',
          color: '#1877f2',
          fontSize: '32px',
          fontWeight: '900',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          boxShadow: '0 4px 12px rgba(0,0,0,0.15)'
        }}>
          SC
        </div>
        <div style={{ fontSize: '15px', fontWeight: '600', letterSpacing: '0.3px' }}>
          StudentConnect
        </div>
      </div>
    );
  }

  // Access validation for authorized users (keep email-link confirmation tab on <Login />)
  const isConfirmTab = window.sessionStorage.getItem('sc_is_confirm_tab') === '1' || window.location.href.includes('apiKey=') || window.location.hash.includes('action=yes') || window.location.hash.includes('action=no');
  const isAuthUser = Boolean(user && !isBlocked && !isConfirmTab && (isApproved || isAdmin));

  return (
    <Router>
      <AppShell
        user={user}
        isAuthUser={isAuthUser}
        isAdmin={isAdmin}
        isApproved={isApproved}
        theme={theme}
        toggleTheme={toggleTheme}
        onLogout={handleLogout}
      />
    </Router>
  );
}

function AppShell({ user, isAuthUser, isAdmin, isApproved, theme, toggleTheme, onLogout }) {
  const location = useLocation();
  const [rightChat, setRightChat] = useState(null);
  const isMessengerRoute = location.pathname === '/messenger' || location.pathname.startsWith('/chat/');

  useEffect(() => {
    if (isMessengerRoute) {
      setRightChat(null);
    }
  }, [isMessengerRoute]);

  return (
    <div className="app-container" style={{ background: 'var(--fb-bg)' }}>

      {/* Render global responsive navbar component */}
      {user && isAuthUser && <Navbar isAdmin={isAdmin} theme={theme} toggleTheme={toggleTheme} onLogout={onLogout} />}

      {/* Global Alerts & Calling banner */}
      {user && isAuthUser && <GlobalAlerts />}

      <div className={user && isAuthUser ? `main-content desktop-layout-grid ${isMessengerRoute ? 'messenger-expanded' : ''}` : 'main-content'}>
        {user && isAuthUser && (
          <DesktopSidebar isAdmin={isAdmin} theme={theme} toggleTheme={toggleTheme} onLogout={onLogout} />
        )}

        <div className="desktop-center-col">
          <Routes>
            <Route path="/" element={isAuthUser ? <Home isAdmin={isAdmin} /> : <Navigate to="/login" replace />} />
            <Route path="/post/:postId" element={isAuthUser ? <Home isAdmin={isAdmin} /> : <Navigate to="/login" replace />} />
            <Route path="/messenger" element={isAuthUser ? <Messenger /> : <Navigate to="/login" replace />} />
            <Route path="/profiles" element={isAuthUser ? <Profile isAdmin={isAdmin} showAll /> : <Navigate to="/login" replace />} />
            <Route path="/profile" element={isAuthUser ? <Profile isAdmin={isAdmin} /> : <Navigate to="/login" replace />} />
            <Route path="/profile/:userId" element={isAuthUser ? <Profile isAdmin={isAdmin} /> : <Navigate to="/login" replace />} />
            <Route path="/edit-profile" element={isAuthUser ? <EditProfile /> : <Navigate to="/login" replace />} />
            <Route path="/change-password" element={isAuthUser ? <ChangePassword /> : <Navigate to="/login" replace />} />
            <Route path="/chat/:receiverId/:receiverName" element={isAuthUser ? <PersonalChat /> : <Navigate to="/login" replace />} />
            <Route path="/chat/global/Global-Chatroom" element={isAuthUser ? <GlobalChat /> : <Navigate to="/login" replace />} />
            <Route path="/admin" element={user && isAdmin ? <AdminPanel /> : <Navigate to="/" replace />} />
            <Route path="/login" element={!user ? <Login /> : (isAdmin ? <Navigate to="/admin" replace /> : (isApproved ? <Navigate to="/" replace /> : <Login />))} />
            <Route path="*" element={<Navigate to="/login" replace />} />
          </Routes>
        </div>

        {user && isAuthUser && !isMessengerRoute && (
          <aside className="desktop-right-sidebar">
            {rightChat ? (
              <PersonalChat
                embedded
                chatTargetId={rightChat.uid}
                chatTargetName={rightChat.name}
                onBackEmbedded={() => setRightChat(null)}
              />
            ) : (
              <div style={{ padding: '10px' }}>
                <div style={{ fontSize: '13px', fontWeight: '700', color: 'var(--fb-text)', padding: '4px 6px 10px 6px', borderBottom: '1px solid var(--fb-divider)', marginBottom: '8px' }}>
                  💬 Messenger
                </div>
                <Messenger embedded onSelectChat={setRightChat} />
              </div>
            )}
          </aside>
        )}
      </div>

    </div>
  );
}
