const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const APP_VERSION = 'v1.13';
const GIST_ID = '8c38e252652855beb3b29f97ffb8912a';
const IS_REMOTE_HOST = location.hostname.endsWith('.github.io');

const state = {
  apiBase: IS_REMOTE_HOST ? (localStorage.getItem('ck_api_base') || '') : '',
  health: null,
  exams: [],
  currentExam: null,
  activeTab: 'key', // 'key' | 'grade' | 'scores'
  keyMode: 'circled_scan', // 'circled_scan' | 'manual' | 'ai_solved'
  keyImages: [],
  gradeImages: [],
  enhanceInk: true,
  highAccuracy: false,
  lastGradeResult: null,
  deferredPrompt: null,
};

function fullUrl(path) {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://') || path.startsWith('data:')) return path;
  return `${state.apiBase}${path}`;
}

async function resolveApiBase(forceRefresh = false) {
  if (!IS_REMOTE_HOST) {
    state.apiBase = '';
    return '';
  }
  if (state.apiBase && !forceRefresh) return state.apiBase;

  try {
    const res = await fetch(`https://api.github.com/gists/${GIST_ID}?_t=${Date.now()}`, {
      cache: 'no-store',
    });
    if (res.ok) {
      const gist = await res.json();
      const raw = gist?.files?.['cham-khoanh-server.json']?.content;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.apiBase) {
          state.apiBase = parsed.apiBase.replace(/\/+$/, '');
          localStorage.setItem('ck_api_base', state.apiBase);
          return state.apiBase;
        }
      }
    }
  } catch {
    // fallback below
  }

  try {
    const rawRes = await fetch(
      `https://gist.githubusercontent.com/yanghuy91/${GIST_ID}/raw/cham-khoanh-server.json?_t=${Date.now()}`,
      { cache: 'no-store' }
    );
    if (rawRes.ok) {
      const parsed = await rawRes.json();
      if (parsed.apiBase) {
        state.apiBase = parsed.apiBase.replace(/\/+$/, '');
        localStorage.setItem('ck_api_base', state.apiBase);
        return state.apiBase;
      }
    }
  } catch {
    // ignore
  }
  return state.apiBase;
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toast(msg, type = 'info', ms = 3000) {
  const wrap = $('#toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

async function api(url, opts = {}) {
  if (IS_REMOTE_HOST && !state.apiBase) {
    await resolveApiBase(true);
  }
  const doFetch = async () => {
    const res = await fetch(fullUrl(url), {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Lỗi máy chủ (${res.status})`);
    }
    return data;
  };
  try {
    return await doFetch();
  } catch (err) {
    if (IS_REMOTE_HOST && err instanceof TypeError) {
      await resolveApiBase(true);
      return await doFetch();
    }
    throw err;
  }
}

// ---------- Native Back / Modal Stack ----------
const modalStack = [];
let closingFromPopstate = false;

function pushModal(closeFn) {
  const id = Math.random().toString(36).slice(2, 8);
  modalStack.push({ id, closeFn });
  history.pushState({ modalId: id }, '');
  return id;
}

function popModal(id) {
  const idx = modalStack.findIndex((m) => m.id === id);
  if (idx === -1) return;
  modalStack.splice(idx, 1);
  if (!closingFromPopstate && history.state?.modalId === id) {
    history.back();
  }
}

window.addEventListener('popstate', () => {
  if (modalStack.length > 0) {
    const top = modalStack.pop();
    closingFromPopstate = true;
    try {
      top.closeFn();
    } finally {
      closingFromPopstate = false;
    }
  }
});

// ---------- PWA Install ----------
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  state.deferredPrompt = e;
  if (location.hash === '#/settings') renderSettings();
});

async function triggerPwaInstall() {
  if (!state.deferredPrompt) {
    toast('Trên iPhone: bấm Chia sẻ ⎙ → "Thêm vào MH chính". Trên Android: menu ⋮ → "Cài đặt ứng dụng".', 'info', 4500);
    return;
  }
  state.deferredPrompt.prompt();
  const res = await state.deferredPrompt.userChoice;
  if (res.outcome === 'accepted') toast('Đã cài ứng dụng!', 'ok');
  state.deferredPrompt = null;
}

// ---------- True-Aspect Canvas Overlay & Export ----------
function boxToCircle(box, legacyXy, W, H) {
  if (Array.isArray(box) && box.length === 4) {
    const [ymin, xmin, ymax, xmax] = box;
    const cx = ((xmin + xmax) / 2000) * W;
    const cy = ((ymin + ymax) / 2000) * H;
    const bw = ((xmax - xmin) / 1000) * W;
    const bh = ((ymax - ymin) / 1000) * H;
    const r = Math.max(10, Math.min(20, Math.max(bw, bh) * 0.6));
    return { cx, cy, r };
  }
  if (Array.isArray(legacyXy) && legacyXy.length === 2) {
    const cx = (legacyXy[0] / 1000) * W;
    const cy = (legacyXy[1] / 1000) * H;
    const r = Math.max(14, Math.min(24, Math.min(W, H) * 0.022));
    return { cx, cy, r };
  }
  return null;
}

function drawBadgeText(ctx, text, x, y, color, scale = 1) {
  ctx.save();
  ctx.font = `800 ${Math.round(16 * scale)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  ctx.lineWidth = Math.max(3, Math.round(4 * scale));
  ctx.strokeStyle = '#ffffff';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
}

async function renderAnnotatedImage(imgUrl, details, pageNum, { headerText = '' } = {}) {
  const src = fullUrl(imgUrl);
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Không tải được ảnh'));
    el.src = src;
  });

  const W = img.naturalWidth || img.width;
  const H = img.naturalHeight || img.height;
  const scale = Math.max(0.85, Math.min(1.6, W / 1000));
  const topPad = headerText ? Math.round(54 * scale) : 0;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H + topPad;
  const ctx = canvas.getContext('2d');

  if (headerText) {
    ctx.fillStyle = '#1e3a8a';
    ctx.fillRect(0, 0, W, topPad);
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.round(22 * scale)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.fillText(headerText, Math.round(18 * scale), topPad / 2);
  }

  ctx.drawImage(img, 0, topPad, W, H);

  const items = (details || []).filter((d) => (d.p || 1) === pageNum);
  const drawnCenters = [];
  for (const d of items) {
    const stuCircle = boxToCircle(d.box, d.xy, W, H);
    const corCircle = boxToCircle(d.cbox, d.cxy, W, H);

    const targetCircle = d.isCorrect ? stuCircle : corCircle;
    if (targetCircle) {
      const { cx, cy, r } = targetCircle;
      const isDup = drawnCenters.some(([px, py]) => Math.hypot(cx - px, cy - py) < 18 * scale);
      if (isDup) continue;
      drawnCenters.push([cx, cy]);

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy + topPad, r, 0, Math.PI * 2);
      if (d.isCorrect) {
        ctx.fillStyle = 'rgba(22, 163, 74, 0.28)';
        ctx.fill();
      }
      ctx.lineWidth = Math.max(2.5, 3 * scale);
      ctx.strokeStyle = '#16a34a';
      ctx.stroke();
      ctx.restore();
    }
  }

  // Top-left score ratio badge (e.g. 08/12)
  if (Array.isArray(details) && details.length > 0) {
    const okCount = details.filter((d) => d.isCorrect).length;
    const ratio = `${String(okCount).padStart(2, '0')}/${String(details.length).padStart(2, '0')}`;
    ctx.save();
    const fontSize = Math.round(24 * scale);
    ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    const padX = Math.round(14 * scale);
    const padY = Math.round(8 * scale);
    const tw = ctx.measureText(ratio).width;
    const bx = Math.round(14 * scale);
    const by = topPad + Math.round(14 * scale);
    const bw = Math.round(tw + padX * 2);
    const bh = Math.round(fontSize + padY * 2);
    const br = Math.round(10 * scale);

    ctx.fillStyle = 'rgba(21, 128, 61, 0.92)';
    ctx.beginPath();
    ctx.moveTo(bx + br, by);
    ctx.lineTo(bx + bw - br, by);
    ctx.quadraticCurveTo(bx + bw, by, bx + bw, by + br);
    ctx.lineTo(bx + bw, by + bh - br);
    ctx.quadraticCurveTo(bx + bw, by + bh, bx + bw - br, by + bh);
    ctx.lineTo(bx + br, by + bh);
    ctx.quadraticCurveTo(bx, by + bh, bx, by + bh - br);
    ctx.lineTo(bx, by + br);
    ctx.quadraticCurveTo(bx, by, bx + br, by);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(ratio, bx + padX, by + bh / 2);
    ctx.restore();
  }

  return {
    canvas,
    dataUrl: canvas.toDataURL('image/jpeg', 0.92),
  };
}

async function saveAnnotatedImage(imgUrl, details, pageNum, studentName = 'HocSinh', scoreText = '') {
  try {
    toast('Đang lưu ảnh...', 'info', 1400);
    const header = scoreText ? `${studentName}  •  ${scoreText}` : studentName;
    const { dataUrl } = await renderAnnotatedImage(imgUrl, details, pageNum, { headerText: header });
    const safeName = String(studentName || 'bai_cham').replace(/[^a-zA-Z0-9_\-\u00C0-\u024F\u1E00-\u1EFF]+/g, '_');
    const filename = `cham_${safeName}_T${pageNum}.jpg`;

    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('Đã tải ảnh về máy!', 'ok');
  } catch (err) {
    toast(err.message || 'Không thể lưu ảnh', 'err');
  }
}

// ---------- Lightbox Photo Viewer ----------
function openPhotoLightbox(urls, startIndex = 0, details = null, meta = {}) {
  if (!Array.isArray(urls) || !urls.length) return;
  let idx = Math.max(0, Math.min(startIndex, urls.length - 1));
  let showOverlay = true;
  const { studentName = 'HocSinh', scoreText = '' } = meta;

  const modal = document.createElement('div');
  modal.className = 'lightbox-modal';

  const closeClean = () => {
    modal.remove();
    popModal(modalId);
  };
  const modalId = pushModal(() => modal.remove());

  const render = async () => {
    const hasOverlay = Boolean(details?.some((d) => d.box || d.cbox || d.xy || d.cxy));
    modal.innerHTML = `
      <div class="lightbox-header">
        <span style="font-weight:700;">Trang ${idx + 1}/${urls.length}</span>
        <div class="row" style="gap:6px;">
          ${hasOverlay ? `<button type="button" class="lb-btn ${showOverlay ? 'active' : ''}" id="lb-ov">👁️ Đáp án</button>` : ''}
          <button type="button" class="lb-btn" id="lb-save">💾 Lưu ảnh</button>
          <button type="button" class="lb-btn" id="lb-prev" ${idx === 0 ? 'disabled style="opacity:0.4;"' : ''}>◀</button>
          <button type="button" class="lb-btn" id="lb-next" ${idx >= urls.length - 1 ? 'disabled style="opacity:0.4;"' : ''}>▶</button>
          <button type="button" class="lb-btn" id="lb-close">✕</button>
        </div>
      </div>
      <div class="lightbox-stage">
        <div class="overlay-wrap" style="width:100%;max-width:100%;">
          <img id="lb-img" src="${fullUrl(urls[idx])}" alt="Trang ${idx + 1}">
        </div>
      </div>
    `;
    $('#lb-close', modal).onclick = closeClean;
    $('#lb-save', modal).onclick = () => saveAnnotatedImage(urls[idx], details, idx + 1, studentName, scoreText);
    if ($('#lb-ov', modal)) {
      $('#lb-ov', modal).onclick = () => { showOverlay = !showOverlay; render(); };
    }
    $('#lb-prev', modal).onclick = () => { if (idx > 0) { idx--; render(); } };
    $('#lb-next', modal).onclick = () => { if (idx < urls.length - 1) { idx++; render(); } };

    if (showOverlay && hasOverlay) {
      try {
        const { dataUrl } = await renderAnnotatedImage(urls[idx], details, idx + 1);
        const imgEl = $('#lb-img', modal);
        if (imgEl) imgEl.src = dataUrl;
      } catch {
        // fallback to raw image
      }
    }
  };

  render();
  document.body.appendChild(modal);
}

function renderPhotoCompareBar(urls, label = 'Ảnh bài làm', details = null) {
  if (!Array.isArray(urls) || !urls.length) return '';
  const hasOverlay = Boolean(details?.some((d) => d.box || d.cbox || d.xy || d.cxy));
  return `
    <div class="photo-compare-bar">
      <div class="row-between wrap" style="margin-bottom:6px;gap:6px;">
        <strong style="font-size:13px;">🖼️ ${esc(label)} (${urls.length} trang)</strong>
        <div class="row" style="gap:6px;">
          ${hasOverlay ? `<button type="button" class="btn btn-sm btn-accent save-annotated-btn">💾 Lưu ảnh</button>` : ''}
          <button type="button" class="btn btn-sm btn-primary open-lb-btn" data-idx="0">🔍 Phóng to</button>
        </div>
      </div>
      ${hasOverlay ? `
        <div class="overlay-wrap open-lb-btn" data-idx="0" style="width:100%;cursor:pointer;margin-bottom:6px;">
          <img class="annotated-preview-img" src="${fullUrl(urls[0])}" alt="Đối chiếu" style="max-height:260px;object-fit:contain;background:#0f172a;">
        </div>
      ` : ''}
      <div class="photo-compare-thumbs">
        ${urls.map((u, i) => `
          <div class="photo-compare-thumb" data-idx="${i}">
            <img src="${fullUrl(u)}" alt="Trang ${i + 1}">
            <span>Trang ${i + 1}</span>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

function bindPhotoCompareBar(container, urls, details = null, meta = {}) {
  if (!container || !urls?.length) return;
  const { studentName = 'HocSinh', scoreText = '' } = meta;
  $$('.open-lb-btn, .photo-compare-thumb', container).forEach((el) => {
    el.onclick = () => openPhotoLightbox(urls, Number(el.dataset.idx || 0), details, meta);
  });
  const saveBtn = $('.save-annotated-btn', container);
  if (saveBtn) {
    saveBtn.onclick = (e) => {
      e.stopPropagation();
      saveAnnotatedImage(urls[0], details, 1, studentName, scoreText);
    };
  }
  const previewImg = $('.annotated-preview-img', container);
  if (previewImg && details?.some((d) => d.box || d.cbox || d.xy || d.cxy)) {
    renderAnnotatedImage(urls[0], details, 1)
      .then(({ dataUrl }) => {
        if (previewImg.isConnected) previewImg.src = dataUrl;
      })
      .catch(() => {});
  }
}

// ---------- Image Preprocessing & Camera ----------
function canUseLiveCamera() {
  return Boolean(
    navigator.mediaDevices?.getUserMedia &&
    (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
  );
}

function applyInkBoost(ctx, w, h) {
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    if (maxC - minC > 26 && maxC > 60) {
      d[i] = Math.max(0, r - (maxC - r) * 0.45);
      d[i + 1] = Math.max(0, g - (maxC - g) * 0.45);
      d[i + 2] = Math.max(0, b - (maxC - b) * 0.45);
    }
  }
  ctx.putImageData(imgData, 0, 0);
}

function autoCropPaper(srcCanvas) {
  try {
    const sw = 160;
    const sh = Math.max(40, Math.round((srcCanvas.height / srcCanvas.width) * sw));
    const tiny = document.createElement('canvas');
    tiny.width = sw;
    tiny.height = sh;
    const tctx = tiny.getContext('2d');
    tctx.drawImage(srcCanvas, 0, 0, sw, sh);
    const d = tctx.getImageData(0, 0, sw, sh).data;

    const xs = [];
    const ys = [];
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const i = (y * sw + x) * 4;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        if (luma > 145 && maxC - minC < 65) {
          xs.push(x);
          ys.push(y);
        }
      }
    }
    if (xs.length < sw * sh * 0.2) return srcCanvas;
    xs.sort((a, b) => a - b);
    ys.sort((a, b) => a - b);
    const p2 = Math.floor(xs.length * 0.02);
    const p98 = Math.floor(xs.length * 0.98);
    const padX = sw * 0.03;
    const padY = sh * 0.03;
    const minX = Math.max(0, xs[p2] - padX) / sw;
    const maxX = Math.min(sw, xs[p98] + padX) / sw;
    const minY = Math.max(0, ys[p2] - padY) / sh;
    const maxY = Math.min(sh, ys[p98] + padY) / sh;

    const rw = maxX - minX;
    const rh = maxY - minY;
    const area = rw * rh;
    if (rw < 0.4 || rh < 0.4 || area < 0.25 || area > 0.88) return srcCanvas;

    const cx = Math.round(minX * srcCanvas.width);
    const cy = Math.round(minY * srcCanvas.height);
    const cw = Math.round(rw * srcCanvas.width);
    const ch = Math.round(rh * srcCanvas.height);
    const out = document.createElement('canvas');
    out.width = cw;
    out.height = ch;
    out.getContext('2d').drawImage(srcCanvas, cx, cy, cw, ch, 0, 0, cw, ch);
    return out;
  } catch {
    return srcCanvas;
  }
}

async function processImageSource(source, { enhanceInk = true, highRes = false } = {}) {
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Không thể đọc ảnh'));
    if (typeof source === 'string') {
      el.src = source;
    } else {
      const reader = new FileReader();
      reader.onload = () => { el.src = reader.result; };
      reader.onerror = reject;
      reader.readAsDataURL(source);
    }
  });

  const maxSide = highRes ? 1600 : 1400;
  const quality = highRes ? 0.82 : 0.78;
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  if (Math.max(w, h) > maxSide) {
    const scale = maxSide / Math.max(w, h);
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }

  let canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  if (enhanceInk) {
    canvas = autoCropPaper(canvas);
    applyInkBoost(canvas.getContext('2d'), canvas.width, canvas.height);
  }

  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  return { dataUrl, data: dataUrl.split(',')[1], mimeType: 'image/jpeg' };
}

