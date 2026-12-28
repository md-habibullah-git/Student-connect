// File Name: src/pages/Profile.jsx
import React, { useState, useEffect, useRef } from 'react';
import { db, auth } from '../firebase';
import { collection, onSnapshot, query, where, deleteDoc, doc, getDocs } from 'firebase/firestore';
import { useParams, useNavigate } from 'react-router-dom';
import IDCard from '../components/IDCard';
import { deleteMediaFromCloudinary } from '../utils/cloudinary';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const toMillis = (createdAt) => {
  if (!createdAt) return 0;
  if (typeof createdAt === 'number') return createdAt;
  if (typeof createdAt === 'string') return new Date(createdAt).getTime() || 0;
  if (typeof createdAt.toMillis === 'function') return createdAt.toMillis();
  if (createdAt.seconds) return createdAt.seconds * 1000;
  return 0;
};

const getCurrentSessionIdentity = () => {
  let verifiedSession = null;
  try {
    const raw = window.localStorage.getItem('sc_verified_session');
    if (raw) verifiedSession = JSON.parse(raw);
  } catch { /* ignore */ }
  const uid = verifiedSession?.uid || auth.currentUser?.uid || '';
  const email = (verifiedSession?.email || auth.currentUser?.email || '').toLowerCase().trim();
  return { uid, email };
};

