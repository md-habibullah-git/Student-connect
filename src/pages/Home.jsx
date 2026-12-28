// File Name: src/pages/Home.jsx

import React, { useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { db, getCurrentUid, getCurrentUser } from '../firebase';
import {
  collection, addDoc, query, onSnapshot, doc, updateDoc,
  arrayUnion, arrayRemove, deleteDoc, getDocs, writeBatch, where, setDoc
} from 'firebase/firestore';
import { FilePicker } from '@capawesome/capacitor-file-picker';
import {
  uploadMediaToCloudinary,
  deleteMediaFromCloudinary,
  getMediaDurationSeconds
} from '../utils/cloudinary';

const MAX_POST_MEDIA_BYTES = 100 * 1024 * 1024; // 100MB
const MAX_POST_DURATION_SEC = 5 * 60; // 5 minutes
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000; // Strictly 7 days

const toMillis = (createdAt) => {
  if (!createdAt) return 0;
  if (typeof createdAt === 'number') return createdAt;
  if (typeof createdAt === 'string') return new Date(createdAt).getTime() || 0;
  if (typeof createdAt.toMillis === 'function') return createdAt.toMillis();
  if (createdAt.seconds) return createdAt.seconds * 1000;
  return 0;
};

const formatPostTime = (createdAt) => {
  const ms = toMillis(createdAt);
  if (!ms) return '';
  const seconds = Math.floor((Date.now() - ms) / 1000);
  if (seconds < 60) return 'Just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
};

function PostAudioPlayer({ src }) {
  const audioRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);

  useEffect(() => {
    const audioEl = new Audio(src);
    audioEl.preload = 'metadata';
    audioRef.current = audioEl;

    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onEnded = () => { setIsPlaying(false); setCurrentTime(0); };
    const onLoaded = () => setDuration(audioEl.duration || 0);
    const onTimeUpdate = () => setCurrentTime(audioEl.currentTime || 0);

    audioEl.addEventListener('play', onPlay);
    audioEl.addEventListener('pause', onPause);
    audioEl.addEventListener('ended', onEnded);
    audioEl.addEventListener('loadedmetadata', onLoaded);
    audioEl.addEventListener('timeupdate', onTimeUpdate);

    return () => {
      audioEl.pause();
      audioEl.removeEventListener('play', onPlay);
      audioEl.removeEventListener('pause', onPause);
      audioEl.removeEventListener('ended', onEnded);
      audioEl.removeEventListener('loadedmetadata', onLoaded);
      audioEl.removeEventListener('timeupdate', onTimeUpdate);
      audioRef.current = null;
    };
  }, [src]);

  const togglePlay = () => {
    const audioEl = audioRef.current;
    if (!audioEl) return;
    if (isPlaying) audioEl.pause();
    else audioEl.play().catch(() => {});
  };

  const handleSeek = (e) => {
    const audioEl = audioRef.current;
    if (!audioEl || !duration) return;
    const newTime = Number(e.target.value);
    audioEl.currentTime = newTime;
    setCurrentTime(newTime);
  };

  const formatTime = (secs) => {
    if (!isFinite(secs) || secs < 0) return '0:00';
    return `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}`;
  };

  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: '10px', padding: '12px 14px',
      width: '100%', background: 'var(--fb-hover)', borderRadius: '8px', boxSizing: 'border-box'
    }}>
      <button
        type="button"
        onClick={togglePlay}
        style={{
          width: '36px', height: '36px', borderRadius: '50%', border: 'none', cursor: 'pointer',
          background: 'var(--fb-blue)', color: '#fff', display: 'flex', alignItems: 'center',
          justifyContent: 'center', flexShrink: 0, fontSize: '14px'
        }}
      >
        {isPlaying ? '⏸' : '▶'}
      </button>
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '2px' }}>
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={currentTime}
          onChange={handleSeek}
          style={{ width: '100%', accentColor: 'var(--fb-blue)', cursor: 'pointer' }}
        />
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: 'var(--fb-text-secondary)' }}>
          <span>🎵 Audio Post</span>
          <span>{formatTime(currentTime)} / {formatTime(duration)}</span>
        </div>
      </div>
    </div>
  );
}