function pickFiles({ captureEnv = false, multiple = true, highRes = false } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    if (captureEnv) input.capture = 'environment';
    if (multiple && !captureEnv) input.multiple = true;
    input.onchange = async () => {
      const files = Array.from(input.files || []);
      const out = [];
      for (const f of files) {
        try {
          out.push(await processImageSource(f, { enhanceInk: state.enhanceInk, highRes }));
        } catch (err) {
          toast(err.message, 'err');
        }
      }
      resolve(out);
    };
    input.click();
  });
}

let camStream = null;
let camResolve = null;
let camCaptured = [];
let camTorchOn = false;
let camHighRes = false;
let camModalId = null;

function stopCameraDom() {
  $('#camera-modal').classList.add('hidden');
  if (camStream) {
    camStream.getTracks().forEach((t) => t.stop());
    camStream = null;
  }
}

async function openCameraCapture({ highRes = false } = {}) {
  camHighRes = highRes;
  if (!canUseLiveCamera()) {
    return pickFiles({ captureEnv: true, multiple: false, highRes });
  }

  const modal = $('#camera-modal');
  const video = $('#cam-video');
  const doneBtn = $('#cam-done-btn');
  const torchBtn = $('#cam-torch-btn');
  camCaptured = [];
  camTorchOn = false;
  doneBtn.textContent = 'Xong (0)';
  torchBtn.style.display = 'none';

  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
    video.srcObject = camStream;
    modal.classList.remove('hidden');

    camModalId = pushModal(() => {
      stopCameraDom();
      if (camResolve) { const r = camResolve; camResolve = null; r([]); }
    });

    const track = camStream.getVideoTracks()[0];
    const caps = track?.getCapabilities?.();
    if (caps?.torch) {
      torchBtn.style.display = 'inline-block';
      torchBtn.onclick = async () => {
        camTorchOn = !camTorchOn;
        await track.applyConstraints({ advanced: [{ torch: camTorchOn }] });
        torchBtn.textContent = camTorchOn ? '🔦 Tắt' : '🔦 Đèn';
      };
    }

    return new Promise((resolve) => {
      camResolve = resolve;
    });
  } catch {
    return pickFiles({ captureEnv: true, multiple: false, highRes });
  }
}

