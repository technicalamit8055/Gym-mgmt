import { serverUrl } from './api.js';
import { ensureCameraPermission } from './nativePermissions.js';
import { clear, closeModal, h, openModal, renderIcon, toast } from './ui.js';

/** Decodes a File, Blob or URL string into an <img> the canvas can draw. */
function loadImage(source) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read image file'));

    if (source instanceof File || source instanceof Blob) {
      const reader = new FileReader();
      reader.onload = (e) => {
        img.src = e.target.result;
      };
      reader.onerror = () => reject(new Error('Could not read image file'));
      reader.readAsDataURL(source);
    } else if (typeof source === 'string') {
      img.src = source;
    } else {
      reject(new Error('Invalid image source'));
    }
  });
}

/**
 * Loads an image from a File, Blob, or URL string and renders it onto a square
 * canvas (center cropped) at 300x300, returning a compressed JPEG base64 Data URL.
 */
export async function cropAndResizeImage(source, size = 250, quality = 0.75) {
  const img = await loadImage(source);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // Center crop math
  const minDim = Math.min(img.width, img.height);
  const sx = (img.width - minDim) / 2;
  const sy = (img.height - minDim) / 2;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(img, sx, sy, minDim, minDim, 0, 0, size, size);

  return canvas.toDataURL('image/jpeg', quality);
}

/** Big camera photos (12 MP+) are shrunk once so dragging stays smooth on a phone. */
const CROP_WORK_SIDE = 2048;
const CROP_MAX_ZOOM = 5;

/**
 * Instagram/WhatsApp-style cropper: the picture sits under a round window and
 * the person drags it to position, pinches (or uses the slider / mouse wheel)
 * to zoom, and can rotate it in quarter turns. Resolves with a square JPEG
 * data URL of what's inside the window, or null if they cancel.
 */
