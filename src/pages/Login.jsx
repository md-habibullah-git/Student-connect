// File Name: src/pages/Login.jsx
import React, { useState, useEffect, useRef } from 'react';
import { auth, db } from '../firebase';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
  sendEmailVerification,
  sendSignInLinkToEmail,
  isSignInWithEmailLink,
  signInWithEmailLink,
  RecaptchaVerifier,
  signInWithPhoneNumber
} from 'firebase/auth';
import { doc, setDoc, getDoc, updateDoc, collection, query, where, getDocs } from 'firebase/firestore';

export default function Login() {
  // Step 1: 'contact' (Email/Phone + Next) -> Step 2: 'verify' (Code / Email check) -> Step 3: 'auth' (Login / Sign Up)
  const [step, setStep] = useState('contact');
  const [contactInput, setContactInput] = useState('');
  const [contactType, setContactType] = useState('email'); // 'email' | 'phone'
  const [verifiedContact, setVerifiedContact] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [confirmationResult, setConfirmationResult] = useState(null);
  const [stepLoading, setStepLoading] = useState(false);
  const [stepError, setStepError] = useState('');
  const [stepInfo, setStepInfo] = useState('');

  const [isRegister, setIsRegister] = useState(false);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [collegeName, setCollegeName] = useState('');
  const [studentClass, setStudentClass] = useState('');
  const [dept, setDept] = useState('');
  const [tempPhoto, setTempPhoto] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Post-signup free Firebase email verification screen
  const [pendingEmailVerify, setPendingEmailVerify] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [verificationMsg, setVerificationMsg] = useState('');

  const recaptchaRef = useRef(null);

  // Handle returning from Firebase Email Verification Link (sendSignInLinkToEmail)
  useEffect(() => {
    const checkEmailLinkReturn = async () => {
      try {
        if (isSignInWithEmailLink(auth, window.location.href)) {
          let savedEmail = window.localStorage.getItem('sc_email_for_signin') || '';
          if (!savedEmail) {
            savedEmail = window.prompt('Please confirm your email address to complete verification:') || '';
          }
          const normalized = savedEmail.toLowerCase().trim();
          if (!normalized) return;

          setStepLoading(true);
          await signInWithEmailLink(auth, normalized, window.location.href);
          // Sign out temporary passwordless session so user completes Login/Signup form with password
          await auth.signOut().catch(() => {});
          window.localStorage.removeItem('sc_email_for_signin');

          // Clean URL query params
          const cleanUrl = `${window.location.origin}${window.location.pathname}#/login`;
          window.history.replaceState({}, document.title, cleanUrl);

          setContactType('email');
          setVerifiedContact(normalized);
          setEmail(normalized);
          setStep('auth');
        }
      } catch (err) {
        setStepError('❌ Email link verification failed: ' + err.message);
      } finally {
        setStepLoading(false);
      }
    };
    checkEmailLinkReturn();
  }, []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => setResendCooldown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  const EyeIcon = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
      <circle cx="12" cy="12" r="3"></circle>
    </svg>
  );

  const EyeOffIcon = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path>
      <line x1="1" y1="1" x2="23" y2="23"></line>
    </svg>
  );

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

  const isContactBlocked = async (normalizedContact) => {
    try {
      const q = query(collection(db, 'blocked_users'), where('contact', '==', normalizedContact));
      const snap = await getDocs(q);
      return !snap.empty;
    } catch {
      return false;
    }
  };

  const normalizePhone = (raw) => {
    const cleaned = raw.replace(/[\s\-()]/g, '');
    if (cleaned.startsWith('+')) return cleaned;
    if (cleaned.startsWith('01') && cleaned.length === 11) return `+88${cleaned}`;
    return `+${cleaned}`;
  };

  // Step 1: Enter Email or Phone Number -> Next
  const handleContactNext = async (e) => {
    e.preventDefault();
    setStepError('');
    setStepInfo('');
    const raw = contactInput.trim();
    if (!raw) {
      setStepError('Please enter your Email or Phone Number.');
      return;
    }

    const isEmail = raw.includes('@');
    setStepLoading(true);

    try {
      if (isEmail) {
        const normalizedEmail = raw.toLowerCase();
        const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
        if (!emailRegex.test(normalizedEmail)) {
          setStepError('Please enter a valid email address.');
          setStepLoading(false);
          return;
        }
        const realDomain = await checkEmailDomainIsReal(normalizedEmail);
        if (!realDomain) {
          setStepError('This email domain appears invalid. Please use a real email address.');
          setStepLoading(false);
          return;
        }
        if (await isContactBlocked(normalizedEmail)) {
          setStepError('🚫 This email is blocked by an administrator and cannot be used.');
          setStepLoading(false);
          return;
        }

        setContactType('email');
        setVerifiedContact(normalizedEmail);
        setEmail(normalizedEmail);

        try {
          const actionCodeSettings = {
            url: `${window.location.origin}${window.location.pathname}#/login`,
            handleCodeInApp: true,
          };
          await sendSignInLinkToEmail(auth, normalizedEmail, actionCodeSettings);
          window.localStorage.setItem('sc_email_for_signin', normalizedEmail);
          setStepInfo(`📧 A real verification link has been sent to ${normalizedEmail}. Open your Inbox (or Spam) and click the link to continue!`);
          setStep('verify');
        } catch (emailLinkErr) {
          if (emailLinkErr.code === 'auth/operation-not-allowed') {
            setStepError('⚠️ Firebase "Email link (passwordless sign-in)" is not enabled in Firebase Console → Authentication → Sign-in method → Email/Password. Please enable it (100% free), or click Continue below to verify via Sign-Up Email Verification.');
            setStep('verify');
          } else {
            setStepError(`❌ Could not send verification email: ${emailLinkErr.message}`);
          }
        }
      } else {
        const formattedPhone = normalizePhone(raw);
        if (!/^\+\d{10,15}$/.test(formattedPhone)) {
          setStepError('Please enter a valid phone number (e.g. 017xxxxxxxx or +88017xxxxxxxx).');
          setStepLoading(false);
          return;
        }
        if (await isContactBlocked(formattedPhone)) {
          setStepError('🚫 This phone number is blocked by an administrator and cannot be used.');
          setStepLoading(false);
          return;
        }

        setContactType('phone');
        setVerifiedContact(formattedPhone);
        setPhone(formattedPhone);

        try {
          if (!recaptchaRef.current) {
            recaptchaRef.current = new RecaptchaVerifier(auth, 'recaptcha-container', {
              size: 'invisible',
            });
          }
          const result = await signInWithPhoneNumber(auth, formattedPhone, recaptchaRef.current);
          setConfirmationResult(result);
          setStepInfo(`📱 A 6-digit verification code has been sent to ${formattedPhone}.`);
          setStep('verify');
        } catch (smsErr) {
          if (
            smsErr.code === 'auth/billing-not-enabled' ||
            smsErr.code === 'auth/operation-not-allowed' ||
            smsErr.code === 'auth/too-many-requests'
          ) {
            setStepError('⚠️ Free SMS OTP is not enabled on this Firebase plan. Please verify using your Email address instead.');
          } else {
            setStepError(`❌ Could not send SMS code: ${smsErr.message}`);
          }
        }
      }
    } catch (err) {
      setStepError('Verification check failed: ' + err.message);
    } finally {
      setStepLoading(false);
    }
  };

  // Step 2: Verify Code -> Unlock Login / Signup Form
  const handleVerifyCode = async (e) => {
    e.preventDefault();
    setStepError('');

    if (contactType === 'phone') {
      if (!otpCode.trim() || otpCode.trim().length < 6) {
        setStepError('Please enter the 6-digit SMS verification code.');
        return;
      }
      if (!confirmationResult) {
        setStepError('Session expired. Please go back and request a new code.');
        return;
      }
      setStepLoading(true);
      try {
        await confirmationResult.confirm(otpCode.trim());
        await auth.signOut().catch(() => {});
        setStep('auth');
      } catch {
        setStepError('❌ Invalid verification code. Please try again.');
      } finally {
        setStepLoading(false);
      }
    } else {
      setStep('auth');
    }
  };

  const handleLogin = async (e) => {
    e.preventDefault();
    try {
      const authEmail = contactType === 'phone' && !email
        ? `${verifiedContact.replace(/[^0-9]/g, '')}@phone.studentconnect.app`
        : (email || verifiedContact).toLowerCase().trim();
      if (await isContactBlocked(verifiedContact || authEmail)) {
        alert("🚫 Your account has been blocked by an administrator.");
        return;
      }

      const userCredential = await signInWithEmailAndPassword(auth, authEmail, password);
      const user = userCredential.user;

      const userDoc = await getDoc(doc(db, "users", user.uid));
      if (!userDoc.exists()) {
        alert("🚨 Account not found in database! Please sign up first.");
        await auth.signOut();
        return;
      }

      const userData = userDoc.data();
      if (userData.blocked === true || userData.approved === "deleted") {
        alert("🚫 Your account has been blocked by an administrator.");
        await auth.signOut();
        return;
      }

      if (userData.approved !== true) {
        await updateDoc(doc(db, "users", user.uid), { approved: true }).catch(() => {});
      }

      window.location.reload();
    } catch {
      alert("❌ Wrong email or password!");
    }
  };

  const handleRegister = async (e) => {
    e.preventDefault();

    if (!tempPhoto) {
      alert("🚨 Please select a profile photo for your ID card!");
      return;
    }

    const authEmail = contactType === 'phone' && !email
      ? `${verifiedContact.replace(/[^0-9]/g, '')}@phone.studentconnect.app`
      : (email || verifiedContact).toLowerCase().trim();
    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    if (!emailRegex.test(authEmail)) {
      alert("🚨 Please use a valid email address!");
      return;
    }

    if (await isContactBlocked(verifiedContact || authEmail)) {
      alert("🚫 This account is blocked by an administrator and cannot register.");
      return;
    }

    if (phone && (await isContactBlocked(normalizePhone(phone)))) {
      alert("🚫 This phone number is blocked by an administrator and cannot register.");
      return;
    }

    if (password.length < 6) {
      alert("🚨 Password must be at least 6 characters!");
      return;
    }

    try {
      const userCredential = await createUserWithEmailAndPassword(auth, authEmail, password);
      const user = userCredential.user;

      await updateProfile(user, { displayName: name });

      await setDoc(doc(db, "users", user.uid), {
        uid: user.uid,
        name: name,
        collegeName: collegeName,
        dept: dept,
        studentClass: studentClass,
        email: contactType === 'phone' ? '' : authEmail,
        phone: phone ? normalizePhone(phone) : '',
        photo: tempPhoto,
        approved: true,
        emailVerified: true,
        role: "student",
        createdAt: Date.now()
      });

      if (contactType === 'email') {
        sendEmailVerification(user).catch(() => {});
      }
      window.location.reload();
    } catch (error) {
      if (error.code === 'auth/email-already-in-use') {
        alert("❌ This email is already registered. Please switch to Log In.");
        setIsRegister(false);
      } else {
        alert("❌ Registration failed: " + error.message);
      }
    }
  };

  const handleCheckVerified = async () => {
    if (!auth.currentUser) {
      setPendingEmailVerify(false);
      return;
    }
    setVerifying(true);
    try {
      await auth.currentUser.reload();
      if (auth.currentUser.emailVerified) {
        await updateDoc(doc(db, "users", auth.currentUser.uid), { emailVerified: true });
        setPendingEmailVerify(false);
        window.location.reload();
      } else {
        setVerificationMsg("⏳ Not verified yet. Please click the link in your email (check Spam too) and try again.");
      }
    } catch (err) {
      setVerificationMsg("❌ Error checking verification: " + err.message);
    } finally {
      setVerifying(false);
    }
  };

  const handleResendVerification = async () => {
    if (!auth.currentUser || resendCooldown > 0) return;
    try {
      await sendEmailVerification(auth.currentUser);
      setResendCooldown(30);
      setVerificationMsg(`📧 New verification link sent to ${auth.currentUser.email || email}.`);
    } catch (err) {
      setVerificationMsg("❌ Could not resend right now: " + err.message);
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
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'center',
      alignItems: 'center',
      minHeight: '85vh',
      padding: '20px 14px',
      backgroundColor: 'var(--fb-bg)'
    }}>
      <div id="recaptcha-container" />

      {/* Brand Header */}
      <div style={{ textAlign: 'center', marginBottom: '20px' }}>
        <h1 style={{
          fontSize: '32px',
          fontWeight: '800',
          color: 'var(--fb-blue)',
          margin: '0 0 4px 0',
          letterSpacing: '-0.8px'
        }}>
          studentconnect
        </h1>
        <p style={{ fontSize: '13px', color: 'var(--fb-text-secondary)', margin: 0 }}>
          Connect with campus peers, share posts, messages, and calls.
        </p>
      </div>

      <div className="fb-lite-card" style={{
        maxWidth: '400px',
        width: '100%',
        padding: '24px 20px',
        margin: '0 auto'
      }}>
        {pendingEmailVerify ? (
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ fontSize: '42px', lineHeight: 1 }}>📧</div>
            <h2 style={{ margin: 0, fontSize: '18px', color: 'var(--fb-text)' }}>Verify Your Email</h2>
            <p style={{ margin: 0, fontSize: '13px', color: 'var(--fb-text-secondary)', lineHeight: 1.5 }}>
              {verificationMsg || `We sent a verification link to ${email}.`}
            </p>
            <button type="button" onClick={handleCheckVerified} disabled={verifying} className="fb-lite-btn fb-lite-btn-success" style={{ padding: '12px', fontSize: '14px', fontWeight: '700' }}>
              {verifying ? 'Checking...' : '✅ I Have Verified My Email'}
            </button>
            <button type="button" onClick={handleResendVerification} disabled={resendCooldown > 0} className="fb-lite-btn fb-lite-btn-secondary" style={{ padding: '10px', fontSize: '13px' }}>
              {resendCooldown > 0 ? `🔄 Resend Email (${resendCooldown}s)` : '🔄 Resend Verification Email'}
            </button>
          </div>
        ) : step === 'contact' ? (
          /* ── Step 1: Enter Email or Phone Number + Next ── */
          <form onSubmit={handleContactNext} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: '34px', marginBottom: '6px' }}>🔐</div>
              <h2 style={{ margin: '0 0 4px 0', fontSize: '18px', color: 'var(--fb-text)' }}>
                Two-Step Verification
              </h2>
              <p style={{ margin: 0, fontSize: '12px', color: 'var(--fb-text-secondary)' }}>
                Enter your Email or Phone Number to continue
              </p>
            </div>

            <input
              type="text"
              placeholder="Email address or Phone number"
              value={contactInput}
              onChange={(e) => setContactInput(e.target.value)}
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
              {stepLoading ? 'Sending...' : 'Next →'}
            </button>
          </form>
        ) : step === 'verify' ? (
          /* ── Step 2: Code Input Screen ── */
          <form onSubmit={handleVerifyCode} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: '34px', marginBottom: '6px' }}>📩</div>
              <h2 style={{ margin: '0 0 4px 0', fontSize: '18px', color: 'var(--fb-text)' }}>
                Verify {contactType === 'phone' ? 'Phone Number' : 'Email'}
              </h2>
              <p style={{ margin: 0, fontSize: '12px', color: 'var(--fb-text-secondary)', lineHeight: 1.4 }}>
                {stepInfo || `Verifying ${verifiedContact}`}
              </p>
            </div>

            {contactType === 'phone' ? (
              <>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="Enter 6-digit SMS code"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  required
                  style={{ ...inputStyle, textAlign: 'center', letterSpacing: '6px', fontSize: '18px', fontWeight: 'bold' }}
                />
                <button
                  type="submit"
                  disabled={stepLoading}
                  className="fb-lite-btn fb-lite-btn-success"
                  style={{ padding: '12px', fontSize: '15px', fontWeight: '700' }}
                >
                  {stepLoading ? 'Verifying...' : 'Verify Code'}
                </button>
              </>
            ) : (
              <>
                {stepError && (
                  <button
                    type="submit"
                    className="fb-lite-btn fb-lite-btn-success"
                    style={{ padding: '12px', fontSize: '14px', fontWeight: '700' }}
                  >
                    Continue to Log In / Sign Up →
                  </button>
                )}
                {!stepError && (
                  <div style={{ fontSize: '12px', color: 'var(--fb-blue)', textAlign: 'center', fontWeight: '600', padding: '8px', background: 'rgba(24,119,242,0.08)', borderRadius: '6px' }}>
                    ⏳ Waiting for you to click the link in your email...
                  </div>
                )}
              </>
            )}

            {stepError && (
              <div style={{ fontSize: '12px', color: 'var(--fb-red)', fontWeight: '600', background: 'rgba(250,56,62,0.08)', padding: '8px 10px', borderRadius: '6px' }}>
                {stepError}
              </div>
            )}

            <button
              type="button"
              onClick={() => { setStep('contact'); setStepError(''); setOtpCode(''); }}
              style={{ background: 'none', border: 'none', color: 'var(--fb-blue)', cursor: 'pointer', fontSize: '13px', fontWeight: '600' }}
            >
              ← Change Email / Phone
            </button>
          </form>
        ) : (
          /* ── Step 3: Unlocked Login / Sign Up Form (Instant Login) ── */
          <>
            <div style={{
              display: 'flex',
              backgroundColor: 'var(--fb-input-bg)',
              borderRadius: '8px',
              padding: '4px',
              marginBottom: '16px',
              gap: '4px'
            }}>
              <button
                type="button"
                onClick={() => { setIsRegister(false); setShowPassword(false); }}
                style={{
                  flex: 1, padding: '8px', border: 'none', borderRadius: '6px', fontSize: '13px', fontWeight: '700', cursor: 'pointer',
                  backgroundColor: !isRegister ? 'var(--fb-card)' : 'transparent',
                  color: !isRegister ? 'var(--fb-blue)' : 'var(--fb-text-secondary)',
                  boxShadow: !isRegister ? '0 1px 3px rgba(0,0,0,0.1)' : 'none'
                }}
              >
                Log In
              </button>
              <button
                type="button"
                onClick={() => { setIsRegister(true); setShowPassword(false); }}
                style={{
                  flex: 1, padding: '8px', border: 'none', borderRadius: '6px', fontSize: '13px', fontWeight: '700', cursor: 'pointer',
                  backgroundColor: isRegister ? 'var(--fb-card)' : 'transparent',
                  color: isRegister ? 'var(--fb-blue)' : 'var(--fb-text-secondary)',
                  boxShadow: isRegister ? '0 1px 3px rgba(0,0,0,0.1)' : 'none'
                }}
              >
                Sign Up
              </button>
            </div>

            <div style={{
              fontSize: '12px', color: 'var(--fb-green)', fontWeight: '700',
              background: 'rgba(49,162,76,0.1)', padding: '8px 12px', borderRadius: '6px',
              marginBottom: '12px', textAlign: 'center', wordBreak: 'break-all'
            }}>
              ✅ Verified: {verifiedContact || email || phone}
            </div>

            <form onSubmit={isRegister ? handleRegister : handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {isRegister && (
                <>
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
                </>
              )}

              <div style={{ position: 'relative', width: '100%' }}>
                <input
                  type={showPassword ? "text" : "password"}
                  placeholder="Password"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  required
                  style={{ ...inputStyle, paddingRight: '40px' }}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  style={{
                    position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)',
                    background: 'none', border: 'none', cursor: 'pointer', padding: '0', display: 'flex', alignItems: 'center', color: 'var(--fb-text-muted)'
                  }}
                  title={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </div>

              <button
                type="submit"
                className={`fb-lite-btn ${isRegister ? 'fb-lite-btn-success' : 'fb-lite-btn-primary'}`}
                style={{ padding: '12px', fontSize: '15px', fontWeight: '700', marginTop: '6px' }}
              >
                {isRegister ? "Create Account & Log In" : "Log In"}
              </button>
            </form>

            <div style={{ borderTop: '1px solid var(--fb-divider)', marginTop: '16px', paddingTop: '12px', textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <button
                type="button"
                onClick={() => setIsRegister(!isRegister)}
                className={`fb-lite-btn ${isRegister ? 'fb-lite-btn-secondary' : 'fb-lite-btn-success'}`}
                style={{ fontSize: '13px' }}
              >
                {isRegister ? "Already have an account? Log In" : "Create New Student Account"}
              </button>
              <button
                type="button"
                onClick={() => { setStep('contact'); setStepError(''); }}
                style={{ background: 'none', border: 'none', color: 'var(--fb-text-secondary)', cursor: 'pointer', fontSize: '12px' }}
              >
                ← Back to Verification
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