function closeCameraModal(result = []) {
  stopCameraDom();
  if (camModalId) {
    const id = camModalId;
    camModalId = null;
    popModal(id);
  }
  if (camResolve) {
    const r = camResolve;
    camResolve = null;
    r(result);
  }
}

$('#cam-close-btn').onclick = () => closeCameraModal([]);
$('#cam-done-btn').onclick = () => closeCameraModal(camCaptured);
$('#cam-shutter-btn').onclick = async () => {
  const video = $('#cam-video');
  if (!video.videoWidth) return;
  const maxSide = camHighRes ? 1600 : 1400;
  const quality = camHighRes ? 0.82 : 0.78;
  let w = video.videoWidth;
  let h = video.videoHeight;
  if (Math.max(w, h) > maxSide) {
    const s = maxSide / Math.max(w, h);
    w = Math.round(w * s);
    h = Math.round(h * s);
  }
  let canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0, w, h);
  if (state.enhanceInk) {
    canvas = autoCropPaper(canvas);
    applyInkBoost(canvas.getContext('2d'), canvas.width, canvas.height);
  }
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  camCaptured.push({ dataUrl, data: dataUrl.split(',')[1], mimeType: 'image/jpeg' });
  $('#cam-done-btn').textContent = `Xong (${camCaptured.length})`;
  toast(`Trang ${camCaptured.length}`, 'ok', 1200);
};

// ---------- Answer Key Helpers ----------
function parseQuickAnswerText(raw) {
  const text = String(raw || '').toUpperCase().trim();
  if (!text) return [];
  const numbered = [...text.matchAll(/(\d+)\s*[:.)\-]?\s*([ABCD])/g)];
  if (numbered.length >= 2) {
    const map = new Map();
    for (const m of numbered) map.set(Number(m[1]), m[2]);
    const maxQ = Math.max(...map.keys());
    const out = [];
    for (let q = 1; q <= maxQ; q++) out.push({ q, answer: map.get(q) || '' });
    return out;
  }
  const letters = text.replace(/[^ABCD]/g, '');
  return letters.split('').map((ch, idx) => ({ q: idx + 1, answer: ch }));
}

function recomputeGrade(details, scale) {
  let correct = 0, wrong = 0, blank = 0, multiple = 0;
  for (const d of details) {
    if (d.status === 'multiple' && !d.studentAnswer) multiple++;
    else if (!d.studentAnswer) blank++;
    else if (d.studentAnswer === d.correctAnswer) { d.isCorrect = true; correct++; }
    else { d.isCorrect = false; wrong++; }
  }
  const total = details.length;
  const score = total > 0 ? Number(((correct / total) * scale).toFixed(2)) : 0;
  return { score, correct, wrong, blank, multiple, total };
}

// ---------- Health & Topbar ----------
async function refreshHealth() {
  try {
    state.health = await api('/api/health');
    const pill = $('#ai-status-pill');
    if (state.health.aiReady) {
      pill.textContent = state.health.aiEngine === 'gemini-api' ? 'Gemini' : 'Anti PC';
      pill.className = 'ai-dot ok';
    } else {
      pill.textContent = 'Thiếu AI';
      pill.className = 'ai-dot err';
    }
  } catch {
    const pill = $('#ai-status-pill');
    pill.textContent = 'Offline';
    pill.className = 'ai-dot err';
  }
}

