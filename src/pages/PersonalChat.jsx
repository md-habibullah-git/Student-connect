// File Name: src/pages/PersonalChat.jsx

import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { db, getCurrentUid, getCurrentUser } from '../firebase';
import { isUserOnline } from '../presence';
import { 
  collection, addDoc, query, orderBy, onSnapshot, doc, 
  setDoc, updateDoc, getDoc, getDocs, deleteDoc 
} from 'firebase/firestore';
import { getActiveCallSession, setActiveCallSession, clearActiveCallSession, subscribeActiveCallSession } from '../callSession';
import { sendPushNotification, sendCallNotification, sendCancelCallNotification } from '../pushNotifications';
import { FilePicker } from '@capawesome/capacitor-file-picker';
import {
  uploadMediaToCloudinary,
  deleteMediaFromCloudinary,
  getMediaDurationSeconds
} from '../utils/cloudinary';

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
const MAX_CHAT_MEDIA_BYTES = 5 * 1024 * 1024; // 5MB strict limit
const MAX_CHAT_DURATION_SECONDS = 30; // 30s strict limit
const MAX_RECORDING_SECONDS = 30;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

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

// ✅ Audio Volume Boost Helper — Call stream-এর জন্য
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

// ✅ Voice Message Boost Helper — Audio element (src) থেকে boost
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

// ✅ VoiceMessageBubble — Play button-এ click করলে boost হবে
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
    if (isPlaying) {
      audioEl.pause();
    } else {
      audioEl.play().catch(() => {});
    }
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

