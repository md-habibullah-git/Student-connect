// File Name: src/utils/cloudinary.js

export const CLOUDINARY_CLOUD_NAME = 'hvdnthrl';
export const CLOUDINARY_UPLOAD_PRESET = 'student-connect';

export function uploadMediaToCloudinary(fileOrBlob, resourceType, onProgress, fileName) {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    formData.append('file', fileOrBlob);
    formData.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);

    const timestamp = Date.now();
    const safeFileName = (fileName || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_');
    const fullPublicId = `student-connect/${timestamp}-${safeFileName}`;

    formData.append('public_id', fullPublicId);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/${resourceType}/upload`);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const data = JSON.parse(xhr.responseText);
          resolve({
            url: data.secure_url,
            publicId: data.public_id,
            resourceType: data.resource_type,
          });
        } catch {
          reject(new Error('Could not parse Cloudinary response'));
        }
      } else {
        let message = `Upload failed (HTTP ${xhr.status})`;
        try {
          message = JSON.parse(xhr.responseText)?.error?.message || message;
        } catch {
          /* ignore */
        }
        reject(new Error(message));
      }
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.send(formData);
  });
}

export async function deleteMediaFromCloudinary(publicId, resourceType) {
  if (!publicId) return true;
  try {
    const res = await fetch('/api/delete-cloudinary-media', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publicId, resourceType }),
    });
    const data = await res.json().catch(() => ({}));
    return Boolean(data.success);
  } catch (err) {
    console.error('Delete Cloudinary error:', err);
    return false;
  }
}

export function getMediaDurationSeconds(file) {
  return new Promise((resolve) => {
    try {
      const isAudio = file.type?.startsWith('audio/');
      const el = document.createElement(isAudio ? 'audio' : 'video');
      el.preload = 'metadata';
      const objectUrl = URL.createObjectURL(file);
      el.onloadedmetadata = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(Number.isFinite(el.duration) ? el.duration : 0);
      };
      el.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(0);
      };
      el.src = objectUrl;
    } catch {
      resolve(0);
    }
  });
}