function setTopbar({ backTo = null, title = 'Chấm Khoanh AI' } = {}) {
  const left = $('#topbar-left');
  if (backTo) {
    left.innerHTML = `<button type="button" class="back-btn" id="top-back-btn">← Quay lại</button> <span style="font-weight:700;margin-left:6px;">${esc(title)}</span>`;
    $('#top-back-btn').onclick = () => {
      if (history.length > 1) history.back();
      else location.hash = backTo;
    };
  } else {
    left.innerHTML = `<a href="#/" class="brand"><img src="./icon.svg" alt="" class="brand-logo"><span>${esc(title)}</span><span style="font-size:11px;opacity:0.8;font-weight:600;margin-left:4px;">${APP_VERSION}</span></a>`;
  }
}

async function applyAppUpdate() {
  try {
    toast('Đang cập nhật...', 'info', 2000);
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch {
    // ignore
  }
  const base = location.href.split('#')[0].split('?')[0];
  location.replace(`${base}?_u=${Date.now()}${location.hash || '#/'}`);
}

function showUpdateBanner(newVer) {
  if ($('#app-update-banner')) return;
  const banner = document.createElement('div');
  banner.id = 'app-update-banner';
  banner.style.cssText =
    'background:#fef3c7;color:#92400e;padding:8px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;font-weight:700;border-bottom:1px solid #fde68a;';
  banner.innerHTML = `<span>✨ Có bản mới ${esc(newVer)} (hiện tại ${APP_VERSION})</span><button type="button" class="btn btn-sm btn-primary" id="do-update-btn">🔄 Cập nhật</button>`;
  const topbar = $('.topbar');
  topbar.insertAdjacentElement('afterend', banner);
  $('#do-update-btn', banner).onclick = applyAppUpdate;
}

async function checkAppUpdate(manual = false) {
  try {
    const res = await fetch(`./version.json?_t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (data?.version && data.version !== APP_VERSION) {
      showUpdateBanner(data.version);
      if (manual) toast(`Có bản mới ${data.version}!`, 'info');
    } else if (manual) {
      toast(`Đang ở bản mới nhất (${APP_VERSION})`, 'ok');
    }
  } catch {
    // ignore offline
  }
}

function updateBottomNav(active) {
  $$('.nav-item').forEach((el) => el.classList.toggle('active', el.dataset.nav === active));
}

// ---------- Capture Component Renderer ----------
function renderCaptureBox(containerId, imagesArray, onChange, { highRes = false } = {}) {
  const host = $(containerId);
  if (!host) return;
  const thumbsHtml = imagesArray.length
    ? `<div class="thumb-strip">
        ${imagesArray.map((img, i) => `
          <div class="thumb-item" data-view="${i}" style="cursor:pointer;">
            <img src="${img.dataUrl}" alt="Trang ${i + 1}">
            <span class="thumb-page">T${i + 1}</span>
            <button type="button" class="thumb-del" data-idx="${i}">×</button>
          </div>
        `).join('')}
      </div>`
    : '';

  host.innerHTML = `
    <div class="capture-actions">
      <button type="button" class="btn btn-primary" data-act="cam">📷 Chụp ảnh</button>
      <button type="button" class="btn" data-act="pick">🖼️ Thư viện</button>
    </div>
    ${thumbsHtml}
  `;

  $('[data-act="cam"]', host).onclick = async () => {
    const added = await openCameraCapture({ highRes });
    if (added.length) { imagesArray.push(...added); onChange(); }
  };
  $('[data-act="pick"]', host).onclick = async () => {
    const added = await pickFiles({ captureEnv: false, multiple: true, highRes });
    if (added.length) { imagesArray.push(...added); onChange(); }
  };
  $$('.thumb-del', host).forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      imagesArray.splice(Number(btn.dataset.idx), 1);
      onChange();
    };
  });
  $$('.thumb-item', host).forEach((el) => {
    el.onclick = () => openPhotoLightbox(imagesArray.map((x) => x.dataUrl), Number(el.dataset.view));
  });
}

// ---------- Views ----------
async function renderHome() {
  setTopbar({ title: 'Chấm Khoanh AI' });
  updateBottomNav('home');
  const view = $('#main-view');
  view.innerHTML = '<div class="card muted">Đang tải...</div>';

  try {
    const data = await api('/api/exams');
    state.exams = data.exams || [];
  } catch (err) {
    view.innerHTML = `<div class="card badge-red">${esc(err.message)}</div>`;
    return;
  }

  const sourceLabel = { manual: 'Tự nhập', circled_scan: 'Đề khoanh', ai_solved: 'AI giải' };

  view.innerHTML = `
    <div class="card">
      <div class="row-between">
        <h2 class="card-title" style="margin:0;">Bài kiểm tra</h2>
        <button type="button" class="btn btn-primary" id="new-exam-btn">+ Tạo mới</button>
      </div>
    </div>

    ${state.exams.length === 0 ? `
      <div class="card" style="text-align:center;padding:24px 16px;">
        <div style="font-size:32px;margin-bottom:8px;">📝</div>
        <button type="button" class="btn btn-primary" id="empty-new-btn">+ Tạo bài kiểm tra</button>
      </div>
    ` : state.exams.map((e) => `
      <div class="card exam-card" data-id="${esc(e.id)}" style="cursor:pointer;">
        <div class="row-between" style="margin-bottom:6px;">
          <strong style="font-size:16px;">${esc(e.name)}</strong>
          <span class="badge badge-blue">Thang ${e.scale}</span>
        </div>
        <div class="row wrap" style="gap:6px;margin-bottom:8px;">
          ${e.subject ? `<span class="badge">${esc(e.subject)}</span>` : ''}
          <span class="badge ${e.questionCount ? 'badge-green' : 'badge-amber'}">${e.questionCount ? `${e.questionCount} câu (${sourceLabel[e.keySource] || e.keySource})` : 'Chưa có đáp án'}</span>
          <span class="badge">${e.submissionCount} bài${e.avgScore !== null ? ` • TB ${e.avgScore}` : ''}</span>
        </div>
        <div class="row-between">
          <span class="muted">Chạm để mở</span>
          <button type="button" class="btn btn-danger btn-sm del-exam-btn" data-id="${esc(e.id)}">Xóa</button>
        </div>
      </div>
    `).join('')}
  `;

  $('#new-exam-btn').onclick = showCreateExamModal;
  if ($('#empty-new-btn')) $('#empty-new-btn').onclick = showCreateExamModal;

  $$('.exam-card', view).forEach((card) => {
    card.onclick = (ev) => {
      if (ev.target.closest('.del-exam-btn')) return;
      location.hash = `#/exam/${card.dataset.id}/key`;
    };
  });

  $$('.del-exam-btn', view).forEach((btn) => {
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      if (!confirm('Xóa bài kiểm tra này?')) return;
      await api(`/api/exams/${btn.dataset.id}`, { method: 'DELETE' });
      toast('Đã xóa', 'ok');
      renderHome();
    };
  });
}

function showCreateExamModal() {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  const closeClean = () => { backdrop.remove(); popModal(modalId); };
  const modalId = pushModal(() => backdrop.remove());

  backdrop.innerHTML = `
    <div class="modal-sheet">
      <div class="row-between" style="margin-bottom:12px;">
        <h3 style="margin:0;">Bài kiểm tra mới</h3>
        <button type="button" class="btn btn-sm" id="close-modal">Đóng</button>
      </div>
      <div class="field">
        <label>Tên bài kiểm tra</label>
        <input class="input" id="m-name" placeholder="VD: Kiểm tra Toán 12" autofocus>
      </div>
      <div class="field">
        <label>Môn học (tùy chọn)</label>
        <input class="input" id="m-subject" placeholder="VD: Toán, Lý, Hóa, Anh...">
      </div>
      <div class="field">
        <label>Thang điểm</label>
        <input class="input" id="m-scale" type="number" value="10" min="1" max="100">
      </div>
      <button type="button" class="btn btn-primary btn-full" id="m-save">Tạo bài</button>
    </div>
  `;
  document.body.appendChild(backdrop);

  $('#close-modal', backdrop).onclick = closeClean;
  backdrop.onclick = (e) => { if (e.target === backdrop) closeClean(); };
  $('#m-save', backdrop).onclick = async () => {
    const name = $('#m-name', backdrop).value.trim() || 'Bài kiểm tra mới';
    const subject = $('#m-subject', backdrop).value.trim();
    const scale = Number($('#m-scale', backdrop).value) || 10;
    const res = await api('/api/exams', {
      method: 'POST',
      body: JSON.stringify({ name, subject, scale }),
    });
    closeClean();
    location.hash = `#/exam/${res.exam.id}/key`;
  };
}