export async function openCropModal(source, { size = 320, quality = 0.8, title = 'Crop photo' } = {}) {
  const loaded = await loadImage(source);
  let img = loaded;
  const big = Math.max(loaded.width, loaded.height);
  if (big > CROP_WORK_SIDE) {
    const k = CROP_WORK_SIDE / big;
    const c = document.createElement('canvas');
    c.width = Math.round(loaded.width * k);
    c.height = Math.round(loaded.height * k);
    c.getContext('2d').drawImage(loaded, 0, 0, c.width, c.height);
    img = c;
  }

  return new Promise((resolve) => {
    let result = null;
    let view = 0; // viewport side in CSS px
    let rot = 0; // quarter turns
    let scale = 1;
    let minScale = 1;
    let cx = 0; // image centre offset from viewport centre, CSS px
    let cy = 0;

    const canvas = h('canvas', { class: 'photo-crop-canvas' });
    const ctx = canvas.getContext('2d');
    const frame = h('div', { class: 'photo-crop-frame' }, canvas, h('div', { class: 'photo-crop-mask' }));
    const zoom = h('input', { type: 'range', min: 0, max: 1000, value: 0, class: 'photo-crop-zoom', 'aria-label': 'Zoom' });

    const effW = () => (rot % 2 ? img.height : img.width);
    const effH = () => (rot % 2 ? img.width : img.height);

    const clamp = () => {
      scale = Math.min(Math.max(scale, minScale), minScale * CROP_MAX_ZOOM);
      const mx = Math.max(0, (effW() * scale - view) / 2);
      const my = Math.max(0, (effH() * scale - view) / 2);
      cx = Math.min(mx, Math.max(-mx, cx));
      cy = Math.min(my, Math.max(-my, cy));
    };

    const paint = (target, side, px) => {
      const k = px / side;
      target.setTransform(1, 0, 0, 1, 0, 0);
      target.fillStyle = '#ffffff';
      target.fillRect(0, 0, px, px);
      target.setTransform(k, 0, 0, k, 0, 0);
      target.translate(side / 2 + cx, side / 2 + cy);
      target.rotate((rot * Math.PI) / 2);
      target.scale(scale, scale);
      target.imageSmoothingQuality = 'high';
      target.drawImage(img, -img.width / 2, -img.height / 2);
    };

    const syncSlider = () => {
      zoom.value = String(Math.round((Math.log(scale / minScale) / Math.log(CROP_MAX_ZOOM)) * 1000));
    };

    const draw = () => {
      if (!view) return;
      clamp();
      paint(ctx, view, canvas.width);
    };

    /** Zooms to `next` keeping the point (px, py) — relative to the centre — still. */
    const zoomAbout = (next, px = 0, py = 0) => {
      const prev = scale;
      scale = Math.min(Math.max(next, minScale), minScale * CROP_MAX_ZOOM);
      const r = scale / prev;
      cx = px - (px - cx) * r;
      cy = py - (py - cy) * r;
      draw();
      syncSlider();
    };

    const fit = (keepRatio) => {
      const ratio = keepRatio ? scale / minScale : 1;
      minScale = view / Math.min(effW(), effH());
      scale = minScale * ratio;
      draw();
      syncSlider();
    };

    const measure = () => {
      const side = frame.clientWidth;
      if (!side || side === view) return;
      const first = !view;
      const old = view;
      view = side;
      if (!first) {
        cx *= view / old;
        cy *= view / old;
      }
      const dpr = window.devicePixelRatio || 1;
      canvas.width = canvas.height = Math.round(view * dpr);
      fit(!first);
    };

    /* Drag with one pointer, pinch with two. */
    const pointers = new Map();
    let gesture = null;
    const local = (e) => {
      const r = frame.getBoundingClientRect();
      return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 };
    };
    const snapshot = () => {
      const pts = [...pointers.values()];
      if (pts.length >= 2) {
        const [a, b] = pts;
        return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
      }
      return pts[0] ? { x: pts[0].x, y: pts[0].y, d: 0 } : null;
    };
    frame.addEventListener('pointerdown', (e) => {
      frame.setPointerCapture?.(e.pointerId);
      pointers.set(e.pointerId, local(e));
      gesture = snapshot();
      e.preventDefault();
    });
    frame.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, local(e));
      const now = snapshot();
      if (!gesture || !now) return;
      cx += now.x - gesture.x;
      cy += now.y - gesture.y;
      if (now.d && gesture.d) zoomAbout(scale * (now.d / gesture.d), now.x, now.y);
      else draw();
      gesture = now;
    });
    const lift = (e) => {
      pointers.delete(e.pointerId);
      gesture = snapshot();
    };
    frame.addEventListener('pointerup', lift);
    frame.addEventListener('pointercancel', lift);
    frame.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const p = local(e);
        zoomAbout(scale * Math.exp(-e.deltaY * 0.0015), p.x, p.y);
      },
      { passive: false },
    );

    zoom.addEventListener('input', () => {
      zoomAbout(minScale * CROP_MAX_ZOOM ** (Number(zoom.value) / 1000));
    });

    const rotateBtn = h(
      'button',
      {
        class: 'btn sm ghost',
        type: 'button',
        onclick: () => {
          rot = (rot + 1) % 4;
          [cx, cy] = [-cy, cx];
          fit(true);
        },
      },
      renderIcon('refresh', { size: 15 }), 'Rotate',
    );
    const resetBtn = h(
      'button',
      {
        class: 'btn sm ghost',
        type: 'button',
        onclick: () => {
          rot = 0;
          cx = cy = 0;
          fit(false);
        },
      },
      'Reset',
    );

    const saveBtn = h('button', { class: 'btn primary', type: 'button' }, renderIcon('check', { size: 16 }), 'Use photo');
    saveBtn.addEventListener('click', () => {
      const out = document.createElement('canvas');
      out.width = out.height = size;
      paint(out.getContext('2d'), view, size);
      result = out.toDataURL('image/jpeg', quality);
      closeModal();
    });

    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;

    openModal({
      title,
      className: 'photo-crop-modal',
      autofocus: false,
      body: h(
        'div',
        { class: 'photo-crop' },
        frame,
        h(
          'div',
          { class: 'photo-crop-zoom-row' },
          renderIcon('minus', { size: 14 }),
          zoom,
          renderIcon('plus', { size: 14 }),
        ),
        h('div', { class: 'muted photo-crop-hint' }, 'Drag to move · pinch or slide to zoom'),
      ),
      footer: [
        h('div', { class: 'row', style: 'gap:6px;margin-right:auto' }, rotateBtn, resetBtn),
        h('button', { class: 'btn ghost', type: 'button', onclick: closeModal }, 'Cancel'),
        saveBtn,
      ],
      onClose: () => {
        ro?.disconnect();
        resolve(result);
      },
    });

    if (ro) ro.observe(frame);
    requestAnimationFrame(measure);
  });
}

/**
 * Scales a picture down to fit `maxSide` (never up), keeping its shape, and
 * re-encodes it as JPEG until the data URL is under `maxChars`. For pictures
 * that are shown whole — an announcement's image, unlike a square avatar,
 * must not lose its edges to a crop.
 */
