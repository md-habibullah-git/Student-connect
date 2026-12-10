// File Name: src/components/AdminPanel.jsx
import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { db } from '../firebase';
import {
  collection, doc, updateDoc, deleteDoc, addDoc,
  onSnapshot, getDocs, query, where, getDoc
} from 'firebase/firestore';
import { deleteMediaFromCloudinary } from '../utils/cloudinary';

const toMillis = (createdAt) => {
  if (!createdAt) return 0;
  if (typeof createdAt === 'number') return createdAt;
  if (typeof createdAt === 'string') return new Date(createdAt).getTime() || 0;
  if (typeof createdAt.toMillis === 'function') return createdAt.toMillis();
  if (createdAt.seconds) return createdAt.seconds * 1000;
  return 0;
};

const timeAgo = (createdAt) => {
  const ms = toMillis(createdAt);
  if (!ms) return '';
  const seconds = Math.floor((Date.now() - ms) / 1000);
  if (seconds < 10) return 'just now';
  if (seconds < 60) return `${seconds} seconds ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes > 1 ? 's' : ''} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours > 1 ? 's' : ''} ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} day${days > 1 ? 's' : ''} ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 4) return `${weeks} week${weeks > 1 ? 's' : ''} ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} month${months > 1 ? 's' : ''} ago`;
  const years = Math.floor(days / 365);
  return `${years} year${years > 1 ? 's' : ''} ago`;
};

function AdminAudioPlayer({ src }) {
  const audioRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);

  useEffect(() => {
    const audio = new Audio(src);
    audio.preload = 'metadata';
    audioRef.current = audio;

    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onEnded = () => { setIsPlaying(false); setCurrentTime(0); };
    const onLoaded = () => setDuration(audio.duration || 0);
    const onTimeUpdate = () => setCurrentTime(audio.currentTime || 0);

    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('loadedmetadata', onLoaded);
    audio.addEventListener('timeupdate', onTimeUpdate);

    return () => {
      audio.pause();
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('loadedmetadata', onLoaded);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audioRef.current = null;
    };
  }, [src]);

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) audio.pause();
    else audio.play().catch(() => {});
  };

  const handleSeek = (e) => {
    const audio = audioRef.current;
    if (!audio || !duration) return;
    const next = Number(e.target.value);
    audio.currentTime = next;
    setCurrentTime(next);
  };

  const formatTime = (secs) => {
    if (!isFinite(secs) || secs < 0) return '0:00';
    return `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}`;
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: '185px' }}>
      <button
        type="button"
        onClick={toggle}
        style={{
          width: '28px', height: '28px', borderRadius: '50%', border: 'none', cursor: 'pointer',
          background: 'rgba(0,86,179,0.18)', color: '#0056b3', display: 'flex',
          alignItems: 'center', justifyContent: 'center', flexShrink: 0, fontSize: '11px'
        }}
      >
        {isPlaying ? '⏸️' : '▶️'}
      </button>
      <input
        type="range"
        min={0}
        max={duration || 0}
        step={0.1}
        value={currentTime}
        onChange={handleSeek}
        title="Seek voice message"
        style={{ flex: 1, height: '4px', accentColor: '#1877f2', cursor: 'pointer' }}
      />
      <span style={{ fontSize: '10px', opacity: 0.85, minWidth: '32px', textAlign: 'right' }}>
        {formatTime(isPlaying || currentTime > 0 ? currentTime : duration)}
      </span>
    </div>
  );
}

export default function AdminPanel() {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('users'); // 'users' | 'blocked' | 'chats'
  const [allUsers, setAllUsers] = useState([]);
  const [blockedUsers, setBlockedUsers] = useState([]);
  const [rawDbUsers, setRawDbUsers] = useState([]);
  const [allPrivateChats, setAllPrivateChats] = useState([]);
  const [selectedChatMessages, setSelectedChatMessages] = useState([]);
  const [activeChatInfo, setActiveChatInfo] = useState(null);
  const [dataLoading, setDataLoading] = useState(true);
  const activeChatListenerRef = useRef(null);
  const [expandedPhoto, setExpandedPhoto] = useState(null);

  const [, setTick] = useState(0);
  useEffect(() => {
    const interval = setInterval(() => setTick(t => t + 1), 60000);
    return () => clearInterval(interval);
  }, []);

  const [hiddenRooms, setHiddenRooms] = useState(() => {
    const saved = localStorage.getItem('admin_hidden_rooms');
    return saved ? JSON.parse(saved) : [];
  });

  useEffect(() => {
    const unsubscribeUsers = onSnapshot(collection(db, "users"), (snapshot) => {
      const allData = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
      setRawDbUsers(allData);
      const active = allData.filter(user => {
        const isDeleted = user.blocked === true || user.approved === "deleted";
        return user.name !== "Removed User" && !isDeleted;
      });
      setAllUsers(active);
      setDataLoading(false);
    }, (error) => {
      console.error("User Fetching Error:", error);
      setDataLoading(false);
    });

    const unsubscribeBlocked = onSnapshot(collection(db, "blocked_users"), (snapshot) => {
      setBlockedUsers(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
    }, () => {});

    const fetchRoomsDirectly = async () => {
      try {
        const querySnapshot = await getDocs(collection(db, "personal-rooms"));
        const roomsList = querySnapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        roomsList.sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0));
        setAllPrivateChats(roomsList);
      } catch (err) {
        console.error("Rooms Fetch Error:", err);
      }
    };

    fetchRoomsDirectly();
    const interval = setInterval(fetchRoomsDirectly, 5000);

    return () => {
      clearInterval(interval);
      unsubscribeUsers();
      unsubscribeBlocked();
      if (activeChatListenerRef.current) {
        activeChatListenerRef.current();
        activeChatListenerRef.current = null;
      }
    };
  }, []);

  const wipeAllDataForUser = async (uid) => {
    // 1. Delete user's posts (+ Cloudinary cleanup if unreferenced)
    const allPostsSnap = await getDocs(collection(db, "posts"));
    const userPosts = allPostsSnap.docs.filter(d => d.data().userId === uid);
    const otherPosts = allPostsSnap.docs.filter(d => d.data().userId !== uid);
    const remainingPublicIds = new Set(otherPosts.map(d => d.data().mediaPublicId).filter(Boolean));

    for (const pDoc of userPosts) {
      const pData = pDoc.data();
      if (pData.mediaPublicId && !remainingPublicIds.has(pData.mediaPublicId)) {
        await deleteMediaFromCloudinary(pData.mediaPublicId, pData.mediaResourceType);
      }
      await deleteDoc(pDoc.ref);
    }

    // 2. Delete personal rooms & messages (+ Cloudinary media)
    const roomsSnap = await getDocs(collection(db, "personal-rooms"));
    const relatedRooms = roomsSnap.docs.filter(roomDoc => roomDoc.id.split("_").includes(uid));
    for (const roomDoc of relatedRooms) {
      const messagesSnap = await getDocs(collection(db, "personal-rooms", roomDoc.id, "messages"));
      for (const msgDoc of messagesSnap.docs) {
        const mData = msgDoc.data();
        if (mData.mediaPublicId) {
          await deleteMediaFromCloudinary(mData.mediaPublicId, mData.mediaResourceType);
        }
        await deleteDoc(msgDoc.ref);
      }
      await deleteDoc(roomDoc.ref);
    }

    // 3. Delete global room messages
    const globalMsgsSnap = await getDocs(query(collection(db, "global-room-messages"), where("senderUid", "==", uid)));
    await Promise.all(globalMsgsSnap.docs.map(m => deleteDoc(m.ref)));

    // 4. Delete personal calls & global call participation
    const personalCallsSnap = await getDocs(query(collection(db, "personal-calls"), where("participants", "array-contains", uid)));
    await Promise.all(personalCallsSnap.docs.map(c => deleteDoc(c.ref)));

    const globalCallRef = doc(db, "global-calls", "campus_global_conference_room");
    const globalCallSnap = await getDoc(globalCallRef);
    if (globalCallSnap.exists()) {
      const callData = globalCallSnap.data();
      if (callData.hostId === uid) {
        await deleteDoc(globalCallRef);
      } else if ((callData.participants || []).includes(uid)) {
        const updatedParts = (callData.participants || []).filter(id => id !== uid);
        if (updatedParts.length === 0) await deleteDoc(globalCallRef);
        else await updateDoc(globalCallRef, { participants: updatedParts });
      }
    }
  };

  // 7.3 Block User: wipe all profile/post/chat data, keep ONLY 3 fields (name, photo, contact) in blocked_users
  const handleBlockUser = async (userObj) => {
    const targetId = userObj.id || userObj.uid;
    if (!targetId) return;

    if (!window.confirm(`Block "${userObj.name || 'this user'}"? This will immediately log them out, delete all their profile/post/chat data, and prevent them from re-registering with their email/phone.`)) {
      return;
    }

    try {
      const contactValue = (userObj.email || userObj.phone || '').toLowerCase().trim();
      if (contactValue) {
        await addDoc(collection(db, "blocked_users"), {
          name: userObj.name || 'Blocked User',
          photo: userObj.photo || '',
          contact: contactValue
        });
      }

      await wipeAllDataForUser(targetId);
      await deleteDoc(doc(db, "users", targetId));

      if (activeChatListenerRef.current) {
        activeChatListenerRef.current();
        activeChatListenerRef.current = null;
      }
      setSelectedChatMessages([]);
      setActiveChatInfo(null);

      alert("🚫 User blocked and all their data has been wiped.");
    } catch (err) {
      console.error("Error blocking user:", err);
      alert("❌ Error blocking user: " + err.message);
    }
  };

  // 7.4 Unblock and Delete: permanently delete the 3 saved fields from blocked_users
  const handleUnblockAndDelete = async (blockedDoc) => {
    if (!window.confirm(`Unblock and delete "${blockedDoc.name || blockedDoc.contact}"? Their saved record will be completely wiped so they can register again.`)) {
      return;
    }
    try {
      await deleteDoc(doc(db, "blocked_users", blockedDoc.id));
      alert("✅ User unblocked and permanently removed from block list.");
    } catch (err) {
      alert("❌ Failed to unblock: " + err.message);
    }
  };

  const handleAdminDeleteRoom = (e, roomId, lastActiveTime) => {
    e.stopPropagation();
    if (window.confirm("Hide this chat from list?")) {
      const updatedHidden = [...hiddenRooms, { id: roomId, deleteAtTimestamp: lastActiveTime || Date.now() }];
      setHiddenRooms(updatedHidden);
      localStorage.setItem('admin_hidden_rooms', JSON.stringify(updatedHidden));
      setSelectedChatMessages([]);
      setActiveChatInfo(null);
    }
  };

  const fallbackAvatar = (name) => `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(name || 'Student')}`;

  const viewPrivateConversation = (roomId) => {
    if (!roomId || !rawDbUsers) return;
    if (activeChatListenerRef.current) {
      activeChatListenerRef.current();
      activeChatListenerRef.current = null;
    }

    const uids = roomId.split("_");
    const firstUid = uids[0] || "";
    const secondUid = uids[1] || "";

    const foundUser1 = rawDbUsers.find(u => String(u.id) === firstUid || String(u.uid) === firstUid);
    const foundUser2 = rawDbUsers.find(u => String(u.id) === secondUid || String(u.uid) === secondUid);

    setActiveChatInfo({
      roomId,
      user1: { uid: firstUid, name: foundUser1 ? foundUser1.name : `Student (${firstUid.substring(0, 4)})`, photo: foundUser1?.photo || '' },
      user2: { uid: secondUid, name: foundUser2 ? foundUser2.name : `Student (${secondUid.substring(0, 4)})`, photo: foundUser2?.photo || '' },
    });

    const qMsg = collection(db, "personal-rooms", roomId, "messages");
    activeChatListenerRef.current = onSnapshot(qMsg, (snapshot) => {
      const msgs = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
      msgs.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      setSelectedChatMessages(msgs);
    }, (error) => {
      console.error("Messages Loading Error:", error);
    });
  };

  if (dataLoading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '70vh', fontSize: '15px', color: 'var(--fb-text)' }}>
        ⚙️ Loading Admin Panel...
      </div>
    );
  }

  return (
    <div className="admin-panel-wrapper" style={{ padding: '12px', maxWidth: '850px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '14px', minHeight: '85vh' }}>
      <style>{`
        .admin-panel-wrapper { background-color: var(--fb-bg, #f0f2f5); color: var(--fb-text, #1c1e21); }
        .admin-section-box { background: var(--fb-card, #ffffff); border: 1px solid var(--fb-card-border-subtle, #ccd0d5); border-radius: 8px; box-shadow: 0 1px 2px rgba(0,0,0,0.06); }
        .admin-list-row-active { background: var(--fb-hover, #f0f2f5); border: 1px solid var(--fb-card-border-subtle, #ccd0d5); color: var(--fb-text, #1c1e21); }
        .admin-chat-room-btn { background: var(--fb-hover, #f0f2f5); border: 1px solid var(--fb-card-border-subtle, #ccd0d5); color: var(--fb-text, #1c1e21); transition: background 0.15s; }
        .admin-chat-box-viewer { border: 1px solid var(--fb-card-border-subtle, #ccd0d5); background: var(--fb-bg, #f0f2f5); }
        .admin-msg-bubble { max-width: 78%; padding: 8px 12px; border-radius: 16px; font-size: 13px; word-break: break-word; line-height: 1.4; }
        .admin-msg-bubble.left { background: var(--fb-chat-them, #e4e6eb); color: var(--fb-text, #1c1e21); border-bottom-left-radius: 4px; }
        .admin-msg-bubble.right { background: var(--fb-chat-me, #0084ff); color: #fff; border-bottom-right-radius: 4px; }
        @media (max-width: 640px) {
          .admin-panel-wrapper { padding: 8px; gap: 10px; }
          .admin-two-col { flex-direction: column !important; }
          .admin-two-col > div { min-width: 0 !important; width: 100% !important; }
        }
      `}</style>

      {/* 3-Tab Admin Navigation */}
      <div className="admin-section-box" style={{ display: 'flex', padding: '6px', gap: '6px' }}>
        {[
          { key: 'users', label: `👥 All Users (${allUsers.length})` },
          { key: 'blocked', label: `🚫 Blocked (${blockedUsers.length})` },
          { key: 'chats', label: `💬 Live Chats` },
        ].map(tab => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            style={{
              flex: 1,
              padding: '10px 6px',
              border: 'none',
              borderRadius: '6px',
              cursor: 'pointer',
              fontSize: '12px',
              fontWeight: '700',
              backgroundColor: activeTab === tab.key ? 'var(--fb-blue)' : 'var(--fb-hover)',
              color: activeTab === tab.key ? '#ffffff' : 'var(--fb-text)'
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab 1: All Users (সবার আইডি) */}
      {activeTab === 'users' && (
        <div className="admin-section-box" style={{ padding: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', borderBottom: '1px solid var(--fb-divider)', paddingBottom: '8px' }}>
            <h3 style={{ margin: 0, fontSize: '15px' }}>All Users — সবার আইডি ({allUsers.length})</h3>
          </div>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, maxHeight: '65vh', overflowY: 'auto' }}>
            {allUsers.map(user => {
              const activeDocId = user.id || user.uid;
              const dicebearBackupActive = fallbackAvatar(user.name);
              const photo = (user.photo && user.photo.trim() !== "") ? user.photo : dicebearBackupActive;
              return (
                <li key={activeDocId} className="admin-list-row-active" style={{ marginBottom: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', borderRadius: '6px' }}>
                  <span style={{ fontSize: '14px', display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: 1 }}>
                    <img
                      src={photo}
                      alt="Member"
                      onClick={() => setExpandedPhoto(photo)}
                      style={{
                        width: '38px', height: '38px', borderRadius: '50%', objectFit: 'cover',
                        border: user.role === "admin" ? '2px solid #ffb300' : '2px solid var(--fb-blue)',
                        cursor: 'zoom-in', flexShrink: 0
                      }}
                      onError={(e) => { e.target.onerror = null; e.target.src = dicebearBackupActive; }}
                    />
                    <div style={{ minWidth: 0, cursor: 'pointer' }} onClick={() => navigate(`/profile/${activeDocId}`)}>
                      <strong style={{ fontSize: '13px', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {user.name || 'No Name'} {user.role === "admin" && '👑'}
                      </strong>
                      <span style={{ color: 'var(--fb-text-secondary)', fontSize: '11px', display: 'block' }}>
                        {user.role === "admin" ? "Campus Admin" : `${user.email || user.phone || ''} · Dept: ${user.dept || 'N/A'}`}
                      </span>
                    </div>
                  </span>
                  {user.role !== "admin" && (
                    <button
                      onClick={() => handleBlockUser(user)}
                      style={{ background: '#fa3e3e', color: 'white', border: 'none', padding: '6px 14px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: 'bold', flexShrink: 0, marginLeft: '8px' }}
                    >
                      Block
                    </button>
                  )}
                </li>
              );
            })}
            {allUsers.length === 0 && <p style={{ color: 'var(--fb-text-secondary)', textAlign: 'center', margin: '16px 0', fontSize: '13px' }}>No active users found.</p>}
          </ul>
        </div>
      )}

      {/* Tab 2: Blocked Users (ব্লক কৃত আইডি) */}
      {activeTab === 'blocked' && (
        <div className="admin-section-box" style={{ padding: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', borderBottom: '1px solid var(--fb-divider)', paddingBottom: '8px' }}>
            <h3 style={{ margin: 0, fontSize: '15px' }}>Blocked Users — ব্লক কৃত আইডি ({blockedUsers.length})</h3>
          </div>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, maxHeight: '65vh', overflowY: 'auto' }}>
            {blockedUsers.map(bUser => {
              const avatar = (bUser.photo && bUser.photo.trim() !== '') ? bUser.photo : fallbackAvatar(bUser.name);
              return (
                <li key={bUser.id} className="admin-list-row-active" style={{ marginBottom: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', borderRadius: '6px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: 1 }}>
                    <img
                      src={avatar}
                      alt=""
                      onClick={() => setExpandedPhoto(avatar)}
                      style={{ width: '38px', height: '38px', borderRadius: '50%', objectFit: 'cover', border: '2px solid #fa3e3e', flexShrink: 0, cursor: 'zoom-in' }}
                      onError={(e) => { e.target.onerror = null; e.target.src = fallbackAvatar(bUser.name); }}
                    />
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ fontSize: '13px', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {bUser.name || 'Blocked User'}
                      </strong>
                      <span style={{ color: 'var(--fb-text-secondary)', fontSize: '11px', wordBreak: 'break-all' }}>
                        {bUser.contact}
                      </span>
                    </div>
                  </div>
                  <button
                    onClick={() => handleUnblockAndDelete(bUser)}
                    style={{ background: '#28a745', color: 'white', border: 'none', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold', flexShrink: 0, marginLeft: '8px' }}
                  >
                    Unblock and Delete
                  </button>
                </li>
              );
            })}
            {blockedUsers.length === 0 && (
              <p style={{ color: 'var(--fb-text-secondary)', textAlign: 'center', margin: '16px 0', fontSize: '13px' }}>
                No blocked users.
              </p>
            )}
          </ul>
        </div>
      )}

      {/* Tab 3: Live Chat Viewer (সবার চ্যাট) */}
      {activeTab === 'chats' && (
        <div className="admin-two-col" style={{ display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
          <div className="admin-section-box" style={{ padding: '14px', flex: '1', minWidth: '260px' }}>
            <h3 style={{ margin: '0 0 4px 0', fontSize: '15px' }}>Active Student Chats 🔐</h3>
            <p style={{ fontSize: '11px', color: 'var(--fb-text-secondary)', marginBottom: '12px' }}>Tap a room to inspect live conversations.</p>
            <div style={{ maxHeight: '400px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {allPrivateChats.map(chat => {
                if (!chat.id || !chat.id.includes('_')) return null;
                const uids = chat.id.split("_");
                const firstUid = uids[0] || "";
                const secondUid = uids[1] || "";
                const isHidden = hiddenRooms.some(h => h.id === chat.id && (chat.lastActive || 0) <= h.deleteAtTimestamp);
                if (isHidden) return null;
                const foundUser1 = rawDbUsers.find(u => String(u.id) === firstUid || String(u.uid) === firstUid);
                const foundUser2 = rawDbUsers.find(u => String(u.id) === secondUid || String(u.uid) === secondUid);
                const s1 = foundUser1 ? foundUser1.name : `Student (${firstUid.substring(0, 4)})`;
                const s2 = foundUser2 ? foundUser2.name : `Student (${secondUid.substring(0, 4)})`;
                const p1 = (foundUser1?.photo && foundUser1.photo.trim() !== '') ? foundUser1.photo : fallbackAvatar(s1);
                const p2 = (foundUser2?.photo && foundUser2.photo.trim() !== '') ? foundUser2.photo : fallbackAvatar(s2);
                return (
                  <div key={chat.id} className="admin-chat-room-btn" onClick={() => viewPrivateConversation(chat.id)} style={{ padding: '10px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: 'bold', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                    <span style={{ flex: 1, textAlign: 'left', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      <img src={p1} alt="" onClick={(e) => { e.stopPropagation(); navigate(`/profile/${firstUid}`); }} style={{ width: '22px', height: '22px', borderRadius: '50%', objectFit: 'cover' }} />
                      <span>{s1} ⇆ {s2}</span>
                      <img src={p2} alt="" onClick={(e) => { e.stopPropagation(); navigate(`/profile/${secondUid}`); }} style={{ width: '22px', height: '22px', borderRadius: '50%', objectFit: 'cover' }} />
                    </span>
                    <button onClick={(e) => handleAdminDeleteRoom(e, chat.id, chat.lastActive)} style={{ background: '#fa3e3e', color: 'white', border: 'none', padding: '4px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold', flexShrink: 0 }}>Hide</button>
                  </div>
                );
              })}
              {allPrivateChats.length === 0 && <p style={{ color: 'var(--fb-text-secondary)', textAlign: 'center', marginTop: '20px', fontSize: '12px' }}>No private chats started yet.</p>}
            </div>
          </div>

          <div className="admin-section-box" style={{ padding: '14px', flex: '1.4', minWidth: '280px' }}>
            <h3 style={{ margin: '0 0 10px 0', fontSize: '15px' }}>Live Chat Monitor</h3>
            {activeChatInfo && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', marginBottom: '10px', flexWrap: 'wrap', background: 'var(--fb-hover)', padding: '6px 10px', borderRadius: '6px' }}>
                <img src={(activeChatInfo.user1.photo && activeChatInfo.user1.photo.trim() !== '') ? activeChatInfo.user1.photo : fallbackAvatar(activeChatInfo.user1.name)} alt="" style={{ width: '24px', height: '24px', borderRadius: '50%', objectFit: 'cover' }} />
                <span style={{ fontSize: '12px', fontWeight: 'bold' }}>{activeChatInfo.user1.name}</span>
                <span style={{ color: 'var(--fb-text-secondary)', fontSize: '12px' }}>⇆</span>
                <span style={{ fontSize: '12px', fontWeight: 'bold' }}>{activeChatInfo.user2.name}</span>
                <img src={(activeChatInfo.user2.photo && activeChatInfo.user2.photo.trim() !== '') ? activeChatInfo.user2.photo : fallbackAvatar(activeChatInfo.user2.name)} alt="" style={{ width: '24px', height: '24px', borderRadius: '50%', objectFit: 'cover' }} />
              </div>
            )}

            <div className="admin-chat-box-viewer" style={{ height: '380px', overflowY: 'auto', padding: '12px', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {activeChatInfo && selectedChatMessages.map((msg, idx) => {
                const isUser1 = msg.senderId === activeChatInfo.user1.uid;
                const senderInfo = isUser1 ? activeChatInfo.user1 : activeChatInfo.user2;
                return (
                  <div key={msg.id || idx} style={{ display: 'flex', flexDirection: isUser1 ? 'row' : 'row-reverse', alignItems: 'flex-end', gap: '8px' }}>
                    <img src={(senderInfo.photo && senderInfo.photo.trim() !== '') ? senderInfo.photo : fallbackAvatar(senderInfo.name)} alt="" style={{ width: '24px', height: '24px', borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }} />
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: isUser1 ? 'flex-start' : 'flex-end', maxWidth: '80%' }}>
                      <small style={{ color: 'var(--fb-text-secondary)', fontSize: '10px', marginBottom: '2px' }}>
                        {senderInfo.name} · {timeAgo(msg.createdAt)}
                      </small>
                      <div className={`admin-msg-bubble ${isUser1 ? 'left' : 'right'}`}>
                        {msg.isDeleted && <span style={{ fontSize: '10px', fontStyle: 'italic', opacity: 0.8, display: 'block', marginBottom: '3px' }}>🚫 deleted by user</span>}
                        {msg.fileUrl && msg.fileType === 'image' && (
                          <img src={msg.fileUrl} alt="" onClick={() => setExpandedPhoto(msg.fileUrl)} style={{ maxWidth: '180px', borderRadius: '6px', display: 'block', marginBottom: msg.text ? '4px' : 0, cursor: 'zoom-in' }} />
                        )}
                        {msg.fileUrl && msg.fileType === 'video' && (
                          <video src={msg.fileUrl} controls style={{ maxWidth: '180px', borderRadius: '6px', display: 'block', marginBottom: msg.text ? '4px' : 0 }} />
                        )}
                        {msg.fileUrl && msg.fileType === 'audio' && (
                          <AdminAudioPlayer src={msg.fileUrl} />
                        )}
                        {msg.text && <span>{msg.text}</span>}
                        {msg.isEdited && <span style={{ fontSize: '10px', opacity: 0.7, marginLeft: '5px', fontStyle: 'italic' }}>(edited)</span>}
                      </div>
                    </div>
                  </div>
                );
              })}
              {(!activeChatInfo || selectedChatMessages.length === 0) && (
                <p style={{ color: 'var(--fb-text-secondary)', textAlign: 'center', marginTop: '110px', fontSize: '12px' }}>
                  Select a chat from the left to view messages.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Enlarged photo modal */}
      {expandedPhoto && (
        <div
          onClick={() => setExpandedPhoto(null)}
          style={{
            position: 'fixed', top: 0, left: 0, width: '100%', height: '100%',
            backgroundColor: 'rgba(0,0,0,0.85)', zIndex: 3000,
            display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out'
          }}
        >
          <img src={expandedPhoto} alt="Enlarged" style={{ maxWidth: '90%', maxHeight: '90%', objectFit: 'contain', borderRadius: '8px' }} onClick={(e) => e.stopPropagation()} />
          <button
            onClick={() => setExpandedPhoto(null)}
            style={{
              position: 'absolute', top: '20px', right: '20px',
              background: 'rgba(255,255,255,0.15)', border: 'none', color: '#fff',
              fontSize: '20px', width: '40px', height: '40px', borderRadius: '50%',
              cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center'
            }}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
