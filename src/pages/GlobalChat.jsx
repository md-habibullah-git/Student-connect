// File Name: src/pages/GlobalChat.jsx

import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { db, getCurrentUid, getCurrentUser } from '../firebase';
import { isUserOnline } from '../presence';
import {
  collection, addDoc, onSnapshot, query, orderBy,
  doc, setDoc, deleteDoc, updateDoc, getDoc, getDocs, where
} from 'firebase/firestore';
import {
  getActiveGlobalCallSession,
  setActiveGlobalCallSession,
  clearActiveGlobalCallSession,
  subscribeActiveGlobalCallSession
} from '../callSession';
import { sendCallNotification, sendCancelCallNotification, sendPushNotification } from '../pushNotifications';
import { FilePicker } from '@capawesome/capacitor-file-picker';
import { Capacitor, registerPlugin } from '@capacitor/core';

const RingtoneControl = Capacitor.isNativePlatform()
  ? registerPlugin('RingtoneControl')
  : null;

const stopNativeRingtone = async () => {
  if (RingtoneControl) {
    try {
      await RingtoneControl.stopRingtone();
    } catch (err) {
      console.error('❌ Stop native ringtone error:', err);
    }
  }
};

const rtcConfiguration = {
  iceServers: [
    { urls: ['stun:stun1.l.google.com:19302', 'stun:stun2.l.google.com:19302'] },
    { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
  ],
  iceCandidatePoolSize: 10,
};

const MAX_VOICE_BASE64_LENGTH = 1100000;
const MAX_VIDEO_BASE64_LENGTH = 1100000;
const MAX_VIDEO_RAW_BYTES = 750000;
const MAX_RECORDING_SECONDS = 30;

// ✅ createdAt যেকোনো format handle করে
const toMillis = (createdAt) => {
  if (!createdAt) return 0;
  if (typeof createdAt === 'number') return createdAt;
  if (typeof createdAt === 'string') return new Date(createdAt).getTime() || 0;
  if (typeof createdAt.toMillis === 'function') return createdAt.toMillis();
  if (createdAt.seconds) return createdAt.seconds * 1000;
  return 0;
};

// ✅ Time Ago — কত সময় আগে পাঠানো হয়েছে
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

const createBoostedAudio = (stream, boostLevel = 10) => {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    const audioCtx = new AudioContextClass();
    const source = audioCtx.createMediaStreamSource(stream);
    const gainNode = audioCtx.createGain();
    gainNode.gain.value = boostLevel;
    source.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    return audioCtx;
  } catch (err) {
    console.error('Volume boost error:', err);
    return null;
  }
};

const createBoostedAudioFromElement = (audioElement, boostLevel = 10) => {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    const audioCtx = new AudioContextClass();
    const source = audioCtx.createMediaElementSource(audioElement);
    const gainNode = audioCtx.createGain();
    gainNode.gain.value = boostLevel;
    source.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    return audioCtx;
  } catch (err) {
    console.error('Voice message boost error:', err);
    return null;
  }
};

const setupGlobalTileAudio = ({ stream, audioEl, audioCtxRef, gainNodeRef, keepAliveRef, isLoudspeaker }) => {
  if (!stream || !audioEl) return;
  if (audioCtxRef.current) {
    audioCtxRef.current.close().catch(() => {});
    audioCtxRef.current = null;
  }
  gainNodeRef.current = null;
  if (keepAliveRef?.current) {
    keepAliveRef.current.pause();
    keepAliveRef.current.src = '';
    keepAliveRef.current = null;
  }
  audioEl.pause();
  audioEl.srcObject = null;

  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx && stream.getAudioTracks().length > 0) {
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const gainNode = ctx.createGain();
      gainNode.gain.value = isLoudspeaker ? 25.0 : 0.65;
      gainNodeRef.current = gainNode;

      const clarityFilter = ctx.createBiquadFilter();
      clarityFilter.type = 'peaking';
      clarityFilter.frequency.setValueAtTime(1800, ctx.currentTime);
      clarityFilter.Q.setValueAtTime(1.0, ctx.currentTime);
      clarityFilter.gain.setValueAtTime(4, ctx.currentTime);

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-12, ctx.currentTime);
      compressor.knee.setValueAtTime(18, ctx.currentTime);
      compressor.ratio.setValueAtTime(12, ctx.currentTime);
      compressor.attack.setValueAtTime(0.003, ctx.currentTime);
      compressor.release.setValueAtTime(0.15, ctx.currentTime);

      source.connect(gainNode);
      gainNode.connect(clarityFilter);
      clarityFilter.connect(compressor);
      compressor.connect(ctx.destination);
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});

      // Silent WebRTC stream keeper (muted = true, volume = 0)
      audioEl.srcObject = stream;
      audioEl.muted = true;
      audioEl.volume = 0;
      audioEl.play().catch(() => {});

      if (keepAliveRef) {
        try {
          const keepAlive = new Audio('data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA');
          keepAlive.loop = true;
          keepAlive.volume = 0.001;
          keepAlive.play().catch(() => {});
          keepAliveRef.current = keepAlive;
        } catch { /* ignore */ }
      }
    } else {
      audioEl.srcObject = stream;
      audioEl.muted = false;
      audioEl.volume = isLoudspeaker ? 1.0 : 0.65;
      audioEl.play().catch(() => {});
    }
  } catch {
    audioEl.srcObject = stream;
    audioEl.muted = false;
    audioEl.volume = isLoudspeaker ? 1.0 : 0.65;
    audioEl.play().catch(() => {});
  }

  if ('mediaSession' in navigator) {
    try {
      if (typeof window.MediaMetadata === 'function') {
        navigator.mediaSession.metadata = new window.MediaMetadata({ title: 'Active Call', artist: 'StudentConnect' });
      }
      navigator.mediaSession.playbackState = 'playing';
    } catch { /* ignore */ }
  }
};

function RemoteVideoTile({ stream, label, isLoudspeaker = true }) {
  const videoRef = useRef(null);
  const audioRef = useRef(null);
  const audioCtxRef = useRef(null);
  const gainNodeRef = useRef(null);
  const keepAliveRef = useRef(null);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = true;
      videoRef.current.volume = 0;
      videoRef.current.srcObject = stream;
      videoRef.current.play().catch(() => {});
    }
    if (audioRef.current) {
      setupGlobalTileAudio({ stream, audioEl: audioRef.current, audioCtxRef, gainNodeRef, keepAliveRef, isLoudspeaker });
    }
    return () => {
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      gainNodeRef.current = null;
      if (keepAliveRef.current) {
        keepAliveRef.current.pause();
        keepAliveRef.current.src = '';
        keepAliveRef.current = null;
      }
    };
  }, [stream]);

  useEffect(() => {
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = isLoudspeaker ? 25.0 : 0.65;
    }
  }, [isLoudspeaker]);

  return (
    <div style={{ position: 'relative', background: '#111', borderRadius: '8px', overflow: 'hidden' }}>
      <video ref={videoRef} autoPlay playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      <audio ref={audioRef} autoPlay playsInline style={{ display: 'none' }} />
      <span style={{ position: 'absolute', bottom: '6px', left: '8px', color: '#fff', fontSize: '12px', background: 'rgba(0,0,0,0.5)', padding: '2px 8px', borderRadius: '10px' }}>{label}</span>
    </div>
  );
}

function RemoteAudioTile({ stream, isLoudspeaker = false }) {
  const audioRef = useRef(null);
  const audioCtxRef = useRef(null);
  const gainNodeRef = useRef(null);
  const keepAliveRef = useRef(null);

  useEffect(() => {
    if (audioRef.current) {
      setupGlobalTileAudio({ stream, audioEl: audioRef.current, audioCtxRef, gainNodeRef, keepAliveRef, isLoudspeaker });
    }
    return () => {
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      gainNodeRef.current = null;
      if (keepAliveRef.current) {
        keepAliveRef.current.pause();
        keepAliveRef.current.src = '';
        keepAliveRef.current = null;
      }
    };
  }, [stream]);

  useEffect(() => {
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = isLoudspeaker ? 25.0 : 0.65;
    }
  }, [isLoudspeaker]);

  return <audio ref={audioRef} autoPlay playsInline style={{ display: 'none' }} />;
}

function LocalAudioTile({ stream }) {
  const audioRef = useRef(null);
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.srcObject = stream;
      audioRef.current.muted = true;
      audioRef.current.play().catch(() => {});
    }
  }, [stream]);
  return <audio ref={audioRef} autoPlay playsInline muted style={{ display: 'none' }} />;
}