// ---------- Exam Detail View ----------
async function renderExamDetail(examId, tab = 'key') {
  state.activeTab = ['key', 'grade', 'scores'].includes(tab) ? tab : 'key';
  updateBottomNav('home');
  const view = $('#main-view');

  if (!state.currentExam || state.currentExam.id !== examId) {
    view.innerHTML = '<div class="card muted">Đang tải...</div>';
    try {
      const data = await api(`/api/exams/${examId}`);
      state.currentExam = data.exam;
      state.keyImages = [];
      state.gradeImages = [];
      state.lastGradeResult = null;
      if (state.currentExam.answerKey?.source) {
        state.keyMode = state.currentExam.answerKey.source;
      }
    } catch (err) {
      setTopbar({ backTo: '#/', title: 'Lỗi' });
      view.innerHTML = `<div class="card badge-red">${esc(err.message)}</div>`;
      return;
    }
  }

  const exam = state.currentExam;
  setTopbar({ backTo: '#/', title: exam.name });

  view.innerHTML = `
    <div class="tabs">
      <button type="button" class="tab-btn ${state.activeTab === 'key' ? 'active' : ''}" data-tab="key">1. Đáp án (${exam.answerKey?.items?.length || 0})</button>
      <button type="button" class="tab-btn ${state.activeTab === 'grade' ? 'active' : ''}" data-tab="grade">2. Chấm bài</button>
      <button type="button" class="tab-btn ${state.activeTab === 'scores' ? 'active' : ''}" data-tab="scores">3. Bảng điểm (${exam.submissions?.length || 0})</button>
    </div>
    <div id="tab-content"></div>
  `;

  $$('.tab-btn', view).forEach((btn) => {
    btn.onclick = () => {
      if (btn.dataset.tab !== state.activeTab) {
        location.hash = `#/exam/${examId}/${btn.dataset.tab}`;
      }
    };
  });

  if (state.activeTab === 'key') renderKeyTab(exam);
  else if (state.activeTab === 'grade') renderGradeTab(exam);
  else renderScoresTab(exam);
}

function renderKeyTab(exam) {
  const host = $('#tab-content');
  const items = exam.answerKey?.items || [];
  const keyImgUrls = exam.answerKey?.imageUrls || [];

  host.innerHTML = `
    <div class="card">
      <div class="mode-pills">
        <button type="button" class="mode-pill ${state.keyMode === 'circled_scan' ? 'active' : ''}" data-mode="circled_scan">📷 Đề khoanh sẵn</button>
        <button type="button" class="mode-pill ${state.keyMode === 'manual' ? 'active' : ''}" data-mode="manual">⌨️ Tự nhập</button>
        <button type="button" class="mode-pill ${state.keyMode === 'ai_solved' ? 'active' : ''}" data-mode="ai_solved">🧠 Đề trắng AI giải</button>
      </div>
      <div id="mode-panel"></div>
    </div>

    ${keyImgUrls.length ? `<div class="card" id="key-photo-card">${renderPhotoCompareBar(keyImgUrls, 'Ảnh đề gốc')}</div>` : ''}

    <div class="card">
      <div class="row-between" style="margin-bottom:6px;">
        <h3 class="card-title" style="margin:0;">Đáp án (${items.length} câu)</h3>
        <button type="button" class="btn btn-sm" id="add-q-btn">+ Thêm</button>
      </div>
      <div id="key-grid" class="${items.length > 0 ? 'q-list' : ''}">
        ${items.length === 0 ? `<p class="muted" style="margin:0;">Chưa có đáp án.</p>` : items.map((it, idx) => `
          <div class="q-row ${typeof it.confidence === 'number' && it.confidence < 0.8 ? 'low-conf' : ''}">
            <div class="q-row-top">
              <div class="q-label-group">
                <span class="q-num ${it.explanation ? 'has-exp' : ''}" data-exp-idx="${idx}">Câu ${it.q}</span>
                ${it.explanation ? `<button type="button" class="exp-toggle-btn" data-exp-idx="${idx}" title="Xem giải thích">💡</button>` : ''}
              </div>
              <div class="choice-group">
                ${['A', 'B', 'C', 'D'].map((ch) => `
                  <button type="button" class="choice-btn ${it.answer === ch ? 'selected' : ''}" data-qidx="${idx}" data-ch="${ch}">${ch}</button>
                `).join('')}
                <button type="button" class="q-del-btn del-q-btn" data-qidx="${idx}" title="Xóa câu">×</button>
              </div>
            </div>
            ${it.note ? `<div class="q-note-inline">⚠️ ${esc(it.note)}</div>` : ''}
            ${it.explanation ? `<div class="q-exp-box" id="key-exp-${idx}">${esc(it.explanation)}</div>` : ''}
          </div>
        `).join('')}
      </div>
      ${items.length > 0 ? `<button type="button" class="btn btn-primary btn-full" id="save-key-btn" style="margin-top:8px;">💾 Lưu đáp án</button>` : ''}
    </div>
  `;

  if (keyImgUrls.length) bindPhotoCompareBar($('#key-photo-card', host), keyImgUrls);

  $$('.mode-pill', host).forEach((pill) => {
    pill.onclick = () => { state.keyMode = pill.dataset.mode; renderKeyTab(exam); };
  });

  const panel = $('#mode-panel', host);
  if (state.keyMode === 'circled_scan') {
    panel.innerHTML = `
      <div id="key-capture-box"></div>
      <div class="row" style="margin-top:8px;">
        <input class="input" id="key-expected" type="number" placeholder="Số câu (tùy chọn)" style="flex:1;">
        <button type="button" class="btn btn-accent" id="run-extract-key" style="flex:2;">🤖 Đọc đáp án</button>
      </div>
    `;
    renderCaptureBox('#key-capture-box', state.keyImages, () => renderKeyTab(exam), { highRes: false });
    $('#run-extract-key', panel).onclick = async () => {
      if (!state.keyImages.length) return toast('Chưa có ảnh', 'err');
      const btn = $('#run-extract-key', panel);
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span> Đang đọc...';
      try {
        const expectedCount = Number($('#key-expected', panel).value) || 0;
        const res = await api('/api/ai/extract-key', {
          method: 'POST',
          body: JSON.stringify({
            images: state.keyImages.map((x) => ({ data: x.data, mimeType: x.mimeType })),
            expectedCount,
            highAccuracy: false,
          }),
        });
        exam.answerKey = { total: res.items.length, source: 'circled_scan', items: res.items };
        await saveExamKey(exam, state.keyImages);
        toast(`${res.items.length} câu (${(res.durationMs / 1000).toFixed(1)}s)`, 'ok');
        renderKeyTab(exam);
      } catch (err) {
        toast(err.message, 'err');
        btn.disabled = false;
        btn.textContent = '🤖 Đọc đáp án';
      }
    };
  } else if (state.keyMode === 'manual') {
    panel.innerHTML = `
      <div class="field">
        <textarea class="textarea" id="manual-quick-text" placeholder="VD: ABCDABCD hoặc 1A 2B 3C 4D"></textarea>
      </div>
      <button type="button" class="btn btn-primary btn-full" id="apply-quick-btn">Áp dụng &amp; Lưu</button>
    `;
    $('#apply-quick-btn', panel).onclick = async () => {
      const parsed = parseQuickAnswerText($('#manual-quick-text', panel).value);
      if (!parsed.length) return toast('Không thấy đáp án A/B/C/D', 'err');
      exam.answerKey = { total: parsed.length, source: 'manual', items: parsed };
      await saveExamKey(exam);
      toast(`Đã lưu ${parsed.length} câu`, 'ok');
      renderKeyTab(exam);
    };
  } else {
    panel.innerHTML = `
      <div id="solve-capture-box"></div>
      <div class="row" style="margin-top:8px;">
        <input class="input" id="solve-subject" value="${esc(exam.subject || '')}" placeholder="Môn học" style="flex:1;">
        <button type="button" class="btn btn-accent" id="run-solve-btn" style="flex:2;">🧠 AI tự giải đề</button>
      </div>
    `;
    renderCaptureBox('#solve-capture-box', state.keyImages, () => renderKeyTab(exam), { highRes: true });
    $('#run-solve-btn', panel).onclick = async () => {
      if (!state.keyImages.length) return toast('Chưa có ảnh', 'err');
      const btn = $('#run-solve-btn', panel);
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span> Đang giải...';
      try {
        const subjectHint = $('#solve-subject', panel).value.trim();
        const res = await api('/api/ai/solve-exam', {
          method: 'POST',
          body: JSON.stringify({
            images: state.keyImages.map((x) => ({ data: x.data, mimeType: x.mimeType })),
            subjectHint,
          }),
        });
        exam.answerKey = { total: res.items.length, source: 'ai_solved', items: res.items };
        await saveExamKey(exam, state.keyImages);
        toast(`Đã giải ${res.items.length} câu (${(res.durationMs / 1000).toFixed(1)}s)`, 'ok');
        renderKeyTab(exam);
      } catch (err) {
        toast(err.message, 'err');
        btn.disabled = false;
        btn.textContent = '🧠 AI tự giải đề';
      }
    };
  }

  $$('.choice-btn', host).forEach((btn) => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.qidx);
      const ch = btn.dataset.ch;
      exam.answerKey.items[idx].answer = exam.answerKey.items[idx].answer === ch ? '' : ch;
      renderKeyTab(exam);
    };
  });

  $$('[data-exp-idx]', host).forEach((el) => {
    el.onclick = () => {
      const idx = el.dataset.expIdx;
      const box = $(`#key-exp-${idx}`, host);
      if (!box) return;
      const open = box.classList.toggle('open');
      const btn = $(`.exp-toggle-btn[data-exp-idx="${idx}"]`, host);
      if (btn) btn.classList.toggle('active', open);
    };
  });

  $$('.del-q-btn', host).forEach((btn) => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.qidx);
      exam.answerKey.items.splice(idx, 1);
      renderKeyTab(exam);
    };
  });

  $('#add-q-btn', host).onclick = () => {
    exam.answerKey = exam.answerKey || { total: 0, source: 'manual', items: [] };
    const maxQ = exam.answerKey.items.reduce((m, it) => Math.max(m, Number(it.q) || 0), 0);
    exam.answerKey.items.push({ q: maxQ + 1, answer: '' });
    renderKeyTab(exam);
  };

  if ($('#save-key-btn', host)) {
    $('#save-key-btn', host).onclick = async () => {
      await saveExamKey(exam);
      toast('Đã lưu', 'ok');
    };
  }
}