export async function fitImage(source, { maxSide = 1200, maxChars = 900_000 } = {}) {
  const img = await loadImage(source);
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d');
  // JPEG has no transparency; white matches how the app shows a cut-out PNG.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  for (const quality of [0.85, 0.75, 0.65, 0.5]) {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (dataUrl.length <= maxChars) return dataUrl;
  }
  throw new Error('That picture is too detailed to send — try a smaller one');
}

/**
 * Beyond this the base64 string risks the server's 512 KB image cap. PNG keeps
 * a flat logo crisp; a photographic one blows past this, and JPEG takes over.
 */
const MAX_ICON_DATA_URL = 380_000;

/**
 * Draws the square icon a phone installs to its home screen from the gym's own
 * logo. See src/routes/pwa.js, which puts it in the web app manifest.
 *
 * Two things make this different from the logo itself:
 *
 * - It *contains* the image rather than center-cropping it. A gym logo is
 *   usually a wordmark, and cropping one cuts the name in half.
 * - It leaves a wide margin. Android crops every icon to its launcher's shape —
 *   circle, squircle, teardrop — and only the middle 80% survives; the inset
 *   below keeps the whole logo inside that, corners included.
 *
 * Drawn on white for the same reason the logo is: whatever is transparent in
 * the uploaded file already renders against white everywhere else in the app,
 * and a dark background here would make a dark wordmark disappear.
 */
export async function makeAppIcon(source, { size = 512, inset = 0.22, background = '#ffffff' } = {}) {
  const img = await loadImage(source);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = background;
  ctx.fillRect(0, 0, size, size);

  const box = size * (1 - inset * 2);
  const scale = Math.min(box / img.width, box / img.height);
  const width = img.width * scale;
  const height = img.height * scale;
  ctx.drawImage(img, (size - width) / 2, (size - height) / 2, width, height);

  const png = canvas.toDataURL('image/png');
  return png.length <= MAX_ICON_DATA_URL ? png : canvas.toDataURL('image/jpeg', 0.9);
}

/**
 * Opens a modal with live camera preview (webcam) allowing the user to snap a photo.
 *
 * @param {object} opts
 * @param {function(string)} opts.onCapture - Called with the JPEG data URL on snap
 */
export async function openCameraModal({ onCapture }) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast('Camera is not supported on this browser/device', 'error');
    return;
  }

  let stream = null;
  let facingMode = 'user';
  
  const video = h('video', { autoplay: true, playsinline: true, muted: true, class: 'photo-camera-video' });
  const captureBtn = h('button', { class: 'btn primary', type: 'button' }, renderIcon('camera', { size: 16 }), 'Snap photo');
  const switchBtn = h('button', { class: 'btn ghost', type: 'button', style: 'margin-right:auto' }, renderIcon('refresh', { size: 16 }), 'Switch Camera');
  const statusMsg = h('div', { class: 'muted', style: 'font-size:13px;text-align:center;margin-top:6px' }, 'Starting camera…');

  const stopStream = () => {
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
  };

  const startStream = async () => {
    stopStream();
    try {
      await ensureCameraPermission();
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode, width: { ideal: 640 }, height: { ideal: 640 } },
        audio: false,
      });
      video.srcObject = stream;
      await video.play();
      statusMsg.textContent = 'Position face inside the reticle and click Snap photo';
      captureBtn.disabled = false;
    } catch (err) {
      console.error(err);
      statusMsg.textContent = err.name === 'NotAllowedError'
        ? 'Camera access denied by browser permissions'
        : 'Could not access camera device';
      captureBtn.disabled = true;
      toast('Could not start camera', 'error');
    }
  };

  switchBtn.addEventListener('click', () => {
    facingMode = facingMode === 'user' ? 'environment' : 'user';
    startStream();
  });

  openModal({
    title: 'Take member photo',
    body: h(
      'div',
      { class: 'photo-camera-container' },
      h(
        'div',
        { class: 'photo-camera-frame' },
        video,
        h('div', { class: 'photo-camera-reticle' }),
      ),
      statusMsg,
    ),
    footer: [
      switchBtn,
      h('button', { class: 'btn ghost', type: 'button', onclick: closeModal }, 'Cancel'),
      captureBtn,
    ],
    onClose: stopStream,
  });

  startStream();

  captureBtn.addEventListener('click', async () => {
    try {
      captureBtn.disabled = true;
      statusMsg.textContent = 'Processing photo…';

      const canvas = document.createElement('canvas');
      const videoW = video.videoWidth || 640;
      const videoH = video.videoHeight || 480;
      const minDim = Math.min(videoW, videoH);

      canvas.width = 250;
      canvas.height = 250;
      const ctx = canvas.getContext('2d');

      const sx = (videoW - minDim) / 2;
      const sy = (videoH - minDim) / 2;

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 250, 250);
      ctx.drawImage(video, sx, sy, minDim, minDim, 0, 0, 250, 250);

      const dataUrl = canvas.toDataURL('image/jpeg', 0.75);

      stopStream();
      closeModal();
      onCapture(dataUrl);
      toast('Photo captured!');
    } catch (err) {
      console.error(err);
      toast('Could not process captured photo', 'error');
      captureBtn.disabled = false;
    }
  });
}