function VoiceMessageBubble({ src, isMe }) {
  const audioRef = useRef(null);
  const canvasRef = useRef(null);
  const analyserRef = useRef(null);
  const audioCtxRef = useRef(null);
  const rafRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);

  const activeBarColor = isMe ? 'rgba(255,255,255,0.95)' : '#0056b3';
  const idleBarColor = isMe ? 'rgba(255,255,255,0.35)' : 'rgba(0,86,179,0.3)';

  const drawIdleBars = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const barCount = 24;
    const barWidth = w / barCount - 2;
    ctx.fillStyle = idleBarColor;
    for (let i = 0; i < barCount; i++) {
      const barHeight = 3 + Math.abs(Math.sin(i * 1.3)) * 5;
      ctx.fillRect(i * (barWidth + 2), (h - barHeight) / 2, barWidth, barHeight);
    }
  };

  const drawLiveBars = () => {
    const canvas = canvasRef.current;
    const analyser = analyserRef.current;
    if (!canvas || !analyser) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    analyser.getByteFrequencyData(dataArray);
    ctx.clearRect(0, 0, w, h);
    const barCount = 24;
    const step = Math.max(1, Math.floor(bufferLength / barCount));
    const barWidth = w / barCount - 2;
    ctx.fillStyle = activeBarColor;
    for (let i = 0; i < barCount; i++) {
      const value = dataArray[i * step] || 0;
      const barHeight = Math.max(2, (value / 255) * h);
      ctx.fillRect(i * (barWidth + 2), (h - barHeight) / 2, barWidth, barHeight);
    }
    rafRef.current = requestAnimationFrame(drawLiveBars);
  };

  useEffect(() => {
    drawIdleBars();
    return () => {
      cancelAnimationFrame(rafRef.current);
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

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

  useEffect(() => {
    const audioEl = new Audio(src);
    audioEl.preload = 'metadata';
    audioRef.current = audioEl;

    const onPlay = () => { setIsPlaying(true); drawLiveBars(); };
    const onPause = () => { setIsPlaying(false); cancelAnimationFrame(rafRef.current); drawIdleBars(); };
    const onEnded = () => { setIsPlaying(false); cancelAnimationFrame(rafRef.current); drawIdleBars(); setCurrentTime(0); };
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

  const formatTime = (secs) => {
    if (!isFinite(secs) || secs < 0) return '0:00';
    return `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}`;
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 8px', minWidth: '220px', position: 'relative', overflow: 'hidden' }}>
      <button type="button" onClick={togglePlay} style={{ width: '30px', height: '30px', borderRadius: '50%', border: 'none', cursor: 'pointer', background: isMe ? 'rgba(255,255,255,0.25)' : 'rgba(0,86,179,0.12)', color: isMe ? '#fff' : '#0056b3', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, fontSize: '13px' }}>
        {isPlaying ? '⏸️' : '▶️'}
      </button>
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '120px' }}>
        <canvas ref={canvasRef} width={120} height={18} style={{ width: '100%', height: '18px' }} />
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={currentTime}
          onChange={handleSeek}
          title="Seek voice message"
          style={{ width: '100%', height: '4px', accentColor: isMe ? '#ffffff' : '#0056b3', cursor: 'pointer', margin: 0 }}
        />
      </div>
      <span style={{ fontSize: '10px', opacity: 0.85, flexShrink: 0, minWidth: '30px', textAlign: 'right' }}>
        {formatTime(isPlaying || currentTime > 0 ? currentTime : duration)}
      </span>
    </div>
  );
}

export default function GlobalChat() {
  const navigate = useNavigate();
  const location = useLocation();
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [usersCache, setUsersCache] = useState({});
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [inCall, setInCall] = useState(false);
  const [activeCallType, setActiveCallType] = useState('video');
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [isVideoOff, setIsVideoOff] = useState(false);
  const [isFrontCamera, setIsFrontCamera] = useState(true);
  const [isSpeakerOn, setIsSpeakerOn] = useState(false);
  const [callDuration, setCallDuration] = useState(0);
  const [showRejoinBtn, setShowRejoinBtn] = useState(false);
  const [activeMenuId, setActiveMenuId] = useState(null);
  const [avatarMenuFor, setAvatarMenuFor] = useState(null);
  const [replyToMessage, setReplyToMessage] = useState(null);

  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const discardRecordingRef = useRef(false);
  const capturedReplyRef = useRef(null);
  const maxDurationTimeoutRef = useRef(null);

  const recordingCanvasRef = useRef(null);
  const recordingAnalyserRef = useRef(null);
  const recordingAudioCtxRef = useRef(null);
  const recordingRafRef = useRef(null);

  // ✅ প্রতি মিনিটে re-render — time ago update
  const [, setTick] = useState(0);
  useEffect(() => {
    const interval = setInterval(() => setTick(t => t + 1), 60000);
    return () => clearInterval(interval);
  }, []);

  const [localDeletedIds, setLocalDeletedIds] = useState(() => {
    const saved = localStorage.getItem(`global_deleted_msgs_${getCurrentUid() || 'guest'}`);
    return saved ? JSON.parse(saved) : [];
  });

  const messagesEndRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const fileInputRef = useRef(null);
  const chatInputRef = useRef(null);
  const inCallRef = useRef(false);
  const localVideoRef = useRef(null);
  const sessionRef = useRef(null);
  const callStartTimeRef = useRef(null);

  const ensureSession = () => {
    if (!sessionRef.current) {
      const existing = getActiveGlobalCallSession();
      sessionRef.current = existing || {
        callType: 'video', localStream: null,
        peerConnections: {}, peerUnsubscribers: {}, remoteStreams: {}, knownPeers: new Set()
      };
    }
    return sessionRef.current;
  };

  const [remoteStreams, setRemoteStreams] = useState({});

  const currentUid = getCurrentUid() || "unknown_user";
  const currentUserName = getCurrentUser()?.displayName || "Campus Student";
  const globalRoomId = "campus_global_conference_room";

  const formatDuration = (ms) => {
    if (!ms) return '0:00';
    const totalSeconds = Math.floor(ms / 1000);
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins}:${String(secs).padStart(2, '0')}`;
  };

  const formatTimeDisplay = (timestamp) => {
    if (!timestamp) return '';
    return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  const sendGlobalMessagePushNotification = (title, body, notificationType = 'message') => {
    (async () => {
      try {
        const usersSnapshot = await Promise.race([
          getDocs(query(collection(db, "users"), where("approved", "==", true))),
          new Promise((_, reject) => setTimeout(() => reject(new Error('push-timeout')), 5000))
        ]);

        const pushPromises = usersSnapshot.docs
          .filter(d => {
            const data = d.data();
            return data.uid !== currentUid && data.pushToken;
          })
          .map(d =>
            sendPushNotification(
              d.data().pushToken,
              title,
              body,
              {
                type: String(notificationType || 'message'),
                senderId: String(currentUid || ''),
                senderName: String(currentUserName || ''),
                roomId: String(globalRoomId || ''),
                isGlobal: "true"
              }
            ).catch(err => console.error('Single push failed:', err))
          );

        await Promise.allSettled(pushPromises);
        console.log('✅ Global message push sent to', pushPromises.length, 'users');
      } catch (pushErr) {
        console.error("❌ Global message push error:", pushErr);
      }
    })();
  };

  useEffect(() => {
    const handleBeforeUnload = () => {
      if (inCallRef.current) leaveGlobalCallBeacon();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      if (inCallRef.current) leaveGlobalCall();
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [currentUid]);

  useEffect(() => { inCallRef.current = inCall; }, [inCall]);

  useEffect(() => {
    let interval;
    if (isRecording) {
      setRecordingSeconds(0);
      interval = setInterval(() => setRecordingSeconds((s) => s + 1), 1000);
    }
    return () => clearInterval(interval);
  }, [isRecording]);

  useEffect(() => {
    if (location.state?.autoJoinCall && showRejoinBtn && !inCall) {
      handleRejoinCall();
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location.state, showRejoinBtn]);

  useEffect(() => {
    const q = query(
      collection(db, "global-room-messages"),
      orderBy("createdAt", "asc")
    );
    const unsubscribeMessages = onSnapshot(q, (snapshot) => {
      const msgs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      msgs.sort((a, b) => toMillis(a.createdAt) - toMillis(b.createdAt));
      setMessages(msgs);
      localStorage.setItem('lastRead_global', String(Date.now()));
    }, (error) => console.error("Global Chat Stream Error:", error));

    const unsubscribeUsers = onSnapshot(collection(db, "users"), (snapshot) => {
      const cache = {};
      snapshot.docs.forEach(d => {
        const data = d.data();
        const uidKey = data.uid || d.id;
        cache[uidKey] = {
          photo: data.photo || "",
          online: isUserOnline(data),
          name: data.name || ""
        };
      });
      setUsersCache(cache);
    });

    const unsubscribeCall = onSnapshot(doc(db, "global-calls", globalRoomId), (snapshot) => {
      if (snapshot.exists()) {
        const callData = snapshot.data();
        if (callData.status === "ringing" || callData.status === "active") {
          const participants = callData.participants || [];
          if (participants.length === 0) {
            deleteDoc(doc(db, "global-calls", globalRoomId)).catch(() => {});
            setShowRejoinBtn(false);
            setInCall(false);
            return;
          }
          setShowRejoinBtn(true);
        }
      } else {
        setShowRejoinBtn(false);
        setInCall(false);
      }
    });

    const handleOutsideClick = () => { setActiveMenuId(null); setAvatarMenuFor(null); };
    window.addEventListener('click', handleOutsideClick);
    return () => {
      unsubscribeMessages();
      unsubscribeUsers();
      unsubscribeCall();
      window.removeEventListener('click', handleOutsideClick);
    };
  }, [currentUid, inCall]);

  const scrollToBottom = () => {
    if (messagesContainerRef.current) {
      messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
    }
  };
  useEffect(() => { scrollToBottom(); }, [messages]);

  const sendMessage = async (e) => {
    e.preventDefault();
    if (!input.trim() && selectedFiles.length === 0) return;

    try {
      const replyData = replyToMessage ? {
        text: replyToMessage.fileUrl ? "" : (replyToMessage.text || ""),
        fileUrl: replyToMessage.fileUrl || "",
        fileType: replyToMessage.fileType || "",
        senderName: replyToMessage.senderName,
        msgId: replyToMessage.id
      } : null;

      if (input.trim()) {
        await addDoc(collection(db, "global-room-messages"), {
          text: input,
          senderUid: currentUid,
          senderName: currentUserName,
          senderPhoto: usersCache[currentUid]?.photo || getCurrentUser()?.photoURL || "",
          createdAt: Date.now(),
          isEdited: false,
          isDeleted: false,
          replyTo: replyData
        });

        setInput('');

        sendGlobalMessagePushNotification(
          'New Message 💬',
          `${currentUserName}: ${input.trim()}`
        );
      }

      if (selectedFiles.length > 0) {
        await Promise.all(selectedFiles.map((fileData) =>
          addDoc(collection(db, "global-room-messages"), {
            text: "",
            fileUrl: fileData.url,
            fileType: fileData.type,
            fileName: fileData.name,
            senderUid: currentUid,
            senderName: currentUserName,
            senderPhoto: usersCache[currentUid]?.photo || getCurrentUser()?.photoURL || "",
            createdAt: Date.now(),
            isEdited: false,
            isDeleted: false,
            replyTo: replyData
          })
        ));

        const fileCount = selectedFiles.length;
        const firstType = selectedFiles[0]?.type;
        const typeLabel = firstType === 'image' ? '📷 Photo'
                        : firstType === 'video' ? '🎥 Video'
                        : '📎 File';
        const countLabel = fileCount > 1 ? ` (${fileCount})` : '';

        sendGlobalMessagePushNotification(
          'New Message 💬',
          `${currentUserName}: ${typeLabel}${countLabel}`
        );
      }

      setSelectedFiles([]);
      setReplyToMessage(null);
      setTimeout(() => chatInputRef.current?.focus(), 20);
    } catch (error) {
      console.error("Error sending message:", error);
    }
  };

  const handleEditMessage = async (msgId, currentText) => {
    setActiveMenuId(null);
    const newText = prompt("Edit your public campus message:", currentText);
    if (newText !== null && newText.trim() !== "") {
      try {
        await updateDoc(doc(db, "global-room-messages", msgId), {
          text: newText,
          isEdited: true
        });
      } catch (error) { console.error("Error editing message:", error); }
    }
  };

  const handleDeleteMessage = async (msgId, isSenderMe) => {
    setActiveMenuId(null);
    if (window.confirm("Are you sure you want to delete this message?")) {
      if (isSenderMe) {
        try {
          await updateDoc(doc(db, "global-room-messages", msgId), { isDeleted: true });
        } catch (error) { console.error("Error deleting message globally:", error); }
      } else {
        const updatedDeletedIds = [...localDeletedIds, msgId];
        setLocalDeletedIds(updatedDeletedIds);
        localStorage.setItem(`global_deleted_msgs_${currentUid}`, JSON.stringify(updatedDeletedIds));
      }
    }
  };

  const handleFileChange = async (e) => {
    if (window.Capacitor?.isNativePlatform?.()) {
      try {
        const result = await FilePicker.pickFiles({
          types: ['image/*', 'video/*'],
          readData: true,
          multiple: true,
        });

        if (result && result.files && result.files.length > 0) {
          for (const pickedFile of result.files) {
            let blob = null;
            const fileType = pickedFile.mimeType || 'image/jpeg';
            const fileName = pickedFile.name || `file-${Date.now()}.jpg`;

            if (pickedFile.data) {
              const base64Data = pickedFile.data.replace(/^data:.*;base64,/, '');
              const byteCharacters = atob(base64Data);
              const byteNumbers = new Array(byteCharacters.length);
              for (let i = 0; i < byteCharacters.length; i++) {
                byteNumbers[i] = byteCharacters.charCodeAt(i);
              }
              const byteArray = new Uint8Array(byteNumbers);
              blob = new Blob([byteArray], { type: fileType });
            }

            if (!blob) continue;
            const file = new File([blob], fileName, { type: fileType });

            if (fileType.startsWith('image/')) {
              const reader = new FileReader();
              reader.onload = (event) => {
                const img = new Image();
                img.onload = () => {
                  const canvas = document.createElement('canvas');
                  const max_width = 800;
                  const scaleResolution = max_width / img.width;
                  canvas.width = max_width;
                  canvas.height = img.height * scaleResolution;
                  const ctx = canvas.getContext('2d');
                  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                  const compressedBase64 = canvas.toDataURL('image/jpeg', 0.7);
                  setSelectedFiles((prev) => [...prev, {
                    id: Date.now() + Math.random(),
                    name: fileName,
                    url: compressedBase64,
                    type: 'image'
                  }]);
                };
                img.src = event.target.result;
              };
              reader.readAsDataURL(file);
            } else if (fileType.startsWith('video/')) {
              if (file.size > MAX_VIDEO_RAW_BYTES) {
                alert(`⚠️ "${fileName}" is too large to send as a video message (max ~750KB). Please choose a shorter/smaller clip.`);
                continue;
              }
              const reader = new FileReader();
              reader.onload = (event) => {
                const base64Result = event.target.result;
                if (base64Result.length > MAX_VIDEO_BASE64_LENGTH) {
                  alert(`⚠️ "${fileName}" is too large to send even after encoding.`);
                  return;
                }
                setSelectedFiles((prev) => [...prev, {
                  id: Date.now() + Math.random(),
                  name: fileName,
                  url: base64Result,
                  type: 'video'
                }]);
              };
              reader.readAsDataURL(file);
            }
          }
        }
      } catch (err) {
        console.error("File picker error:", err);
      }
      return;
    }

    if (!e.target.files || e.target.files.length === 0) return;
    Array.from(e.target.files).forEach((file) => {
      const fileName = file.name;
      const fileType = file.type.startsWith('image/') ? 'image'
                     : (file.type.startsWith('video/') ? 'video' : 'file');

      if (fileType === 'image') {
        const reader = new FileReader();
        reader.onload = (event) => {
          const img = new Image();
          img.onload = () => {
            const canvas = document.createElement('canvas');
            const max_width = 800;
            canvas.width = max_width;
            canvas.height = img.height * (max_width / img.width);
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            setSelectedFiles((prev) => [...prev, {
              id: Date.now() + Math.random(),
              name: fileName,
              url: canvas.toDataURL('image/jpeg', 0.7),
              type: 'image'
            }]);
          };
          img.src = event.target.result;
        };
        reader.readAsDataURL(file);
      } else if (fileType === 'video' && file.size <= MAX_VIDEO_RAW_BYTES) {
        const reader = new FileReader();
        reader.onload = (event) => {
          if (event.target.result.length <= MAX_VIDEO_BASE64_LENGTH) {
            setSelectedFiles((prev) => [...prev, {
              id: Date.now() + Math.random(),
              name: fileName,
              url: event.target.result,
              type: 'video'
            }]);
          } else {
            alert(`⚠️ "${fileName}" is too large to send even after encoding.`);
          }
        };
        reader.readAsDataURL(file);
      } else if (fileType === 'video') {
        alert(`⚠️ "${fileName}" is too large to send as a video message (max ~750KB).`);
      }
    });
    e.target.value = null;
  };

  const removeSelectedFile = (id) => {
    setSelectedFiles((prev) => prev.filter(file => file.id !== id));
  };

  const sendVoiceMessage = async (audioUrl) => {
    try {
      const reply = capturedReplyRef.current;
      const replyData = reply ? {
        text: reply.fileUrl ? "" : (reply.text || ""),
        fileUrl: reply.fileUrl || "",
        fileType: reply.fileType || "",
        senderName: reply.senderName,
        msgId: reply.id
      } : null;

      await addDoc(collection(db, "global-room-messages"), {
        text: "",
        fileUrl: audioUrl,
        fileType: 'audio',
        fileName: 'voice-message.webm',
        senderUid: currentUid,
        senderName: currentUserName,
        senderPhoto: usersCache[currentUid]?.photo || getCurrentUser()?.photoURL || "",
        createdAt: Date.now(),
        isEdited: false,
        isDeleted: false,
        replyTo: replyData
      });

      setReplyToMessage(null);
      capturedReplyRef.current = null;

      sendGlobalMessagePushNotification(
        '🎤 Voice Message',
        `${currentUserName} sent a voice message`
      );
    } catch (error) {
      console.error("Error sending voice message:", error);
    }
  };

  const drawRecordingBars = () => {
    const canvas = recordingCanvasRef.current;
    const analyser = recordingAnalyserRef.current;
    if (!canvas || !analyser) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    analyser.getByteFrequencyData(dataArray);
    ctx.clearRect(0, 0, w, h);
    const barCount = 28;
    const step = Math.max(1, Math.floor(bufferLength / barCount));
    const barWidth = w / barCount - 2;
    ctx.fillStyle = '#dc3545';
    for (let i = 0; i < barCount; i++) {
      const value = dataArray[i * step] || 0;
      const barHeight = Math.max(2, (value / 255) * h);
      ctx.fillRect(i * (barWidth + 2), (h - barHeight) / 2, barWidth, barHeight);
    }
    recordingRafRef.current = requestAnimationFrame(drawRecordingBars);
  };

  const stopRecordingVisualizer = () => {
    cancelAnimationFrame(recordingRafRef.current);
    if (recordingAudioCtxRef.current) {
      recordingAudioCtxRef.current.close().catch(() => {});
      recordingAudioCtxRef.current = null;
    }
    recordingAnalyserRef.current = null;
  };

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        }
      });

      try {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        const audioCtx = new AudioContextClass();
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 64;
        source.connect(analyser);
        recordingAudioCtxRef.current = audioCtx;
        recordingAnalyserRef.current = analyser;
        drawRecordingBars();
      } catch (visualizerErr) {}

      let recorderOptions = { audioBitsPerSecond: 128000 };
      if (window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
        recorderOptions.mimeType = 'audio/webm;codecs=opus';
      }
      const recorder = new MediaRecorder(stream, recorderOptions);
      audioChunksRef.current = [];
      discardRecordingRef.current = false;
      capturedReplyRef.current = replyToMessage;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };

      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        stopRecordingVisualizer();
        clearTimeout(maxDurationTimeoutRef.current);
        if (discardRecordingRef.current) { audioChunksRef.current = []; return; }
        const audioBlob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        const reader = new FileReader();
        reader.onload = (event) => {
          const audioUrl = event.target.result;
          if (audioUrl.length > MAX_VOICE_BASE64_LENGTH) {
            alert("This voice message is too large to send, even after compression. Please record a shorter message.");
            return;
          }
          sendVoiceMessage(audioUrl);
        };
        reader.readAsDataURL(audioBlob);
      };

      recorder.start();
      mediaRecorderRef.current = recorder;
      setIsRecording(true);

      maxDurationTimeoutRef.current = setTimeout(() => {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
          discardRecordingRef.current = true;
          mediaRecorderRef.current.stop();
          setIsRecording(false);
          alert("Voice messages can be up to 30 seconds long. Recording has been stopped and discarded — please try again.");
        }
      }, MAX_RECORDING_SECONDS * 1000);
    } catch (error) {
      console.error("Microphone access error:", error);
      alert("🎤 Microphone access was denied or is unavailable.");
    }
  };

  const stopAndSendRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      clearTimeout(maxDurationTimeoutRef.current);
      discardRecordingRef.current = false;
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  const cancelRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      clearTimeout(maxDurationTimeoutRef.current);
      discardRecordingRef.current = true;
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  const getLocalStream = async (callType = 'video') => {
    const s = ensureSession();
    if (s.localStream) return s.localStream;
    const stream = await navigator.mediaDevices.getUserMedia({ 
      video: callType === 'video' ? { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } : false, 
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } 
    });
    s.localStream = stream;
    s.callType = callType;
    return stream;
  };

  useEffect(() => {
    let timer;
    if (inCall) {
      timer = setInterval(() => setCallDuration(d => d + 1), 1000);
    } else {
      setCallDuration(0);
      setIsMicMuted(false);
      setIsVideoOff(false);
      setIsFrontCamera(true);
    }
    return () => clearInterval(timer);
  }, [inCall]);

  const formatCallDuration = (secs) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const toggleMic = () => {
    const stream = sessionRef.current?.localStream;
    if (stream) {
      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length > 0) {
        const nextEnabled = !audioTracks[0].enabled;
        audioTracks.forEach(t => { t.enabled = nextEnabled; });
        setIsMicMuted(!nextEnabled);
      }
    }
  };

  const toggleVideo = () => {
    const stream = sessionRef.current?.localStream;
    if (stream) {
      const videoTracks = stream.getVideoTracks();
      if (videoTracks.length > 0) {
        const nextEnabled = !videoTracks[0].enabled;
        videoTracks.forEach(t => { t.enabled = nextEnabled; });
        setIsVideoOff(!nextEnabled);
      } else if (activeCallType === 'video') {
        switchToVideoCall();
      }
    }
  };

  const switchToVideoCall = async () => {
    try {
      const s = ensureSession();
      const stream = s.localStream || await getLocalStream('video');
      if (!stream) return;

      const camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      });
      const newVideoTrack = camStream.getVideoTracks()[0];
      if (!newVideoTrack) return;

      const oldTrack = stream.getVideoTracks()[0];
      if (oldTrack) {
        oldTrack.stop();
        stream.removeTrack(oldTrack);
      }
      stream.addTrack(newVideoTrack);
      if (localVideoRef.current) {
        localVideoRef.current.muted = true;
        localVideoRef.current.volume = 0;
        localVideoRef.current.srcObject = stream;
        localVideoRef.current.play().catch(() => {});
      }

      const pcs = s.peerConnections || {};
      for (const [peerUid, pc] of Object.entries(pcs)) {
        const senders = pc.getSenders ? pc.getSenders() : [];
        const videoSender = senders.find(snd => snd.track && snd.track.kind === 'video');
        if (videoSender) {
          await videoSender.replaceTrack(newVideoTrack);
        } else {
          pc.addTrack(newVideoTrack, stream);
          try {
            const isInitiator = currentUid < peerUid;
            const pairKey = isInitiator ? `${currentUid}_${peerUid}` : `${peerUid}_${currentUid}`;
            const connRef = doc(db, "global-calls", globalRoomId, "connections", pairKey);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            await setDoc(connRef, { offer: { type: offer.type, sdp: offer.sdp }, upgradedAt: Date.now() }, { merge: true });
          } catch { /* ignore */ }
        }
      }

      s.callType = 'video';
      setActiveCallType('video');
      setIsVideoOff(false);
      setIsFrontCamera(true);
      setIsSpeakerOn(true);
      setActiveGlobalCallSession(s);
      await updateDoc(doc(db, "global-calls", globalRoomId), { callType: 'video' }).catch(() => {});
    } catch (err) {
      console.error("Switch to global video call failed:", err);
      alert("📹 Could not access camera to switch to video call.");
    }
  };

  const flipCamera = async () => {
    try {
      const stream = sessionRef.current?.localStream;
      if (!stream || activeCallType !== 'video') return;
      const targetFacing = isFrontCamera ? 'environment' : 'user';
      const oldTrack = stream.getVideoTracks()[0];
      const oldDeviceId = oldTrack?.getSettings?.()?.deviceId;

      if (oldTrack) {
        oldTrack.stop();
        stream.removeTrack(oldTrack);
        await new Promise(r => setTimeout(r, 100));
      }

      let newStream = null;
      try {
        newStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { exact: targetFacing } },
          audio: false
        });
      } catch {
        try {
          newStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: targetFacing },
            audio: false
          });
        } catch {
          newStream = null;
        }
      }

      const currentTrack = newStream?.getVideoTracks()?.[0];
      if (!currentTrack || (oldDeviceId && currentTrack.getSettings?.()?.deviceId === oldDeviceId)) {
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const videoDevices = devices.filter(d => d.kind === 'videoinput');
          if (videoDevices.length > 1) {
            const currentIdx = videoDevices.findIndex(d => d.deviceId === oldDeviceId);
            const nextDevice = videoDevices[(currentIdx + 1) % videoDevices.length];
            if (currentTrack) currentTrack.stop();
            newStream = await navigator.mediaDevices.getUserMedia({
              video: { deviceId: { exact: nextDevice.deviceId } },
              audio: false
            });
          }
        } catch { /* ignore */ }
      }

      const newVideoTrack = newStream?.getVideoTracks()?.[0];
      if (newVideoTrack) {
        stream.addTrack(newVideoTrack);
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = stream;
          localVideoRef.current.play().catch(() => {});
        }
        const pcs = sessionRef.current?.peerConnections || {};
        for (const pc of Object.values(pcs)) {
          const senders = pc.getSenders ? pc.getSenders() : [];
          const videoSender = senders.find(s => s.track && s.track.kind === 'video');
          if (videoSender) {
            await videoSender.replaceTrack(newVideoTrack);
          }
        }
        setIsFrontCamera(!isFrontCamera);
        setIsVideoOff(false);
      }
    } catch (err) {
      console.warn("Could not switch conference camera:", err);
    }
  };

  useEffect(() => {
    const existing = getActiveGlobalCallSession();
    if (existing && (existing.localStream || Object.keys(existing.peerConnections).length > 0)) {
      sessionRef.current = existing;
      setActiveCallType(existing.callType || 'video');
      setRemoteStreams({ ...existing.remoteStreams });
      setInCall(true);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeActiveGlobalCallSession((s) => {
      if (!s) {
        sessionRef.current = null;
        setInCall(false);
        setActiveCallType('video');
        setRemoteStreams({});
        if (localVideoRef.current) localVideoRef.current.srcObject = null;
      }
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (inCall && localVideoRef.current && sessionRef.current?.localStream) {
      localVideoRef.current.srcObject = sessionRef.current.localStream;
      localVideoRef.current.play().catch(() => {});
    }
  }, [inCall]);

  const connectToPeer = async (peerUid) => {
    const s = ensureSession();
    if (!peerUid || peerUid === currentUid || s.peerConnections[peerUid]) return;

    const isInitiator = currentUid < peerUid;
    const pairKey = isInitiator ? `${currentUid}_${peerUid}` : `${peerUid}_${currentUid}`;
    const connRef = doc(db, "global-calls", globalRoomId, "connections", pairKey);
    const myCandidatesRef = collection(connRef, isInitiator ? "candidatesA" : "candidatesB");
    const theirCandidatesRef = collection(connRef, isInitiator ? "candidatesB" : "candidatesA");

    try {
      const pc = new RTCPeerConnection(rtcConfiguration);
      s.peerConnections[peerUid] = pc;

      const pendingCandidates = [];

      const stream = await getLocalStream(s.callType);
      stream.getTracks().forEach(track => pc.addTrack(track, stream));

      const remoteStream = new MediaStream();
      s.remoteStreams[peerUid] = remoteStream;
      setRemoteStreams(prev => ({ ...prev, [peerUid]: remoteStream }));

      pc.addEventListener('track', (event) => {
        event.streams[0].getTracks().forEach(track => { remoteStream.addTrack(track); });
        setRemoteStreams(prev => ({ ...prev, [peerUid]: remoteStream }));
      });

      pc.addEventListener('icecandidate', (event) => {
        if (event.candidate) { addDoc(myCandidatesRef, event.candidate.toJSON()); }
      });

      pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'failed') { removeStalePeerFromRoom(peerUid); }
      });

      const addPendingCandidates = async () => {
        while (pendingCandidates.length > 0) {
          const candidate = pendingCandidates.shift();
          try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch (err) {}
        }
      };

      const unsubscribers = [
        onSnapshot(theirCandidatesRef, (snapshot) => {
          snapshot.docChanges().forEach((change) => {
            if (change.type === 'added') {
              const candidateData = change.doc.data();
              if (pc.remoteDescription) {
                pc.addIceCandidate(new RTCIceCandidate(candidateData)).catch(() => {});
              } else {
                pendingCandidates.push(candidateData);
              }
            }
          });
        })
      ];

      if (isInitiator) {
        const [staleA, staleB] = await Promise.all([
          getDocs(collection(connRef, "candidatesA")),
          getDocs(collection(connRef, "candidatesB"))
        ]);
        await Promise.all([...staleA.docs, ...staleB.docs].map(d => deleteDoc(d.ref)));

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await setDoc(connRef, { offer: { type: offer.type, sdp: offer.sdp } }, { merge: true });

        unsubscribers.push(onSnapshot(connRef, async (snap) => {
          const data = snap.data();
          if (data?.answer && !pc.currentRemoteDescription) {
            await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
            await addPendingCandidates();
          }
        }));
      } else {
        unsubscribers.push(onSnapshot(connRef, async (snap) => {
          const data = snap.data();
          if (data?.offer && !pc.currentRemoteDescription && !pc.localDescription) {
            try {
              await pc.setRemoteDescription(new RTCSessionDescription(data.offer));
              await addPendingCandidates();
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              await updateDoc(connRef, { answer: { type: answer.type, sdp: answer.sdp } });
            } catch (err) {}
          }
        }));
      }

      s.peerUnsubscribers[peerUid] = unsubscribers;
    } catch (err) {}
  };

  const disconnectFromPeer = (peerUid) => {
    const s = sessionRef.current;
    if (!s) return;
    const pc = s.peerConnections[peerUid];
    if (pc) { pc.close(); delete s.peerConnections[peerUid]; }
    const unsubs = s.peerUnsubscribers[peerUid];
    if (unsubs) { unsubs.forEach(u => u && u()); delete s.peerUnsubscribers[peerUid]; }
    if (s.remoteStreams[peerUid]) {
      s.remoteStreams[peerUid].getTracks().forEach(track => track.stop());
      delete s.remoteStreams[peerUid];
    }
    setRemoteStreams(prev => {
      const next = { ...prev };
      delete next[peerUid];
      return next;
    });
  };

  const removeStalePeerFromRoom = async (peerUid) => {
    disconnectFromPeer(peerUid);
    try {
      const callRef = doc(db, "global-calls", globalRoomId);
      const snap = await getDoc(callRef);
      if (snap.exists()) {
        const updated = (snap.data().participants || []).filter(id => id !== peerUid);
        if (updated.length === 0) await deleteDoc(callRef);
        else await updateDoc(callRef, { participants: updated });
      }
    } catch (err) {}
  };

  const deletePeerConnectionData = async (peerUid) => {
    try {
      const callRef = doc(db, "global-calls", globalRoomId);
      const isInitiator = currentUid < peerUid;
      const pairKey = isInitiator ? `${currentUid}_${peerUid}` : `${peerUid}_${currentUid}`;
      const connRef = doc(callRef, "connections", pairKey);

      const [subA, subB] = await Promise.all([
        getDocs(collection(connRef, "candidatesA")),
        getDocs(collection(connRef, "candidatesB"))
      ]);
      await Promise.all([...subA.docs, ...subB.docs].map(c => deleteDoc(c.ref)));

      await deleteDoc(connRef).catch(() => {});
    } catch (err) {}
  };

  useEffect(() => {
    if (!inCall) return;
    const s = ensureSession();
    const callRef = doc(db, "global-calls", globalRoomId);
    const unsubscribe = onSnapshot(callRef, (snap) => {
      if (!snap.exists()) return;
      const otherParticipants = (snap.data().participants || []).filter(uid => uid !== currentUid);
      const currentSet = new Set(otherParticipants);
      otherParticipants.forEach(uid => {
        if (!s.knownPeers.has(uid)) connectToPeer(uid);
      });
      s.knownPeers.forEach(uid => {
        if (!currentSet.has(uid)) {
          disconnectFromPeer(uid);
          deletePeerConnectionData(uid);
        }
      });
      s.knownPeers = currentSet;
    });
    return () => unsubscribe();
  }, [inCall]);

  const initiateGlobalCall = async (callType = 'video') => {
    try {
      const callRef = doc(db, "global-calls", globalRoomId);
      const oldConnections = await getDocs(collection(callRef, "connections"));
      await Promise.all(oldConnections.docs.map(async (d) => {
        const [subA, subB] = await Promise.all([
          getDocs(collection(d.ref, "candidatesA")),
          getDocs(collection(d.ref, "candidatesB"))
        ]);
        await Promise.all([...subA.docs, ...subB.docs].map(c => deleteDoc(c.ref)));
        await deleteDoc(d.ref);
      }));
      await deleteDoc(callRef).catch(() => {});

      sessionRef.current = null;
      clearActiveGlobalCallSession();
      setRemoteStreams({});
      localStorage.removeItem('globalCallHistory');

      await getLocalStream(callType);
      const startedAt = Date.now();
      await setDoc(callRef, {
        status: "ringing",
        callType,
        hostName: currentUserName,
        hostId: currentUid,
        roomId: globalRoomId,
        participants: [currentUid],
        callStartedAt: startedAt,
        callHistory: {
          [currentUid]: { name: currentUserName, joinedAt: startedAt }
        }
      });

      try {
        const usersSnapshot = await getDocs(query(collection(db, "users"), where("approved", "==", true)));
        const pushPromises = usersSnapshot.docs
          .filter(d => d.data().uid !== currentUid && d.data().pushToken)
          .map(d =>
            sendCallNotification(
              d.data().pushToken,
              currentUserName,
              callType,
              globalRoomId,
              { isGlobalCall: true }
            )
          );
        await Promise.all(pushPromises);
      } catch (pushErr) {
        console.error("Push notification error:", pushErr);
      }

      callStartTimeRef.current = startedAt;
      setIsSpeakerOn(callType === 'video');
      setActiveCallType(callType);
      setInCall(true);
      setActiveGlobalCallSession(sessionRef.current);
    } catch (err) {
      console.error("Error initiating global call:", err);
      alert("🎤 Could not start the conference. Camera/microphone permission may be needed.");
    }
  };

  const handleRejoinCall = async () => {
    try {
      const callDocRef = doc(db, "global-calls", globalRoomId);
      const snapshot = await getDoc(callDocRef);
      if (snapshot.exists()) {
        const data = snapshot.data();
        const callType = data.callType || 'video';
        await getLocalStream(callType);
        const updatedParts = data.participants || [];
        if (!updatedParts.includes(currentUid)) updatedParts.push(currentUid);
        const callHistory = data.callHistory || {};
        if (!callHistory[currentUid]) {
          callHistory[currentUid] = { name: currentUserName, joinedAt: Date.now() };
        }
        await updateDoc(callDocRef, {
          participants: updatedParts,
          callHistory,
          ...(updatedParts.length > 1 ? { status: 'accepted' } : {})
        });
        callStartTimeRef.current = Date.now();
        setIsSpeakerOn(callType === 'video');
        setActiveCallType(callType);
        setInCall(true);
        setActiveGlobalCallSession(sessionRef.current);
      }
    } catch (err) {
      console.error("Error rejoining call:", err);
      alert("🎤 Could not join the conference. Camera/microphone permission may be needed.");
    }
  };

  const sendGlobalCancelNotifications = async () => {
    try {
      await stopNativeRingtone();
      const usersSnapshot = await getDocs(query(collection(db, "users"), where("approved", "==", true)));
      const cancelPromises = usersSnapshot.docs
        .filter(d => d.data().uid !== currentUid && d.data().pushToken)
        .map(d => sendCancelCallNotification(d.data().pushToken, globalRoomId));
      await Promise.all(cancelPromises);
      console.log('✅ Global cancel notifications sent');
    } catch (err) {
      console.error("❌ Global cancel notification error:", err);
    }
  };

  const leaveGlobalCallBeacon = () => {
    try {
      const callDocRef = doc(db, "global-calls", globalRoomId);
      getDoc(callDocRef).then(async (snapshot) => {
        if (snapshot.exists()) {
          const data = snapshot.data();
          const updatedParts = (data.participants || []).filter(id => id !== currentUid);
          const callHistory = data.callHistory || {};
          if (callHistory[currentUid] && callHistory[currentUid].joinedAt) {
            callHistory[currentUid].leftAt = Date.now();
            callHistory[currentUid].duration = callHistory[currentUid].leftAt - callHistory[currentUid].joinedAt;
          }
          if (updatedParts.length === 0) {
            if (data.callStartedAt) {
              callHistory.totalDuration = Date.now() - data.callStartedAt;
            }
            const callTypeIcon = data.callType === 'audio' ? '🎙️' : '📹';
            const callTypeLabel = data.callType === 'audio' ? 'Audio call' : 'Video call';
            const callSummaryText = `${callTypeIcon} ${callTypeLabel} • ${formatTimeDisplay(data.callStartedAt)} - ${formatTimeDisplay(Date.now())}\n👥 Group call • ${formatDuration(callHistory.totalDuration)} min`;

            await addDoc(collection(db, "global-room-messages"), {
              text: callSummaryText,
              senderUid: 'system',
              senderName: 'System',
              senderPhoto: '',
              createdAt: Date.now(),
              isEdited: false,
              isDeleted: false,
              replyTo: null,
              isCallSummary: true
            });
            localStorage.removeItem('globalCallHistory');
          } else {
            await updateDoc(callDocRef, { participants: updatedParts, callHistory }).catch(() => {});
          }
        }
      }).catch(() => {});
    } catch (err) {}
  };

  const leaveGlobalCall = async () => {
    await stopNativeRingtone();
    await sendGlobalCancelNotifications();

    try {
      const callDocRef = doc(db, "global-calls", globalRoomId);
      const snapshot = await getDoc(callDocRef);
      if (snapshot.exists()) {
        const data = snapshot.data();
        const updatedParts = (data.participants || []).filter(id => id !== currentUid);
        const callHistory = data.callHistory || {};
        if (callHistory[currentUid] && callHistory[currentUid].joinedAt) {
          callHistory[currentUid].leftAt = Date.now();
          callHistory[currentUid].duration = callHistory[currentUid].leftAt - callHistory[currentUid].joinedAt;
        }
        if (updatedParts.length === 0) {
          if (data.callStartedAt) {
            callHistory.totalDuration = Date.now() - data.callStartedAt;
          }

          const callTypeIcon = data.callType === 'audio' ? '🎙️' : '📹';
          const callTypeLabel = data.callType === 'audio' ? 'Audio call' : 'Video call';
          const memberCount = Object.keys(callHistory).filter(k => k !== 'totalDuration').length;

          let callSummaryText;
          if (memberCount <= 1) {
            callSummaryText = `❌ You missed a group ${callTypeLabel.toLowerCase()} • ${formatTimeDisplay(data.callStartedAt)}`;
          } else {
            callSummaryText = `${callTypeIcon} ${callTypeLabel} • ${formatTimeDisplay(data.callStartedAt)} - ${formatTimeDisplay(Date.now())}\n👥 Group call • ${formatDuration(callHistory.totalDuration)} min`;
          }

          await addDoc(collection(db, "global-room-messages"), {
            text: callSummaryText,
            senderUid: 'system',
            senderName: 'System',
            senderPhoto: '',
            createdAt: Date.now(),
            isEdited: false,
            isDeleted: false,
            replyTo: null,
            isCallSummary: true
          });

          const oldConnections = await getDocs(collection(callDocRef, "connections"));
          await Promise.all(oldConnections.docs.map(async (d) => {
            const [subA, subB] = await Promise.all([
              getDocs(collection(d.ref, "candidatesA")),
              getDocs(collection(d.ref, "candidatesB"))
            ]);
            await Promise.all([...subA.docs, ...subB.docs].map(c => deleteDoc(c.ref)));
            await deleteDoc(d.ref);
          }));
          await deleteDoc(callDocRef).catch(() => {});
        } else {
          await updateDoc(callDocRef, { participants: updatedParts, callHistory });
        }
      }
    } catch (err) {}

    const s = sessionRef.current;
    if (s) {
      Object.keys(s.peerConnections).forEach(disconnectFromPeer);
      if (s.localStream) s.localStream.getTracks().forEach(t => t.stop());
    }
    sessionRef.current = null;
    clearActiveGlobalCallSession();
    setInCall(false);
    setActiveCallType('video');
    setRemoteStreams({});
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
  };

  const toggleMenu = (e, msgId) => {
    e.stopPropagation();
    setActiveMenuId(activeMenuId === msgId ? null : msgId);
  };

  const MicIcon = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path>
      <path d="M19 10v2a7 7 0 0 1-14 0v-2"></path>
      <line x1="12" y1="19" x2="12" y2="23"></line>
      <line x1="8" y1="23" x2="16" y2="23"></line>
    </svg>
  );

  const HangUpIcon = () => (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1a1 1 0 0 1-1 1c-1.24 0-2.45-.2-3.57-.57a1 1 0 0 1-.68-.95v-3.5a1 1 0 0 1 .74-.97A17.9 17.9 0 0 1 12 7c1.99 0 3.91.31 5.71.88a1 1 0 0 1 .74.97v3.5a1 1 0 0 1-.68.95 11.9 11.9 0 0 1-3.57.57 1 1 0 0 1-1-1v-3.1A17.9 17.9 0 0 0 12 9z" />
    </svg>
  );

  const VideoCallIcon = () => (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="23 7 16 12 23 17 23 7"></polygon>
      <rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect>
    </svg>
  );

  const AudioCallIcon = () => (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"></path>
    </svg>
  );

  const formatRecordingTime = (secs) => `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;

  return (
    <div style={{ maxWidth: '600px', margin: '0 auto -20px auto', fontFamily: 'inherit', height: 'calc(100dvh - 88px)', maxHeight: 'calc(100dvh - 88px)', display: 'flex', flexDirection: 'column', background: 'var(--fb-bg)', border: '1px solid var(--fb-card-border-subtle)', borderRadius: '8px', boxShadow: 'var(--fb-shadow)', overflow: 'hidden', position: 'relative' }}>
      <style>{`
        @keyframes pulse { 0% { opacity: 0.5; } 50% { opacity: 1; } 100% { opacity: 0.5; } }
        .dynamic-chat-input { color: var(--fb-text) !important; }
        .dynamic-chat-input::placeholder { color: var(--fb-text-secondary) !important; opacity: 0.7; }
        .rejoin-pulse-btn { background: #28a745; color: white; border: none; padding: 6px 12px; border-radius: 16px; cursor: pointer; font-weight: bold; font-size: 12px; display: flex; align-items: center; gap: 4px; animation: pulse 2s infinite; }
        .threedot-dropdown-menu { position: absolute; bottom: 100%; right: 0; background: var(--fb-card); border: 1px solid var(--fb-card-border); border-radius: 8px; box-shadow: var(--fb-shadow-md); padding: 5px 0; z-index: 10; min-width: 100px; text-align: left; display: flex; flexDirection: column; }
        .threedot-menu-item { background: none; border: none; padding: 6px 12px; font-size: 12px; cursor: pointer; text-align: left; width: 100%; font-weight: 600; color: var(--fb-text); }
        .threedot-menu-item.reply-btn { color: var(--fb-green); } .threedot-menu-item.edit-btn { color: var(--fb-blue); } .threedot-menu-item.delete-btn { color: var(--fb-red); } .threedot-menu-item:hover { background: var(--fb-hover); }
        .threedot-action-btn { background: none; border: none; cursor: pointer; font-size: 16px; color: var(--fb-text-muted); padding: 2px 4px; border-radius: 4px; }
        @keyframes recordPulse { 0% { opacity: 1; } 50% { opacity: 0.35; } 100% { opacity: 1; } }
        .recording-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--fb-red); animation: recordPulse 1.2s infinite; display: inline-block; flex-shrink: 0; }
        .recording-label { color: var(--fb-red) !important; font-weight: bold; font-size: 13px; }
        .call-summary-msg { background: var(--fb-card) !important; border: 1px solid var(--fb-card-border-subtle) !important; text-align: center; color: var(--fb-text-secondary); }
      `}</style>

      {inCall && (
        <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', zIndex: 999, backgroundColor: '#000', display: 'flex', flexDirection: 'column' }}>
          {/* Top Header Overlay */}
          <div style={{ position: 'absolute', top: '16px', left: '16px', right: '16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', zIndex: 10, background: 'rgba(0,0,0,0.5)', padding: '8px 14px', borderRadius: '30px', backdropFilter: 'blur(8px)' }}>
            <div>
              <strong style={{ color: '#fff', fontSize: '13px', display: 'block', lineHeight: 1.2 }}>🌐 Campus Conference</strong>
              <span style={{ color: 'rgba(255,255,255,0.75)', fontSize: '11px' }}>
                {Object.keys(remoteStreams).length + 1} participants · {formatCallDuration(callDuration)}
              </span>
            </div>
            {isMicMuted && (
              <span style={{ background: '#fa3e3e', color: '#fff', fontSize: '10px', padding: '2px 8px', borderRadius: '10px', fontWeight: 'bold' }}>
                MIC MUTED
              </span>
            )}
          </div>

          {activeCallType === 'audio' ? (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '18px', color: '#fff', padding: '60px 16px 90px 16px' }}>
              <div style={{ width: '90px', height: '90px', borderRadius: '50%', background: 'rgba(255,255,255,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '34px' }}>🎙️</div>
              <p style={{ margin: 0, fontSize: '16px', fontWeight: 'bold' }}>Audio Conference — {Object.keys(remoteStreams).length + 1} in the room</p>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center', padding: '0 20px' }}>
                <span style={{ background: 'rgba(255,255,255,0.15)', padding: '5px 12px', borderRadius: '16px', fontSize: '12px' }}>You {isMicMuted ? '(Muted)' : ''}</span>
                {Object.keys(remoteStreams).map(uid => (
                  <span key={uid} style={{ background: 'rgba(255,255,255,0.15)', padding: '5px 12px', borderRadius: '16px', fontSize: '12px' }}>{usersCache[uid]?.name || 'Student'}</span>
                ))}
              </div>
              {sessionRef.current?.localStream && <LocalAudioTile stream={sessionRef.current.localStream} />}
              {Object.entries(remoteStreams).map(([uid, stream]) => (
                <RemoteAudioTile key={uid} stream={stream} isLoudspeaker={isSpeakerOn} />
              ))}
            </div>
          ) : (
            <div style={{ flex: 1, display: 'grid', gridTemplateColumns: `repeat(${Math.max(1, Math.min(Math.ceil(Math.sqrt(Object.keys(remoteStreams).length + 1)), 3))}, 1fr)`, gap: '4px', padding: '60px 4px 90px 4px', overflow: 'auto' }}>
              <div style={{ position: 'relative', background: '#111', borderRadius: '8px', overflow: 'hidden' }}>
                <video 
                  ref={localVideoRef} 
                  autoPlay 
                  playsInline 
                  muted 
                  style={{ 
                    width: '100%', 
                    height: '100%', 
                    objectFit: 'cover',
                    display: isVideoOff ? 'none' : 'block',
                    transform: isFrontCamera ? 'scaleX(-1)' : 'none'
                  }} 
                />
                {isVideoOff && (
                  <div style={{ width: '100%', height: '100%', minHeight: '120px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: '26px', background: '#222' }}>
                    🚫
                  </div>
                )}
                <span style={{ position: 'absolute', bottom: '6px', left: '8px', color: '#fff', fontSize: '12px', background: 'rgba(0,0,0,0.6)', padding: '2px 8px', borderRadius: '10px' }}>
                  You {isMicMuted ? '🔇' : ''}
                </span>
              </div>
              {Object.entries(remoteStreams).map(([uid, stream]) => (
                <RemoteVideoTile key={uid} stream={stream} label={usersCache[uid]?.name || 'Student'} isLoudspeaker={isSpeakerOn} />
              ))}
            </div>
          )}

          {/* Floating Messenger Call Controls Dock */}
          <div style={{ 
            position: 'absolute', bottom: '24px', left: '50%', transform: 'translateX(-50%)', 
            display: 'flex', alignItems: 'center', gap: '14px', zIndex: 20,
            background: 'rgba(20,20,25,0.78)', padding: '10px 18px', borderRadius: '35px',
            backdropFilter: 'blur(12px)', boxShadow: '0 8px 24px rgba(0,0,0,0.5)'
          }}>
            {/* Mic Toggle Button */}
            <button
              onClick={toggleMic}
              title={isMicMuted ? "Unmute Microphone" : "Mute Microphone"}
              style={{
                background: isMicMuted ? '#fa3e3e' : 'rgba(255,255,255,0.18)',
                color: '#fff', border: 'none', width: '46px', height: '46px', borderRadius: '50%',
                cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                transition: 'all 0.15s ease'
              }}
            >
              <span style={{ fontSize: '18px' }}>{isMicMuted ? '🔇' : '🎙️'}</span>
            </button>

            {/* Video Camera Toggle Button (or Switch to Video Call during Audio Call) */}
            {activeCallType === 'video' ? (
              <button
                onClick={toggleVideo}
                title={isVideoOff ? "Turn Camera On" : "Turn Camera Off"}
                style={{
                  background: isVideoOff ? '#fa3e3e' : 'rgba(255,255,255,0.18)',
                  color: '#fff', border: 'none', width: '46px', height: '46px', borderRadius: '50%',
                  cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                  transition: 'all 0.15s ease'
                }}
              >
                <span style={{ fontSize: '18px' }}>{isVideoOff ? '🚫' : '📹'}</span>
              </button>
            ) : (
              <button
                onClick={switchToVideoCall}
                title="Switch to Video Call"
                style={{
                  background: 'rgba(255,255,255,0.18)',
                  color: '#fff', border: 'none', width: '46px', height: '46px', borderRadius: '50%',
                  cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                  transition: 'all 0.15s ease'
                }}
              >
                <span style={{ fontSize: '18px' }}>📹</span>
              </button>
            )}

            {/* Flip Camera Button */}
            {activeCallType === 'video' && (
              <button
                onClick={flipCamera}
                title="Switch Camera (Front/Rear)"
                style={{
                  background: 'rgba(255,255,255,0.18)',
                  color: '#fff', border: 'none', width: '46px', height: '46px', borderRadius: '50%',
                  cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                  transition: 'all 0.15s ease'
                }}
              >
                <span style={{ fontSize: '18px' }}>🔄</span>
              </button>
            )}

            {/* Loudspeaker Toggle Button */}
            <button
              onClick={() => {
                const next = !isSpeakerOn;
                setIsSpeakerOn(next);
                try {
                  window.AndroidAudio?.setSpeakerphoneOn?.(next);
                  window.AudioToggle?.setAudioMode?.(next ? 'speaker' : 'earpiece');
                  window.dispatchEvent(new CustomEvent('sc-speaker-toggle', { detail: { speaker: next } }));
                } catch { /* ignore */ }
              }}
              title={isSpeakerOn ? "Loudspeaker On" : "Normal Speaker"}
              style={{
                background: isSpeakerOn ? '#1877f2' : 'rgba(255,255,255,0.18)',
                color: '#fff', border: 'none', width: '46px', height: '46px', borderRadius: '50%',
                cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                transition: 'all 0.15s ease'
              }}
            >
              <span style={{ fontSize: '18px' }}>{isSpeakerOn ? '🔊' : '🔈'}</span>
            </button>

            {/* End Call Button */}
            <button 
              onClick={leaveGlobalCall} 
              title="Leave call" 
              style={{ 
                background: '#dc3545', color: '#fff', border: 'none', width: '50px', height: '50px', 
                borderRadius: '50%', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', 
                boxShadow: '0 4px 12px rgba(220,53,69,0.4)', transition: 'all 0.15s ease' 
              }}
            >
              <HangUpIcon />
            </button>
          </div>
        </div>
      )}

      {/* ── FB Lite Group Header ── */}
      <div style={{ padding: '10px 14px', background: 'var(--fb-header, #1877f2)', color: '#ffffff', display: 'flex', justifyContent: 'space-between', alignItems: 'center', boxShadow: '0 1px 3px rgba(0,0,0,0.1)', position: 'sticky', top: 0, zIndex: 30, flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button onClick={() => navigate(-1)} style={{ background: 'rgba(255,255,255,0.2)', border: 'none', color: '#ffffff', width: '32px', height: '32px', borderRadius: '50%', cursor: 'pointer', fontWeight: 'bold', fontSize: '15px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}>
            ←
          </button>
          <div>
            <h3 style={{ margin: 0, fontSize: '15px', fontWeight: '700', color: '#ffffff', lineHeight: 1.2 }}>Campus Global Room</h3>
            <span style={{ fontSize: '11px', color: 'rgba(255,255,255,0.85)' }}>Public Conference & Chat</span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
          {!inCall && !showRejoinBtn && (
            <>
              <button onClick={() => initiateGlobalCall('audio')} title="Audio conference" style={{ background: 'rgba(255,255,255,0.2)', color: '#ffffff', border: 'none', width: '34px', height: '34px', borderRadius: '50%', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <AudioCallIcon />
              </button>
              <button onClick={() => initiateGlobalCall('video')} title="Video conference" style={{ background: 'rgba(255,255,255,0.2)', color: '#ffffff', border: 'none', width: '34px', height: '34px', borderRadius: '50%', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <VideoCallIcon />
              </button>
            </>
          )}
          {!inCall && showRejoinBtn && <button onClick={handleRejoinCall} className="rejoin-pulse-btn">🟢 Rejoin</button>}
        </div>
      </div>
      {!inCall && (
        <>
          <div ref={messagesContainerRef} style={{ flex: 1, minHeight: 0, padding: '16px 14px', overflowY: 'auto', background: 'var(--fb-card)', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {messages.map((getMsg) => {
              if (localDeletedIds.includes(getMsg.id)) return null;
              const isMe = getMsg.senderUid === currentUid;
              const isSystem = getMsg.isCallSummary === true;
              const firestoreProfilePhoto = usersCache[getMsg.senderUid]?.photo || getMsg.senderPhoto;
              const defaultFallbackAvatar = `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(getMsg.senderName || 'Student')}`;
              const senderOnline = usersCache[getMsg.senderUid]?.online === true;

              if (isSystem) {
                return (
                  <div key={getMsg.id} style={{ display: 'flex', justifyContent: 'center' }}>
                    <div className="call-summary-msg" style={{
                      padding: '8px 14px',
                      borderRadius: '12px',
                      fontSize: '12px',
                      whiteSpace: 'pre-line',
                      background: 'var(--fb-hover)',
                      border: '1px solid var(--fb-card-border-subtle)',
                      textAlign: 'center',
                      maxWidth: '85%'
                    }}>
                      {getMsg.text}
                      <div style={{ fontSize: '10px', opacity: 0.6, marginTop: '3px' }}>
                        {timeAgo(getMsg.createdAt)}
                      </div>
                    </div>
                  </div>
                );
              }

              return (
                <div key={getMsg.id} style={{ display: 'flex', flexDirection: isMe ? 'row-reverse' : 'row', alignItems: 'flex-end', gap: '8px', position: 'relative', zIndex: avatarMenuFor === getMsg.id ? 50 : 'auto' }}>
                  <div style={{ position: 'relative', flexShrink: 0 }}>
                    <img src={firestoreProfilePhoto && firestoreProfilePhoto.trim() !== "" ? firestoreProfilePhoto : defaultFallbackAvatar} alt="" onClick={(e) => { e.stopPropagation(); if (isMe) { navigate(`/profile/${currentUid}`); return; } setAvatarMenuFor(avatarMenuFor === getMsg.id ? null : getMsg.id); }} onError={(e) => { e.target.onerror = null; e.target.src = defaultFallbackAvatar; }} style={{ width: '28px', height: '28px', borderRadius: '50%', objectFit: 'cover', background: 'var(--fb-hover)', display: 'block', cursor: 'pointer' }} />
                    {senderOnline && <span className="online-dot" />}
                    {avatarMenuFor === getMsg.id && !isMe && (
                      <div className="threedot-dropdown-menu" onClick={(e) => e.stopPropagation()} style={{ top: 'auto', bottom: 'calc(100% + 6px)', left: 0, right: 'auto', zIndex: 999 }}>
                        <button type="button" className="threedot-menu-item" style={{ color: 'var(--fb-blue)' }} onClick={() => { setAvatarMenuFor(null); navigate(`/profile/${getMsg.senderUid}`); }}>👤 View Profile</button>
                        <button type="button" className="threedot-menu-item reply-btn" onClick={() => { setAvatarMenuFor(null); navigate(`/chat/${getMsg.senderUid}/${encodeURIComponent(getMsg.senderName || 'Student')}`); }}>💬 Message</button>
                      </div>
                    )}
                  </div>
                  <div style={{ maxWidth: '75%', display: 'flex', flexDirection: 'column', alignItems: isMe ? 'flex-end' : 'flex-start', position: 'relative' }}>
                    <small style={{ color: 'var(--fb-text-secondary)', fontSize: '11px', marginBottom: '1px' }}>{getMsg.senderName}</small>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexDirection: isMe ? 'row-reverse' : 'row' }}>
                      <div style={{ background: getMsg.isDeleted ? 'var(--fb-hover)' : (isMe ? 'var(--fb-chat-me, #0084ff)' : 'var(--fb-chat-them, #e4e6eb)'), color: getMsg.isDeleted ? 'var(--fb-text-muted)' : (isMe ? '#ffffff' : 'var(--fb-chat-them-text, #050505)'), padding: (getMsg.fileUrl || getMsg.fileType === 'audio') ? '4px' : '9px 14px', borderRadius: isMe ? '18px 18px 4px 18px' : '18px 18px 18px 4px', fontSize: '14px', border: 'none', wordBreak: 'break-word', display: 'flex', flexDirection: 'column', gap: '4px', overflow: 'hidden' }}>
                        {getMsg.isDeleted ? <p style={{ margin: 0, fontStyle: 'italic', fontSize: '12px', padding: '8px 12px' }}>🚫 This message was deleted</p> : (
                          <>
                            {getMsg.replyTo && (
                              <div style={{ background: isMe ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.06)', padding: '5px 8px', borderRadius: '6px', borderLeft: '3px solid #1877f2', fontSize: '11px', color: isMe ? '#ffeb3b' : 'var(--fb-text)', fontStyle: 'italic', display: 'flex', alignItems: 'center', gap: '6px', maxWidth: '240px' }}>
                                {getMsg.replyTo.fileUrl && getMsg.replyTo.fileType !== 'audio' && <img src={getMsg.replyTo.fileUrl} alt="" style={{ width: '32px', height: '32px', objectFit: 'cover', borderRadius: '4px', flexShrink: 0 }} />}
                                <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}><strong style={{ color: isMe ? '#fff' : 'var(--fb-blue)', display: 'block', fontSize: '10px', fontStyle: 'normal' }}>↩️ {getMsg.replyTo.senderName}:</strong>{getMsg.replyTo.text || (getMsg.replyTo.fileType === 'audio' ? "🎤 Voice message" : (getMsg.replyTo.fileUrl ? "📷 Photo" : ""))}</div>
                              </div>
                            )}
                            {getMsg.fileUrl && getMsg.fileType === 'image' && <img src={getMsg.fileUrl} alt="" style={{ maxWidth: '100%', width: '280px', borderRadius: '12px', maxHeight: '320px', objectFit: 'cover', display: 'block' }} />}
                            {getMsg.fileUrl && getMsg.fileType === 'video' && <video src={getMsg.fileUrl} controls style={{ maxWidth: '100%', width: '280px', borderRadius: '12px', maxHeight: '300px', display: 'block' }} />}
                            {getMsg.fileUrl && getMsg.fileType === 'audio' && <VoiceMessageBubble src={getMsg.fileUrl} isMe={isMe} />}
                            {getMsg.text && <p style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: '1.4' }}>{getMsg.text}{getMsg.isEdited && <span style={{ fontSize: '10px', opacity: 0.7, marginLeft: '4px', fontStyle: 'italic' }}>(edited)</span>}</p>}
                            <div style={{ display: 'flex', justifyContent: 'flex-end', opacity: 0.75, fontSize: '10px' }}>{timeAgo(getMsg.createdAt)}</div>
                          </>
                        )}
                      </div>
                      {!getMsg.isDeleted && (
                        <div style={{ position: 'relative' }}>
                          <button onClick={(e) => toggleMenu(e, getMsg.id)} className="threedot-action-btn">⋮</button>
                          {activeMenuId === getMsg.id && (
                            <div className="threedot-dropdown-menu">
                              <button onClick={() => setReplyToMessage(getMsg)} className="threedot-menu-item reply-btn">Reply ↩️</button>
                              {isMe && !getMsg.fileUrl && <button onClick={() => handleEditMessage(getMsg.id, getMsg.text)} className="threedot-menu-item edit-btn">Edit ✏️</button>}
                              <button onClick={() => handleDeleteMessage(getMsg.id, isMe)} className="threedot-menu-item delete-btn">Delete 🗑️</button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            <div ref={messagesEndRef} />
          </div>
          <form onSubmit={sendMessage} style={{ padding: '8px 12px', background: 'var(--fb-card)', borderTop: '1px solid var(--fb-divider)', display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {replyToMessage && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 10px', background: 'var(--fb-hover)', borderLeft: '3px solid var(--fb-blue)', borderRadius: '6px', fontSize: '12px' }}>
                <div style={{ maxWidth: '85%', display: 'flex', alignItems: 'center', gap: '8px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {replyToMessage.fileUrl && replyToMessage.fileType !== 'audio' && <img src={replyToMessage.fileUrl} alt="" style={{ width: '28px', height: '28px', objectFit: 'cover', borderRadius: '4px' }} />}
                  <div>
                    <span style={{ fontWeight: 'bold', color: 'var(--fb-blue)' }}>↩️ Reply to {replyToMessage.senderName}: </span>
                    <span style={{ color: 'var(--fb-text-secondary)', fontStyle: 'italic' }}>{replyToMessage.text || (replyToMessage.fileType === 'audio' ? "🎤 Voice message" : (replyToMessage.fileUrl ? "📷 Photo" : ""))}</span>
                  </div>
                </div>
                <button type="button" onClick={() => setReplyToMessage(null)} style={{ background: 'none', border: 'none', color: 'var(--fb-red)', cursor: 'pointer', fontWeight: 'bold', fontSize: '13px' }}>✕</button>
              </div>
            )}

            {selectedFiles.length > 0 && (
              <div style={{ display: 'flex', gap: '8px', padding: '6px 8px', background: 'var(--fb-hover)', borderRadius: '8px', overflowX: 'auto', alignItems: 'center' }}>
                {selectedFiles.map((file) => (
                  <div key={file.id} style={{ position: 'relative', width: '50px', height: '50px', flexShrink: 0, borderRadius: '6px', overflow: 'hidden', border: '1px solid var(--fb-blue)' }}>
                    <img src={file.url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    <button type="button" onClick={() => removeSelectedFile(file.id)} style={{ position: 'absolute', top: '2px', right: '2px', background: 'rgba(0,0,0,0.7)', color: '#fff', border: 'none', width: '16px', height: '16px', borderRadius: '50%', fontSize: '9px', cursor: 'pointer', display: 'flex', justifyContent: 'center', alignItems: 'center', fontWeight: 'bold' }}>✕</button>
                  </div>
                ))}
              </div>
            )}

            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileChange}
              multiple
              style={{ display: 'none' }}
            />

            {isRecording ? (
              <div style={{ display: 'flex', alignItems: 'center', background: 'var(--fb-input-bg)', borderRadius: '24px', padding: '3px 8px', border: '1px solid var(--fb-red)' }}>
                <button type="button" onClick={cancelRecording} title="Cancel recording" style={{ background: 'rgba(250, 56, 62, 0.15)', color: 'var(--fb-red)', border: 'none', width: '32px', height: '32px', borderRadius: '50%', cursor: 'pointer', fontSize: '14px', display: 'flex', justifyContent: 'center', alignItems: 'center', marginRight: '6px', flexShrink: 0 }}>🗑️</button>
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0' }}>
                  <span className="recording-dot" />
                  <canvas ref={recordingCanvasRef} width={120} height={24} style={{ flex: 1 }} />
                  <span className="recording-label">{formatRecordingTime(recordingSeconds)}</span>
                </div>
                <button type="button" onClick={stopAndSendRecording} title="Send voice message" style={{ background: 'var(--fb-blue)', color: '#fff', border: 'none', width: '34px', height: '34px', borderRadius: '50%', cursor: 'pointer', fontSize: '14px', fontWeight: 'bold', display: 'flex', justifyContent: 'center', alignItems: 'center', flexShrink: 0 }}>➤</button>
              </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', background: 'var(--fb-input-bg)', borderRadius: '24px', padding: '2px 6px', border: '1px solid var(--fb-card-border-subtle)' }}>
                <button type="button" onClick={() => {
                  if (window.Capacitor?.isNativePlatform?.()) {
                    handleFileChange();
                  } else {
                    fileInputRef.current?.click();
                  }
                }} style={{ background: 'none', color: 'var(--fb-blue)', border: 'none', width: '32px', height: '32px', borderRadius: '50%', cursor: 'pointer', fontSize: '18px', fontWeight: 'bold', display: 'flex', justifyContent: 'center', alignItems: 'center', flexShrink: 0 }}>➕</button>
                <button type="button" onClick={startRecording} title="Record a voice message" style={{ background: 'none', color: 'var(--fb-blue)', border: 'none', width: '32px', height: '32px', borderRadius: '50%', cursor: 'pointer', display: 'flex', justifyContent: 'center', alignItems: 'center', marginRight: '4px', flexShrink: 0 }}>
                  <MicIcon />
                </button>
                <input ref={chatInputRef} type="text" className="dynamic-chat-input" placeholder="Aa" value={input} onChange={(e) => setInput(e.target.value)} style={{ flex: 1, padding: '8px 4px', border: 'none', outline: 'none', fontSize: '14px', background: 'transparent' }} />
                <button type="submit" style={{ background: 'none', color: input.trim() || selectedFiles.length > 0 ? 'var(--fb-blue)' : 'var(--fb-text-muted)', border: 'none', width: '34px', height: '34px', borderRadius: '50%', cursor: 'pointer', fontSize: '16px', fontWeight: 'bold', display: 'flex', justifyContent: 'center', alignItems: 'center', flexShrink: 0 }}>➤</button>
              </div>
            )}
          </form>
        </>
      )}
    </div>
  );
}