async function saveExamKey(exam, imagesToSave = null) {
  const body = {
    source: exam.answerKey?.source || state.keyMode,
    items: exam.answerKey?.items || [],
    scale: exam.scale,
  };
  if (Array.isArray(imagesToSave) && imagesToSave.length) {
    body.images = imagesToSave.map((x) => ({ data: x.data, mimeType: x.mimeType }));
  }
  const res = await api(`/api/exams/${exam.id}/key`, { method: 'PUT', body: JSON.stringify(body) });
  state.currentExam = res.exam;
}

// ---------- Grade Tab ----------
function renderGradeTab(exam) {
  const host = $('#tab-content');
  if (!(exam.answerKey?.items?.length > 0)) {
    host.innerHTML = `
      <div class="card" style="text-align:center;">
        <div style="margin-bottom:10px;">Chưa có đáp án</div>
        <button type="button" class="btn btn-primary" id="go-key-tab">Nhập đáp án</button>
      </div>
    `;
    $('#go-key-tab', host).onclick = () => { location.hash = `#/exam/${exam.id}/key`; };
    return;
  }

  const nextNum = (exam.submissions?.length || 0) + 1;

  host.innerHTML = `
    <div class="card">
      <div class="field">
        <input class="input" id="student-name" value="Học sinh ${nextNum}" placeholder="Tên học sinh">
      </div>
      <div id="grade-capture-box"></div>
      <div class="toggle-row">
        <span style="font-size:14px;font-weight:600;">Làm nổi mực xanh/đỏ</span>
        <label class="switch">
          <input type="checkbox" id="toggle-ink" ${state.enhanceInk ? 'checked' : ''}>
          <span class="slider"></span>
        </label>
      </div>
      <div class="toggle-row">
        <span style="font-size:14px;font-weight:600;">Suy luận sâu (chữ mờ/gạch nhiều)</span>
        <label class="switch">
          <input type="checkbox" id="toggle-high-acc" ${state.highAccuracy ? 'checked' : ''}>
          <span class="slider"></span>
        </label>
      </div>
      <button type="button" class="btn btn-primary btn-full" id="run-grade-btn" style="margin-top:8px;">⚡ Chấm bài</button>
    </div>

    <div id="grade-result-area"></div>
  `;

  renderCaptureBox('#grade-capture-box', state.gradeImages, () => renderGradeTab(exam), { highRes: state.highAccuracy });
  $('#toggle-high-acc', host).onchange = (e) => { state.highAccuracy = e.target.checked; };
  $('#toggle-ink', host).onchange = (e) => { state.enhanceInk = e.target.checked; };

  $('#run-grade-btn', host).onclick = async () => {
    if (!state.gradeImages.length) return toast('Chưa có ảnh', 'err');
    const btn = $('#run-grade-btn', host);
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Đang chấm...';
    try {
      const studentName = $('#student-name', host).value.trim() || `Học sinh ${nextNum}`;
      const res = await api('/api/ai/grade-student', {
        method: 'POST',
        body: JSON.stringify({
          examId: exam.id,
          studentName,
          images: state.gradeImages.map((x) => ({ data: x.data, mimeType: x.mimeType })),
          highAccuracy: state.highAccuracy,
        }),
      });
      state.lastGradeResult = res;
      toast(`Xong (${(res.durationMs / 1000).toFixed(1)}s)`, 'ok');
      renderGradeResult(exam);
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ Chấm bài';
    }
  };

  if (state.lastGradeResult) renderGradeResult(exam);
}

