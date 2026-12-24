// File Name: src/pages/Login.jsx
import React, { useState, useEffect } from 'react';
import { auth, db } from '../firebase';
import {
  updateProfile,
  sendSignInLinkToEmail,
  isSignInWithEmailLink,
  signInWithEmailLink
} from 'firebase/auth';
import { doc, setDoc, getDoc, onSnapshot, collection, query, where, getDocs } from 'firebase/firestore';

export default function Login() {
  // 'email' -> 'waiting' (same tab listening) -> 'confirm' (email link tab Yes/No) -> 'confirmed_tab' -> 'signup' (if new user)
  const [step, setStep] = useState('email');
  const [email, setEmail] = useState('');
  const [verifiedEmail, setVerifiedEmail] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [stepLoading, setStepLoading] = useState(false);
  const [stepError, setStepError] = useState('');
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

  // Check on mount:
  // 1) If this tab was opened from the verification email link -> show Yes/No confirmation screen
  // 2) If user is already Firebase-signed-in (verified) but has no Firestore profile -> show Sign Up form
  useEffect(() => {
    const fullHref = window.location.href;
    if (isSignInWithEmailLink(auth, fullHref)) {
      window.sessionStorage.setItem('sc_is_confirm_tab', '1');
      const queryPart = fullHref.includes('?') ? fullHref.split('?')[1].split('#')[0] : '';
      const hashQueryPart = window.location.hash.includes('?') ? window.location.hash.split('?')[1] : '';
      const params = new URLSearchParams(hashQueryPart || queryPart);
      const sid = params.get('sid') || '';
      const linkEmail = (params.get('email') || window.localStorage.getItem('sc_email_for_signin') || '').toLowerCase().trim();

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

  // Original waiting tab: listen in real-time via Firestore + BroadcastChannel + localStorage
  useEffect(() => {
    if (step !== 'waiting' || !sessionId) return;

    const handleApproval = async () => {
      try {
        if (auth.currentUser) {
          const userDoc = await getDoc(doc(db, 'users', auth.currentUser.uid));
          if (userDoc.exists()) {
            window.location.reload();
          } else {
            setVerifiedEmail(auth.currentUser.email?.toLowerCase().trim() || email);
            setStep('signup');
          }
        }
      } catch {
        /* ignore */
      }
    };

    const unsubDoc = onSnapshot(doc(db, 'login_requests', sessionId), (snap) => {
      if (!snap.exists()) return;
      const data = snap.data();
      if (data.status === 'approved') {
        handleApproval();
      } else if (data.status === 'rejected') {
        setStep('email');
        setStepError('❌ Verification was cancelled.');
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
            setStepError('❌ Verification was cancelled.');
          }
        }
      };
    } catch {
      /* BroadcastChannel not supported */
    }

    const onStorage = (e) => {
      if (e.key === `sc_auth_${sessionId}`) {
        if (e.newValue === 'approved') handleApproval();
        else if (e.newValue === 'rejected') {
          setStep('email');
          setStepError('❌ Verification was cancelled.');
        }
      }
    };
    window.addEventListener('storage', onStorage);

    return () => {
      unsubDoc();
      if (bc) bc.close();
      window.removeEventListener('storage', onStorage);
    };
  }, [step, sessionId, email]);

  // Step 1: Enter Email -> Send Verification Link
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
        createdAt: Date.now()
      });

      const continueUrl = `${window.location.origin}${window.location.pathname}#/login?sid=${encodeURIComponent(sid)}&email=${encodeURIComponent(normalizedEmail)}`;
      await sendSignInLinkToEmail(auth, normalizedEmail, {
        url: continueUrl,
        handleCodeInApp: true
      });

      window.localStorage.setItem('sc_email_for_signin', normalizedEmail);
      setSessionId(sid);
      setVerifiedEmail(normalizedEmail);
      setStep('waiting');
    } catch (err) {
      if (err.code === 'auth/operation-not-allowed') {
        setStepError('⚠️ Enable "Email link (passwordless sign-in)" in Firebase Console → Authentication → Sign-in method → Email/Password.');
      } else {
        setStepError('❌ Failed to send verification email: ' + err.message);
      }
    } finally {
      setStepLoading(false);
    }
  };

  // Confirmation Tab: User clicks "Yes, Approve Login"
  const handleConfirmYes = async () => {
    setStepError('');
    setStepLoading(true);
    try {
      let targetEmail = confirmEmail;
      if (!targetEmail) {
        targetEmail = (window.prompt('Please enter your email address to confirm:') || '').toLowerCase().trim();
      }
      if (!targetEmail) {
        setStepError('Email address is required to complete verification.');
        setStepLoading(false);
        return;
      }

      if (await isEmailBlocked(targetEmail)) {
        setStepError('🚫 This email is blocked by an administrator.');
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
        } catch {
          /* ignore */
        }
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

  // Confirmation Tab: User clicks "No, Cancel"
  const handleConfirmNo = async () => {
    if (confirmSid) {
      await setDoc(doc(db, 'login_requests', confirmSid), { status: 'rejected' }, { merge: true }).catch(() => {});
      try {
        const bc = new BroadcastChannel('sc_auth_sync');
        bc.postMessage({ type: 'rejected', sid: confirmSid });
        bc.close();
      } catch {
        /* ignore */
      }
      window.localStorage.setItem(`sc_auth_${confirmSid}`, 'rejected');
    }
    window.sessionStorage.removeItem('sc_is_confirm_tab');
    setStep('cancelled_tab');
  };

  // Sign Up Profile Creation (Only shown if no existing user doc found after email verification)
  const handleCompleteSignup = async (e) => {
    e.preventDefault();
    if (!auth.currentUser) {
      setStep('email');
      return;
    }
    if (!tempPhoto) {
      alert('🚨 Please select a profile photo for your ID card!');
      return;
    }

    const lockedEmail = (auth.currentUser.email || verifiedEmail || '').toLowerCase().trim();
    if (!lockedEmail) {
      alert('Verified email missing. Please verify your email again.');
      setStep('email');
      return;
    }

    setSavingProfile(true);
    try {
      await updateProfile(auth.currentUser, { displayName: name.trim() });
      await setDoc(doc(db, 'users', auth.currentUser.uid), {
        uid: auth.currentUser.uid,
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
      });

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
      {/* Brand Header */}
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
            <button
              type="button"
              onClick={() => { setStep('email'); setStepError(''); }}
              style={{ background: 'none', border: 'none', color: 'var(--fb-text-secondary)', cursor: 'pointer', fontSize: '13px' }}
            >
              ← Use a different email
            </button>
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
              <button
                type="button"
                onClick={handleConfirmYes}
                disabled={stepLoading}
                className="fb-lite-btn fb-lite-btn-success"
                style={{ flex: 1, padding: '12px', fontSize: '14px', fontWeight: '700' }}
              >
                {stepLoading ? 'Verifying...' : '✅ Yes'}
              </button>
              <button
                type="button"
                onClick={handleConfirmNo}
                disabled={stepLoading}
                className="fb-lite-btn fb-lite-btn-danger"
                style={{ flex: 1, padding: '12px', fontSize: '14px', fontWeight: '700' }}
              >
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
              Your email <strong>{verifiedEmail}</strong> is verified. You can close this tab and return to your previous tab — it is logging you in automatically!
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