export default function Profile({ isAdmin = false, showAll = false }) {
  const { userId } = useParams();
  const navigate = useNavigate();
  const [profiles, setProfiles] = useState([]);
  const [userPostsMap, setUserPostsMap] = useState({});
  const [loading, setLoading] = useState(true);
  const [show3DCardMap, setShow3DCardMap] = useState({});

  // Lightbox with scroll lock & zoom
  const [lightboxPhoto, setLightboxPhoto] = useState(null);
  const [zoomScale, setZoomScale] = useState(1);
  const pinchStartDistRef = useRef(null);
  const pinchStartScaleRef = useRef(1);

  useEffect(() => {
    if (lightboxPhoto) {
      document.body.style.overflow = 'hidden';
      setZoomScale(1);
    } else {
      document.body.style.overflow = 'auto';
      setZoomScale(1);
    }
    return () => {
      document.body.style.overflow = 'auto';
    };
  }, [lightboxPhoto]);

  useEffect(() => {
    const usersRef = collection(db, "users");
    const unsubscribe = onSnapshot(usersRef, (snapshot) => {
      const allData = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
      const activeProfiles = allData.filter(user => {
        const isBlocked = user.blocked === true || user.approved === "deleted";
        const isRemovedName = user.name === "Removed User";
        return !isBlocked && !isRemovedName;
      });

      if (userId) {
        const searchKey = decodeURIComponent(userId).toLowerCase().trim();
        const matched = activeProfiles.filter(p => {
          const docId = String(p.id || '').toLowerCase().trim();
          const userUid = String(p.uid || '').toLowerCase().trim();
          const userName = String(p.name || '').toLowerCase().trim();
          const idNoField = String(p.idNo || '').toLowerCase().trim();
          return docId.includes(searchKey) ||
            userUid.includes(searchKey) ||
            userName.includes(searchKey) ||
            idNoField.includes(searchKey);
        });
        setProfiles(matched);
      } else if (showAll) {
        setProfiles(activeProfiles);
      } else {
        // Default Personal Profile & Posts tab (#/profile) shows ONLY the currently logged-in user's profile
        const { uid: myUid, email: myEmail } = getCurrentSessionIdentity();
        const myProfile = activeProfiles.filter(p => {
          const pEmail = String(p.email || '').toLowerCase().trim();
          return (myUid && (p.id === myUid || p.uid === myUid)) || (myEmail && pEmail === myEmail);
        });
        setProfiles(myProfile.slice(0, 1));
      }
      setLoading(false);
    }, (error) => {
      console.error("Profile Sync Error:", error);
      setLoading(false);
    });

    return () => unsubscribe();
  }, [userId, showAll]);

  // Listen to posts from the last 7 days for displayed profiles
  useEffect(() => {
    const { uid: myUid, email: myEmail } = getCurrentSessionIdentity();
    const q = (!userId && !showAll && myUid)
      ? query(collection(db, "posts"), where("userId", "==", myUid))
      : query(collection(db, "posts"));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const cutoff = Date.now() - SEVEN_DAYS_MS;
      const map = {};
      snapshot.docs.forEach(d => {
        const data = { id: d.id, ...d.data() };
        const ms = toMillis(data.createdAt);
        if (ms > 0 && ms < cutoff) return;
        const ownerId = data.userId || data.authorUid || data.uid;
        if (!ownerId) return;
        if (!userId && !showAll) {
          const postEmail = String(data.authorEmail || data.userEmail || data.email || '').toLowerCase().trim();
          const matchesMe = (myUid && ownerId === myUid) || (myEmail && postEmail === myEmail);
          if (!matchesMe) return;
        }
        if (!map[ownerId]) map[ownerId] = [];
        map[ownerId].push(data);
      });
      Object.keys(map).forEach(uid => {
        map[uid].sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
      });
      setUserPostsMap(map);
    });
    return () => unsubscribe();
  }, [userId, showAll]);

  const handleCopyProfileLink = (targetId) => {
    const shareUrl = `${window.location.origin}${window.location.pathname}#/profile/${targetId}`;
    navigator.clipboard.writeText(shareUrl)
      .then(() => alert("📋 ID card profile link copied to clipboard!"))
      .catch((err) => console.error("Link copy failed: ", err));
  };

  const toggle3DCard = (id) => {
    setShow3DCardMap(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const handleDeleteUserPost = async (post) => {
    if (!window.confirm("Delete this post?")) return;
    try {
      if (post.mediaPublicId) {
        const snap = await getDocs(query(collection(db, "posts"), where("mediaPublicId", "==", post.mediaPublicId)));
        const otherRefs = snap.docs.filter(d => d.id !== post.id);
        if (otherRefs.length === 0) {
          await deleteMediaFromCloudinary(post.mediaPublicId, post.mediaResourceType);
        }
      }
      await deleteDoc(doc(db, "posts", post.id));
    } catch (err) {
      console.error("Delete post failed:", err);
    }
  };

  const handleTouchStart = (e) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartDistRef.current = Math.hypot(dx, dy);
      pinchStartScaleRef.current = zoomScale;
    }
  };

  const handleTouchMove = (e) => {
    if (e.touches.length === 2 && pinchStartDistRef.current) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const nextScale = Math.min(4, Math.max(1, pinchStartScaleRef.current * (dist / pinchStartDistRef.current)));
      setZoomScale(nextScale);
    }
  };

  const handleTouchEnd = () => {
    pinchStartDistRef.current = null;
  };

  const fallbackAvatar = (name) => `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(name || 'Student')}`;

  if (loading) {
    return (
      <div style={{
        display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center',
        height: '70vh', color: 'var(--fb-blue)', fontSize: '15px', fontWeight: 'bold', gap: '8px'
      }}>
        <div>🪪 Loading Student Profiles...</div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: '600px', margin: '0 auto', paddingBottom: '30px' }}>

      {profiles.map(user => {
        const { uid: myUid, email: myEmail } = getCurrentSessionIdentity();
        const userEmail = String(user.email || '').toLowerCase().trim();
        const isCurrentUser =
          (myUid && (myUid === user.id || myUid === user.uid)) ||
          (myEmail && userEmail === myEmail);
        const profileUniqueId = user.uid || user.id || '';
        const userPhotoUrl = user.photo && user.photo.trim() !== '' ? user.photo : fallbackAvatar(user.name);
        const isShowing3D = Boolean(show3DCardMap[user.id]);
        const userPosts = userPostsMap[profileUniqueId] || userPostsMap[user.id] || [];

        return (
          <div key={user.id}>
            <div className="fb-lite-card" style={{ overflow: 'hidden', marginBottom: '14px' }}>

              {/* Cover Banner */}
              <div style={{
                height: '110px',
                background: 'linear-gradient(135deg, #1877f2 0%, #0056b3 100%)',
                position: 'relative'
              }}>
                <div style={{
                  position: 'absolute', top: '10px', right: '12px',
                  backgroundColor: 'rgba(0,0,0,0.3)', color: '#ffffff',
                  padding: '3px 8px', borderRadius: '12px', fontSize: '11px', fontWeight: 'bold'
                }}>
                  🎓 StudentConnect Verified
                </div>
              </div>

              {/* Profile Picture & Identity Block */}
              <div style={{
                padding: '0 16px 14px 16px', position: 'relative',
                display: 'flex', flexDirection: 'column', alignItems: 'center',
                textAlign: 'center', marginTop: '-50px'
              }}>
                <div style={{ position: 'relative' }}>
                  <img
                    src={userPhotoUrl}
                    alt={user.name || "Student"}
                    className="fb-avatar"
                    onClick={() => setLightboxPhoto(userPhotoUrl)}
                    title="Tap to view full photo"
                    style={{
                      width: '96px', height: '96px', border: '3px solid var(--fb-card)',
                      boxShadow: '0 2px 8px rgba(0,0,0,0.15)', backgroundColor: 'var(--fb-card)', cursor: 'pointer'
                    }}
                    onError={(e) => { e.target.onerror = null; e.target.src = fallbackAvatar(user.name); }}
                  />
                </div>

                <h2 style={{ margin: '8px 0 2px 0', fontSize: '20px', fontWeight: '700', color: 'var(--fb-text)' }}>
                  {user.name}
                </h2>

                {user.fatherName && (
                  <div style={{ fontSize: '12px', color: 'var(--fb-text-secondary)', marginBottom: '4px' }}>
                    Father: {user.fatherName}
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '12px' }}>
                  <span style={{
                    backgroundColor: 'var(--fb-blue-light)', color: 'var(--fb-blue)',
                    padding: '2px 8px', borderRadius: '12px', fontSize: '11px',
                    fontWeight: '700', textTransform: 'uppercase'
                  }}>
                    {String(user.role || 'Student').toUpperCase()}
                  </span>
                  <span style={{ fontSize: '12px', color: 'var(--fb-text-secondary)' }}>
                    ID: <strong>{user.idNo || 'STU-PENDING'}</strong>
                  </span>
                </div>

                {/* Single-Row Action Buttons */}
                <div style={{
                  display: 'flex', gap: '6px', width: '100%',
                  justifyContent: 'center', flexWrap: 'nowrap', alignItems: 'center', marginBottom: '16px'
                }}>
                  <button
                    onClick={() => {
                      if (isCurrentUser) navigate('/messenger');
                      else navigate(`/chat/${profileUniqueId}/${encodeURIComponent(user.name || 'Student')}`);
                    }}
                    className="fb-lite-btn fb-lite-btn-primary"
                    style={{ flex: 1, minWidth: 0, padding: '8px 6px', fontSize: '12px', whiteSpace: 'nowrap' }}
                  >
                    <span>💬</span> {isCurrentUser ? "My Messages" : "Message"}
                  </button>

                  <button
                    onClick={() => toggle3DCard(user.id)}
                    className="fb-lite-btn fb-lite-btn-secondary"
                    style={{ flex: 1, minWidth: 0, padding: '8px 6px', fontSize: '12px', whiteSpace: 'nowrap' }}
                  >
                    <span>🪪</span> {isShowing3D ? "Hide 3D Card" : "3D Flip ID Card"}
                  </button>

                  <button
                    onClick={() => handleCopyProfileLink(profileUniqueId)}
                    className="fb-lite-btn fb-lite-btn-secondary"
                    title="Copy Profile Link"
                    style={{ padding: '7px 9px', fontSize: '11px', flexShrink: 0, whiteSpace: 'nowrap' }}
                  >
                    <span>🔗</span> Copy Link
                  </button>
                </div>

                {/* 3D Flip Card View (Always at Top when shown) */}
                {isShowing3D && (
                  <div style={{ width: '100%', marginBottom: '16px', display: 'flex', justifyContent: 'center' }}>
                    <IDCard userData={user} />
                  </div>
                )}

                {/* Student & Academic Info (only on All Profiles view, trimmed on Personal Profile/Posts tab) */}
                {showAll && (
                  <div style={{
                    width: '100%', textAlign: 'left', backgroundColor: 'var(--fb-hover)',
                    borderRadius: '8px', padding: '12px 14px', border: '1px solid var(--fb-card-border-subtle)'
                  }}>
                    <strong style={{ display: 'block', fontSize: '14px', marginBottom: '10px', color: 'var(--fb-text)' }}>
                      Student & Academic Info
                    </strong>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      {[
                        { icon: "🏛️", label: "College / University", value: user.collegeName || user.institute || 'N/A' },
                        { icon: "🏢", label: "Department", value: user.dept || 'N/A' },
                        { icon: "📚", label: "Class / Year", value: user.studentClass || 'N/A' },
                        { icon: "🎓", label: "Session / Batch", value: user.batch || user.session || 'N/A' },
                        { icon: "🩸", label: "Blood Group", value: user.bloodGroup || user.blood || 'N/A', isBlood: true },
                        { icon: "📞", label: "Phone", value: user.phone || user.mobile || 'N/A' },
                        { icon: "✉️", label: "Email", value: user.email || 'N/A' }
                      ].map((field, idx) => (
                        <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px' }}>
                          <span style={{ fontSize: '15px', width: '20px' }}>{field.icon}</span>
                          <span style={{ color: 'var(--fb-text-secondary)', width: '130px' }}>{field.label}:</span>
                          <strong style={{ color: field.isBlood ? 'var(--fb-red)' : 'var(--fb-text)', wordBreak: 'break-all', flex: 1 }}>
                            {field.value}
                          </strong>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              </div>
            </div>

            {/* ── User's Posts & Shared Posts (Last 7 Days, shown on Personal Profile/Posts tab) ── */}
            {!showAll && (
              <div className="fb-lite-card" style={{ padding: '12px 14px', marginBottom: '14px' }}>
              <strong style={{ display: 'block', fontSize: '14px', color: 'var(--fb-text)', marginBottom: '10px' }}>
                📰 {user.name?.split(' ')[0]}'s Posts (Last 7 Days · {userPosts.length})
              </strong>
              {userPosts.length === 0 ? (
                <p style={{ fontSize: '13px', color: 'var(--fb-text-secondary)', textAlign: 'center', margin: '14px 0' }}>
                  No posts in the last 7 days.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {userPosts.map(post => {
                    const isAudio = post.mediaKind === 'audio' || /\.(mp3|wav|ogg|m4a|aac)(\?|$)/i.test(post.mediaUrl || '');
                    const isVideo = !isAudio && (post.mediaKind === 'video' || post.mediaResourceType === 'video' || (post.mediaUrl || '').includes('/video/'));
                    const canDelete = isCurrentUser || isAdmin;
                    return (
                      <div
                        key={post.id}
                        style={{
                          backgroundColor: 'var(--fb-hover)', borderRadius: '8px',
                          border: '1px solid var(--fb-card-border-subtle)', overflow: 'hidden'
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px' }}>
                          <div style={{ fontSize: '12px', color: 'var(--fb-text-secondary)' }}>
                            <strong style={{ color: 'var(--fb-text)' }}>{user.name}</strong>
                            {post.sharedFromName && <span> shared {post.sharedFromName}'s post</span>}
                            <span> · {new Date(toMillis(post.createdAt)).toLocaleDateString()}</span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <button
                              type="button"
                              onClick={() => navigate(`/post/${post.id}`)}
                              style={{ background: 'none', border: 'none', color: 'var(--fb-blue)', fontSize: '11px', fontWeight: '600', cursor: 'pointer' }}
                            >
                              Open
                            </button>
                            {canDelete && (
                              <button
                                type="button"
                                onClick={() => handleDeleteUserPost(post)}
                                style={{ background: 'none', border: 'none', color: '#fa383e', fontSize: '12px', cursor: 'pointer', fontWeight: 'bold' }}
                                title="Delete post"
                              >
                                ✕
                              </button>
                            )}
                          </div>
                        </div>

                        {post.text && (
                          <p style={{ margin: '0 12px 8px 12px', fontSize: '13px', color: 'var(--fb-text)', whiteSpace: 'pre-wrap' }}>
                            {post.text}
                          </p>
                        )}

                        {post.mediaUrl && (
                          <div style={{ backgroundColor: isAudio ? 'transparent' : '#000', padding: isAudio ? '0 12px 10px 12px' : 0 }}>
                            {isAudio ? (
                              <audio src={post.mediaUrl} controls style={{ width: '100%' }} />
                            ) : isVideo ? (
                              <video src={post.mediaUrl} controls playsInline style={{ width: '100%', maxHeight: '320px', display: 'block' }} />
                            ) : (
                              <img
                                src={post.mediaUrl}
                                alt="Post media"
                                onClick={() => setLightboxPhoto(post.mediaUrl)}
                                style={{ width: '100%', maxHeight: '360px', objectFit: 'contain', display: 'block', cursor: 'zoom-in' }}
                              />
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            )}
          </div>
        );
      })}

      {profiles.length === 0 && (
        <div className="fb-lite-card" style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--fb-text-secondary)' }}>
          <div style={{ fontSize: '32px', marginBottom: '8px' }}>🪪</div>
          <strong>No matching student profiles found</strong>
          <p style={{ fontSize: '13px', marginTop: '4px' }}>Try searching with a different name or student ID.</p>
        </div>
      )}

      {/* Fullscreen Profile Picture Lightbox with Scroll Lock, Pinch & Zoom Controls */}
      {lightboxPhoto && (
        <div
          onClick={() => setLightboxPhoto(null)}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.92)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            zIndex: 9999, cursor: zoomScale > 1 ? 'grab' : 'zoom-out',
            padding: '16px', overflow: 'hidden', touchAction: 'none'
          }}
        >
          <img
            src={lightboxPhoto}
            alt="Profile Fullscreen"
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              e.stopPropagation();
              setZoomScale(prev => (prev > 1 ? 1 : 2));
            }}
            style={{
              maxWidth: '94vw', maxHeight: '86vh', borderRadius: '10px',
              objectFit: 'contain', boxShadow: '0 8px 32px rgba(0,0,0,0.6)',
              transform: `scale(${zoomScale})`, transition: 'transform 0.15s ease',
              userSelect: 'none'
            }}
          />

          {/* Zoom Controls */}
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'absolute', bottom: '24px', left: '50%', transform: 'translateX(-50%)',
              display: 'flex', alignItems: 'center', gap: '10px',
              background: 'rgba(30,30,35,0.85)', padding: '6px 14px', borderRadius: '24px',
              backdropFilter: 'blur(8px)'
            }}
          >
            <button
              type="button"
              onClick={() => setZoomScale(z => Math.max(1, +(z - 0.5).toFixed(1)))}
              style={{ background: 'none', border: 'none', color: '#fff', fontSize: '18px', fontWeight: 'bold', cursor: 'pointer', padding: '2px 8px' }}
            >
              −
            </button>
            <button
              type="button"
              onClick={() => setZoomScale(1)}
              style={{ background: 'none', border: 'none', color: '#fff', fontSize: '12px', fontWeight: '700', cursor: 'pointer', minWidth: '38px' }}
            >
              {Math.round(zoomScale * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoomScale(z => Math.min(4, +(z + 0.5).toFixed(1)))}
              style={{ background: 'none', border: 'none', color: '#fff', fontSize: '18px', fontWeight: 'bold', cursor: 'pointer', padding: '2px 8px' }}
            >
              +
            </button>
          </div>

          <button
            type="button"
            onClick={() => setLightboxPhoto(null)}
            style={{
              position: 'absolute', top: '16px', right: '20px',
              background: 'rgba(255,255,255,0.18)', border: 'none', color: '#fff',
              fontSize: '20px', borderRadius: '50%', width: '36px', height: '36px',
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