function renderGradeResult(exam) {
  const area = $('#grade-result-area');
  const r = state.lastGradeResult;
  if (!area || !r) return;

  const previewUrls = state.gradeImages.map((x) => x.dataUrl);
  const secStr = r.durationMs ? `${(r.durationMs / 1000).toFixed(1)}s` : '';
  const tokStr = r.usage?.totalTokens ? `${r.usage.totalTokens.toLocaleString()} tok` : '';
  const expMap = new Map((exam.answerKey?.items || []).map((k) => [Number(k.q), k.explanation || '']));

  area.innerHTML = `
    <div class="card">
      <div class="score-hero">
        <div class="muted">${esc(r.studentName)}</div>
        <div class="score-value">${r.score} / ${r.scale}</div>
        <div class="score-sub">Đúng ${r.correct}/${r.total}</div>
        <div class="telemetry-bar">
          <span class="badge">${esc(r.engine === 'gemini-api' ? 'Gemini API' : 'Antigravity')}</span>
          <span class="badge badge-blue">${esc(r.model || '')}</span>
          ${secStr ? `<span class="badge">${secStr}</span>` : ''}
          ${tokStr ? `<span class="badge">${tokStr}</span>` : ''}
        </div>
      </div>

      <div class="stats-grid">
        <div class="stat-box"><div class="stat-val" style="color:var(--green);">${r.correct}</div><div class="stat-lbl">Đúng</div></div>
        <div class="stat-box"><div class="stat-val" style="color:var(--red);">${r.wrong}</div><div class="stat-lbl">Sai</div></div>
        <div class="stat-box"><div class="stat-val" style="color:var(--amber);">${r.blank}</div><div class="stat-lbl">Trống</div></div>
        <div class="stat-box"><div class="stat-val" style="color:var(--muted);">${r.multiple}</div><div class="stat-lbl">Kép</div></div>
      </div>

      ${renderPhotoCompareBar(previewUrls, 'Đối chiếu xanh/đỏ trên bài làm', r.details)}

      <button type="button" class="btn btn-accent btn-full" id="save-grade-btn" style="margin-bottom:8px;">💾 Lưu &amp; Chấm tiếp</button>

      <div class="q-list">
        ${r.details.map((d, idx) => {
          const exp = expMap.get(Number(d.q));
          return `
          <div class="q-row ${d.confidence < 0.8 ? 'low-conf' : ''}">
            <div class="q-row-top">
              <div class="q-label-group">
                <span class="q-num ${exp ? 'has-exp' : ''}" data-gexp-idx="${idx}">Câu ${d.q}</span>
                <span class="badge ${d.isCorrect ? 'badge-green' : d.studentAnswer ? 'badge-red' : 'badge-amber'}" style="font-size:11px;padding:1px 6px;">${d.isCorrect ? `✓ ${d.correctAnswer}` : `→ ${d.correctAnswer || '?'}`}</span>
                ${exp ? `<button type="button" class="exp-toggle-btn" data-gexp-idx="${idx}" title="Xem giải thích">💡</button>` : ''}
              </div>
              <div class="choice-group">
                ${['A', 'B', 'C', 'D'].map((ch) => {
                  let cls = '';
                  if (d.studentAnswer === ch) cls = d.isCorrect ? 'correct' : 'wrong';
                  return `<button type="button" class="choice-btn ${cls}" data-didx="${idx}" data-ch="${ch}">${ch}</button>`;
                }).join('')}
              </div>
            </div>
            ${d.note ? `<div class="q-note-inline">📝 ${esc(d.note)}</div>` : ''}
            ${exp ? `<div class="q-exp-box" id="grade-exp-${idx}">${esc(exp)}</div>` : ''}
          </div>
        `;
        }).join('')}
      </div>
    </div>
  `;

  $$('[data-gexp-idx]', area).forEach((el) => {
    el.onclick = () => {
      const idx = el.dataset.gexpIdx;
      const box = $(`#grade-exp-${idx}`, area);
      if (!box) return;
      const open = box.classList.toggle('open');
      const btn = $(`.exp-toggle-btn[data-gexp-idx="${idx}"]`, area);
      if (btn) btn.classList.toggle('active', open);
    };
  });

  bindPhotoCompareBar(area, previewUrls, r.details, {
    studentName: r.studentName,
    scoreText: `${r.score}/${r.scale} (${r.correct}/${r.total} đúng)`,
  });

  $$('.choice-btn', area).forEach((btn) => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.didx);
      const ch = btn.dataset.ch;
      const d = r.details[idx];
      d.studentAnswer = d.studentAnswer === ch ? '' : ch;
      d.status = d.studentAnswer ? 'circled' : 'blank';
      Object.assign(r, recomputeGrade(r.details, r.scale));
      renderGradeResult(exam);
    };
  });

  $('#save-grade-btn', area).onclick = async () => {
    const res = await api(`/api/exams/${exam.id}/submissions`, {
      method: 'POST',
      body: JSON.stringify({
        studentName: r.studentName,
        details: r.details,
        images: state.gradeImages.map((x) => ({ data: x.data, mimeType: x.mimeType })),
      }),
    });
    exam.submissions = exam.submissions || [];
    exam.submissions.unshift(res.submission);
    state.gradeImages = [];
    state.lastGradeResult = null;
    toast(`Đã lưu ${res.submission.studentName}`, 'ok');
    renderExamDetail(exam.id, 'grade');
  };
}

// ---------- Scores Tab ----------
function renderScoresTab(exam) {
  const host = $('#tab-content');
  const subs = exam.submissions || [];
  const avg = subs.length ? (subs.reduce((s, x) => s + x.score, 0) / subs.length).toFixed(2) : '-';
  const max = subs.length ? Math.max(...subs.map((x) => x.score)) : '-';
  const min = subs.length ? Math.min(...subs.map((x) => x.score)) : '-';

  host.innerHTML = `
    <div class="card">
      <div class="stats-grid">
        <div class="stat-box"><div class="stat-val">${subs.length}</div><div class="stat-lbl">Tổng bài</div></div>
        <div class="stat-box"><div class="stat-val" style="color:var(--primary);">${avg}</div><div class="stat-lbl">TB</div></div>
        <div class="stat-box"><div class="stat-val" style="color:var(--green);">${max}</div><div class="stat-lbl">Cao nhất</div></div>
        <div class="stat-box"><div class="stat-val" style="color:var(--red);">${min}</div><div class="stat-lbl">Thấp nhất</div></div>
      </div>
      <a class="btn btn-accent btn-full" href="${esc(fullUrl(`/api/exams/${exam.id}/export.csv`))}" download>📥 Xuất Excel (CSV)</a>
    </div>

    ${subs.length === 0 ? `<div class="card muted" style="text-align:center;">Chưa có bài chấm.</div>` : subs.map((s) => `
      <div class="card sub-card" data-sid="${esc(s.id)}" style="cursor:pointer;">
        <div class="row-between">
          <div>
            <strong>${esc(s.studentName)}</strong>
            <div class="muted">Đúng ${s.correct}/${s.total} ${s.imageUrls?.length ? `• 🖼️ ${s.imageUrls.length} ảnh` : ''}</div>
          </div>
          <div class="row">
            <span class="badge badge-blue" style="font-size:15px;">${s.score}/${s.scale}</span>
            <button type="button" class="btn btn-sm btn-danger del-sub-btn" data-sid="${esc(s.id)}">Xóa</button>
          </div>
        </div>
      </div>
    `).join('')}
  `;

  $$('.sub-card', host).forEach((card) => {
    card.onclick = (ev) => {
      if (ev.target.closest('.del-sub-btn')) return;
      const sub = subs.find((x) => x.id === card.dataset.sid);
      if (sub) showSubmissionDetailModal(exam, sub);
    };
  });

  $$('.del-sub-btn', host).forEach((btn) => {
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      if (!confirm('Xóa bài này?')) return;
      await api(`/api/exams/${exam.id}/submissions/${btn.dataset.sid}`, { method: 'DELETE' });
      exam.submissions = exam.submissions.filter((x) => x.id !== btn.dataset.sid);
      toast('Đã xóa', 'ok');
      renderExamDetail(exam.id, 'scores');
    };
  });
}