export default function PersonalChat({ embedded = false, chatTargetId = null, chatTargetName = null, onBackEmbedded = null }) {
  const params = useParams();
  const receiverId = chatTargetId || params.receiverId;
  const receiverName = chatTargetName || params.receiverName; 
  const navigate = useNavigate();
  const location = useLocation();
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [usersCache, setUsersCache] = useState({}); 
  
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [lightboxUrl, setLightboxUrl] = useState(null); // ✅ Lightbox state
  const [inCall, setInCall] = useState(false);
  const [activeCallType, setActiveCallType] = useState('video');
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [isVideoOff, setIsVideoOff] = useState(false);
  const [isFrontCamera, setIsFrontCamera] = useState(true);
  const [isSpeakerOn, setIsSpeakerOn] = useState(false);
  const [isCallConnected, setIsCallConnected] = useState(false);
  const [callDuration, setCallDuration] = useState(0);
  const [roomReadBy, setRoomReadBy] = useState({});
  const [activeMenuId, setActiveMenuId] = useState(null);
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

  const [receiverOnline, setReceiverOnline] = useState(false);

  // ✅ প্রতি মিনিটে re-render — time ago update করার জন্য
  const [, setTick] = useState(0);
  useEffect(() => {
    const interval = setInterval(() => setTick(t => t + 1), 60000);
    return () => clearInterval(interval);
  }, []);

  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const remoteAudioCtxRef = useRef(null);
  const remoteGainNodeRef = useRef(null);
  const keepAliveAudioRef = useRef(null);
  const isSpeakerOnRef = useRef(false);
  const peerConnectionRef = useRef(null);
  const localStreamRef = useRef(null);
  const remoteStreamRef = useRef(null);
  const unsubscribeCallSignalRef = useRef(null);
  const unsubscribeCandidatesRef = useRef(null);
  const callStartTimeRef = useRef(null);
  const callHistorySavedRef = useRef(false);
  const callAnsweredTimeRef = useRef(null);
  const processedUpgradeTsRef = useRef(0);

  const initialMessagesLoadedRef = useRef(false);

  const [localDeletedIds, setLocalDeletedIds] = useState(() => {
    const saved = localStorage.getItem(`deleted_msgs_${getCurrentUid() || 'guest'}`);
    return saved ? JSON.parse(saved) : [];
  });

  const messagesEndRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const fileInputRef = useRef(null);
  const chatInputRef = useRef(null);

  const currentUid = getCurrentUid() || "unknown_user";
  const currentUserName = getCurrentUser()?.displayName || "Student";
  const targetUid = receiverId || "unknown_receiver";

  const chatRoomId = currentUid < targetUid 
    ? `${currentUid}_${targetUid}` 
    : `${targetUid}_${currentUid}`;

  const formatDuration = (ms) => {
    if (!ms) return '0:00';
    const totalSeconds = Math.floor(ms / 1000);
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins}:${String(secs).padStart(2, '0')}`;
  };

  useEffect(() => {
    const unsubscribeUsers = onSnapshot(collection(db, "users"), (snapshot) => {
      const cache = {};
      snapshot.docs.forEach(doc => {
        const data = doc.data();
        const uidKey = data.uid || doc.id;
        if (uidKey) {
          cache[uidKey] = data.photo || ""; 
        }
      });
      setUsersCache(cache);
    });

    return () => unsubscribeUsers();
  }, []);

  useEffect(() => {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!targetUid) return;
    const unsubscribePresence = onSnapshot(doc(db, "users", targetUid), (snap) => {
      setReceiverOnline(snap.exists() && isUserOnline(snap.data()));
    });
    return () => unsubscribePresence();
  }, [targetUid]);

  useEffect(() => {
    let interval;
    if (isRecording) {
      setRecordingSeconds(0);
      interval = setInterval(() => setRecordingSeconds((s) => s + 1), 1000);
    }
    return () => clearInterval(interval);
  }, [isRecording]);

  useEffect(() => {
    if (location.state?.autoJoinCall) {
      answerIncomingCall();
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location.state]);

  useEffect(() => {
    if (!receiverId) return;

    initialMessagesLoadedRef.current = false;

    const roomRef = doc(db, "personal-rooms", chatRoomId);
    const unsubscribeRoom = onSnapshot(roomRef, (roomSnap) => {
      if (roomSnap.exists()) {
        setRoomReadBy(roomSnap.data()?.readBy || {});
      }
    });

    const q = query(collection(db, "personal-rooms", chatRoomId, "messages"), orderBy("createdAt", "asc"));
    const unsubscribeMsg = onSnapshot(q, (snapshot) => {
      const now = Date.now();
      const cutoff = now - SEVEN_DAYS_MS;
      const allDocs = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));

      // 7-day auto-deletion for old messages + Cloudinary media
      const oldMsgs = allDocs.filter(m => {
        const ms = toMillis(m.createdAt);
        return ms > 0 && ms < cutoff;
      });
      if (oldMsgs.length > 0) {
        oldMsgs.forEach(async (m) => {
          try {
            if (m.mediaPublicId) {
              await deleteMediaFromCloudinary(m.mediaPublicId, m.mediaResourceType);
            }
            await deleteDoc(doc(db, "personal-rooms", chatRoomId, "messages", m.id));
          } catch {
            /* ignore cleanup error */
          }
        });
      }

      const newMessages = allDocs.filter(m => {
        const ms = toMillis(m.createdAt);
        return !ms || ms >= cutoff;
      });
      setMessages(newMessages);
      scrollToBottom();

      const latestMsgTime = newMessages.length > 0 ? toMillis(newMessages[newMessages.length - 1].createdAt) : 0;
      const readAt = Math.max(Date.now(), latestMsgTime);
      localStorage.setItem(`lastRead_personal_${chatRoomId}`, String(readAt));
      window.dispatchEvent(new CustomEvent('unreadReadUpdated'));

      // Update WhatsApp-style read receipt in Firestore
      if (currentUid && currentUid !== 'unknown_user') {
        setDoc(roomRef, { readBy: { [currentUid]: readAt } }, { merge: true }).catch(() => {});
      }

      if (initialMessagesLoadedRef.current) {
        snapshot.docChanges().forEach((change) => {
          if (change.type === 'added') {
            const msgData = change.doc.data();
            if (msgData.senderId !== currentUid && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
              new Notification(msgData.senderName || 'New message', {
                body: msgData.isDeleted ? '' : (msgData.text || (msgData.fileType === 'audio' ? '🎤 Voice message' : (msgData.fileUrl ? '📷 Photo' : ''))),
              });
            }
          }
        });
      } else {
        initialMessagesLoadedRef.current = true;
      }
    });

    const handleOutsideClick = () => setActiveMenuId(null);
    window.addEventListener('click', handleOutsideClick);

    return () => { 
      unsubscribeRoom();
      unsubscribeMsg(); 
      window.removeEventListener('click', handleOutsideClick);
    };
  }, [chatRoomId, receiverId, currentUid]);

  const scrollToBottom = () => {
    if (messagesContainerRef.current) {
      messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
    }
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const saveCallHistory = async (callType, startedAt, endedAt, wasMissed = false) => {
    if (callHistorySavedRef.current) return;
    callHistorySavedRef.current = true;
    
    try {
      const callTypeIcon = callType === 'audio' ? '🎙️' : '📹';
      const callTypeLabel = callType === 'audio' ? 'Audio call' : 'Video call';
      let callSummaryText;
      
      if (wasMissed) {
        callSummaryText = `❌ You missed a ${callTypeLabel.toLowerCase()} • ${new Date(startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      } else {
        const answerTime = callAnsweredTimeRef.current || startedAt;
        const duration = endedAt - answerTime;
        callSummaryText = `${callTypeIcon} ${callTypeLabel} • ${new Date(answerTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} - ${new Date(endedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}\n📞 Call • ${formatDuration(duration)} min`;
      }
      
      const roomRef = doc(db, "personal-rooms", chatRoomId);
      await setDoc(roomRef, {
        roomId: chatRoomId,
        participants: [currentUid, targetUid],
        lastActive: new Date().getTime(),
        lastMessageText: callSummaryText,
        lastMessageSenderId: 'system',
        lastMessageSenderName: 'System',
        lastMessageSenderPhoto: '',
        lastMessageAt: new Date().getTime()
      }, { merge: true });
      
      await addDoc(collection(db, "personal-rooms", chatRoomId, "messages"), {
        text: callSummaryText,
        senderId: 'system',
        senderName: 'System',
        senderPhoto: '',
        createdAt: endedAt || startedAt,
        isEdited: false,
        isDeleted: false,
        replyTo: null,
        isCallSummary: true
      });
    } catch (err) {
      console.error("Error saving call history:", err);
    }
  };

  const sendMessagePushNotification = async (title, body) => {
    try {
      const receiverDoc = await getDoc(doc(db, "users", targetUid));
      if (receiverDoc.exists()) {
        const receiverData = receiverDoc.data();
        if (receiverData.pushToken) {
          await sendPushNotification(
            receiverData.pushToken,
            title,
            body,
            { type: 'message', senderId: currentUid, roomId: chatRoomId }
          );
        }
      }
    } catch (pushErr) {
      console.error("Message push notification error:", pushErr);
    }
  };

  const sendMessage = async (e) => {
    e.preventDefault();
    if (!input.trim() && selectedFiles.length === 0) return;

    try {
      const roomRef = doc(db, "personal-rooms", chatRoomId);
      const latestPreviewText = input.trim() ? input.trim() : '📷 Photo';
      await setDoc(roomRef, {
        roomId: chatRoomId,
        participants: [currentUid, targetUid],
        lastActive: new Date().getTime(),
        lastMessageText: latestPreviewText,
        lastMessageSenderId: currentUid,
        lastMessageSenderName: currentUserName,
        lastMessageSenderPhoto: usersCache[currentUid] || getCurrentUser()?.photoURL || "",
        lastMessageAt: new Date().getTime()
      }, { merge: true });

      const replyData = replyToMessage ? {
        text: replyToMessage.fileUrl ? "" : (replyToMessage.text || ""), 
        fileUrl: replyToMessage.fileUrl || "", 
        fileType: replyToMessage.fileType || "",
        senderName: replyToMessage.senderName,
        msgId: replyToMessage.id
      } : null;

      if (input.trim()) {
        await addDoc(collection(db, "personal-rooms", chatRoomId, "messages"), {
          text: input,
          senderId: currentUid,
          senderName: currentUserName,
          senderPhoto: usersCache[currentUid] || getCurrentUser()?.photoURL || "",
          createdAt: new Date().getTime(),
          isEdited: false,
          isDeleted: false,
          replyTo: replyData
        });

        await sendMessagePushNotification(
          'New Message 💬',
          `${currentUserName}: ${input.trim()}`
        );

        setInput('');
      }

      if (selectedFiles.length > 0) {
        const uploadedItems = await Promise.all(selectedFiles.map(async (fileData) => {
          if (fileData.rawFile) {
            const resourceType = fileData.type === 'video' ? 'video' : 'image';
            const res = await uploadMediaToCloudinary(fileData.rawFile, resourceType, null, fileData.name);
            return { url: res.url, publicId: res.publicId, resourceType: res.resourceType, type: fileData.type };
          }
          return { url: fileData.url, publicId: null, resourceType: null, type: fileData.type };
        }));

        await Promise.all(uploadedItems.map((item) =>
          addDoc(collection(db, "personal-rooms", chatRoomId, "messages"), {
            text: "",
            fileUrl: item.url,
            mediaPublicId: item.publicId,
            mediaResourceType: item.resourceType,
            fileType: item.type,
            senderId: currentUid,
            senderName: currentUserName,
            senderPhoto: usersCache[currentUid] || getCurrentUser()?.photoURL || "",
            createdAt: new Date().getTime(),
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

        await sendMessagePushNotification(
          'New Message 💬',
          `${currentUserName}: ${typeLabel}${countLabel}`
        );
      }

      setSelectedFiles([]); 
      setReplyToMessage(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      // Keep mobile keyboard open until user presses Back
      setTimeout(() => chatInputRef.current?.focus(), 20);
    } catch (error) {
      console.error("Error sending message:", error);
    }
  };

  const handleEditMessage = async (msgId, currentText) => {
    setActiveMenuId(null); 
    const newText = prompt("Edit your private message:", currentText);
    if (newText !== null && newText.trim() !== "") {
      try {
        const msgDocRef = doc(db, "personal-rooms", chatRoomId, "messages", msgId);
        await updateDoc(msgDocRef, {
          text: newText,
          isEdited: true
        });
      } catch (error) {
        console.error("Error editing message:", error);
      }
    }
  };

  const handleDeleteMessage = async (msgId, isSenderMe) => {
    setActiveMenuId(null); 
    if (window.confirm("Are you sure you want to delete this message?")) {
      if (isSenderMe) {
        try {
          const msgDocRef = doc(db, "personal-rooms", chatRoomId, "messages", msgId);
          await updateDoc(msgDocRef, { isDeleted: true });
        } catch (error) {
          console.error("Error deleting message globally:", error);
        }
      } else {
        const updatedDeletedIds = [...localDeletedIds, msgId];
        setLocalDeletedIds(updatedDeletedIds);
        localStorage.setItem(`deleted_msgs_${currentUid}`, JSON.stringify(updatedDeletedIds));
      }
    }
  };

  const stageChatMediaFile = async (file) => {
    const fileName = file.name || `media-${Date.now()}`;
    const isImage = file.type.startsWith('image/');
    const isVideo = file.type.startsWith('video/');
    if (!isImage && !isVideo) return;

    if (file.size > MAX_CHAT_MEDIA_BYTES) {
      alert(`⚠️ "${fileName}" exceeds the 5MB limit for chat media.`);
      return;
    }

    if (isVideo) {
      const duration = await getMediaDurationSeconds(file);
      if (duration > MAX_CHAT_DURATION_SECONDS) {
        alert(`⚠️ "${fileName}" is longer than 30 seconds. Chat videos must be under 30s.`);
        return;
      }
      const previewUrl = URL.createObjectURL(file);
      setSelectedFiles((prev) => [...prev, { id: Date.now() + Math.random(), name: fileName, url: previewUrl, rawFile: file, type: 'video' }]);
    } else {
      const previewUrl = URL.createObjectURL(file);
      setSelectedFiles((prev) => [...prev, { id: Date.now() + Math.random(), name: fileName, url: previewUrl, rawFile: file, type: 'image' }]);
    }
  };

  const handleFileChange = async (e) => {
    if (window.Capacitor?.isNativePlatform?.()) {
      try {
        const result = await FilePicker.pickFiles({
          types: ['*/*'],
          readData: true,
          multiple: true,
        });

        if (result && result.files && result.files.length > 0) {
          for (const pickedFile of result.files) {
            const fileType = pickedFile.mimeType || 'image/jpeg';
            const fileName = pickedFile.name || `file-${Date.now()}.jpg`;
            if (pickedFile.data) {
              const base64Data = pickedFile.data.replace(/^data:.*;base64,/, '');
              const byteCharacters = atob(base64Data);
              const byteNumbers = new Array(byteCharacters.length);
              for (let i = 0; i < byteCharacters.length; i++) {
                byteNumbers[i] = byteCharacters.charCodeAt(i);
              }
              const blob = new Blob([new Uint8Array(byteNumbers)], { type: fileType });
              const file = new File([blob], fileName, { type: fileType });
              await stageChatMediaFile(file);
            }
          }
        }
      } catch (err) {
        console.error("File picker error:", err);
      }
      return;
    }

    if (!e.target.files || e.target.files.length === 0) return;
    const filesArray = Array.from(e.target.files);
    for (const file of filesArray) {
      await stageChatMediaFile(file);
    }
    e.target.value = null;
  };

  const removeSelectedFile = (id) => {
    setSelectedFiles((prev) => prev.filter(file => file.id !== id));
  };

  const sendVoiceMessage = async (audioUrl) => {
    try {
      const roomRef = doc(db, "personal-rooms", chatRoomId);
      const reply = capturedReplyRef.current;
      const replyData = reply ? {
        text: reply.fileUrl ? "" : (reply.text || ""),
        fileUrl: reply.fileUrl || "",
        fileType: reply.fileType || "",
        senderName: reply.senderName,
        msgId: reply.id
      } : null;

      await setDoc(roomRef, {
        roomId: chatRoomId,
        participants: [currentUid, targetUid],
        lastActive: new Date().getTime(),
        lastMessageText: '🎤 Voice message',
        lastMessageSenderId: currentUid,
        lastMessageSenderName: currentUserName,
        lastMessageSenderPhoto: usersCache[currentUid] || getCurrentUser()?.photoURL || "",
        lastMessageAt: new Date().getTime()
      }, { merge: true });

      await addDoc(collection(db, "personal-rooms", chatRoomId, "messages"), {
        text: "",
        fileUrl: audioUrl,
        fileType: 'audio',
        senderId: currentUid,
        senderName: currentUserName,
        senderPhoto: usersCache[currentUid] || getCurrentUser()?.photoURL || "",
        createdAt: new Date().getTime(),
        isEdited: false,
        isDeleted: false,
        replyTo: replyData
      });

      await sendMessagePushNotification(
        '🎤 Voice Message',
        `${currentUserName} sent a voice message`
      );

      setReplyToMessage(null);
      capturedReplyRef.current = null;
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
      } catch {}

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

        if (discardRecordingRef.current) {
          audioChunksRef.current = [];
          return;
        }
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

  const renderMessageText = (text) => {
    const urlPattern = /(https?:\/\/[^\s]+)/g;
    const parts = text.split(urlPattern);
    return parts.map((part, i) => {
      if (urlPattern.test(part)) {
        const postMatch = part.match(/#\/post\/([a-zA-Z0-9_-]+)/);
        if (postMatch) {
          return (
            <span
              key={i}
              onClick={(e) => { e.stopPropagation(); navigate(`/post/${postMatch[1]}`); }}
              style={{ color: 'inherit', textDecoration: 'underline', wordBreak: 'break-all', cursor: 'pointer', fontWeight: '600' }}
            >
              {part}
            </span>
          );
        }
        return (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit', textDecoration: 'underline', wordBreak: 'break-all' }}>
            {part}
          </a>
        );
      }
      return <React.Fragment key={i}>{part}</React.Fragment>;
    });
  };

  const registerPeerConnectionListeners = (pc) => {
    pc.addEventListener('icegatheringstatechange', () => {});
    pc.addEventListener('connectionstatechange', () => {});
    pc.addEventListener('signalingstatechange', () => {});
    pc.addEventListener('iceconnectionstatechange', () => {});
  };

  const cleanupCallLocally = () => {
    if (unsubscribeCallSignalRef.current) { unsubscribeCallSignalRef.current(); unsubscribeCallSignalRef.current = null; }
    if (unsubscribeCandidatesRef.current) { unsubscribeCandidatesRef.current(); unsubscribeCandidatesRef.current = null; }
    if (remoteAudioCtxRef.current) { remoteAudioCtxRef.current.close().catch(() => {}); remoteAudioCtxRef.current = null; }
    remoteGainNodeRef.current = null;
    if (keepAliveAudioRef.current) {
      keepAliveAudioRef.current.pause();
      keepAliveAudioRef.current.src = '';
      keepAliveAudioRef.current = null;
    }
    if (peerConnectionRef.current) { peerConnectionRef.current.close(); peerConnectionRef.current = null; }
    if (localStreamRef.current) { localStreamRef.current.getTracks().forEach(track => track.stop()); localStreamRef.current = null; }
    if (remoteStreamRef.current) { remoteStreamRef.current.getTracks().forEach(track => track.stop()); remoteStreamRef.current = null; }
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
    setIsMicMuted(false);
    setIsVideoOff(false);
    setIsFrontCamera(true);
    isSpeakerOnRef.current = false;
    setIsSpeakerOn(false);
    setIsCallConnected(false);
    setCallDuration(0);
    if ('mediaSession' in navigator) {
      try { navigator.mediaSession.playbackState = 'none'; } catch { /* ignore */ }
    }
    clearActiveCallSession();
  };

  useEffect(() => {
    let timer;
    if (inCall && isCallConnected) {
      timer = setInterval(() => setCallDuration(d => d + 1), 1000);
    } else if (!inCall) {
      setCallDuration(0);
    }
    return () => clearInterval(timer);
  }, [inCall, isCallConnected]);

  const applyAudioOutputRoute = async (isLoudspeaker) => {
    // 1. Native App Bridge (APK / WebView / Capacitor / Cordova)
    try {
      window.AndroidAudio?.setSpeakerphoneOn?.(isLoudspeaker);
      window.AudioToggle?.setAudioMode?.(isLoudspeaker ? 'speaker' : 'earpiece');
      window.dispatchEvent(new CustomEvent('sc-speaker-toggle', { detail: { speaker: isLoudspeaker } }));
    } catch { /* ignore */ }

    // 2. Web Audio API: Normal Speaker = 0.65 (soft), Loudspeaker = 25.0 (20x boost)
    if (remoteAudioCtxRef.current?.state === 'suspended') {
      await remoteAudioCtxRef.current.resume().catch(() => {});
    }
    if (remoteGainNodeRef.current) {
      remoteGainNodeRef.current.gain.value = isLoudspeaker ? 25.0 : 0.65;
    }

    // 3. Keep silent WebRTC stream keeper muted if Web Audio pipeline is active (zero echo)
    if (remoteAudioRef.current) {
      if (remoteGainNodeRef.current) {
        remoteAudioRef.current.muted = true;
        remoteAudioRef.current.volume = 0;
      } else {
        remoteAudioRef.current.muted = false;
        remoteAudioRef.current.volume = isLoudspeaker ? 1.0 : 0.65;
      }
      if (typeof remoteAudioRef.current.setSinkId === 'function' && navigator.mediaDevices?.enumerateDevices) {
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const outputs = devices.filter(d => d.kind === 'audiooutput');
          if (outputs.length > 0) {
            const preferred = isLoudspeaker
              ? outputs.find(d => /speaker/i.test(d.label)) || outputs.find(d => d.deviceId === 'default') || outputs[0]
              : outputs.find(d => /communications|earpiece|handset|receiver/i.test(d.label)) || outputs.find(d => d.deviceId === 'default') || outputs[0];
            if (preferred?.deviceId) {
              await remoteAudioRef.current.setSinkId(preferred.deviceId).catch(() => {});
            }
          }
        } catch { /* ignore setSinkId errors */ }
      }
    }

    // Keep MediaSession active in BOTH modes so hardware side volume buttons control 0% to 100% smoothly
    if ('mediaSession' in navigator) {
      try {
        if (typeof window.MediaMetadata === 'function') {
          navigator.mediaSession.metadata = new window.MediaMetadata({
            title: 'Active Call',
            artist: 'StudentConnect'
          });
        }
        navigator.mediaSession.playbackState = 'playing';
      } catch { /* ignore */ }
    }
  };

  const setupRemoteAudioPipeline = (stream) => {
    if (!stream || stream.getAudioTracks().length === 0) return;

    // Strict zero-echo protection: always mute both <video> elements and close any prior AudioContext
    if (remoteVideoRef.current) {
      remoteVideoRef.current.muted = true;
      remoteVideoRef.current.volume = 0;
    }
    if (localVideoRef.current) {
      localVideoRef.current.muted = true;
      localVideoRef.current.volume = 0;
    }
    if (remoteAudioCtxRef.current) {
      remoteAudioCtxRef.current.close().catch(() => {});
      remoteAudioCtxRef.current = null;
    }
    remoteGainNodeRef.current = null;
    if (keepAliveAudioRef.current) {
      keepAliveAudioRef.current.pause();
      keepAliveAudioRef.current.src = '';
      keepAliveAudioRef.current = null;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.pause();
      remoteAudioRef.current.srcObject = null;
    }

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        remoteAudioCtxRef.current = ctx;

        const source = ctx.createMediaStreamSource(stream);
        const gainNode = ctx.createGain();
        gainNode.gain.value = isSpeakerOnRef.current ? 25.0 : 0.65;
        remoteGainNodeRef.current = gainNode;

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
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }

        // Silent WebRTC stream keeper (muted = true, volume = 0) so Chrome keeps track alive with zero echo
        if (remoteAudioRef.current) {
          remoteAudioRef.current.srcObject = stream;
          remoteAudioRef.current.muted = true;
          remoteAudioRef.current.volume = 0;
          remoteAudioRef.current.play().catch(() => {});
        }

        // Silent keep-alive <audio> loop (volume = 0.001) so mobile hardware side volume buttons control 0-100% in BOTH modes
        try {
          const keepAlive = new Audio('data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA');
          keepAlive.loop = true;
          keepAlive.volume = 0.001;
          keepAlive.play().catch(() => {});
          keepAliveAudioRef.current = keepAlive;
        } catch { /* ignore */ }
      } else if (remoteAudioRef.current) {
        remoteAudioRef.current.srcObject = stream;
        remoteAudioRef.current.muted = false;
        remoteAudioRef.current.volume = isSpeakerOnRef.current ? 1.0 : 0.65;
        remoteAudioRef.current.play().catch(() => {});
      }
    } catch {
      if (remoteAudioRef.current) {
        remoteAudioRef.current.srcObject = stream;
        remoteAudioRef.current.muted = false;
        remoteAudioRef.current.volume = isSpeakerOnRef.current ? 1.0 : 0.65;
        remoteAudioRef.current.play().catch(() => {});
      }
    }

    applyAudioOutputRoute(isSpeakerOnRef.current);
  };

  const toggleSpeaker = async () => {
    const next = !isSpeakerOn;
    isSpeakerOnRef.current = next;
    setIsSpeakerOn(next);
    await applyAudioOutputRoute(next);
  };

  const formatCallDuration = (secs) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const toggleMic = () => {
    if (localStreamRef.current) {
      const audioTracks = localStreamRef.current.getAudioTracks();
      if (audioTracks.length > 0) {
        const nextEnabled = !audioTracks[0].enabled;
        audioTracks.forEach(t => { t.enabled = nextEnabled; });
        setIsMicMuted(!nextEnabled);
      }
    }
  };

  const toggleVideo = async () => {
    if (!localStreamRef.current) return;
    const videoTracks = localStreamRef.current.getVideoTracks();
    if (videoTracks.length > 0) {
      const nextEnabled = !videoTracks[0].enabled;
      videoTracks.forEach(t => { t.enabled = nextEnabled; });
      setIsVideoOff(!nextEnabled);
    } else if (activeCallType === 'video') {
      // Remote upgraded call to video; acquire local camera on demand
      await switchToVideoCall();
    }
  };

  const switchToVideoCall = async () => {
    try {
      const pc = peerConnectionRef.current;
      const stream = localStreamRef.current;
      if (!pc || !stream) return;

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
        localVideoRef.current.srcObject = stream;
        localVideoRef.current.play().catch(() => {});
      }

      const existingSender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
      if (existingSender) {
        await existingSender.replaceTrack(newVideoTrack);
      } else {
        pc.addTrack(newVideoTrack, stream);
      }

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const ts = Date.now();
      processedUpgradeTsRef.current = ts;

      const callRef = doc(db, "personal-connections", chatRoomId);
      await setDoc(callRef, {
        callType: 'video',
        upgradeOffer: { type: offer.type, sdp: offer.sdp, by: currentUid, ts }
      }, { merge: true });

      setActiveCallType('video');
      setIsVideoOff(false);
      setIsFrontCamera(true);
      isSpeakerOnRef.current = true;
      setIsSpeakerOn(true);
      applyAudioOutputRoute(true);
      setActiveCallSession({
        type: 'personal', chatRoomId, otherUid: targetUid, otherName: receiverName,
        otherPhoto: usersCache[targetUid] || '', callType: 'video',
        peerConnection: pc, localStream: stream, remoteStream: remoteStreamRef.current,
      });
    } catch (err) {
      console.error("Switch to video call failed:", err);
      alert("📹 Could not access camera to switch to video call.");
    }
  };

  const flipCamera = async () => {
    try {
      if (!localStreamRef.current || activeCallType !== 'video') return;
      const targetFacing = isFrontCamera ? 'environment' : 'user';
      const oldTrack = localStreamRef.current.getVideoTracks()[0];
      const oldDeviceId = oldTrack?.getSettings?.()?.deviceId;

      // Stop old track FIRST and wait 100ms so mobile cameras release hardware lock before re-opening
      if (oldTrack) {
        oldTrack.stop();
        localStreamRef.current.removeTrack(oldTrack);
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

      // Fallback: cycle through enumerated videoinput devices if facingMode didn't switch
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
        localStreamRef.current.addTrack(newVideoTrack);
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = localStreamRef.current;
          localVideoRef.current.play().catch(() => {});
        }
        if (peerConnectionRef.current) {
          const senders = peerConnectionRef.current.getSenders();
          const videoSender = senders.find(s => s.track && s.track.kind === 'video');
          if (videoSender) {
            await videoSender.replaceTrack(newVideoTrack);
          } else {
            peerConnectionRef.current.addTrack(newVideoTrack, localStreamRef.current);
          }
        }
        setIsFrontCamera(!isFrontCamera);
        setIsVideoOff(false);
      }
    } catch (err) {
      console.warn("Camera flip not supported on this device:", err);
    }
  };

  useEffect(() => {
    const existing = getActiveCallSession();
    if (existing && existing.type === 'personal' && existing.chatRoomId === chatRoomId) {
      peerConnectionRef.current = existing.peerConnection;
      localStreamRef.current = existing.localStream;
      remoteStreamRef.current = existing.remoteStream;
      setActiveCallType(existing.callType);
      setInCall(true);
    }
  }, [chatRoomId]);

  useEffect(() => {
    const unsubscribe = subscribeActiveCallSession((session) => {
      if (!session || session.chatRoomId !== chatRoomId) {
        peerConnectionRef.current = null;
        localStreamRef.current = null;
        remoteStreamRef.current = null;
        if (localVideoRef.current) localVideoRef.current.srcObject = null;
        if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
        if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
        setInCall(false);
        setActiveCallType('video');
      }
    });
    return unsubscribe;
  }, [chatRoomId]);

  useEffect(() => {
    if (inCall) {
      if (localVideoRef.current && localStreamRef.current) {
        localVideoRef.current.srcObject = localStreamRef.current;
        localVideoRef.current.play().catch(() => {});
      }
      if (remoteVideoRef.current && remoteStreamRef.current) {
        remoteVideoRef.current.srcObject = remoteStreamRef.current;
        remoteVideoRef.current.play().catch(() => {});
      }
      if (remoteAudioRef.current && remoteStreamRef.current) {
        remoteAudioRef.current.srcObject = remoteStreamRef.current;
        remoteAudioRef.current.play().catch(() => {});
        setupRemoteAudioPipeline(remoteStreamRef.current);
      }
    }
  }, [inCall, activeCallType]);

  const initiateCall = async (callType = 'video') => {
    try {
      cleanupCallLocally();
      callHistorySavedRef.current = false;
      callAnsweredTimeRef.current = null;
      
      const pc = new RTCPeerConnection(rtcConfiguration);
      peerConnectionRef.current = pc;
      registerPeerConnectionListeners(pc);

      const stream = await navigator.mediaDevices.getUserMedia({ 
        video: callType === 'video' ? { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } : false, 
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } 
      });
      localStreamRef.current = stream;
      stream.getTracks().forEach(track => pc.addTrack(track, stream));

      remoteStreamRef.current = new MediaStream();
      pc.addEventListener('track', (event) => {
        const tracks = event.streams?.[0]?.getTracks() || [event.track];
        tracks.forEach(track => {
          if (!remoteStreamRef.current.getTracks().some(t => t.id === track.id)) {
            remoteStreamRef.current.addTrack(track);
          }
        });
        if (remoteVideoRef.current) {
          remoteVideoRef.current.srcObject = remoteStreamRef.current;
          remoteVideoRef.current.play().catch(() => {});
        }
        if (remoteAudioRef.current) {
          remoteAudioRef.current.srcObject = remoteStreamRef.current;
          remoteAudioRef.current.play().catch(() => {});
          setupRemoteAudioPipeline(remoteStreamRef.current);
        }
      });

      const callRef = doc(db, "personal-connections", chatRoomId);
      const callerCandidatesRef = collection(callRef, "callerCandidates");
      pc.addEventListener('icecandidate', (event) => {
        if (event.candidate) addDoc(callerCandidatesRef, event.candidate.toJSON());
      });

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const startedAt = new Date().getTime();
      callStartTimeRef.current = startedAt;

      await setDoc(callRef, {
        status: "ringing",
        callType,
        hostName: currentUserName,
        hostId: currentUid,
        hostPhoto: usersCache[currentUid] || getCurrentUser()?.photoURL || "",
        receiverId: targetUid,
        receiverName: receiverName,
        participants: [currentUid, targetUid],
        roomId: chatRoomId,
        callStartedAt: startedAt,
        offer: { type: offer.type, sdp: offer.sdp }
      });

      try {
        const receiverDoc = await getDoc(doc(db, "users", targetUid));
        if (receiverDoc.exists()) {
          const receiverData = receiverDoc.data();
          if (receiverData.pushToken) {
            await sendCallNotification(
              receiverData.pushToken,
              currentUserName,
              callType,
              chatRoomId
            );
          }
        }
      } catch (pushErr) {
        console.error("Call notification error:", pushErr);
      }

      unsubscribeCallSignalRef.current = onSnapshot(callRef, async (snap) => {
        const data = snap.data();
        if (!snap.exists()) {
          cleanupCallLocally();
          setInCall(false);
          setActiveCallType('video');
          return;
        }
        if (data.answer && pc.signalingState !== 'closed' && !pc.currentRemoteDescription) {
          await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
          if (!callAnsweredTimeRef.current) {
            callAnsweredTimeRef.current = new Date().getTime();
          }
          setIsCallConnected(true);
        }
        if (data.callType === 'video' && data.upgradeOffer && data.upgradeOffer.by !== currentUid && data.upgradeOffer.ts > processedUpgradeTsRef.current && pc.signalingState !== 'closed') {
          processedUpgradeTsRef.current = data.upgradeOffer.ts;
          setActiveCallType('video');
          isSpeakerOnRef.current = true;
          setIsSpeakerOn(true);
          applyAudioOutputRoute(true);
          await pc.setRemoteDescription(new RTCSessionDescription(data.upgradeOffer));
          const ans = await pc.createAnswer();
          await pc.setLocalDescription(ans);
          await setDoc(callRef, { upgradeAnswer: { type: ans.type, sdp: ans.sdp, ts: data.upgradeOffer.ts } }, { merge: true });
        }
        if (data.upgradeAnswer && data.upgradeAnswer.ts === processedUpgradeTsRef.current && pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription(new RTCSessionDescription(data.upgradeAnswer));
        }
        if (data.status === 'ended') {
          cleanupCallLocally();
          setInCall(false);
          setActiveCallType('video');
        }
        if (data.status === 'missed') {
          const endedAt = new Date().getTime();
          await saveCallHistory(callType, startedAt, endedAt, true);
          cleanupCallLocally();
          setInCall(false);
          setActiveCallType('video');
        }
      });

      const calleeCandidatesRef = collection(callRef, "calleeCandidates");
      unsubscribeCandidatesRef.current = onSnapshot(calleeCandidatesRef, (snapshot) => {
        snapshot.docChanges().forEach((change) => {
          if (change.type === 'added') {
            pc.addIceCandidate(new RTCIceCandidate(change.doc.data())).catch(() => {});
          }
        });
      });

      const defaultSpeaker = callType === 'video';
      isSpeakerOnRef.current = defaultSpeaker;
      setIsSpeakerOn(defaultSpeaker);
      setActiveCallType(callType);
      setInCall(true);
      setActiveCallSession({
        type: 'personal', chatRoomId, otherUid: targetUid, otherName: receiverName,
        otherPhoto: usersCache[targetUid] || '', callType,
        peerConnection: pc, localStream: stream, remoteStream: remoteStreamRef.current,
      });
    } catch (err) {
      console.error("Error starting call:", err);
      alert("🎤 Could not start the call. Camera/microphone permission may be needed.");
      cleanupCallLocally();
    }
  };

  const answerIncomingCall = async () => {
    try {
      cleanupCallLocally();
      callHistorySavedRef.current = false;
      callAnsweredTimeRef.current = null;
      
      const callRef = doc(db, "personal-connections", chatRoomId);
      const callSnap = await getDoc(callRef);
      if (!callSnap.exists() || !callSnap.data().offer) {
        return;
      }
      const callData = callSnap.data();
      const offer = callData.offer;
      const callType = callData.callType || 'video';
      const startedAt = callData.callStartedAt || new Date().getTime();
      callStartTimeRef.current = startedAt;

      const pc = new RTCPeerConnection(rtcConfiguration);
      peerConnectionRef.current = pc;
      registerPeerConnectionListeners(pc);

      const stream = await navigator.mediaDevices.getUserMedia({ 
        video: callType === 'video' ? { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } : false, 
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } 
      });
      localStreamRef.current = stream;
      stream.getTracks().forEach(track => pc.addTrack(track, stream));

      remoteStreamRef.current = new MediaStream();
      pc.addEventListener('track', (event) => {
        const tracks = event.streams?.[0]?.getTracks() || [event.track];
        tracks.forEach(track => {
          if (!remoteStreamRef.current.getTracks().some(t => t.id === track.id)) {
            remoteStreamRef.current.addTrack(track);
          }
        });
        if (remoteVideoRef.current) {
          remoteVideoRef.current.srcObject = remoteStreamRef.current;
          remoteVideoRef.current.play().catch(() => {});
        }
        if (remoteAudioRef.current) {
          remoteAudioRef.current.srcObject = remoteStreamRef.current;
          remoteAudioRef.current.play().catch(() => {});
          setupRemoteAudioPipeline(remoteStreamRef.current);
        }
      });

      const calleeCandidatesRef = collection(callRef, "calleeCandidates");
      pc.addEventListener('icecandidate', (event) => {
        if (event.candidate) addDoc(calleeCandidatesRef, event.candidate.toJSON());
      });

      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      callAnsweredTimeRef.current = new Date().getTime();
      setIsCallConnected(true);

      await updateDoc(callRef, {
        status: "accepted",
        answer: { type: answer.type, sdp: answer.sdp }
      });

      const callerCandidatesRef = collection(callRef, "callerCandidates");
      unsubscribeCandidatesRef.current = onSnapshot(callerCandidatesRef, (snapshot) => {
        snapshot.docChanges().forEach((change) => {
          if (change.type === 'added') {
            pc.addIceCandidate(new RTCIceCandidate(change.doc.data())).catch(() => {});
          }
        });
      });

      unsubscribeCallSignalRef.current = onSnapshot(callRef, async (snap) => {
        if (!snap.exists()) {
          cleanupCallLocally();
          setInCall(false);
          setActiveCallType('video');
          return;
        }
        const data = snap.data();
        if (data?.status === 'ended') {
          const endedAt = new Date().getTime();
          saveCallHistory(callType, startedAt, endedAt, false);
          cleanupCallLocally();
          setInCall(false);
          setActiveCallType('video');
          return;
        }
        if (data?.callType === 'video' && data?.upgradeOffer && data.upgradeOffer.by !== currentUid && data.upgradeOffer.ts > processedUpgradeTsRef.current && pc.signalingState !== 'closed') {
          processedUpgradeTsRef.current = data.upgradeOffer.ts;
          setActiveCallType('video');
          isSpeakerOnRef.current = true;
          setIsSpeakerOn(true);
          applyAudioOutputRoute(true);
          await pc.setRemoteDescription(new RTCSessionDescription(data.upgradeOffer));
          const ans = await pc.createAnswer();
          await pc.setLocalDescription(ans);
          await setDoc(callRef, { upgradeAnswer: { type: ans.type, sdp: ans.sdp, ts: data.upgradeOffer.ts } }, { merge: true });
        }
        if (data?.upgradeAnswer && data.upgradeAnswer.ts === processedUpgradeTsRef.current && pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription(new RTCSessionDescription(data.upgradeAnswer));
        }
      });

      const defaultSpeaker = callType === 'video';
      isSpeakerOnRef.current = defaultSpeaker;
      setIsSpeakerOn(defaultSpeaker);
      setActiveCallType(callType);
      setInCall(true);
      setActiveCallSession({
        type: 'personal', chatRoomId, otherUid: targetUid, otherName: receiverName,
        otherPhoto: usersCache[targetUid] || '', callType,
        peerConnection: pc, localStream: stream, remoteStream: remoteStreamRef.current,
      });
    } catch (err) {
      console.error("Error answering call:", err);
      alert("🎤 Could not join the call. Camera/microphone permission may be needed.");
      cleanupCallLocally();
    }
  };

  const endCall = async () => {
    const callRef = doc(db, "personal-connections", chatRoomId);
    const startedAt = callStartTimeRef.current || new Date().getTime();
    const endedAt = new Date().getTime();
    const callType = activeCallType;
    
    try {
      if (targetUid && chatRoomId) {
        const receiverDoc = await getDoc(doc(db, "users", targetUid));
        if (receiverDoc.exists()) {
          const receiverData = receiverDoc.data();
          if (receiverData.pushToken) {
            await sendCancelCallNotification(receiverData.pushToken, chatRoomId);
          }
        }
      }
    } catch (cancelErr) {
      console.error("❌ Cancel notification error:", cancelErr);
    }
    
    try {
      const callSnap = await getDoc(callRef);
      if (callSnap.exists()) {
        const callData = callSnap.data();
        const wasAnswered = callData.answer ? true : false;
        const isCaller = callData.hostId === currentUid;
        
        const [callerCandidates, calleeCandidates] = await Promise.all([
          getDocs(collection(callRef, "callerCandidates")),
          getDocs(collection(callRef, "calleeCandidates"))
        ]);
        await Promise.all([
          ...callerCandidates.docs.map(c => deleteDoc(c.ref)),
          ...calleeCandidates.docs.map(c => deleteDoc(c.ref))
        ]);
        
        if (wasAnswered) {
          if (!isCaller) {
            await saveCallHistory(callType, startedAt, endedAt, false);
          }
          await updateDoc(callRef, { status: "ended" }).catch(() => {});
        } else {
          if (isCaller) {
            await saveCallHistory(callType, startedAt, endedAt, true);
          }
          await updateDoc(callRef, { status: "missed", answer: false }).catch(() => {});
        }
        
        await deleteDoc(callRef).catch(() => {});
      }
    } catch (err) {
      console.error("Error ending call:", err);
    }
    
    cleanupCallLocally();
    setInCall(false);
    setActiveCallType('video');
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
    <div style={{ 
      maxWidth: embedded ? '100%' : '600px',
      margin: embedded ? '0' : '0 auto -20px auto',
      fontFamily: 'inherit',
      height: embedded ? '100%' : 'calc(100dvh - 88px)',
      maxHeight: embedded ? '100%' : 'calc(100dvh - 88px)',
      display: 'flex', flexDirection: 'column', background: 'var(--fb-bg)', 
      border: embedded ? 'none' : '1px solid var(--fb-card-border-subtle)',
      borderRadius: embedded ? '0' : '8px', 
      boxShadow: embedded ? 'none' : 'var(--fb-shadow)',
      overflow: 'hidden', position: 'relative'
    }}>
      
      <style>{`
        .dynamic-chat-input { color: var(--fb-text) !important; }
        .dynamic-chat-input::placeholder { color: var(--fb-text-secondary) !important; opacity: 0.7; }
        
        .threedot-dropdown-menu {
          position: absolute; bottom: 100%; right: 0; background: var(--fb-card); 
          border: 1px solid var(--fb-card-border); border-radius: 8px; box-shadow: var(--fb-shadow-md);
          padding: 5px 0; z-index: 10; min-width: 100px; text-align: left; display: flex; flex-direction: column;
        }
        .threedot-menu-item {
          background: none; border: none; padding: 6px 12px; font-size: 12px;
          cursor: pointer; text-align: left; width: 100%; font-weight: 600;
          color: var(--fb-text);
        }
        .threedot-menu-item.reply-btn { color: var(--fb-green); }
        .threedot-menu-item.edit-btn { color: var(--fb-blue); }
        .threedot-menu-item.delete-btn { color: var(--fb-red); }
        .threedot-menu-item:hover { background: var(--fb-hover); }

        @keyframes recordPulse { 0% { opacity: 1; } 50% { opacity: 0.35; } 100% { opacity: 1; } }
        .recording-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--fb-red); animation: recordPulse 1.2s infinite; display: inline-block; flex-shrink: 0; }
        .recording-label { color: var(--fb-red) !important; font-weight: bold; font-size: 13px; }
        .call-summary-msg { background: var(--fb-card) !important; border: 1px solid var(--fb-card-border) !important; text-align: center; color: var(--fb-text-secondary); }
      `}</style>

      {/* ── FB Lite Messenger Chat Header ── */}
      <div style={{
        padding: '10px 14px',
        background: 'var(--fb-header, #1877f2)',
        color: '#ffffff',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        boxShadow: '0 1px 3px rgba(0,0,0,0.1)',
        position: 'sticky',
        top: 0,
        zIndex: 30,
        flexShrink: 0
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            onClick={() => (embedded && onBackEmbedded ? onBackEmbedded() : navigate(-1))}
            style={{
              background: 'rgba(255,255,255,0.2)',
              border: 'none',
              color: '#ffffff',
              width: '32px',
              height: '32px',
              borderRadius: '50%',
              cursor: 'pointer',
              fontWeight: 'bold',
              fontSize: '15px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 0
            }}
          >
            ←
          </button>

          <div
            onClick={() => navigate(`/profile/${targetUid}`)}
            style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}
          >
            <div style={{ position: 'relative' }}>
              <img
                src={(usersCache[targetUid] && usersCache[targetUid].trim() !== '') ? usersCache[targetUid] : `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(receiverName || 'Student')}`}
                alt=""
                style={{ width: '36px', height: '36px', borderRadius: '50%', objectFit: 'cover', border: '1.5px solid #ffffff' }}
              />
              {receiverOnline && <span className="online-dot" style={{ border: '2px solid #1877f2' }} />}
            </div>

            <div>
              <h3 style={{ margin: 0, fontSize: '15px', fontWeight: '700', color: '#ffffff', lineHeight: 1.2 }}>{receiverName}</h3>
              <span style={{ fontSize: '11px', color: 'rgba(255,255,255,0.85)' }}>
                {receiverOnline ? 'Active now' : 'Offline'}
              </span>
            </div>
          </div>
        </div>

        {!inCall && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              onClick={() => initiateCall('audio')}
              title="Voice call"
              style={{
                background: 'rgba(255,255,255,0.2)',
                color: '#ffffff',
                border: 'none',
                width: '34px',
                height: '34px',
                borderRadius: '50%',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <AudioCallIcon />
            </button>
            <button
              onClick={() => initiateCall('video')}
              title="Video call"
              style={{
                background: 'rgba(255,255,255,0.2)',
                color: '#ffffff',
                border: 'none',
                width: '34px',
                height: '34px',
                borderRadius: '50%',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <VideoCallIcon />
            </button>
          </div>
        )}
      </div>

      {inCall ? (
        <div style={{ width: '100%', height: 'calc(100% - 5px)', background: '#0b0c10', display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative' }}>
          <audio ref={remoteAudioRef} autoPlay playsInline style={{ display: 'none' }} />
          <video 
            ref={remoteVideoRef} 
            autoPlay 
            playsInline 
            muted
            style={{ 
              width: '100%', 
              height: '100%', 
              objectFit: 'cover', 
              background: '#000',
              display: activeCallType === 'video' ? 'block' : 'none'
            }} 
          />

          {/* Caller / Receiver Header Overlay */}
          <div style={{ position: 'absolute', top: '16px', left: '16px', right: '16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', zIndex: 10, background: 'rgba(0,0,0,0.5)', padding: '8px 14px', borderRadius: '30px', backdropFilter: 'blur(8px)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <img 
                src={usersCache[targetUid] || `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(receiverName || 'Student')}&backgroundColor=1877f2`}
                alt="" 
                style={{ width: '32px', height: '32px', borderRadius: '50%', objectFit: 'cover', border: '1.5px solid #fff' }}
              />
              <div>
                <strong style={{ color: '#fff', fontSize: '13px', display: 'block', lineHeight: 1.2 }}>{receiverName}</strong>
                <span style={{ color: 'rgba(255,255,255,0.75)', fontSize: '11px' }}>
                  {activeCallType === 'video' ? '📹 Video Call' : '🎙️ Audio Call'} · {isCallConnected ? formatCallDuration(callDuration) : 'Ringing...'}
                </span>
              </div>
            </div>
            {isMicMuted && (
              <span style={{ background: '#fa3e3e', color: '#fff', fontSize: '10px', padding: '2px 8px', borderRadius: '10px', fontWeight: 'bold' }}>
                MIC MUTED
              </span>
            )}
          </div>

          {/* Audio call avatar view */}
          {activeCallType === 'audio' && (
            <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '16px', color: '#fff', background: 'linear-gradient(180deg, #182848 0%, #0b0c10 100%)' }}>
              <div style={{ position: 'relative' }}>
                <img 
                  src={usersCache[targetUid] || `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(receiverName || 'Student')}&backgroundColor=1877f2`}
                  alt="" 
                  style={{ width: '100px', height: '100px', borderRadius: '50%', objectFit: 'cover', border: '3px solid #1877f2', boxShadow: '0 0 25px rgba(24,119,242,0.4)' }}
                />
                <div style={{ position: 'absolute', bottom: '2px', right: '2px', width: '28px', height: '28px', borderRadius: '50%', background: '#1877f2', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px' }}>
                  🎙️
                </div>
              </div>
              <div style={{ textAlign: 'center' }}>
                <h3 style={{ margin: 0, fontSize: '18px', color: '#fff' }}>{receiverName}</h3>
                <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: 'rgba(255,255,255,0.7)' }}>{formatCallDuration(callDuration)}</p>
              </div>
            </div>
          )}

          {/* Local Picture-in-Picture Video */}
          <video 
            ref={localVideoRef} 
            autoPlay 
            playsInline 
            muted 
            style={{ 
              position: 'absolute', 
              top: '70px', 
              right: '16px', 
              width: '105px', 
              height: '140px', 
              objectFit: 'cover', 
              borderRadius: '12px', 
              border: '2px solid rgba(255,255,255,0.85)', 
              boxShadow: '0 4px 14px rgba(0,0,0,0.5)', 
              background: '#000', 
              display: (activeCallType === 'video' && !isVideoOff) ? 'block' : 'none',
              transform: isFrontCamera ? 'scaleX(-1)' : 'none',
              zIndex: 10
            }} 
          />

          {/* Messenger Style In-Call Controls Dock */}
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
              onClick={toggleSpeaker}
              title={isSpeakerOn ? "Loudspeaker On (Tap for Earpiece)" : "Earpiece / Default (Tap for Loudspeaker)"}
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
              onClick={endCall}
              title="End Call"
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
      ) : (
        <>
          <div ref={messagesContainerRef} style={{ 
            flex: 1, minHeight: 0, padding: '16px 14px', overflowY: 'auto', background: 'var(--fb-card)', 
            display: 'flex', flexDirection: 'column', gap: '10px' 
          }}>
            {messages.map((getMsg) => {
              if (localDeletedIds.includes(getMsg.id)) return null;

              const isMe = getMsg.senderId === currentUid;
              const isSystem = getMsg.isCallSummary === true;
              const firestoreProfilePhoto = usersCache[getMsg.senderId] || getMsg.senderPhoto;
              const defaultFallbackAvatar = `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(getMsg.senderName || 'Student')}&backgroundColor=1877f2`;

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
                <div key={getMsg.id} style={{ display: 'flex', flexDirection: isMe ? 'row-reverse' : 'row', alignItems: 'flex-end', gap: '8px' }}>
                  
                  <img 
                    src={firestoreProfilePhoto && firestoreProfilePhoto.trim() !== "" ? firestoreProfilePhoto : defaultFallbackAvatar} 
                    alt="Profile" 
                    onClick={() => navigate(`/profile/${getMsg.senderId}`)}
                    onError={(e) => { e.target.onerror = null; e.target.src = defaultFallbackAvatar; }}
                    style={{ width: '28px', height: '28px', borderRadius: '50%', objectFit: 'cover', background: 'var(--fb-hover)', flexShrink: 0, cursor: 'pointer' }} 
                  />
                  <div style={{ maxWidth: '75%', display: 'flex', flexDirection: 'column', alignItems: isMe ? 'flex-end' : 'flex-start', position: 'relative' }}>
                    
                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexDirection: isMe ? 'row-reverse' : 'row' }}>
                      
                      <div style={{ 
                        background: getMsg.isDeleted ? 'var(--fb-hover)' : (isMe ? 'var(--fb-chat-me, #0084ff)' : 'var(--fb-chat-them, #e4e6eb)'), 
                        color: getMsg.isDeleted ? 'var(--fb-text-muted)' : (isMe ? '#ffffff' : 'var(--fb-chat-them-text, #050505)'), 
                        padding: (getMsg.fileUrl || getMsg.fileType === 'audio') ? '4px' : '9px 14px', 
                        borderRadius: isMe ? '18px 18px 4px 18px' : '18px 18px 18px 4px', 
                        fontSize: '14px', border: 'none', wordBreak: 'break-word',
                        display: 'flex', flexDirection: 'column', gap: '4px', overflow: 'hidden'
                      }}>
                        
                        {getMsg.isDeleted ? (
                          <p style={{ margin: 0, fontStyle: 'italic', fontSize: '12px', padding: '8px 12px' }}>🚫 This message was deleted</p>
                        ) : (
                          <>
                            {getMsg.replyTo && (
                              <div style={{ background: isMe ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.06)', padding: '5px 8px', borderRadius: '6px', borderLeft: '3px solid #1877f2', fontSize: '11px', margin: getMsg.fileUrl ? '4px 4px 0 4px' : '0 0 2px 0', color: isMe ? '#ffeb3b' : 'var(--fb-text)', fontStyle: 'italic', display: 'flex', alignItems: 'center', gap: '6px', maxWidth: '240px' }}>
                                {getMsg.replyTo.fileUrl && getMsg.replyTo.fileType !== 'audio' && <img src={getMsg.replyTo.fileUrl} alt="Reply preview" style={{ width: '32px', height: '32px', objectFit: 'cover', borderRadius: '4px', flexShrink: 0 }} />}
                                <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                  <strong style={{ color: isMe ? '#fff' : 'var(--fb-blue)', display: 'block', fontSize: '10px', fontStyle: 'normal' }}>↩️ {getMsg.replyTo.senderName}:</strong>
                                  {getMsg.replyTo.text || (getMsg.replyTo.fileType === 'audio' ? "🎤 Voice message" : (getMsg.replyTo.fileUrl ? "📷 Photo" : ""))}
                                </div>
                              </div>
                            )}

                            {getMsg.fileUrl && getMsg.fileType === 'image' && (
                              <img
                                src={getMsg.fileUrl}
                                alt="Shared"
                                onClick={() => setLightboxUrl(getMsg.fileUrl)}
                                style={{ maxWidth: '100%', width: '280px', borderRadius: '12px', maxHeight: '320px', objectFit: 'cover', display: 'block', cursor: 'pointer' }}
                              />
                            )}

                            {getMsg.fileUrl && getMsg.fileType === 'video' && (
                              <video src={getMsg.fileUrl} controls style={{ maxWidth: '100%', width: '280px', borderRadius: '12px', maxHeight: '300px', display: 'block' }} />
                            )}

                            {getMsg.fileUrl && getMsg.fileType === 'audio' && (
                              <VoiceMessageBubble src={getMsg.fileUrl} isMe={isMe} />
                            )}

                            {getMsg.text && (
                              <p style={{ margin: 0, fontSize: '14px', textAlign: 'left', lineHeight: '1.4' }}>
                                {renderMessageText(getMsg.text)}
                                {getMsg.isEdited && <span style={{ fontSize: '10px', opacity: 0.7, marginLeft: '4px', fontStyle: 'italic' }}>(edited)</span>}
                              </p>
                            )}

                            {/* ✅ Time Stamp + WhatsApp-style Read Receipts */}
                            <div style={{ fontSize: '10px', opacity: 0.85, textAlign: isMe ? 'right' : 'left', marginTop: '2px', display: 'flex', alignItems: 'center', justifyContent: isMe ? 'flex-end' : 'flex-start', gap: '4px' }}>
                              <span>{timeAgo(getMsg.createdAt)}</span>
                              {isMe && !isSystem && (
                                <span
                                  style={{
                                    fontWeight: 'bold',
                                    fontSize: '11px',
                                    color: (roomReadBy[targetUid] || 0) >= toMillis(getMsg.createdAt) ? '#7cf2ff' : 'rgba(255,255,255,0.75)'
                                  }}
                                  title={(roomReadBy[targetUid] || 0) >= toMillis(getMsg.createdAt) ? 'Seen' : 'Sent'}
                                >
                                  {(roomReadBy[targetUid] || 0) >= toMillis(getMsg.createdAt) ? '✓✓' : '✓'}
                                </span>
                              )}
                            </div>
                          </>
                        )}
                      </div>

                      {!getMsg.isDeleted && !isSystem && (
                        <div style={{ position: 'relative' }}>
                          <span 
                            onClick={(e) => toggleMenu(e, getMsg.id)}
                            style={{ fontSize: '16px', color: 'var(--fb-text-muted)', cursor: 'pointer', padding: '0 4px', userSelect: 'none', fontWeight: 'bold' }}
                          >
                            ⋮
                          </span>
                          {activeMenuId === getMsg.id && (
                            <div className="threedot-dropdown-menu">
                              <button type="button" className="threedot-menu-item reply-btn" onClick={() => { setReplyToMessage(getMsg); setActiveMenuId(null); }}>↩️ Reply</button>
                              {isMe && !getMsg.fileUrl && <button type="button" className="threedot-menu-item edit-btn" onClick={() => handleEditMessage(getMsg.id, getMsg.text)}>✏️ Edit</button>}
                              <button type="button" className="threedot-menu-item delete-btn" onClick={() => handleDeleteMessage(getMsg.id, isMe)}>🗑️ Delete</button>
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
                  {replyToMessage.fileUrl && replyToMessage.fileType !== 'audio' && <img src={replyToMessage.fileUrl} alt="Reply" style={{ width: '28px', height: '28px', objectFit: 'cover', borderRadius: '4px' }} />}
                  <div>
                    <span style={{ fontWeight: 'bold', color: 'var(--fb-blue)' }}>↩️ Replying to {replyToMessage.senderName}: </span>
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
                    <img src={file.url} alt="preview" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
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
                <button
                  type="button"
                  onClick={cancelRecording}
                  title="Cancel recording"
                  style={{ background: 'rgba(250, 56, 62, 0.15)', color: 'var(--fb-red)', border: 'none', width: '32px', height: '32px', borderRadius: '50%', cursor: 'pointer', fontSize: '14px', display: 'flex', justifyContent: 'center', alignItems: 'center', marginRight: '6px', flexShrink: 0 }}
                >
                  🗑️
                </button>
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0' }}>
                  <span className="recording-dot" />
                  <canvas ref={recordingCanvasRef} width={120} height={24} style={{ flex: 1 }} />
                  <span className="recording-label">{formatRecordingTime(recordingSeconds)}</span>
                </div>
                <button
                  type="button"
                  onClick={stopAndSendRecording}
                  title="Send voice message"
                  style={{ background: 'var(--fb-blue)', color: '#fff', border: 'none', width: '34px', height: '34px', borderRadius: '50%', cursor: 'pointer', fontSize: '14px', fontWeight: 'bold', display: 'flex', justifyContent: 'center', alignItems: 'center', flexShrink: 0 }}
                >
                  ➤
                </button>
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

                <button
                  type="button"
                  onClick={startRecording}
                  title="Record a voice message"
                  style={{ background: 'none', color: 'var(--fb-blue)', border: 'none', width: '32px', height: '32px', borderRadius: '50%', cursor: 'pointer', display: 'flex', justifyContent: 'center', alignItems: 'center', marginRight: '4px', flexShrink: 0 }}
                >
                  <MicIcon />
                </button>

                <input ref={chatInputRef} type="text" className="dynamic-chat-input" placeholder="Aa" value={input} onChange={(e) => setInput(e.target.value)} style={{ flex: 1, padding: '8px 4px', border: 'none', outline: 'none', fontSize: '14px', background: 'transparent' }} />
                <button type="submit" style={{ background: 'none', color: input.trim() || selectedFiles.length > 0 ? 'var(--fb-blue)' : 'var(--fb-text-muted)', border: 'none', width: '34px', height: '34px', borderRadius: '50%', cursor: 'pointer', fontSize: '16px', fontWeight: 'bold', display: 'flex', justifyContent: 'center', alignItems: 'center', flexShrink: 0 }}>➤</button>
              </div>
            )}
          </form>
        </>
      )}

      {/* ✅ Lightbox overlay — click background to close */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.88)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            zIndex: 9999, cursor: 'zoom-out'
          }}
        >
          <img
            src={lightboxUrl}
            alt="Full size"
            style={{ maxWidth: '95vw', maxHeight: '92vh', borderRadius: '8px', objectFit: 'contain', boxShadow: '0 8px 40px rgba(0,0,0,0.6)' }}
            onClick={(e) => e.stopPropagation()}
          />
          <button
            onClick={() => setLightboxUrl(null)}
            style={{ position: 'absolute', top: '16px', right: '20px', background: 'rgba(255,255,255,0.15)', border: 'none', color: '#fff', fontSize: '22px', borderRadius: '50%', width: '36px', height: '36px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          >✕</button>
        </div>
      )}
    </div>
  );
}