/**
 * Creates a Photo Picker UI component with preview avatar and upload/camera/remove controls.
 *
 * @param {object} opts
 * @param {string|null} opts.initialUrl
 * @param {function(string|null)} opts.onChange
 * @returns {HTMLElement}
 */
export function createPhotoPicker({ initialUrl = null, onChange } = {}) {
  let currentUrl = initialUrl || null;
  /**
   * Whether the person actually touched the photo.
   *
   * `initialUrl` for an existing member is a *server URL* that serves the
   * bytes, not the bytes themselves — so it must never be sent back as an
   * upload. Callers ask changed() first and leave the photo alone when it is
   * false, which is also what stops an unrelated edit (fixing a phone number)
   * from rewriting the photo it never loaded.
   */
  let dirty = false;

  const avatarImg = h('img', {
    class: 'photo-picker-img',
    src: currentUrl || '',
    alt: 'Member photo preview',
    style: currentUrl ? '' : 'display:none',
  });

  const placeholder = h(
    'div',
    { class: 'photo-picker-placeholder', style: currentUrl ? 'display:none' : '' },
    renderIcon('user', { size: 32, stroke: 1.5 }),
  );

  const fileInput = h('input', {
    type: 'file',
    accept: 'image/png, image/jpeg, image/webp, image/gif',
    style: 'display:none',
  });

  const updatePreview = (url) => {
    currentUrl = url || null;
    dirty = true;
    if (currentUrl) {
      avatarImg.src = serverUrl(currentUrl);
      avatarImg.style.display = '';
      placeholder.style.display = 'none';
      removeBtn.style.display = '';
    } else {
      avatarImg.src = '';
      avatarImg.style.display = 'none';
      placeholder.style.display = '';
      removeBtn.style.display = 'none';
    }
    onChange?.(currentUrl);
  };

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await openCropModal(file, { size: 250, quality: 0.75 });
      if (!dataUrl) return;
      updatePreview(dataUrl);
      toast('Photo selected');
    } catch (err) {
      toast(err.message || 'Could not process photo file', 'error');
    } finally {
      fileInput.value = '';
    }
  });

  const uploadBtn = h(
    'button',
    {
      class: 'btn sm ghost',
      type: 'button',
      onclick: () => fileInput.click(),
    },
    renderIcon('upload', { size: 15 }), 'Upload file',
  );

  const cameraBtn = h(
    'button',
    {
      class: 'btn sm ghost',
      type: 'button',
      onclick: () => {
        openCameraModal({
          onCapture: (dataUrl) => updatePreview(dataUrl),
        });
      },
    },
    renderIcon('camera', { size: 15 }), 'Take photo',
  );

  const removeBtn = h(
    'button',
    {
      class: 'btn sm danger ghost',
      type: 'button',
      style: currentUrl ? '' : 'display:none',
      onclick: () => {
        updatePreview(null);
        toast('Photo removed', 'info');
      },
    },
    renderIcon('trash', { size: 15 }), 'Remove',
  );

  const container = h(
    'div',
    { class: 'photo-picker' },
    h(
      'div',
      { class: 'photo-picker-avatar' },
      avatarImg,
      placeholder,
    ),
    h(
      'div',
      { class: 'photo-picker-controls' },
      h('div', { style: 'font-weight:600;font-size:14px;margin-bottom:4px' }, 'Member photo'),
      h('div', { class: 'muted', style: 'font-size:12px;margin-bottom:8px' }, 'Upload a file or take a camera snapshot for member profile & ID cards.'),
      h('div', { class: 'row wrap', style: 'gap:6px' }, uploadBtn, cameraBtn, removeBtn),
      fileInput,
    ),
  );

  container.getValue = () => currentUrl;
  container.setValue = (url) => updatePreview(url);
  container.changed = () => dirty;

  return container;
}