function showSubmissionDetailModal(exam, sub) {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  const details = (sub.details || []).map((d) => ({ ...d }));
  const closeClean = () => { backdrop.remove(); popModal(modalId); };
  const modalId = pushModal(() => backdrop.remove());

  const renderModal = () => {
    const stats = recomputeGrade(details, exam.scale || sub.scale || 10);
    backdrop.innerHTML = `
      <div class="modal-sheet">
        <div class="row-between" style="margin-bottom:10px;">
          <div>
            <h3 style="margin:0;">${esc(sub.studentName)}</h3>
            <div class="muted"><strong style="color:var(--primary);">${stats.score}/${exam.scale}</strong> (Đúng ${stats.correct}/${stats.total})</div>
          </div>
          <button type="button" class="btn btn-sm" id="close-sub-modal">Đóng</button>
        </div>

        ${sub.imageUrls?.length ? renderPhotoCompareBar(sub.imageUrls, 'Đối chiếu xanh/đỏ', details) : ''}

        <div class="q-list" style="max-height:42dvh;overflow-y:auto;margin-bottom:10px;">
          ${details.map((d, idx) => `
            <div class="q-row">
              <div class="q-row-top">
                <div class="q-label-group">
                  <span class="q-num">Câu ${d.q}</span>
                  <span class="badge ${d.isCorrect ? 'badge-green' : d.studentAnswer ? 'badge-red' : 'badge-amber'}" style="font-size:11px;padding:1px 6px;">${d.isCorrect ? `✓ ${d.correctAnswer}` : `→ ${d.correctAnswer || '?'}`}</span>
                </div>
                <div class="choice-group">
                  ${['A', 'B', 'C', 'D'].map((ch) => {
                    let cls = '';
                    if (d.studentAnswer === ch) cls = d.isCorrect ? 'correct' : 'wrong';
                    return `<button type="button" class="choice-btn ${cls}" data-didx="${idx}" data-ch="${ch}">${ch}</button>`;
                  }).join('')}
                </div>
              </div>
            </div>
          `).join('')}
        </div>

        <button type="button" class="btn btn-primary btn-full" id="save-sub-edit">💾 Cập nhật điểm</button>
      </div>
    `;

    bindPhotoCompareBar(backdrop, sub.imageUrls, details, {
      studentName: sub.studentName,
      scoreText: `${stats.score}/${exam.scale} (${stats.correct}/${stats.total} đúng)`,
    });
    $('#close-sub-modal', backdrop).onclick = closeClean;
    $$('.choice-btn', backdrop).forEach((btn) => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.didx);
        const ch = btn.dataset.ch;
        details[idx].studentAnswer = details[idx].studentAnswer === ch ? '' : ch;
        details[idx].status = details[idx].studentAnswer ? 'circled' : 'blank';
        renderModal();
      };
    });
    $('#save-sub-edit', backdrop).onclick = async () => {
      const res = await api(`/api/exams/${exam.id}/submissions/${sub.id}`, {
        method: 'PUT',
        body: JSON.stringify({ details }),
      });
      Object.assign(sub, res.submission);
      closeClean();
      toast('Đã cập nhật', 'ok');
      renderExamDetail(exam.id, 'scores');
    };
  };

  backdrop.onclick = (e) => { if (e.target === backdrop) closeClean(); };
  renderModal();
  document.body.appendChild(backdrop);
}

// ---------- Settings / Connection View ----------
async function renderSettings() {
  setTopbar({ title: 'Kết nối & Cài đặt' });
  updateBottomNav('settings');
  await refreshHealth();
  const h = state.health || {};
  const view = $('#main-view');

  const pwaUrl = h.pwaUrl || 'https://yanghuy91.github.io/cham-khoanh-ai-app/';
  const preferredUrl = pwaUrl;
  const aiLabel = h.aiEngine === 'antigravity'
    ? '✅ Antigravity PC'
    : h.aiEngine === 'gemini-api'
      ? '✅ Gemini API'
      : '❌ Thiếu AI';

  view.innerHTML = `
    <div class="card">
      <div class="row-between">
        <div class="row wrap" style="gap:6px;">
          <span class="badge badge-blue">${APP_VERSION}</span>
          <span class="badge ${h.aiReady ? 'badge-green' : 'badge-red'}">${aiLabel}</span>
          <span class="badge ${h.telegramReady ? 'badge-green' : 'badge-amber'}">${h.telegramReady ? '✅ Telegram' : '⚠️ Telegram'}</span>
        </div>
        <button type="button" class="btn btn-sm" id="check-update-btn">🔄 Cập nhật</button>
      </div>
      ${IS_REMOTE_HOST ? `
        <div class="row-between" style="margin-top:8px;">
          <span class="muted" style="word-break:break-all;">PC: ${esc(state.apiBase || 'Chưa nối')}</span>
          <button type="button" class="btn btn-sm" id="rebind-pc-btn">🔄 Tìm lại PC</button>
        </div>
      ` : ''}
    </div>

    <div class="card">
      <h3 class="card-title">Gemini API Key (tùy chọn)</h3>
      <div class="field">
        <input class="input" id="gemini-key-input" type="password" placeholder="Dán GEMINI_API_KEY để tăng tốc 2-3s">
      </div>
      <div class="row" style="gap:8px;">
        <button type="button" class="btn btn-primary" id="save-gem-key" style="flex:1;">Lưu Key</button>
        <button type="button" class="btn" id="clear-gem-key">Dùng Antigravity</button>
      </div>
    </div>

    <div class="card">
      <h3 class="card-title">Link App cố định (không đổi)</h3>
      <div class="field"><input class="input" readonly value="${esc(pwaUrl)}" onclick="this.select()"></div>
      ${h.tunnelUrl ? `<div class="field"><label>Tunnel PC hiện tại</label><input class="input" readonly value="${esc(h.tunnelUrl)}" onclick="this.select()"></div>` : ''}
      ${(h.lanUrls || []).map((u) => `<div class="field"><label>Wi-Fi LAN</label><input class="input" readonly value="${esc(u)}" onclick="this.select()"></div>`).join('')}
      <div class="qr-box">
        <img src="${esc(fullUrl(`/api/qr?url=${encodeURIComponent(preferredUrl)}`))}" alt="QR" style="width:170px;height:170px;">
      </div>
      ${h.telegramReady ? `<button type="button" class="btn btn-primary btn-full" id="send-tg-btn" style="margin-top:10px;">📨 Gửi link qua Telegram</button>` : ''}
    </div>
  `;

  $('#check-update-btn', view).onclick = () => checkAppUpdate(true);
  if ($('#rebind-pc-btn', view)) {
    $('#rebind-pc-btn', view).onclick = async () => {
      await resolveApiBase(true);
      toast(`Đã nối: ${state.apiBase || 'Không tìm thấy'}`, state.apiBase ? 'ok' : 'err');
      renderSettings();
    };
  }

  $('#save-gem-key', view).onclick = async () => {
    const apiKey = $('#gemini-key-input', view).value.trim();
    if (!apiKey) return toast('Vui lòng dán API Key', 'err');
    const btn = $('#save-gem-key', view);
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Đang kiểm tra...';
    try {
      const res = await api('/api/settings/gemini-key', {
        method: 'POST',
        body: JSON.stringify({ apiKey }),
      });
      toast(res.warning || `Đã kích hoạt ${res.aiEngine}`, 'ok');
      renderSettings();
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false;
      btn.textContent = 'Lưu Key';
    }
  };

  $('#clear-gem-key', view).onclick = async () => {
    await api('/api/settings/gemini-key', { method: 'POST', body: JSON.stringify({ apiKey: '' }) });
    toast('Đã chuyển về Antigravity PC', 'ok');
    renderSettings();
  };

  if ($('#send-tg-btn', view)) {
    $('#send-tg-btn', view).onclick = async () => {
      try {
        const res = await api('/api/telegram/send-link', { method: 'POST', body: JSON.stringify({ url: preferredUrl }) });
        toast(`Đã gửi: ${res.sentUrl}`, 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    };
  }
}

// ---------- Router ----------
async function route() {
  const hash = location.hash || '#/';
  if (hash.startsWith('#/exam/')) {
    const parts = hash.slice('#/exam/'.length).split('/');
    await renderExamDetail(parts[0], parts[1] || 'key');
  } else if (hash === '#/settings') {
    await renderSettings();
  } else {
    state.currentExam = null;
    await renderHome();
  }
}

window.addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') checkAppUpdate(false);
});
resolveApiBase(true).then(() => refreshHealth()).then(() => {
  checkAppUpdate(false);
  return route();
});
