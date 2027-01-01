// File Name: src/pages/Login.jsx
import React, { useState, useEffect, useRef } from 'react';
import { auth, db } from '../firebase';
import {
  updateProfile,
  sendSignInLinkToEmail,
  isSignInWithEmailLink,
  signInWithEmailLink,
  signInAnonymously
} from 'firebase/auth';
import { doc, setDoc, getDoc, onSnapshot, collection, query, where, getDocs, addDoc } from 'firebase/firestore';

// ── 100% Free EmailJS Configuration (200 emails/month free, no credit card) ──
// Replace these 3 values (or set VITE_EMAILJS_* in .env) from https://www.emailjs.com/
const EMAILJS_SERVICE_ID = import.meta.env.VITE_EMAILJS_SERVICE_ID || 'service_3di3dvk';
const EMAILJS_TEMPLATE_ID = import.meta.env.VITE_EMAILJS_TEMPLATE_ID || 'template_jh9m8qm';
const EMAILJS_PUBLIC_KEY = import.meta.env.VITE_EMAILJS_PUBLIC_KEY || 'OwZzFJR_lWm-LJa69';

const isEmailJSConfigured = () =>
  EMAILJS_SERVICE_ID &&
  EMAILJS_TEMPLATE_ID &&
  EMAILJS_PUBLIC_KEY &&
  !EMAILJS_SERVICE_ID.startsWith('YOUR_') &&
  !EMAILJS_TEMPLATE_ID.startsWith('YOUR_') &&
  !EMAILJS_PUBLIC_KEY.startsWith('YOUR_');

