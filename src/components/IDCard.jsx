import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import './IDCard.css';

export default function IDCard({ userData }) {
  const [isFlipped, setIsFlipped] = useState(false);
  const navigate = useNavigate();
  // Live data is being loaded from the database (if not available, it will show default text)
  const user = userData || {
    uid: "dummy_uid",
    name: "Student Name",
    idNo: "STU-2026-0000",
    dept: "Department",
    batch: "2024-2026",
    blood: "O+",
    phone: "Not Set",
    email: "student@email.com",
    address: "Not Set",
    photo: "https://placeholder.com",
    institute: "YOUR INSTITUTE NAME", // Your school/college name
    validFrom: "01/01/2024",
    validTo: "31/12/2026"
  };

  // Fallback avatar if photo is missing or invalid
  const fallbackPhoto = `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(user.name || 'Student')}`;
  const isAdminUser = user.role === 'admin' || String(user.role || '').toLowerCase().trim() === 'admin';
  const profileUniqueId = user.uid || user.id || '';

  const handleCopyCardLink = (e) => {
    e.stopPropagation();
    const shareUrl = `${window.location.origin}${window.location.pathname}#/profile/${profileUniqueId}`;
    navigator.clipboard.writeText(shareUrl)
      .then(() => alert("📋 ID card profile link copied to clipboard!"))
      .catch((err) => console.error("Link copy failed: ", err));
  };

  const openSocialLink = (e, url, label) => {
    e.stopPropagation();
    if (!url || !url.trim()) {
      alert(`ℹ️ ${label} link not set by user.`);
      return;
    }
    const targetUrl = url.includes('http') ? url : `https://${url}`;
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="profile-container">
      
      {/* 3D Flip ID Card */}
      <div
        className={`id-card-flip ${isFlipped ? 'is-flipped' : ''}`}
        onClick={() => setIsFlipped(prev => !prev)}
      >
        <div className="id-card-inner">
          
          {/* 💳 Front Side of the CARD */}
          <div className="id-card-front">
            <div className="card-header" style={{ background: 'linear-gradient(135deg, #0056b3, #0088ff)', color: 'white', padding: '12px' }}>
              <h3 style={{ margin: '0 0 4px 0', fontSize: '16px', letterSpacing: '0.5px', textTransform: 'uppercase', fontWeight: 'bold' }}>
                STUDENT-CONNECT
              </h3>
              <p style={{ margin: 0, fontSize: '11px', opacity: 0.9, fontWeight: 'bold', color: '#ffeb3b' }}>STUDENT IDENTITY CARD</p>
            </div>
            
            <div className="card-body">
              <div className="photo-section">
                <img
                  src={(user.photo && user.photo.trim() !== '' && user.photo !== 'https://placeholder.com') ? user.photo : fallbackPhoto}
                  alt="Student"
                  className="student-photo"
                  onError={(e) => { e.target.onerror = null; e.target.src = fallbackPhoto; }}
                />
                <div className="verified-seal">VERIFIED</div>
              </div>
              
              <div className="info-section">
                <h3>{user.name}</h3>
                <p><strong>ID No / Roll No:</strong> {user.idNo}</p>
                <p><strong>Department / Class:</strong> {user.dept}</p>
                <p><strong>Institute:</strong> {user.institute || "Not Set"}</p>
                <p><strong>Batch / Year:</strong> {user.batch || "Not Set"}</p>
                <p><strong>Blood Group:</strong> <span className="blood">{user.blood || "O+"}</span></p>
              </div>
            </div>
            
            <div className="card-footer">
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=100x100&data=${encodeURIComponent(`${window.location.origin}${window.location.pathname}#/profile/${profileUniqueId}`)}`}
                alt="QR Code"
                className="qr-code"
                onError={(e) => { e.target.onerror = null; e.target.style.display = 'none'; }}
              />
              <div className="signature">
                <p className="sig-line">{isAdminUser ? 'Admin' : 'Student'}</p>
                <span>Authorized Sign</span>
              </div>
            </div>
          </div>

          {/* 📑 Back Side of the CARD */}
          <div className="id-card-back">
            <div className="card-header-back">
              <h4>EMERGENCY DETAILS</h4>
            </div>
            <div className="card-body-back">
              <p><strong>Phone:</strong> {user.phone || "Not Set"}</p>
              <p><strong>Email:</strong> {user.email}</p>
              <p><strong>Address:</strong> {user.address || "Not Set"}</p>
              <p><strong>Validity:</strong> {user.validFrom || "01/01/2024"} to {user.validTo || "31/12/2026"}</p>
              
              <div className="terms">
                <p>* This card is non-transferable.</p>
                <p>* If found, please return to the admin panel.</p>
              </div>
            </div>

            <div className="card-back-actions">
              <button
                type="button"
                className="card-back-btn"
                onClick={(e) => openSocialLink(e, user.fbLink, 'Facebook')}
                title="Facebook"
              >
                🌐 Facebook
              </button>
              <button
                type="button"
                className="card-back-btn"
                onClick={(e) => openSocialLink(e, user.instaLink, 'Instagram')}
                title="Instagram"
              >
                📷 Instagram
              </button>
              <button
                type="button"
                className="card-back-btn"
                onClick={handleCopyCardLink}
                title="Copy Profile Link"
              >
                🔗 Copy Link
              </button>
            </div>
          </div>

        </div>
      </div>

      {/* 👤 Quick Action Button */}
      <div className="lite-action-buttons">
        <button 
          className="btn-msg" 
          onClick={() => navigate(`/chat/${profileUniqueId}/${encodeURIComponent(user.name || 'Student')}`)}
          style={{ width: '100%', padding: '10px', background: '#0056b3', color: 'white', border: 'none', borderRadius: '5px', fontWeight: 'bold', cursor: 'pointer', marginTop: '15px' }}
        >
          📩 Private Message & Call
        </button>
      </div>

    </div>
  );
}