export default function Home({ isAdmin }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { postId: targetPostId } = useParams();

  const [posts, setPosts] = useState([]);
  const [text, setText] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);
  const [isPosting, setIsPosting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [commentInput, setCommentInput] = useState({});
  const [showPostModal, setShowPostModal] = useState(false);
  const [expandedImage, setExpandedImage] = useState(null);
  const [fileInputKey, setFileInputKey] = useState(Date.now());

  // Reaction Picker (Long-press / Hover on Like)
  const [reactionPickerPostId, setReactionPickerPostId] = useState(null);
  const longPressTimerRef = useRef(null);
  const longPressTriggeredRef = useRef(false);

  // Comment Modal
  const [commentModalPostId, setCommentModalPostId] = useState(null);
  const modalCommentInputRef = useRef(null);

  // Reaction Viewer Modal (Screenshot 9)
  const [reactionModalPostId, setReactionModalPostId] = useState(null);
  const [reactionModalTab, setReactionModalTab] = useState('all'); // 'all' | 'like' | 'love' | 'wow'

  // Share Menu Modal (3 Options)
  const [shareMenuPost, setShareMenuPost] = useState(null);
  const [showMessengerShareList, setShowMessengerShareList] = useState(false);
  const [recentRooms, setRecentRooms] = useState([]);

  const lightboxHistoryPushed = useRef(false);
  const fileInputRef = useRef(null);

  const videoElementsRef = useRef({});
  const activeVideoIdRef = useRef(null);
  const globalMutedRef = useRef(true);
  const internalActionRef = useRef(false);

  const [editingComment, setEditingComment] = useState(null);
  const [usersCache, setUsersCache] = useState({});
  const [highlightedPostId, setHighlightedPostId] = useState(null);
  const hasScrolledRef = useRef(false);

  const currentUid = getCurrentUid() || 'guest';
  const currentUserPhoto = getCurrentUser()?.photoURL || usersCache[currentUid]?.photo || '';
  const currentUserName = usersCache[currentUid]?.name || getCurrentUser()?.displayName || 'Student';
  const SEEN_POSTS_KEY = `seenPosts_${currentUid}`;

  const [seenPosts] = useState(() => {
    try {
      const saved = localStorage.getItem(SEEN_POSTS_KEY);
      return saved ? JSON.parse(saved) : {};
    } catch { return {}; }
  });

  const seenPostsRef = useRef(seenPosts);
  const justPostedIdRef = useRef(null);

  useEffect(() => {
    seenPostsRef.current = seenPosts;
  }, [seenPosts]);

  const sortPosts = (postsList, seenMap, justPostedId) => {
    return [...postsList].sort((a, b) => {
      if (justPostedId) {
        if (a.id === justPostedId) return -1;
        if (b.id === justPostedId) return 1;
      }
      const aSeenAt = seenMap[a.id];
      const bSeenAt = seenMap[b.id];
      if (!aSeenAt && bSeenAt) return -1;
      if (aSeenAt && !bSeenAt) return 1;
      if (!aSeenAt && !bSeenAt) {
        return toMillis(b.createdAt) - toMillis(a.createdAt);
      }
      return toMillis(b.createdAt) - toMillis(a.createdAt);
    });
  };

  const markPostAsSeen = (postId) => {
    if (!postId || postId === justPostedIdRef.current) return;
    try {
      const saved = localStorage.getItem(SEEN_POSTS_KEY);
      const currentSeen = saved ? JSON.parse(saved) : {};
      if (currentSeen[postId]) return;
      currentSeen[postId] = Date.now();
      localStorage.setItem(SEEN_POSTS_KEY, JSON.stringify(currentSeen));
      seenPostsRef.current = currentSeen;
    } catch {
      /* ignore */
    }
  };

  const resetFileInput = () => {
    setSelectedFile(null);
    setFileInputKey(Date.now());
  };

  const applyMuteToAll = (muted) => {
    Object.values(videoElementsRef.current).forEach(v => {
      if (v) v.muted = muted;
    });
  };

  const pauseAllExcept = (exceptId) => {
    Object.entries(videoElementsRef.current).forEach(([id, video]) => {
      if (id !== exceptId && video && !video.paused) {
        internalActionRef.current = true;
        video.pause();
        internalActionRef.current = false;
      }
    });
  };

  const playVideo = (postId) => {
    const video = videoElementsRef.current[postId];
    if (!video) return;
    if (activeVideoIdRef.current === postId) {
      if (video.paused) {
        internalActionRef.current = true;
        video.play().catch(() => {});
        internalActionRef.current = false;
      }
      return;
    }
    pauseAllExcept(postId);
    applyMuteToAll(globalMutedRef.current);
    activeVideoIdRef.current = postId;
    internalActionRef.current = true;
    video.play().catch(() => {});
    internalActionRef.current = false;
  };

  const pauseVideo = (postId) => {
    const video = videoElementsRef.current[postId];
    if (video && !video.paused) {
      internalActionRef.current = true;
      video.pause();
      internalActionRef.current = false;
    }
    if (activeVideoIdRef.current === postId) {
      activeVideoIdRef.current = null;
    }
  };

  useEffect(() => {
    if (expandedImage) {
      window.history.pushState({ lightboxOpen: true }, '');
      lightboxHistoryPushed.current = true;
      document.body.style.overflow = 'hidden';

      const handlePopState = () => {
        if (lightboxHistoryPushed.current) {
          setExpandedImage(null);
          lightboxHistoryPushed.current = false;
        }
      };
      window.addEventListener('popstate', handlePopState);
      return () => {
        window.removeEventListener('popstate', handlePopState);
        document.body.style.overflow = 'auto';
      };
    } else {
      lightboxHistoryPushed.current = false;
      document.body.style.overflow = 'auto';
    }
  }, [expandedImage]);

  const closeLightbox = () => {
    if (lightboxHistoryPushed.current) {
      window.history.back();
      lightboxHistoryPushed.current = false;
    }
    setExpandedImage(null);
  };

  useEffect(() => {
    if (location.state?.openPostModal) {
      resetFileInput();
      setText('');
      setMediaUrl('');
      setUploadProgress(0);
      setIsPosting(false);
      setShowPostModal(true);
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location.state, location.pathname, navigate]);

  useEffect(() => {
    hasScrolledRef.current = false;
  }, [targetPostId]);

  useEffect(() => {
    if (!targetPostId || hasScrolledRef.current || posts.length === 0) return;
    const el = document.getElementById(`post-${targetPostId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightedPostId(targetPostId);
      hasScrolledRef.current = true;
      const timer = setTimeout(() => setHighlightedPostId(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [targetPostId, posts]);

  useEffect(() => {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        const target = entry.target;
        if (target.classList?.contains('dynamic-post-card')) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
            const id = target.id?.replace('post-', '');
            if (id) markPostAsSeen(id);
          }
          return;
        }
        const postId = target.dataset?.postId;
        if (postId) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
            playVideo(postId);
          } else if (activeVideoIdRef.current === postId) {
            pauseVideo(postId);
          }
        }
      });
    }, { threshold: [0.5, 0.6] });

    document.querySelectorAll('.dynamic-post-card').forEach(el => observer.observe(el));
    Object.values(videoElementsRef.current).forEach(v => { if (v) observer.observe(v); });
    return () => observer.disconnect();
  }, [posts.length]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      const fsElement = document.fullscreenElement;
      if (fsElement && fsElement.tagName === 'VIDEO') {
        const postId = fsElement.dataset.postId;
        if (postId) {
          playVideo(postId);
          const video = videoElementsRef.current[postId];
          if (video && video.paused) {
            internalActionRef.current = true;
            video.play().catch(() => {});
            internalActionRef.current = false;
          }
        }
      }
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  // 7-day auto-cleanup (shared Cloudinary URL safe)
  useEffect(() => {
    const cleanupOldPosts = async () => {
      try {
        const cutoffTime = Date.now() - SEVEN_DAYS_MS;
        const allPostsSnapshot = await getDocs(query(collection(db, "posts")));

        const oldPosts = allPostsSnapshot.docs.filter(d => {
          const ms = toMillis(d.data().createdAt);
          return ms > 0 && ms < cutoffTime;
        });
        if (oldPosts.length === 0) return;

        const remainingPublicIds = new Set();
        const oldIds = new Set(oldPosts.map(p => p.id));
        allPostsSnapshot.docs.forEach(d => {
          if (!oldIds.has(d.id) && d.data().mediaPublicId) {
            remainingPublicIds.add(d.data().mediaPublicId);
          }
        });

        const postsToDelete = [];
        for (const postDoc of oldPosts) {
          const data = postDoc.data();
          if (data.mediaPublicId && !remainingPublicIds.has(data.mediaPublicId)) {
            await deleteMediaFromCloudinary(data.mediaPublicId, data.mediaResourceType);
          }
          postsToDelete.push(postDoc);
        }

        if (postsToDelete.length > 0) {
          const batchSize = 500;
          for (let i = 0; i < postsToDelete.length; i += batchSize) {
            const batch = writeBatch(db);
            postsToDelete.slice(i, i + batchSize).forEach(d => batch.delete(d.ref));
            await batch.commit();
          }
        }
      } catch (error) {
        console.error("Cleanup Error:", error);
      }
    };

    const initialTimer = setTimeout(cleanupOldPosts, 5000);
    const hourlyInterval = setInterval(cleanupOldPosts, 60 * 60 * 1000);
    return () => {
      clearTimeout(initialTimer);
      clearInterval(hourlyInterval);
    };
  }, []);

  useEffect(() => {
    const unsubscribeUsers = onSnapshot(collection(db, "users"), (snapshot) => {
      const cache = {};
      snapshot.docs.forEach(d => {
        const data = d.data();
        const uId = data.uid || data.id || d.id;
        const uName = data.name || data.displayName || "Student";
        const uPhoto = data.photo || "";
        if (uId) {
          const userObj = { name: uName, photo: uPhoto };
          cache[uId] = userObj;
          cache[String(uId).trim()] = userObj;
        }
      });
      setUsersCache(cache);
    });

    const handleOpenModalEvent = () => {
      resetFileInput();
      setText('');
      setMediaUrl('');
      setUploadProgress(0);
      setIsPosting(false);
      setShowPostModal(true);
    };
    window.addEventListener('openPostModal', handleOpenModalEvent);

    const q = query(collection(db, "posts"));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const allPosts = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
      const sortedPosts = sortPosts(allPosts, seenPostsRef.current, justPostedIdRef.current);
      setPosts(sortedPosts);
    });

    const closePopups = () => setReactionPickerPostId(null);
    window.addEventListener('click', closePopups);

    return () => {
      unsubscribe();
      unsubscribeUsers();
      window.removeEventListener('openPostModal', handleOpenModalEvent);
      window.removeEventListener('click', closePopups);
    };
  }, []);

  // Load recent messenger rooms when Share via Messenger is opened
  useEffect(() => {
    if (!showMessengerShareList || !getCurrentUid()) return;
    const myUid = getCurrentUid();
    const qRooms = query(collection(db, "personal-rooms"), where("participants", "array-contains", myUid));
    getDocs(qRooms).then((snap) => {
      const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => (b.lastMessageAt || b.lastActive || 0) - (a.lastMessageAt || a.lastActive || 0));
      setRecentRooms(list);
    }).catch(() => {});
  }, [showMessengerShareList]);

  const validateAndStageFile = async (file) => {
    if (!file) return;
    const mime = file.type || '';
    const isImage = mime.startsWith('image/');
    const isVideo = mime.startsWith('video/');
    const isAudio = mime.startsWith('audio/');

    if (!isImage && !isVideo && !isAudio) {
      alert("Please select an image, video, or audio file.");
      resetFileInput();
      return;
    }

    if (file.size > MAX_POST_MEDIA_BYTES) {
      alert("Media file must be under 100MB.");
      resetFileInput();
      return;
    }

    if (isVideo || isAudio) {
      const durationSec = await getMediaDurationSeconds(file);
      if (durationSec > MAX_POST_DURATION_SEC) {
        alert("Video and audio posts must be 5 minutes or less.");
        resetFileInput();
        return;
      }
    }

    const previewUrl = URL.createObjectURL(file);
    setSelectedFile({
      kind: isAudio ? 'audio' : isVideo ? 'video' : 'image',
      file,
      previewUrl,
      fileName: file.name,
      fileSize: file.size,
      selectedAt: Date.now()
    });
  };

  const handleFileChange = async (e) => {
    if (window.Capacitor?.isNativePlatform?.()) {
      try {
        // Allow both Gallery and File Manager on mobile
        const result = await FilePicker.pickFiles({
          types: ['*/*'],
          readData: true,
        });
        if (result && result.files && result.files.length > 0) {
          const pickedFile = result.files[0];
          const fileType = pickedFile.mimeType || 'image/jpeg';
          const fileName = pickedFile.name || `file-${Date.now()}`;
          if (pickedFile.data) {
            const base64Data = pickedFile.data.replace(/^data:.*;base64,/, '');
            const byteCharacters = atob(base64Data);
            const byteNumbers = new Array(byteCharacters.length);
            for (let i = 0; i < byteCharacters.length; i++) {
              byteNumbers[i] = byteCharacters.charCodeAt(i);
            }
            const blob = new Blob([new Uint8Array(byteNumbers)], { type: fileType });
            const file = new File([blob], fileName, { type: fileType });
            await validateAndStageFile(file);
          }
        }
      } catch (err) {
        console.error("File picker error:", err);
      }
      return;
    }

    const file = e.target.files?.[0];
    if (!file) {
      setSelectedFile(null);
      return;
    }
    await validateAndStageFile(file);
  };

  const handlePost = async (e) => {
    e.preventDefault();
    const fileToUpload = selectedFile;
    if (!text.trim() && !mediaUrl.trim() && !fileToUpload) {
      alert("Please add some text, photo, video, or audio to post!");
      return;
    }

    setIsPosting(true);
    setUploadProgress(0);

    try {
      let finalMediaUrl = mediaUrl;
      let mediaPublicId = null;
      let mediaResourceType = null;
      let mediaKind = null;

      if (fileToUpload) {
        // Cloudinary uses 'video' resource_type for both video & audio
        const resourceType = (fileToUpload.kind === 'video' || fileToUpload.kind === 'audio') ? 'video' : 'image';
        const result = await uploadMediaToCloudinary(
          fileToUpload.file,
          resourceType,
          setUploadProgress,
          fileToUpload.fileName
        );
        finalMediaUrl = result.url;
        mediaPublicId = result.publicId;
        mediaResourceType = result.resourceType;
        mediaKind = fileToUpload.kind;
      }

      const activeUid = getCurrentUid();
      if (!activeUid) {
        alert("Please log in first.");
        setUploading(false);
        return;
      }

      const newPostRef = await addDoc(collection(db, "posts"), {
        text: text || '',
        mediaUrl: finalMediaUrl || '',
        mediaPublicId: mediaPublicId || null,
        mediaResourceType: mediaResourceType || null,
        mediaKind: mediaKind || null,
        fileName: fileToUpload?.fileName || null,
        userName: currentUserName || 'Student',
        userId: activeUid,
        likes: [],
        loves: [],
        wows: [],
        comments: [],
        createdAt: Date.now()
      });

      justPostedIdRef.current = newPostRef.id;
      setText('');
      setMediaUrl('');
      resetFileInput();
      setUploadProgress(0);
      setShowPostModal(false);
      applyMuteToAll(false);

      setTimeout(() => {
        const el = document.getElementById(`post-${newPostRef.id}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          setHighlightedPostId(newPostRef.id);
          setTimeout(() => setHighlightedPostId(null), 3000);
        } else {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      }, 300);

      if (fileToUpload?.previewUrl && fileToUpload.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(fileToUpload.previewUrl);
      }
    } catch (error) {
      console.error("Posting Error:", error);
      alert("Posting failed: " + error.message);
    } finally {
      setIsPosting(false);
    }
  };

  // Unified reaction setter: tap Like -> toggle Like; picker -> set specific reaction cleanly
  const applyReaction = async (post, type) => {
    const uid = getCurrentUid();
    if (!uid) return;
    const postRef = doc(db, "posts", post.id);
    const hasLike = (post.likes || []).includes(uid);
    const hasLove = (post.loves || []).includes(uid);
    const hasWow = (post.wows || []).includes(uid);

    const updates = {};
    if (type === 'like') {
      if (hasLike) {
        updates.likes = arrayRemove(uid);
      } else {
        updates.likes = arrayUnion(uid);
        if (hasLove) updates.loves = arrayRemove(uid);
        if (hasWow) updates.wows = arrayRemove(uid);
      }
    } else if (type === 'love') {
      if (hasLove) {
        updates.loves = arrayRemove(uid);
      } else {
        updates.loves = arrayUnion(uid);
        if (hasLike) updates.likes = arrayRemove(uid);
        if (hasWow) updates.wows = arrayRemove(uid);
      }
    } else if (type === 'wow') {
      if (hasWow) {
        updates.wows = arrayRemove(uid);
      } else {
        updates.wows = arrayUnion(uid);
        if (hasLike) updates.likes = arrayRemove(uid);
        if (hasLove) updates.loves = arrayRemove(uid);
      }
    }
    setReactionPickerPostId(null);
    await updateDoc(postRef, updates);
  };

  const handleRemoveUserReaction = async (post, targetUid, type) => {
    if (!targetUid) return;
    const postRef = doc(db, "posts", post.id);
    if (type === 'like') await updateDoc(postRef, { likes: arrayRemove(targetUid) });
    else if (type === 'love') await updateDoc(postRef, { loves: arrayRemove(targetUid) });
    else if (type === 'wow') await updateDoc(postRef, { wows: arrayRemove(targetUid) });
  };

  const handleLikeTap = (post) => {
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      return;
    }
    const uid = getCurrentUid();
    const hasLove = (post.loves || []).includes(uid);
    const hasWow = (post.wows || []).includes(uid);
    if (hasLove) {
      applyReaction(post, 'love');
    } else if (hasWow) {
      applyReaction(post, 'wow');
    } else {
      applyReaction(post, 'like');
    }
  };

  const startLongPress = (postId) => {
    longPressTriggeredRef.current = false;
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = setTimeout(() => {
      longPressTriggeredRef.current = true;
      setReactionPickerPostId(postId);
    }, 420);
  };

  const cancelLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  // Share Option 1: Share directly to user's own Profile/ID page (reuse Cloudinary URL, no re-upload)
  const handleShareToProfile = async (post) => {
    try {
      await addDoc(collection(db, "posts"), {
        text: post.text || '',
        mediaUrl: post.mediaUrl || '',
        mediaPublicId: post.mediaPublicId || null,
        mediaResourceType: post.mediaResourceType || null,
        mediaKind: post.mediaKind || null,
        fileName: post.fileName || null,
        userName: currentUserName,
        userId: getCurrentUid(),
        sharedFromName: post.userName || 'Student',
        sharedFromPostId: post.id,
        sharedToProfileOnly: false,
        likes: [],
        loves: [],
        wows: [],
        comments: [],
        createdAt: Date.now()
      });
      setShareMenuPost(null);
      setShowMessengerShareList(false);
      alert("✅ Post shared to your Profile!");
    } catch (err) {
      alert("Share failed: " + err.message);
    }
  };

  // Share Option 2: Copy Post Link
  const handleCopyPostLink = (postId) => {
    const shareUrl = `${window.location.origin}${window.location.pathname}#/post/${postId}`;
    navigator.clipboard.writeText(shareUrl)
      .then(() => {
        setShareMenuPost(null);
        setShowMessengerShareList(false);
        alert("🔗 Post link copied to clipboard!");
      })
      .catch((err) => console.error("Copy link error:", err));
  };

  // Share Option 3: Send post link via Messenger to a friend
  const handleSendPostToFriend = async (room) => {
    if (!shareMenuPost || !getCurrentUid()) return;
    const myUid = getCurrentUid();
    const friendUid = (room.participants || []).find(id => id !== myUid);
    if (!friendUid) return;

    const postLink = `${window.location.origin}${window.location.pathname}#/post/${shareMenuPost.id}`;
    const msgText = `📌 Shared a post:\n${postLink}`;
    const now = Date.now();

    try {
      await setDoc(doc(db, "personal-rooms", room.id), {
        roomId: room.id,
        participants: [myUid, friendUid],
        lastActive: now,
        lastMessageText: '📌 Shared a post',
        lastMessageSenderId: myUid,
        lastMessageSenderName: currentUserName,
        lastMessageSenderPhoto: currentUserPhoto || '',
        lastMessageAt: now
      }, { merge: true });

      await addDoc(collection(db, "personal-rooms", room.id, "messages"), {
        text: msgText,
        senderId: myUid,
        senderName: currentUserName,
        senderPhoto: currentUserPhoto || '',
        createdAt: now,
        isEdited: false,
        isDeleted: false,
        replyTo: null
      });

      setShareMenuPost(null);
      setShowMessengerShareList(false);
      alert(`✅ Post sent to ${usersCache[friendUid]?.name || 'friend'}!`);
    } catch (err) {
      alert("Failed to send post: " + err.message);
    }
  };

  const handleComment = async (e, postId) => {
    e.preventDefault();
    const commentText = commentInput[postId];
    if (!commentText || !commentText.trim()) return;

    const postRef = doc(db, "posts", postId);
    await updateDoc(postRef, {
      comments: arrayUnion({
        commentUserId: getCurrentUid() || "unknown",
        userName: currentUserName,
        userNameRaw: currentUserName,
        text: commentText.trim(),
        createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      })
    });
    setCommentInput({ ...commentInput, [postId]: '' });
  };

  const handleDeleteComment = async (postId, postComments, commentIndex) => {
    if (window.confirm("Delete this comment?")) {
      const postRef = doc(db, "posts", postId);
      const updatedComments = postComments.filter((_, idx) => idx !== commentIndex);
      await updateDoc(postRef, { comments: updatedComments });
    }
  };

  const handleUpdateComment = async (postId, postComments, commentIndex, newText) => {
    if (!newText.trim()) return;
    const postRef = doc(db, "posts", postId);
    const updatedComments = postComments.map((comment, idx) =>
      idx === commentIndex ? { ...comment, text: newText.trim() } : comment
    );
    await updateDoc(postRef, { comments: updatedComments });
    setEditingComment(null);
  };

  const handleDeletePost = async (postId, mediaPublicId, mediaResourceType) => {
    if (!window.confirm("Are you sure you want to delete this post?")) return;
    try {
      if (mediaPublicId) {
        const otherRefs = posts.filter(p => p.id !== postId && p.mediaPublicId === mediaPublicId);
        if (otherRefs.length === 0) {
          await deleteMediaFromCloudinary(mediaPublicId, mediaResourceType);
        }
      }
      await deleteDoc(doc(db, "posts", postId));
    } catch (error) {
      console.error('Delete error:', error);
    }
  };

  const handleMediaError = async (e, post) => {
    const el = e.target;
    if (el.dataset?.retried) {
      try {
        if (post.mediaPublicId) {
          const otherRefs = posts.filter(p => p.id !== post.id && p.mediaPublicId === post.mediaPublicId);
          if (otherRefs.length === 0) {
            await deleteMediaFromCloudinary(post.mediaPublicId, post.mediaResourceType);
          }
        }
        await deleteDoc(doc(db, "posts", post.id));
      } catch (err) {
        console.error("Media error cleanup failed:", err);
      }
    } else {
      if (el.dataset) el.dataset.retried = "1";
      setTimeout(() => {
        const sep = post.mediaUrl?.includes('?') ? '&' : '?';
        if (el.src) el.src = `${post.mediaUrl}${sep}retry=${Date.now()}`;
      }, 3000);
    }
  };

  const closePostModal = () => {
    if (selectedFile?.previewUrl && selectedFile.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(selectedFile.previewUrl);
    }
    setShowPostModal(false);
    resetFileInput();
    setText('');
    setMediaUrl('');
    setUploadProgress(0);
    setIsPosting(false);
  };

  const fallbackUserAvatar = (name) => `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(name || 'Student')}`;

  const activeCommentPost = posts.find(p => p.id === commentModalPostId) || null;
  const activeReactionPost = posts.find(p => p.id === reactionModalPostId) || null;

  const getReactionListForModal = (post) => {
    if (!post) return [];
    const list = [];
    (post.likes || []).forEach(uid => list.push({ uid, type: 'like', icon: '👍' }));
    (post.loves || []).forEach(uid => list.push({ uid, type: 'love', icon: '❤️' }));
    (post.wows || []).forEach(uid => list.push({ uid, type: 'wow', icon: '😍' }));
    if (reactionModalTab === 'all') return list;
    return list.filter(item => item.type === reactionModalTab);
  };

  return (
    <div style={{ maxWidth: '600px', margin: '0 auto', paddingBottom: '30px' }}>

      {/* ── Top FB Lite "What's on your mind?" Create Post Box ── */}
      <div className="fb-lite-card" style={{ padding: '12px 14px', marginBottom: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <img
            src={currentUserPhoto.trim() !== '' ? currentUserPhoto : fallbackUserAvatar(currentUserName)}
            alt=""
            className="fb-avatar"
            style={{ width: '40px', height: '40px', cursor: 'pointer' }}
            onClick={() => navigate('/profile')}
          />
          <button
            onClick={() => setShowPostModal(true)}
            style={{
              flex: 1, textAlign: 'left', padding: '10px 14px',
              backgroundColor: 'var(--fb-input-bg)', color: 'var(--fb-text-secondary)',
              border: '1px solid var(--fb-card-border-subtle)', borderRadius: '20px',
              cursor: 'pointer', fontSize: '13px', outline: 'none'
            }}
          >
            What's on your mind, {currentUserName.split(' ')[0]}?
          </button>
        </div>

        <div style={{
          display: 'flex', borderTop: '1px solid var(--fb-divider)',
          marginTop: '10px', paddingTop: '8px', justifyContent: 'space-around'
        }}>
          <button
            onClick={() => {
              setShowPostModal(true);
              setTimeout(() => {
                if (fileInputRef.current) fileInputRef.current.click();
              }, 100);
            }}
            style={{
              background: 'none', border: 'none', display: 'flex', alignItems: 'center',
              gap: '6px', fontSize: '13px', fontWeight: '600',
              color: 'var(--fb-text-secondary)', cursor: 'pointer', padding: '4px 12px', borderRadius: '6px'
            }}
          >
            <span style={{ fontSize: '18px' }}>📷</span> Photo / Video / Audio
          </button>

          <button
            onClick={() => navigate('/chat/global/Global-Chatroom')}
            style={{
              background: 'none', border: 'none', display: 'flex', alignItems: 'center',
              gap: '6px', fontSize: '13px', fontWeight: '600',
              color: 'var(--fb-text-secondary)', cursor: 'pointer', padding: '4px 12px', borderRadius: '6px'
            }}
          >
            <span style={{ fontSize: '18px' }}>🌐</span> Live Conference
          </button>
        </div>
      </div>

      {targetPostId && posts.length > 0 && !posts.some(p => p.id === targetPostId) && (
        <div style={{
          padding: '12px 15px', textAlign: 'center', color: '#fa383e',
          backgroundColor: 'var(--fb-card)', border: '1px solid #fa383e',
          borderRadius: '6px', marginBottom: '10px', fontSize: '13px'
        }}>
          Post not found or has been removed.
        </div>
      )}

      {/* ── Posts Stream ── */}
      {posts.map(post => {
        const postAuthor = usersCache[post.userId] || { name: post.userName || 'Student', photo: '' };
        const postAvatar = postAuthor.photo && postAuthor.photo.trim() !== ''
          ? postAuthor.photo
          : fallbackUserAvatar(postAuthor.name);

        const myUid = getCurrentUid();
        const isLiked = (post.likes || []).includes(myUid);
        const isLoved = (post.loves || []).includes(myUid);
        const isWowed = (post.wows || []).includes(myUid);
        const totalReactions = (post.likes?.length || 0) + (post.loves?.length || 0) + (post.wows?.length || 0);

        const isAudioPost = post.mediaKind === 'audio' || /\.(mp3|wav|ogg|m4a|aac)(\?|$)/i.test(post.mediaUrl || '');
        const isVideoPost = !isAudioPost && (post.mediaKind === 'video' || post.mediaResourceType === 'video' || (post.mediaUrl || '').includes('/video/') || (post.mediaUrl || '').endsWith('.mp4'));

        return (
          <article
            key={post.id}
            id={`post-${post.id}`}
            data-post-id={post.id}
            className={`dynamic-post-card${highlightedPostId === post.id ? ' shared-highlight' : ''}`}
          >
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', padding: '12px 14px 8px 14px', gap: '10px' }}>
              <img
                src={postAvatar}
                alt=""
                className="fb-avatar"
                style={{ width: '40px', height: '40px', cursor: 'pointer' }}
                onClick={() => { if (post.userId) navigate(`/profile/${post.userId}`); }}
                onError={(e) => { e.target.onerror = null; e.target.src = fallbackUserAvatar(postAuthor.name); }}
              />

              <div style={{ flex: 1, minWidth: 0 }}>
                <strong
                  onClick={() => { if (post.userId) navigate(`/profile/${post.userId}`); }}
                  style={{
                    display: 'block', fontSize: '14px', fontWeight: '700',
                    color: 'var(--fb-text)', cursor: 'pointer', overflow: 'hidden',
                    textOverflow: 'ellipsis', whiteSpace: 'nowrap'
                  }}
                >
                  {postAuthor.name}
                  {post.sharedFromName && (
                    <span style={{ fontWeight: '400', fontSize: '12px', color: 'var(--fb-text-secondary)' }}>
                      {' '}shared {post.sharedFromName}'s post
                    </span>
                  )}
                </strong>
                <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: 'var(--fb-text-secondary)', marginTop: '1px' }}>
                  <span>{formatPostTime(post.createdAt)}</span>
                  <span>•</span>
                  <span>🌐 Public</span>
                </div>
              </div>

              {(myUid === post.userId || isAdmin) && (
                <button
                  onClick={() => handleDeletePost(post.id, post.mediaPublicId, post.mediaResourceType)}
                  style={{
                    background: 'none', border: 'none', color: 'var(--fb-text-muted)',
                    fontSize: '13px', cursor: 'pointer', padding: '4px 8px', borderRadius: '4px'
                  }}
                  title="Delete post"
                >
                  ✕
                </button>
              )}
            </div>

            {/* Post Text */}
            {post.text && (
              <div style={{
                padding: '4px 14px 10px 14px', fontSize: '14px',
                color: 'var(--fb-text)', lineHeight: '1.5', whiteSpace: 'pre-wrap', wordBreak: 'break-word'
              }}>
                {post.text}
              </div>
            )}

            {/* Post Media */}
            {post.mediaUrl && (
              <div style={{
                width: '100%',
                backgroundColor: isAudioPost ? 'transparent' : '#000000',
                padding: isAudioPost ? '0 14px 10px 14px' : 0,
                display: 'flex', justifyContent: 'center', alignItems: 'center',
                overflow: 'hidden', maxHeight: '520px', boxSizing: 'border-box'
              }}>
                {isAudioPost ? (
                  <PostAudioPlayer src={post.mediaUrl} />
                ) : isVideoPost ? (
                  <video
                    ref={(el) => {
                      if (el) {
                        videoElementsRef.current[post.id] = el;
                        el.muted = globalMutedRef.current;
                        el.dataset.postId = post.id;
                      } else {
                        delete videoElementsRef.current[post.id];
                      }
                    }}
                    src={post.mediaUrl}
                    controls
                    playsInline
                    onPlay={(e) => {
                      if (internalActionRef.current) return;
                      const pId = e.target.dataset.postId;
                      if (pId && activeVideoIdRef.current !== pId) playVideo(pId);
                    }}
                    onPause={(e) => {
                      if (internalActionRef.current) return;
                      const pId = e.target.dataset.postId;
                      if (pId && activeVideoIdRef.current === pId) activeVideoIdRef.current = null;
                    }}
                    onVolumeChange={(e) => {
                      globalMutedRef.current = e.target.muted;
                      applyMuteToAll(globalMutedRef.current);
                    }}
                    onError={(e) => handleMediaError(e, post)}
                    style={{ width: '100%', maxHeight: '520px', objectFit: 'contain', display: 'block' }}
                  />
                ) : (
                  <img
                    src={post.mediaUrl}
                    alt="Post"
                    onClick={() => setExpandedImage(post.mediaUrl)}
                    onError={(e) => handleMediaError(e, post)}
                    style={{ width: '100%', maxHeight: '520px', objectFit: 'contain', cursor: 'zoom-in', display: 'block' }}
                  />
                )}
              </div>
            )}

            {/* Facebook-style Action Bar: Like (tap/long-press) | Comment | Share | Reaction Summary */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              padding: '4px 6px',
              borderTop: '1px solid var(--fb-divider)',
              position: 'relative'
            }}>
              {/* Like Button with Long-Press / Hover Reaction Picker */}
              <div
                style={{ flex: 1, position: 'relative' }}
                onMouseEnter={() => setReactionPickerPostId(post.id)}
                onMouseLeave={() => setReactionPickerPostId(null)}
              >
                {reactionPickerPostId === post.id && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      position: 'absolute',
                      bottom: '100%',
                      left: '8px',
                      marginBottom: '6px',
                      backgroundColor: 'var(--fb-card)',
                      border: '1px solid var(--fb-card-border)',
                      borderRadius: '28px',
                      padding: '6px 10px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      boxShadow: '0 4px 16px rgba(0,0,0,0.22)',
                      zIndex: 50
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => applyReaction(post, 'like')}
                      title="Like"
                      style={{ background: 'none', border: 'none', fontSize: '22px', cursor: 'pointer', padding: '2px', transform: isLiked ? 'scale(1.2)' : 'scale(1)' }}
                    >
                      👍
                    </button>
                    <button
                      type="button"
                      onClick={() => applyReaction(post, 'love')}
                      title="Love"
                      style={{ background: 'none', border: 'none', fontSize: '22px', cursor: 'pointer', padding: '2px', transform: isLoved ? 'scale(1.2)' : 'scale(1)' }}
                    >
                      ❤️
                    </button>
                    <button
                      type="button"
                      onClick={() => applyReaction(post, 'wow')}
                      title="Wow"
                      style={{ background: 'none', border: 'none', fontSize: '22px', cursor: 'pointer', padding: '2px', transform: isWowed ? 'scale(1.2)' : 'scale(1)' }}
                    >
                      😍
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onTouchStart={() => startLongPress(post.id)}
                  onTouchEnd={cancelLongPress}
                  onMouseDown={() => startLongPress(post.id)}
                  onMouseUp={cancelLongPress}
                  onClick={(e) => { e.stopPropagation(); handleLikeTap(post); }}
                  style={{
                    width: '100%', background: 'none', border: 'none', padding: '8px 0', cursor: 'pointer',
                    fontWeight: '600', fontSize: '13px',
                    color: isLoved ? '#f02849' : isWowed ? '#f7b125' : isLiked ? 'var(--fb-blue)' : 'var(--fb-text-secondary)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px', userSelect: 'none'
                  }}
                >
                  <span>{isLoved ? '❤️' : isWowed ? '😍' : '👍'}</span>
                  <span>{isLoved ? 'Love' : isWowed ? 'Wow' : 'Like'}</span>
                </button>
              </div>

              {/* Comment Button (opens Modal) */}
              <button
                type="button"
                onClick={() => {
                  setCommentModalPostId(post.id);
                  setTimeout(() => modalCommentInputRef.current?.focus(), 80);
                }}
                style={{
                  flex: 1, background: 'none', border: 'none', padding: '8px 0', cursor: 'pointer',
                  fontWeight: '600', color: 'var(--fb-text-secondary)', fontSize: '13px',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px'
                }}
              >
                <span>💬</span>
                <span>{(post.comments || []).length > 0 ? `Comment (${post.comments.length})` : 'Comment'}</span>
              </button>

              {/* Share Button (opens 3-option Share Menu) */}
              <button
                type="button"
                onClick={() => { setShareMenuPost(post); setShowMessengerShareList(false); }}
                style={{
                  flex: 1, background: 'none', border: 'none', padding: '8px 0', cursor: 'pointer',
                  fontWeight: '600', color: 'var(--fb-text-secondary)', fontSize: '13px',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px'
                }}
              >
                <span>↗️</span> Share
              </button>

              {/* Reaction Summary Button (right after Share) */}
              <button
                type="button"
                onClick={() => { setReactionModalPostId(post.id); setReactionModalTab('all'); }}
                title="View reactions"
                style={{
                  background: 'var(--fb-hover)', border: '1px solid var(--fb-card-border-subtle)',
                  borderRadius: '16px', padding: '5px 10px', cursor: 'pointer',
                  fontSize: '12px', fontWeight: '700', color: 'var(--fb-text)',
                  display: 'flex', alignItems: 'center', gap: '3px', flexShrink: 0, marginRight: '4px'
                }}
              >
                {(post.likes?.length || 0) > 0 && <span>👍</span>}
                {(post.loves?.length || 0) > 0 && <span>❤️</span>}
                {(post.wows?.length || 0) > 0 && <span>😍</span>}
                {totalReactions === 0 && <span style={{ opacity: 0.6 }}>👍</span>}
                <span>{totalReactions}</span>
              </button>
            </div>
          </article>
        );
      })}

      {posts.length === 0 && (
        <div className="fb-lite-card" style={{ padding: '30px', textAlign: 'center', color: 'var(--fb-text-secondary)' }}>
          <div style={{ fontSize: '36px', marginBottom: '8px' }}>📰</div>
          <strong style={{ display: 'block', fontSize: '15px', color: 'var(--fb-text)' }}>No Posts in Feed Yet</strong>
          <p style={{ fontSize: '13px', marginTop: '4px' }}>Be the first student to publish a post, photo, or question!</p>
        </div>
      )}

      {/* ── Comment Popup Modal (Input pinned at top, scrollable comments below) ── */}
      {activeCommentPost && (
        <div
          onClick={() => setCommentModalPostId(null)}
          style={{
            position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.65)',
            display: 'flex', justifyContent: 'center', alignItems: 'center',
            zIndex: 3500, padding: '12px'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: 'var(--fb-card)', borderRadius: '10px',
              width: '100%', maxWidth: '480px', maxHeight: '82vh',
              display: 'flex', flexDirection: 'column', overflow: 'hidden',
              boxShadow: '0 8px 30px rgba(0,0,0,0.35)'
            }}
          >
            {/* Modal Header */}
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '12px 16px', borderBottom: '1px solid var(--fb-divider)', flexShrink: 0
            }}>
              <strong style={{ fontSize: '15px', color: 'var(--fb-text)' }}>
                Comments ({(activeCommentPost.comments || []).length})
              </strong>
              <button
                type="button"
                onClick={() => setCommentModalPostId(null)}
                style={{ background: 'none', border: 'none', color: 'var(--fb-text-secondary)', fontSize: '18px', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            {/* Pinned Comment Input at VERY TOP */}
            <form
              onSubmit={(e) => handleComment(e, activeCommentPost.id)}
              style={{
                display: 'flex', alignItems: 'center', gap: '8px',
                padding: '10px 14px', borderBottom: '1px solid var(--fb-divider)',
                backgroundColor: 'var(--fb-card)', flexShrink: 0
              }}
            >
              <img
                src={currentUserPhoto.trim() !== '' ? currentUserPhoto : fallbackUserAvatar(currentUserName)}
                alt=""
                style={{ width: '32px', height: '32px', borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
              />
              <div style={{ flex: 1, position: 'relative', display: 'flex', alignItems: 'center' }}>
                <input
                  ref={modalCommentInputRef}
                  type="text"
                  placeholder="Write a comment..."
                  value={commentInput[activeCommentPost.id] || ''}
                  onChange={(e) => setCommentInput({ ...commentInput, [activeCommentPost.id]: e.target.value })}
                  style={{
                    width: '100%', padding: '8px 36px 8px 12px', fontSize: '13px',
                    borderRadius: '18px', border: '1px solid var(--fb-card-border)',
                    backgroundColor: 'var(--fb-input-bg)', color: 'var(--fb-text)', outline: 'none'
                  }}
                />
                <button
                  type="submit"
                  style={{
                    position: 'absolute', right: '8px', background: 'none', border: 'none',
                    color: 'var(--fb-blue)', cursor: 'pointer', fontSize: '15px', padding: '4px'
                  }}
                >
                  ➤
                </button>
              </div>
            </form>

            {/* Scrollable Comments List Underneath */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {(activeCommentPost.comments || []).length === 0 ? (
                <p style={{ textAlign: 'center', color: 'var(--fb-text-secondary)', fontSize: '13px', margin: '24px 0' }}>
                  No comments yet. Be the first to comment!
                </p>
              ) : (
                activeCommentPost.comments.map((comment, index) => {
                  const commentUid = comment.commentUserId || "";
                  const authorPhoto = usersCache[commentUid]?.photo || "";
                  const authorName = usersCache[commentUid]?.name || comment.userNameRaw || comment.userName || "Student";
                  const canModify = getCurrentUid() === commentUid || isAdmin;

                  return (
                    <div key={index} style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                      <img
                        src={authorPhoto.trim() !== "" ? authorPhoto : fallbackUserAvatar(authorName)}
                        alt=""
                        onClick={() => { if (commentUid) { setCommentModalPostId(null); navigate(`/profile/${commentUid}`); } }}
                        onError={(e) => { e.target.onerror = null; e.target.src = fallbackUserAvatar(authorName); }}
                        style={{ width: '32px', height: '32px', borderRadius: '50%', objectFit: 'cover', flexShrink: 0, cursor: 'pointer' }}
                      />
                      <div style={{
                        flex: 1, backgroundColor: 'var(--fb-hover)', padding: '8px 12px',
                        borderRadius: '14px', border: '1px solid var(--fb-card-border-subtle)', minWidth: 0
                      }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                          <strong
                            onClick={() => { if (commentUid) { setCommentModalPostId(null); navigate(`/profile/${commentUid}`); } }}
                            style={{ fontSize: '12px', color: 'var(--fb-blue)', cursor: 'pointer' }}
                          >
                            {authorName}
                          </strong>
                          {canModify && (
                            <div style={{ display: 'flex', gap: '8px', fontSize: '11px', flexShrink: 0 }}>
                              <span
                                onClick={() => setEditingComment({ postId: activeCommentPost.id, index, text: comment.text })}
                                style={{ color: 'var(--fb-blue)', cursor: 'pointer' }}
                              >
                                Edit
                              </span>
                              <span
                                onClick={() => handleDeleteComment(activeCommentPost.id, activeCommentPost.comments, index)}
                                style={{ color: '#fa383e', cursor: 'pointer' }}
                              >
                                Delete
                              </span>
                            </div>
                          )}
                        </div>

                        {editingComment?.postId === activeCommentPost.id && editingComment?.index === index ? (
                          <div style={{ marginTop: '6px', display: 'flex', gap: '6px' }}>
                            <input
                              type="text"
                              value={editingComment.text}
                              onChange={(e) => setEditingComment({ ...editingComment, text: e.target.value })}
                              style={{
                                flex: 1, padding: '4px 8px', fontSize: '12px', borderRadius: '4px',
                                border: '1px solid var(--fb-card-border)', backgroundColor: 'var(--fb-card)', color: 'var(--fb-text)'
                              }}
                            />
                            <button onClick={() => handleUpdateComment(activeCommentPost.id, activeCommentPost.comments, index, editingComment.text)} className="fb-lite-btn fb-lite-btn-primary" style={{ padding: '2px 8px', fontSize: '11px' }}>Save</button>
                            <button onClick={() => setEditingComment(null)} className="fb-lite-btn fb-lite-btn-secondary" style={{ padding: '2px 8px', fontSize: '11px' }}>Cancel</button>
                          </div>
                        ) : (
                          <p style={{ margin: '3px 0 0 0', fontSize: '13px', color: 'var(--fb-text)', lineHeight: '1.4', wordBreak: 'break-word' }}>
                            {comment.text}
                          </p>
                        )}
                        <small style={{ fontSize: '10px', color: 'var(--fb-text-muted)', display: 'block', marginTop: '3px' }}>
                          {comment.createdAt}
                        </small>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Reaction Viewer Modal (Screenshot 9 style: All | 👍 | ❤️ | 😍 inline tabs, icon on right, no Add friend) ── */}
      {activeReactionPost && (
        <div
          onClick={() => setReactionModalPostId(null)}
          style={{
            position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.65)',
            display: 'flex', justifyContent: 'center', alignItems: 'center',
            zIndex: 3500, padding: '12px'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: 'var(--fb-card)', borderRadius: '10px',
              width: '100%', maxWidth: '420px', maxHeight: '75vh',
              display: 'flex', flexDirection: 'column', overflow: 'hidden',
              boxShadow: '0 8px 30px rgba(0,0,0,0.35)'
            }}
          >
            {/* Inline Tabs Header */}
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '8px 12px', borderBottom: '1px solid var(--fb-divider)', gap: '4px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: 1 }}>
                {[
                  { key: 'all', label: `All (${(activeReactionPost.likes?.length || 0) + (activeReactionPost.loves?.length || 0) + (activeReactionPost.wows?.length || 0)})` },
                  { key: 'like', label: `👍 ${activeReactionPost.likes?.length || 0}` },
                  { key: 'love', label: `❤️ ${activeReactionPost.loves?.length || 0}` },
                  { key: 'wow', label: `😍 ${activeReactionPost.wows?.length || 0}` },
                ].map(tab => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setReactionModalTab(tab.key)}
                    style={{
                      background: 'none', border: 'none', padding: '6px 8px', cursor: 'pointer',
                      fontSize: '13px', fontWeight: '700',
                      color: reactionModalTab === tab.key ? 'var(--fb-blue)' : 'var(--fb-text-secondary)',
                      borderBottom: reactionModalTab === tab.key ? '2px solid var(--fb-blue)' : '2px solid transparent'
                    }}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setReactionModalPostId(null)}
                style={{ background: 'none', border: 'none', color: 'var(--fb-text-secondary)', fontSize: '18px', cursor: 'pointer', padding: '4px' }}
              >
                ✕
              </button>
            </div>

            {/* Reacted Users List */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {getReactionListForModal(activeReactionPost).length === 0 ? (
                <p style={{ textAlign: 'center', color: 'var(--fb-text-secondary)', fontSize: '13px', margin: '24px 0' }}>
                  No reactions yet.
                </p>
              ) : (
                getReactionListForModal(activeReactionPost).map((item, idx) => {
                  const u = usersCache[item.uid] || { name: 'Student', photo: '' };
                  const avatar = u.photo && u.photo.trim() !== '' ? u.photo : fallbackUserAvatar(u.name);
                  const canDeleteReaction = item.uid === getCurrentUid() || isAdmin;
                  return (
                    <div
                      key={`${item.uid}-${item.type}-${idx}`}
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}
                    >
                      <div
                        onClick={() => { setReactionModalPostId(null); navigate(`/profile/${item.uid}`); }}
                        style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', flex: 1, minWidth: 0 }}
                      >
                        <img
                          src={avatar}
                          alt=""
                          style={{ width: '38px', height: '38px', borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
                          onError={(e) => { e.target.onerror = null; e.target.src = fallbackUserAvatar(u.name); }}
                        />
                        <strong style={{ fontSize: '14px', color: 'var(--fb-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {u.name}
                        </strong>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                        <span style={{ fontSize: '20px' }}>{item.icon}</span>
                        {canDeleteReaction && (
                          <button
                            type="button"
                            onClick={() => handleRemoveUserReaction(activeReactionPost, item.uid, item.type)}
                            title="Remove reaction"
                            style={{ background: 'none', border: 'none', color: '#fa383e', cursor: 'pointer', fontSize: '13px', fontWeight: 'bold' }}
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Share Menu Modal (3 Options: Share to Profile, Copy Link, Share via Messenger) ── */}
      {shareMenuPost && (
        <div
          onClick={() => { setShareMenuPost(null); setShowMessengerShareList(false); }}
          style={{
            position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.65)',
            display: 'flex', justifyContent: 'center', alignItems: 'center',
            zIndex: 3500, padding: '12px'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: 'var(--fb-card)', borderRadius: '10px',
              width: '100%', maxWidth: '380px', overflow: 'hidden',
              boxShadow: '0 8px 30px rgba(0,0,0,0.35)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderBottom: '1px solid var(--fb-divider)' }}>
              <strong style={{ fontSize: '15px', color: 'var(--fb-text)' }}>
                {showMessengerShareList ? 'Send to Friend' : 'Share Post'}
              </strong>
              <button
                type="button"
                onClick={() => { setShareMenuPost(null); setShowMessengerShareList(false); }}
                style={{ background: 'none', border: 'none', color: 'var(--fb-text-secondary)', fontSize: '18px', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            {!showMessengerShareList ? (
              <div style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => handleShareToProfile(shareMenuPost)}
                  className="fb-lite-btn fb-lite-btn-primary"
                  style={{ width: '100%', justifyContent: 'flex-start', padding: '11px 14px', fontSize: '14px' }}
                >
                  <span>🪪</span> Share to My Profile
                </button>
                <button
                  type="button"
                  onClick={() => handleCopyPostLink(shareMenuPost.id)}
                  className="fb-lite-btn fb-lite-btn-secondary"
                  style={{ width: '100%', justifyContent: 'flex-start', padding: '11px 14px', fontSize: '14px' }}
                >
                  <span>🔗</span> Copy Post Link
                </button>
                <button
                  type="button"
                  onClick={() => setShowMessengerShareList(true)}
                  className="fb-lite-btn fb-lite-btn-secondary"
                  style={{ width: '100%', justifyContent: 'flex-start', padding: '11px 14px', fontSize: '14px' }}
                >
                  <span>💬</span> Share via Messenger
                </button>
              </div>
            ) : (
              <div style={{ padding: '10px 14px', maxHeight: '320px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {recentRooms.length === 0 ? (
                  <p style={{ textAlign: 'center', color: 'var(--fb-text-secondary)', fontSize: '13px', margin: '20px 0' }}>
                    No recent conversations found.
                  </p>
                ) : (
                  recentRooms.map(room => {
                    const friendUid = (room.participants || []).find(id => id !== getCurrentUid());
                    const friend = usersCache[friendUid] || { name: 'Student', photo: '' };
                    const avatar = friend.photo && friend.photo.trim() !== '' ? friend.photo : fallbackUserAvatar(friend.name);
                    return (
                      <button
                        key={room.id}
                        type="button"
                        onClick={() => handleSendPostToFriend(room)}
                        className="fb-lite-btn fb-lite-btn-secondary"
                        style={{ width: '100%', justifyContent: 'space-between', padding: '8px 12px' }}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                          <img src={avatar} alt="" style={{ width: '32px', height: '32px', borderRadius: '50%', objectFit: 'cover' }} />
                          <strong>{friend.name}</strong>
                        </span>
                        <span style={{ color: 'var(--fb-blue)', fontSize: '12px' }}>Send ➤</span>
                      </button>
                    );
                  })
                )}
                <button
                  type="button"
                  onClick={() => setShowMessengerShareList(false)}
                  style={{ background: 'none', border: 'none', color: 'var(--fb-blue)', cursor: 'pointer', fontSize: '13px', marginTop: '6px' }}
                >
                  ← Back
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Create Post Full Modal ── */}
      {showPostModal && (
        <div style={{
          position: 'fixed', top: 0, left: 0, width: '100%', height: '100%',
          backgroundColor: 'rgba(0,0,0,0.6)', display: 'flex',
          justifyContent: 'center', alignItems: 'center', zIndex: 3000, padding: '10px'
        }}>
          <div style={{
            backgroundColor: 'var(--fb-card)', borderRadius: '8px',
            width: '100%', maxWidth: '500px', boxShadow: '0 8px 30px rgba(0,0,0,0.3)', overflow: 'hidden'
          }}>
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '12px 16px', borderBottom: '1px solid var(--fb-divider)'
            }}>
              <strong style={{ fontSize: '16px', color: 'var(--fb-text)' }}>Create Post</strong>
              <button onClick={closePostModal} style={{ background: 'none', border: 'none', color: 'var(--fb-text-secondary)', fontSize: '18px', cursor: 'pointer' }}>✕</button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '12px 16px 0 16px' }}>
              <img src={currentUserPhoto.trim() !== '' ? currentUserPhoto : fallbackUserAvatar(currentUserName)} alt="" className="fb-avatar" style={{ width: '40px', height: '40px' }} />
              <div>
                <strong style={{ fontSize: '14px', color: 'var(--fb-text)' }}>{currentUserName}</strong>
                <div style={{ fontSize: '11px', color: 'var(--fb-text-secondary)' }}>🌐 Campus Public Feed</div>
              </div>
            </div>

            <form onSubmit={handlePost} style={{ padding: '12px 16px' }}>
              <textarea
                value={text}
                onChange={e => setText(e.target.value)}
                placeholder="What's on your mind?"
                autoFocus
                style={{
                  width: '100%', minHeight: '100px', border: 'none', outline: 'none',
                  resize: 'vertical', fontSize: '15px', color: 'var(--fb-text)',
                  backgroundColor: 'transparent', fontFamily: 'inherit'
                }}
              />

              <input
                type="text"
                value={mediaUrl}
                onChange={e => setMediaUrl(e.target.value)}
                placeholder="Or paste image/video/audio URL (optional)"
                style={{
                  width: '100%', padding: '8px 10px', borderRadius: '6px',
                  border: '1px solid var(--fb-card-border)', backgroundColor: 'var(--fb-input-bg)',
                  color: 'var(--fb-text)', fontSize: '13px', outline: 'none', marginBottom: '10px'
                }}
              />

              {/* Upload Box — allows Gallery & File Manager on mobile */}
              <div style={{
                border: '1px dashed var(--fb-card-border)', borderRadius: '8px',
                padding: '12px', textAlign: 'center', backgroundColor: 'var(--fb-hover)', marginBottom: '14px'
              }}>
                {window.Capacitor?.isNativePlatform?.() ? (
                  <button type="button" onClick={handleFileChange} className="fb-lite-btn fb-lite-btn-primary">
                    📁 Choose Photo, Video or Audio
                  </button>
                ) : (
                  <>
                    <label htmlFor="file-upload-web" className="fb-lite-btn fb-lite-btn-primary" style={{ cursor: 'pointer' }}>
                      📁 Upload Photo, Video or Audio (Gallery / File Manager)
                    </label>
                    <input
                      id="file-upload-web"
                      key={fileInputKey}
                      ref={fileInputRef}
                      type="file"
                      accept="*/*"
                      onChange={handleFileChange}
                      style={{ display: 'none' }}
                    />
                  </>
                )}

                {selectedFile?.kind === 'video' && selectedFile.previewUrl && (
                  <div style={{ marginTop: '10px', textAlign: 'center' }}>
                    <video src={selectedFile.previewUrl} controls style={{ width: '200px', maxHeight: '140px', borderRadius: '6px' }} />
                    <small style={{ display: 'block', color: 'var(--fb-green)', fontSize: '11px', marginTop: '4px' }}>✓ {selectedFile.fileName} ready</small>
                  </div>
                )}
                {selectedFile?.kind === 'audio' && selectedFile.previewUrl && (
                  <div style={{ marginTop: '10px' }}>
                    <PostAudioPlayer src={selectedFile.previewUrl} />
                    <small style={{ display: 'block', color: 'var(--fb-green)', fontSize: '11px', marginTop: '4px' }}>✓ {selectedFile.fileName} ready</small>
                  </div>
                )}
                {selectedFile?.kind === 'image' && selectedFile.previewUrl && (
                  <div style={{ marginTop: '10px', textAlign: 'center' }}>
                    <img src={selectedFile.previewUrl} alt="Preview" style={{ width: '120px', height: '100px', objectFit: 'cover', borderRadius: '6px' }} />
                    <small style={{ display: 'block', color: 'var(--fb-green)', fontSize: '11px', marginTop: '4px' }}>✓ {selectedFile.fileName} ready</small>
                  </div>
                )}
                {isPosting && selectedFile && (
                  <div style={{ marginTop: '8px', fontSize: '12px', color: 'var(--fb-blue)', fontWeight: 'bold' }}>
                    Uploading to Cloudinary... {uploadProgress}%
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={isPosting}
                className="fb-lite-btn fb-lite-btn-primary"
                style={{ width: '100%', padding: '10px', fontSize: '14px', fontWeight: '700', opacity: isPosting ? 0.7 : 1 }}
              >
                {isPosting ? `Posting (${uploadProgress}%)...` : 'Post'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ── Photo Lightbox ── */}
      {expandedImage && (
        <div
          onClick={closeLightbox}
          style={{
            position: 'fixed', top: 0, left: 0, width: '100%', height: '100%',
            backgroundColor: 'rgba(0,0,0,0.92)', zIndex: 4000,
            display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out'
          }}
        >
          <img
            src={expandedImage}
            alt=""
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: '95%', maxHeight: '95%', objectFit: 'contain', cursor: 'default' }}
          />
          <button
            onClick={closeLightbox}
            style={{
              position: 'absolute', top: '16px', right: '16px',
              background: 'rgba(255,255,255,0.2)', border: 'none', color: '#ffffff',
              fontSize: '20px', width: '36px', height: '36px', borderRadius: '50%',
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