export default function Login() {
  // 'email' | 'waiting' | 'verifying_tab' | 'confirm' | 'confirmed_tab' | 'failed_tab' | 'cancelled_tab' | 'signup'
  const [step, setStep] = useState(() => {
    const fullHref = window.location.href;
    const hashQueryPart = window.location.hash.includes('?') ? window.location.hash.split('?')[1] : '';
    const searchPart = fullHref.includes('?') ? fullHref.split('?')[1].split('#')[0] : '';
    const params = new URLSearchParams(hashQueryPart || searchPart);
    const action = params.get('action');
    if (action === 'yes' || action === 'no') {
      window.sessionStorage.setItem('sc_is_confirm_tab', '1');
      return 'verifying_tab';
    }
    if (isSignInWithEmailLink(auth, fullHref)) {
      window.sessionStorage.setItem('sc_is_confirm_tab', '1');
      return 'confirm';
    }
    return 'email';
  });
  const [email, setEmail] = useState('');
  const [verifiedEmail, setVerifiedEmail] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [stepLoading, setStepLoading] = useState(false);
  const [stepError, setStepError] = useState('');
  const [fallbackNote, setFallbackNote] = useState('');
  const approvalInFlightRef = useRef(false);
  const [confirmUrl, setConfirmUrl] = useState('');
  const [confirmEmail, setConfirmEmail] = useState('');
  const [confirmSid, setConfirmSid] = useState('');

  // Sign Up profile fields (NO password, NO editable email)
  const [name, setName] = useState('');
  const [collegeName, setCollegeName] = useState('');
  const [studentClass, setStudentClass] = useState('');
  const [dept, setDept] = useState('');
  const [tempPhoto, setTempPhoto] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  const handleImageChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.src = event.target.result;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX_WIDTH = 400;
        let width = img.width;
        let height = img.height;
        if (width > MAX_WIDTH) {
          height *= MAX_WIDTH / width;
          width = MAX_WIDTH;
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        setTempPhoto(canvas.toDataURL('image/jpeg', 0.85));
      };
    };
    reader.readAsDataURL(file);
  };

  const checkEmailDomainIsReal = async (emailAddress) => {
    const domain = emailAddress.split('@')[1];
    if (!domain) return false;
    try {
      const res = await fetch(`https://dns.google/resolve?name=${domain}&type=MX`);
      const data = await res.json();
      return data.Status === 0 && Array.isArray(data.Answer) && data.Answer.length > 0;
    } catch {
      return true;
    }
  };

  const isEmailBlocked = async (normalizedEmail) => {
    try {
      const q = query(collection(db, 'blocked_users'), where('contact', '==', normalizedEmail));
      const snap = await getDocs(q);
      return !snap.empty;
    } catch {
      return false;
    }
  };

  // Validate that the original waiting tab (Screenshot 3) is still actively open
  const verifyWaitingTabIsOpen = async (sid) => {
    if (!sid) return false;
    try {
      const reqSnap = await getDoc(doc(db, 'login_requests', sid));
      if (!reqSnap.exists()) return false;
      const data = reqSnap.data();
      const isHeartbeatFresh = Date.now() - (data.lastHeartbeat || 0) < 15000;
      return data.isWaitingTabOpen === true && isHeartbeatFresh;
    } catch {
      return false;
    }
  };

  // Check on mount for:
  // 1) Direct Yes / No button click from EmailJS email (?action=yes|no&sid=...)
  // 2) Firebase Email Link fallback (isSignInWithEmailLink)
  // 3) Already-verified session with no profile -> Sign Up
  useEffect(() => {
    const fullHref = window.location.href;
    const hashQueryPart = window.location.hash.includes('?') ? window.location.hash.split('?')[1] : '';
    const searchPart = fullHref.includes('?') ? fullHref.split('?')[1].split('#')[0] : '';
    const params = new URLSearchParams(hashQueryPart || searchPart);
    const action = params.get('action');
    const sid = params.get('sid') || '';
    const linkEmail = (params.get('email') || window.localStorage.getItem('sc_email_for_signin') || '').toLowerCase().trim();

    if (action === 'yes' || action === 'no') {
      window.sessionStorage.setItem('sc_is_confirm_tab', '1');
      (async () => {
        if (action === 'no') {
          if (sid) {
            await setDoc(doc(db, 'login_requests', sid), { status: 'rejected', isWaitingTabOpen: false }, { merge: true }).catch(() => {});
            window.localStorage.setItem(`sc_auth_${sid}`, 'rejected');
          }
          setStep('cancelled_tab');
          return;
        }

        // action === 'yes' -> strictly verify Screenshot 3 waiting tab is still open
        const stillOpen = await verifyWaitingTabIsOpen(sid);
        if (!stillOpen) {
          if (sid) {
            await setDoc(doc(db, 'login_requests', sid), { status: 'expired' }, { merge: true }).catch(() => {});
            window.localStorage.setItem(`sc_auth_${sid}`, 'expired');
          }
          setStep('failed_tab');
          return;
        }

        if (await isEmailBlocked(linkEmail)) {
          setStep('failed_tab');
          return;
        }

        await setDoc(doc(db, 'login_requests', sid), {
          status: 'approved',
          email: linkEmail,
          approvedAt: Date.now()
        }, { merge: true });

        try {
          const bc = new BroadcastChannel('sc_auth_sync');
          bc.postMessage({ type: 'approved', sid, email: linkEmail });
          bc.close();
        } catch {
          /* ignore */
        }
        window.localStorage.setItem(`sc_auth_${sid}`, 'approved');
        setVerifiedEmail(linkEmail);
        setStep('confirmed_tab');
        setTimeout(() => { try { window.close(); } catch { /* ignore */ } }, 800);
      })();
      return;
    }

    if (isSignInWithEmailLink(auth, fullHref)) {
      window.sessionStorage.setItem('sc_is_confirm_tab', '1');
      setConfirmUrl(fullHref);
      setConfirmSid(sid);
      setConfirmEmail(linkEmail);
      setStep('confirm');
      return;
    }

    if (auth.currentUser && auth.currentUser.email) {
      const currentEmail = auth.currentUser.email.toLowerCase().trim();
      getDoc(doc(db, 'users', auth.currentUser.uid)).then((snap) => {
        if (!snap.exists()) {
          setVerifiedEmail(currentEmail);
          setEmail(currentEmail);
          setStep('signup');
        }
      }).catch(() => {});
    }
  }, []);

  // Waiting tab (Screenshot 3): heartbeat + real-time listener + strict close/unload tracking
  useEffect(() => {
    if (step !== 'waiting' || !sessionId) return;

    const reqRef = doc(db, 'login_requests', sessionId);
    setDoc(reqRef, { isWaitingTabOpen: true, lastHeartbeat: Date.now() }, { merge: true }).catch(() => {});

    const heartbeatTimer = setInterval(() => {
      setDoc(reqRef, { isWaitingTabOpen: true, lastHeartbeat: Date.now() }, { merge: true }).catch(() => {});
    }, 4000);

    const markClosed = () => {
      setDoc(reqRef, { isWaitingTabOpen: false }, { merge: true }).catch(() => {});
    };
    window.addEventListener('beforeunload', markClosed);

    const handleApproval = async () => {
      if (approvalInFlightRef.current) return;
      approvalInFlightRef.current = true;
      clearInterval(heartbeatTimer);
      try {
        const targetEmail = (verifiedEmail || email).toLowerCase().trim();
        // Ensure a Firebase Auth session exists on this tab if EmailJS was used
        if (!auth.currentUser) {
          await signInAnonymously(auth).catch(() => {});
        }

        // Check if an existing user profile exists in Firestore by email
        const qUsers = query(collection(db, 'users'), where('email', '==', targetEmail));
        const usersSnap = await getDocs(qUsers);

        if (!usersSnap.empty) {
          const existingDoc = usersSnap.docs[0];
          const existingData = existingDoc.data();
          window.localStorage.setItem('sc_verified_session', JSON.stringify({
            uid: existingData.uid || existingDoc.id,
            email: targetEmail,
            verifiedAt: Date.now()
          }));
          window.sessionStorage.removeItem('sc_is_confirm_tab');
          window.location.href = `${window.location.origin}${window.location.pathname}#/`;
          window.location.reload();
        } else {
          setVerifiedEmail(targetEmail);
          setStep('signup');
        }
      } catch (err) {
        approvalInFlightRef.current = false;
        setStep('email');
        setStepError('❌ Login error: ' + err.message);
      }
    };

    const unsubDoc = onSnapshot(reqRef, (snap) => {
      if (!snap.exists()) return;
      const data = snap.data();
      if (data.status === 'approved') {
        handleApproval();
      } else if (data.status === 'rejected') {
        clearInterval(heartbeatTimer);
        setStep('email');
        setStepError('❌ Login was cancelled from your email.');
      } else if (data.status === 'expired') {
        clearInterval(heartbeatTimer);
        setStep('email');
        setStepError('❌ Verification failed because the waiting screen was closed or inactive.');
      }
    });

    let bc = null;
    try {
      bc = new BroadcastChannel('sc_auth_sync');
      bc.onmessage = (event) => {
        if (event.data?.sid === sessionId) {
          if (event.data.type === 'approved') handleApproval();
          else if (event.data.type === 'rejected') {
            setStep('email');
            setStepError('❌ Login was cancelled from your email.');
          }
        }
      };
    } catch {
      /* ignore */
    }

    const onStorage = (e) => {
      if (e.key === `sc_auth_${sessionId}`) {
        if (e.newValue === 'approved') handleApproval();
        else if (e.newValue === 'rejected') {
          setStep('email');
          setStepError('❌ Login was cancelled from your email.');
        }
      }
    };
    window.addEventListener('storage', onStorage);

    return () => {
      clearInterval(heartbeatTimer);
      window.removeEventListener('beforeunload', markClosed);
      window.removeEventListener('storage', onStorage);
      if (bc) bc.close();
      unsubDoc();
      markClosed();
    };
  }, [step, sessionId, verifiedEmail, email]);

  // Step 1: Enter Email -> Send Verification Email with Yes/No Buttons
  const handleEmailNext = async (e) => {
    e.preventDefault();
    setStepError('');
    const normalizedEmail = email.toLowerCase().trim();

    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    if (!emailRegex.test(normalizedEmail)) {
      setStepError('Please enter a valid email address.');
      return;
    }

    setStepLoading(true);
    try {
      const realDomain = await checkEmailDomainIsReal(normalizedEmail);
      if (!realDomain) {
        setStepError('This email domain appears invalid. Please use a real email address.');
        setStepLoading(false);
        return;
      }

      if (await isEmailBlocked(normalizedEmail)) {
        setStepError('🚫 This email is blocked by an administrator and cannot access Student Connect.');
        setStepLoading(false);
        return;
      }

      const sid = `sc_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
      await setDoc(doc(db, 'login_requests', sid), {
        email: normalizedEmail,
        status: 'pending',
        isWaitingTabOpen: true,
        lastHeartbeat: Date.now(),
        createdAt: Date.now()
      });

      const isLocalOrNative =
        window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1' ||
        window.location.protocol === 'capacitor:' ||
        Boolean(window.AndroidAudio);
      const baseUrl = isLocalOrNative
        ? 'https://md-habibullah-git.github.io/Student-connect/'
        : `${window.location.origin}${window.location.pathname}`;
      const yesUrl = `${baseUrl}#/login?action=yes&sid=${encodeURIComponent(sid)}&email=${encodeURIComponent(normalizedEmail)}`;
      const noUrl = `${baseUrl}#/login?action=no&sid=${encodeURIComponent(sid)}&email=${encodeURIComponent(normalizedEmail)}`;

      let sentViaEmailJS = false;
      let emailJsFailure = '';
      if (isEmailJSConfigured()) {
        try {
          const htmlBody = `
            <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; border: 1px solid #e4e6eb; border-radius: 10px; background: #ffffff;">
              <div style="margin-bottom: 18px; text-align: left;">
                <a href="${yesUrl}" style="background-color: #28a745; color: #ffffff; padding: 12px 26px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; margin-right: 10px; font-size: 15px;">
                  ✅ Yes
                </a>
                <a href="${noUrl}" style="background-color: #dc3545; color: #ffffff; padding: 12px 26px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; font-size: 15px;">
                  ❌ No
                </a>
              </div>
              <h2 style="color: #1877f2; margin-top: 0;">Student Connect Verification</h2>
              <p style="color: #333; font-size: 14px; line-height: 1.5;">
                Did you just request to log in or create an account with <strong>${normalizedEmail}</strong>?
              </p>
              <p style="color: #777; font-size: 12px; margin-bottom: 0;">
                Keep the Student Connect verification tab open while clicking Yes.
              </p>
            </div>
          `;

          const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              service_id: EMAILJS_SERVICE_ID,
              template_id: EMAILJS_TEMPLATE_ID,
              user_id: EMAILJS_PUBLIC_KEY,
              template_params: {
                to_email: normalizedEmail,
                email: normalizedEmail,
                to_name: normalizedEmail.split('@')[0],
                from_name: 'Student Connect',
                subject: 'Verify your Student Connect login',
                yes_url: yesUrl,
                no_url: noUrl,
                html_message: htmlBody,
                message: htmlBody
              }
            })
          });

          if (res.ok) {
            sentViaEmailJS = true;
            setFallbackNote('');
          } else {
            const errText = await res.text().catch(() => '');
            emailJsFailure = `EmailJS (${res.status}) [${EMAILJS_SERVICE_ID}/${EMAILJS_TEMPLATE_ID}]: ${errText}`;
            setFallbackNote(emailJsFailure);
            console.warn('EmailJS limit/error, falling back to Firebase:', res.status, errText);
          }
        } catch (emailJsErr) {
          emailJsFailure = `EmailJS error: ${emailJsErr.message}`;
          setFallbackNote(emailJsFailure);
          console.warn('EmailJS unreachable, falling back to Firebase:', emailJsErr);
        }
      }

      if (!sentViaEmailJS) {
        try {
          // Automatic fallback to Firebase Email Link when EmailJS limit runs out or fails
          const continueUrl = `${baseUrl}#/login?sid=${encodeURIComponent(sid)}&email=${encodeURIComponent(normalizedEmail)}`;
          await sendSignInLinkToEmail(auth, normalizedEmail, {
            url: continueUrl,
            handleCodeInApp: true
          });
        } catch (fbErr) {
          const detail = emailJsFailure ? `${emailJsFailure} | Firebase: ${fbErr.message}` : fbErr.message;
          throw new Error(detail);
        }
      }

      window.localStorage.setItem('sc_email_for_signin', normalizedEmail);
      setSessionId(sid);
      setVerifiedEmail(normalizedEmail);
      setStep('waiting');
    } catch (err) {
      setStepError('❌ Failed to send verification email: ' + err.message);
    } finally {
      setStepLoading(false);
    }
  };

  // Fallback Firebase Email Link Yes/No buttons
  const handleConfirmYes = async () => {
    setStepError('');
    setStepLoading(true);
    try {
      const stillOpen = await verifyWaitingTabIsOpen(confirmSid);
      if (!stillOpen) {
        if (confirmSid) {
          await setDoc(doc(db, 'login_requests', confirmSid), { status: 'expired' }, { merge: true }).catch(() => {});
        }
        setStep('failed_tab');
        setStepLoading(false);
        return;
      }

      let targetEmail = confirmEmail;
      if (!targetEmail) {
        targetEmail = (window.prompt('Please enter your email address to confirm:') || '').toLowerCase().trim();
      }
      if (!targetEmail || (await isEmailBlocked(targetEmail))) {
        setStep('failed_tab');
        setStepLoading(false);
        return;
      }

      const cred = await signInWithEmailLink(auth, targetEmail, confirmUrl);
      window.localStorage.removeItem('sc_email_for_signin');

      if (confirmSid) {
        await setDoc(doc(db, 'login_requests', confirmSid), {
          status: 'approved',
          uid: cred.user.uid,
          email: targetEmail,
          approvedAt: Date.now()
        }, { merge: true }).catch(() => {});
        try {
          const bc = new BroadcastChannel('sc_auth_sync');
          bc.postMessage({ type: 'approved', sid: confirmSid, email: targetEmail });
          bc.close();
        } catch { /* ignore */ }
        window.localStorage.setItem(`sc_auth_${confirmSid}`, 'approved');
      }

      setVerifiedEmail(targetEmail);
      setStep('confirmed_tab');
    } catch (err) {
      setStepError('❌ Verification failed or link expired: ' + err.message);
    } finally {
      setStepLoading(false);
    }
  };

  const handleConfirmNo = async () => {
    if (confirmSid) {
      await setDoc(doc(db, 'login_requests', confirmSid), { status: 'rejected' }, { merge: true }).catch(() => {});
      window.localStorage.setItem(`sc_auth_${confirmSid}`, 'rejected');
    }
    window.sessionStorage.removeItem('sc_is_confirm_tab');
    setStep('cancelled_tab');
  };

  // Sign Up Profile Creation (New User)
  const handleCompleteSignup = async (e) => {
    e.preventDefault();
    if (!tempPhoto) {
      alert('🚨 Please select a profile photo for your ID card!');
      return;
    }

    const lockedEmail = (auth.currentUser?.email || verifiedEmail || email || '').toLowerCase().trim();
    if (!lockedEmail) {
      alert('Verified email missing. Please verify your email again.');
      setStep('email');
      return;
    }

    setSavingProfile(true);
    try {
      let uid = auth.currentUser?.uid;
      if (!uid) {
        const anonCred = await signInAnonymously(auth).catch(() => null);
        uid = anonCred?.user?.uid;
      }

      if (auth.currentUser) {
        await updateProfile(auth.currentUser, { displayName: name.trim() }).catch(() => {});
      }

      const newUserPayload = {
        name: name.trim(),
        collegeName: collegeName.trim(),
        dept: dept.trim(),
        studentClass: studentClass.trim(),
        email: lockedEmail,
        photo: tempPhoto,
        approved: true,
        emailVerified: true,
        role: 'student',
        createdAt: Date.now()
      };

      if (uid) {
        newUserPayload.uid = uid;
        await setDoc(doc(db, 'users', uid), newUserPayload);
      } else {
        const createdRef = await addDoc(collection(db, 'users'), newUserPayload);
        uid = createdRef.id;
        await setDoc(doc(db, 'users', uid), { uid }, { merge: true });
      }

      window.localStorage.setItem('sc_verified_session', JSON.stringify({
        uid,
        email: lockedEmail,
        verifiedAt: Date.now()
      }));
      window.sessionStorage.removeItem('sc_is_confirm_tab');
      window.location.href = `${window.location.origin}${window.location.pathname}#/`;
      window.location.reload();
    } catch (err) {
      alert('❌ Failed to create profile: ' + err.message);
    } finally {
      setSavingProfile(false);
    }
  };

  const inputStyle = {
    padding: '11px 12px',
    borderRadius: '6px',
    border: '1px solid var(--fb-card-border)',
    backgroundColor: 'var(--fb-input-bg)',
    color: 'var(--fb-text)',
    outline: 'none',
    fontSize: '14px',
    width: '100%',
    boxSizing: 'border-box'
  };

  return (
    <div style={{
      display: 'flex', flexDirection: 'column', justifyContent: 'center',
      alignItems: 'center', minHeight: '85vh', padding: '20px 14px',
      backgroundColor: 'var(--fb-bg)'
    }}>
      <div style={{ textAlign: 'center', marginBottom: '20px' }}>
        <h1 style={{
          fontSize: '32px', fontWeight: '800', color: 'var(--fb-blue)',
          margin: '0 0 4px 0', letterSpacing: '-0.8px'
        }}>
          studentconnect
        </h1>
        <p style={{ fontSize: '13px', color: 'var(--fb-text-secondary)', margin: 0 }}>
          Connect with campus peers, share posts, messages, and calls.
        </p>
      </div>

      <div className="fb-lite-card" style={{
        maxWidth: '400px', width: '100%', padding: '24px 20px', margin: '0 auto'
      }}>

        {step === 'email' && (
          <form onSubmit={handleEmailNext} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: '34px', marginBottom: '6px' }}>📧</div>
              <h2 style={{ margin: '0 0 4px 0', fontSize: '18px', color: 'var(--fb-text)' }}>
                Email Verification
              </h2>
              <p style={{ margin: 0, fontSize: '12px', color: 'var(--fb-text-secondary)' }}>
                Enter your Email address to log in or create an account
              </p>
            </div>

            <input
              type="email"
              placeholder="Email address"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              style={inputStyle}
            />

            {stepError && (
              <div style={{ fontSize: '12px', color: 'var(--fb-red)', fontWeight: '600', background: 'rgba(250,56,62,0.08)', padding: '8px 10px', borderRadius: '6px' }}>
                {stepError}
              </div>
            )}

            <button
              type="submit"
              disabled={stepLoading}
              className="fb-lite-btn fb-lite-btn-primary"
              style={{ padding: '12px', fontSize: '15px', fontWeight: '700' }}
            >
              {stepLoading ? 'Sending Email...' : 'Next →'}
            </button>
          </form>
        )}

        {step === 'waiting' && (
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ fontSize: '42px', lineHeight: 1 }}>📬</div>
            <h2 style={{ margin: 0, fontSize: '18px', color: 'var(--fb-text)' }}>Check Your Email</h2>
            <p style={{ margin: 0, fontSize: '13px', color: 'var(--fb-text-secondary)', lineHeight: 1.5 }}>
              We sent a verification email from <strong>Student Connect</strong> to:<br />
              <strong style={{ color: 'var(--fb-text)' }}>{verifiedEmail}</strong>
            </p>
            <div style={{
              fontSize: '12px', color: 'var(--fb-blue)', fontWeight: '600',
              background: 'rgba(24,119,242,0.08)', padding: '10px', borderRadius: '8px'
            }}>
              ⏳ Keep this tab open. Open your email (check Spam too) and click <strong>Yes</strong> to log in automatically right here!
            </div>
            {fallbackNote && (
              <div style={{ fontSize: '11px', color: 'var(--fb-text-secondary)', background: 'var(--fb-hover)', padding: '6px 8px', borderRadius: '6px', wordBreak: 'break-word' }}>
                ℹ️ Fallback used ({fallbackNote})
              </div>
            )}
            <button
              type="button"
              onClick={() => { setStep('email'); setStepError(''); }}
              style={{ background: 'none', border: 'none', color: 'var(--fb-text-secondary)', cursor: 'pointer', fontSize: '13px' }}
            >
              ← Use a different email
            </button>
            <button
              type="button"
              onClick={() => {
                if (window.AndroidAudio?.openEmailApp) {
                  window.AndroidAudio.openEmailApp();
                  return;
                }
                const ua = navigator.userAgent || '';
                const isAndroid = /Android/i.test(ua);
                const isIOS = /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
                if (isAndroid) {
                  window.location.href = `intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.APP_EMAIL;S.browser_fallback_url=${encodeURIComponent('https://mail.google.com/')};end`;
                } else if (isIOS) {
                  window.location.href = 'message://';
                } else {
                  window.open('https://mail.google.com/', '_blank', 'noopener,noreferrer');
                }
              }}
              className="fb-lite-btn fb-lite-btn-primary"
              style={{
                padding: '10px 14px',
                fontSize: '14px',
                fontWeight: '700',
                borderRadius: '8px',
                cursor: 'pointer'
              }}
            >
              📧 Open Email App
            </button>
          </div>
        )}

        {step === 'verifying_tab' && (
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ fontSize: '44px', lineHeight: 1 }}>⏳</div>
            <h2 style={{ margin: 0, fontSize: '18px', color: 'var(--fb-text)' }}>Verifying your email...</h2>
            <p style={{ margin: 0, fontSize: '13px', color: 'var(--fb-text-secondary)', lineHeight: 1.5 }}>
              Please wait a moment while we confirm your verification request.
            </p>
          </div>
        )}

        {step === 'confirm' && (
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ fontSize: '40px', lineHeight: 1 }}>🔐</div>
            <h2 style={{ margin: 0, fontSize: '18px', color: 'var(--fb-text)' }}>Confirm Login</h2>
            <p style={{ margin: 0, fontSize: '13px', color: 'var(--fb-text-secondary)', lineHeight: 1.5 }}>
              Approve sign in to <strong>Student Connect</strong> for:<br />
              <strong style={{ color: 'var(--fb-text)' }}>{confirmEmail || 'your email'}</strong>?
            </p>
            {stepError && (
              <div style={{ fontSize: '12px', color: 'var(--fb-red)', fontWeight: '600', background: 'rgba(250,56,62,0.08)', padding: '8px 10px', borderRadius: '6px' }}>
                {stepError}
              </div>
            )}
            <div style={{ display: 'flex', gap: '10px' }}>
              <button type="button" onClick={handleConfirmYes} disabled={stepLoading} className="fb-lite-btn fb-lite-btn-success" style={{ flex: 1, padding: '12px', fontSize: '14px', fontWeight: '700' }}>
                {stepLoading ? 'Verifying...' : '✅ Yes'}
              </button>
              <button type="button" onClick={handleConfirmNo} disabled={stepLoading} className="fb-lite-btn fb-lite-btn-danger" style={{ flex: 1, padding: '12px', fontSize: '14px', fontWeight: '700' }}>
                ❌ No
              </button>
            </div>
          </div>
        )}

        {step === 'confirmed_tab' && (
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ fontSize: '44px', lineHeight: 1 }}>✅</div>
            <h2 style={{ margin: 0, fontSize: '18px', color: 'var(--fb-green)' }}>Verified!</h2>
            <p style={{ margin: 0, fontSize: '13px', color: 'var(--fb-text-secondary)', lineHeight: 1.5 }}>
              Verified! You may now close this tab and return to your previous tab.
            </p>
            <button
              type="button"
              onClick={() => window.close()}
              className="fb-lite-btn fb-lite-btn-primary"
              style={{ width: '100%', padding: '10px', fontSize: '14px', fontWeight: '700' }}
            >
              Close This Tab
            </button>
          </div>
        )}

        {step === 'failed_tab' && (
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ fontSize: '44px', lineHeight: 1 }}>❌</div>
            <h2 style={{ margin: 0, fontSize: '18px', color: 'var(--fb-red)' }}>Verification Failed</h2>
            <p style={{ margin: 0, fontSize: '13px', color: 'var(--fb-text-secondary)', lineHeight: 1.5 }}>
              You closed or left the verification screen. Please go back and request a new verification email.
            </p>
          </div>
        )}

        {step === 'cancelled_tab' && (
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ fontSize: '44px', lineHeight: 1 }}>❌</div>
            <h2 style={{ margin: 0, fontSize: '18px', color: 'var(--fb-red)' }}>Login Cancelled</h2>
            <p style={{ margin: 0, fontSize: '13px', color: 'var(--fb-text-secondary)' }}>
              You can close this tab now.
            </p>
          </div>
        )}

        {step === 'signup' && (
          <form onSubmit={handleCompleteSignup} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ textAlign: 'center', marginBottom: '4px' }}>
              <h2 style={{ margin: '0 0 4px 0', fontSize: '18px', color: 'var(--fb-text)' }}>Complete Sign Up</h2>
              <div style={{
                fontSize: '12px', color: 'var(--fb-green)', fontWeight: '700',
                background: 'rgba(49,162,76,0.1)', padding: '6px 10px', borderRadius: '6px',
                wordBreak: 'break-all'
              }}>
                ✅ Verified Email: {verifiedEmail || auth.currentUser?.email}
              </div>
            </div>

            <input type="text" placeholder="Full Name" value={name} onChange={e => setName(e.target.value)} required style={inputStyle} />
            <input type="text" placeholder="College / University Name" value={collegeName} onChange={e => setCollegeName(e.target.value)} required style={inputStyle} />
            <input type="text" placeholder="Department" value={dept} onChange={e => setDept(e.target.value)} required style={inputStyle} />
            <input type="text" placeholder="Class / Year (e.g. Honours 3rd Year)" value={studentClass} onChange={e => setStudentClass(e.target.value)} required style={inputStyle} />

            <div style={{ border: '1px dashed var(--fb-card-border)', padding: '12px', borderRadius: '6px', textAlign: 'center', backgroundColor: 'var(--fb-hover)' }}>
              <label style={{ display: 'block', marginBottom: '6px', fontSize: '12px', fontWeight: 'bold', color: 'var(--fb-text)' }}>
                📸 Profile / ID Card Photo (Required)
              </label>
              <input type="file" accept="image/*" onChange={handleImageChange} required={!tempPhoto} style={{ fontSize: '12px', width: '100%', cursor: 'pointer' }} />
              {tempPhoto && (
                <img src={tempPhoto} alt="Preview" style={{ width: '60px', height: '70px', marginTop: '8px', objectFit: 'cover', borderRadius: '4px', border: '1px solid var(--fb-card-border)' }} />
              )}
            </div>

            <button
              type="submit"
              disabled={savingProfile}
              className="fb-lite-btn fb-lite-btn-success"
              style={{ padding: '12px', fontSize: '15px', fontWeight: '700', marginTop: '4px' }}
            >
              {savingProfile ? 'Creating Account...' : 'Create Account & Enter App'}
            </button>
          </form>
        )}

      </div>
    </div>
  );
}
