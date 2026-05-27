const canvas = document.getElementById('browserCanvas');
const statusEl = document.getElementById('status');
const urlInput = document.getElementById('urlInput');
const goButton = document.getElementById('goButton');
const ctx = canvas.getContext('2d');

const queryParams = new URLSearchParams(window.location.search);
const workerOrigin = queryParams.get('worker') || window.location.origin;
const streamEndpoint = `${workerOrigin.replace(/\/$/, '')}/stream`;

const FRAME_INTERVAL_MS = 350;
let sessionId = crypto.randomUUID();
let targetUrl = '';
let streaming = false;
let inflight = false;
let lastFrameAt = 0;
const actionQueue = [];

const setStatus = (state, rtt) => {
  const rttText = Number.isFinite(rtt) ? `${Math.round(rtt)}ms` : '--';
  statusEl.textContent = `STATUS: ${state} // RTT: ${rttText}`;
};

const updateCanvasSize = () => {
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.max(320, Math.floor(rect.width));
  canvas.height = Math.max(240, Math.floor(rect.height));
};

const getViewport = () => ({
  width: canvas.width,
  height: canvas.height,
  deviceScaleFactor: 1,
});

const queueAction = (action) => {
  actionQueue.push(action);
};

const flushActions = () => actionQueue.splice(0, actionQueue.length);

const drawFrame = async (blob) => {
  const imageBitmap = await createImageBitmap(blob);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(imageBitmap, 0, 0, canvas.width, canvas.height);
};

const fetchFrame = async () => {
  if (inflight) return;
  inflight = true;

  try {
    const payload = {
      url: targetUrl,
      sessionId,
      viewport: getViewport(),
      actions: flushActions(),
      quality: 45,
      timeoutMs: 15000,
    };

    const start = performance.now();
    const response = await fetch(streamEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const rtt = performance.now() - start;

    if (!response.ok) {
      setStatus('ERR', null);
      inflight = false;
      return;
    }

    const updatedSession = response.headers.get('X-Session-Id');
    if (updatedSession) sessionId = updatedSession;

    const blob = await response.blob();
    await drawFrame(blob);
    lastFrameAt = Date.now();
    setStatus('OK', rtt);
  } catch (error) {
    setStatus('ERR', null);
  } finally {
    inflight = false;
  }
};

const streamLoop = async () => {
  if (!streaming) return;
  const now = Date.now();
  if (now - lastFrameAt < FRAME_INTERVAL_MS) {
    setTimeout(streamLoop, FRAME_INTERVAL_MS);
    return;
  }
  await fetchFrame();
  setTimeout(streamLoop, FRAME_INTERVAL_MS);
};

const startStreaming = () => {
  const rawUrl = urlInput.value.trim();
  if (!rawUrl) return;
  targetUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
  streaming = true;
  setStatus('CONNECTING', null);
  streamLoop();
};

const translatePoint = (clientX, clientY) => {
  const rect = canvas.getBoundingClientRect();
  const x = Math.max(0, Math.min(clientX - rect.left, rect.width));
  const y = Math.max(0, Math.min(clientY - rect.top, rect.height));
  return { x, y };
};

canvas.addEventListener('click', (event) => {
  const { x, y } = translatePoint(event.clientX, event.clientY);
  queueAction({ type: 'click', x, y, button: 'left' });
});

canvas.addEventListener('touchstart', (event) => {
  const touch = event.touches[0];
  if (!touch) return;
  const { x, y } = translatePoint(touch.clientX, touch.clientY);
  queueAction({ type: 'click', x, y, button: 'left' });
});

window.addEventListener('keydown', (event) => {
  if (document.activeElement === urlInput) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key.length === 1) {
    queueAction({ type: 'type', text: event.key });
  } else {
    queueAction({ type: 'key', key: event.key });
  }
});

window.addEventListener('resize', updateCanvasSize);

goButton.addEventListener('click', startStreaming);
urlInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') startStreaming();
});

updateCanvasSize();
setStatus('IDLE', null);
