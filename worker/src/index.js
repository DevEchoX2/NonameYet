import puppeteer from '@cloudflare/puppeteer';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
  'Access-Control-Expose-Headers': 'X-Session-Id',
};

const sessions = new Map();
const SESSION_TTL_MS = 120000;
const DEFAULT_VIEWPORT = { width: 1280, height: 720, deviceScaleFactor: 1 };

const clampNumber = (value, min, max, fallback) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
};

const normalizeViewport = (viewport = {}) => ({
  width: clampNumber(viewport.width, 320, 1920, DEFAULT_VIEWPORT.width),
  height: clampNumber(viewport.height, 240, 1080, DEFAULT_VIEWPORT.height),
  deviceScaleFactor: clampNumber(viewport.deviceScaleFactor, 1, 2, DEFAULT_VIEWPORT.deviceScaleFactor),
});

const scheduleCleanup = (sessionId) => {
  const session = sessions.get(sessionId);
  if (!session) return;
  if (session.cleanupTimer) clearTimeout(session.cleanupTimer);
  session.cleanupTimer = setTimeout(async () => {
    await closeSession(sessionId);
  }, SESSION_TTL_MS);
};

const closeSession = async (sessionId) => {
  const session = sessions.get(sessionId);
  if (!session) return;
  sessions.delete(sessionId);
  try {
    await session.browser.close();
  } catch (error) {
    console.warn('Failed to close browser session', error);
  }
};

const withTimeout = async (promise, timeoutMs, message) => {
  let timeoutHandle;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timeoutHandle);
  }
};

const jsonResponse = (payload, status, extraHeaders = {}) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
  });

const ensureUrl = (value) => {
  const parsed = new URL(value);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http and https URLs are allowed.');
  }
  return parsed.toString();
};

const getSession = async (sessionId, env, viewport, timeoutMs) => {
  let session = sessions.get(sessionId);
  if (session) {
    const updatedViewport = normalizeViewport(viewport);
    if (
      session.viewport.width !== updatedViewport.width ||
      session.viewport.height !== updatedViewport.height ||
      session.viewport.deviceScaleFactor !== updatedViewport.deviceScaleFactor
    ) {
      session.viewport = updatedViewport;
      await session.page.setViewport(updatedViewport);
    }
    session.lastActive = Date.now();
    scheduleCleanup(sessionId);
    return session;
  }

  const browser = await puppeteer.launch(env.BROWSER);
  const page = await browser.newPage();
  const normalizedViewport = normalizeViewport(viewport);
  await page.setViewport(normalizedViewport);
  page.setDefaultNavigationTimeout(timeoutMs);

  session = {
    browser,
    page,
    viewport: normalizedViewport,
    lastActive: Date.now(),
    lastUrl: null,
    pending: Promise.resolve(),
    cleanupTimer: null,
  };

  sessions.set(sessionId, session);
  scheduleCleanup(sessionId);
  return session;
};

const enqueueSession = (session, task) => {
  const next = session.pending.then(task);
  session.pending = next.catch(() => undefined);
  return next;
};

const applyActions = async (page, actions, viewport) => {
  for (const action of actions) {
    if (!action || typeof action !== 'object') continue;
    if (action.type === 'click') {
      const x = clampNumber(action.x, 0, viewport.width, 0);
      const y = clampNumber(action.y, 0, viewport.height, 0);
      const button = ['left', 'middle', 'right'].includes(action.button)
        ? action.button
        : 'left';
      await page.mouse.click(x, y, { button });
      continue;
    }

    if (action.type === 'scroll') {
      const deltaX = clampNumber(action.deltaX, -2000, 2000, 0);
      const deltaY = clampNumber(action.deltaY, -2000, 2000, 0);
      await page.mouse.wheel({ deltaX, deltaY });
      continue;
    }

    if (action.type === 'type') {
      const text = typeof action.text === 'string' ? action.text : '';
      if (text.length) {
        await page.keyboard.type(text.slice(0, 256));
      }
      continue;
    }

    if (action.type === 'key') {
      const key = typeof action.key === 'string' ? action.key : '';
      if (key.length) {
        await page.keyboard.press(key);
      }
    }
  }
};

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    if (url.pathname !== '/stream') {
      return jsonResponse({ error: 'Not found' }, 404);
    }

    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405);
    }

    let payload;
    try {
      payload = await request.json();
    } catch (error) {
      return jsonResponse({ error: 'Invalid JSON payload.' }, 400);
    }

    const sessionId = typeof payload.sessionId === 'string' && payload.sessionId.length
      ? payload.sessionId
      : crypto.randomUUID();
    const timeoutMs = clampNumber(payload.timeoutMs, 5000, 30000, 15000);
    const quality = clampNumber(payload.quality, 30, 80, 45);
    const actions = Array.isArray(payload.actions) ? payload.actions : [];

    let targetUrl = null;
    if (payload.url) {
      try {
        targetUrl = ensureUrl(payload.url);
      } catch (error) {
        return jsonResponse({ error: error.message }, 400, { 'X-Session-Id': sessionId });
      }
    }

    let session;
    try {
      session = await getSession(sessionId, env, payload.viewport, timeoutMs);
    } catch (error) {
      return jsonResponse({ error: 'Failed to start browser session.' }, 500, { 'X-Session-Id': sessionId });
    }

    if (!targetUrl && !session.lastUrl) {
      return jsonResponse({ error: 'URL is required to start a session.' }, 400, { 'X-Session-Id': sessionId });
    }

    try {
      const image = await enqueueSession(session, async () => {
        if (targetUrl && targetUrl !== session.lastUrl) {
          await withTimeout(
            session.page.goto(targetUrl, { waitUntil: 'domcontentloaded' }),
            timeoutMs,
            'Navigation timeout.'
          );
          session.lastUrl = targetUrl;
        }

        if (actions.length) {
          await applyActions(session.page, actions, session.viewport);
        }

        return await withTimeout(
          session.page.screenshot({
            type: 'jpeg',
            quality,
            captureBeyondViewport: false,
            optimizeForSpeed: true,
          }),
          timeoutMs,
          'Screenshot timeout.'
        );
      });

      session.lastActive = Date.now();
      scheduleCleanup(sessionId);

      return new Response(image, {
        status: 200,
        headers: {
          ...corsHeaders,
          'Content-Type': 'image/jpeg',
          'Cache-Control': 'no-store',
          'X-Session-Id': sessionId,
        },
      });
    } catch (error) {
      ctx.waitUntil(closeSession(sessionId));
      const message = error instanceof Error ? error.message : 'Unhandled error.';
      return jsonResponse({ error: message }, 500, { 'X-Session-Id': sessionId });
    }
  },
};
