'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const GITHUB_TOKEN = (process.env.GITHUB_TOKEN || '').trim();
const GITHUB_OWNER = (process.env.GITHUB_OWNER || '').trim();
const GITHUB_REPO = (process.env.GITHUB_REPO || '').trim(); // מומלץ: ריפו Private נפרד לכרטיסים!
const GITHUB_BRANCH = (process.env.GITHUB_BRANCH || 'main').trim();
const GITHUB_DIR = (process.env.GITHUB_DIR || 'cards').replace(/^\/+|\/+$/g, '');
const ALLOWED_ORIGIN = (process.env.ALLOWED_ORIGIN || '*').trim();

const MAX_GIF_BYTES = 600 * 1024; // 600 KB
const MAX_BODY_BYTES = 950 * 1024;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_UPLOADS = 10;

const INDEX_PATH = path.join(__dirname, 'public', 'index.html');
const ipHits = new Map();
const memCache = new Map(); // Cache מהיר בזיכרון לחיסכון בקריאות GitHub API
const CACHE_TTL_MS = 15 * 60 * 1000;

function cacheSet(key, val) {
  if (memCache.size > 150) {
    const firstKey = memCache.keys().next().value;
    memCache.delete(firstKey);
  }
  memCache.set(key, { val, exp: Date.now() + CACHE_TTL_MS });
}

function cacheGet(key) {
  const item = memCache.get(key);
  if (!item) return null;
  if (Date.now() > item.exp) {
    memCache.delete(key);
    return null;
  }
  return item.val;
}

function checkRateLimit(ip) {
  const now = Date.now();
  const list = (ipHits.get(ip) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (list.length >= RATE_MAX_UPLOADS) {
    ipHits.set(ip, list);
    return false;
  }
  list.push(now);
  ipHits.set(ip, list);
  if (ipHits.size > 5000) {
    for (const [k, v] of ipHits.entries()) {
      if (!v.some((ts) => now - ts < RATE_WINDOW_MS)) ipHits.delete(k);
    }
  }
  return true;
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeText(s, maxLen) {
  return String(s || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

function buildSafeWebHref(raw) {
  const w = sanitizeText(raw, 160);
  if (!w) return '';
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(w)) return `mailto:${w}`;
  if (/^https?:\/\//i.test(w)) return w;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(w)) return `https://${w}`;
  return '';
}

function buildWhatsappHref(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0') && digits.length >= 9) return `https://wa.me/972${digits.slice(1)}`;
  if (digits.length >= 9) return `https://wa.me/${digits}`;
  return '';
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('BODY_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function ghPutFile(repoPath, base64Content, message) {
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/contents/${repoPath}`;
  const res = await fetch(apiUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'signature-studio-pro-3d'
    },
    body: JSON.stringify({
      message,
      content: base64Content,
      branch: GITHUB_BRANCH
    })
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`GH_PUT_${res.status}: ${txt.slice(0, 200)}`);
  }
}

async function ghGetFileBuffer(repoPath) {
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/contents/${repoPath}?ref=${encodeURIComponent(GITHUB_BRANCH)}`;
  const res = await fetch(apiUrl, {
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      Accept: 'application/vnd.github.raw+json',
      'User-Agent': 'signature-studio-pro-3d'
    }
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GH_GET_${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function handleCreateCard(req, res) {
  if (!GITHUB_TOKEN || !GITHUB_OWNER || !GITHUB_REPO) {
    return sendJson(res, 503, { error: 'חסרים משתני סביבה ב-Render (GITHUB_TOKEN / GITHUB_OWNER / GITHUB_REPO)' });
  }

  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
  if (!checkRateLimit(ip)) {
    return sendJson(res, 429, { error: 'יותר מדי העלאות בזמן קצר. נסה שוב בעוד כמה דקות.' });
  }

  let rawBody;
  try {
    rawBody = await readBody(req);
  } catch {
    return sendJson(res, 413, { error: 'הקובץ גדול מדי (מקסימום 600KB)' });
  }

  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return sendJson(res, 400, { error: 'בקשת JSON לא תקינה' });
  }

  const gifBase64 = typeof parsed.gifBase64 === 'string' ? parsed.gifBase64.replace(/\s+/g, '') : '';
  if (!gifBase64) return sendJson(res, 400, { error: 'לא התקבל קובץ GIF' });

  const gifBuf = Buffer.from(gifBase64, 'base64');
  if (gifBuf.length < 100 || gifBuf.length > MAX_GIF_BYTES) {
    return sendJson(res, 413, { error: 'גודל ה-GIF חורג מהמותר (מקסימום 600KB)' });
  }
  const header = gifBuf.subarray(0, 6).toString('ascii');
  if (header !== 'GIF89a' && header !== 'GIF87a') {
    return sendJson(res, 400, { error: 'הקובץ שנשלח אינו GIF תקין' });
  }

  const id = crypto.randomBytes(8).toString('hex'); // 16 תווים אקראיים בלתי-ניתנים לניחוש
  const meta = {
    id,
    name: sanitizeText(parsed.name || 'כרטיס ביקור', 80),
    role: sanitizeText(parsed.role || '', 100),
    phone: sanitizeText(parsed.phone || '', 40),
    web: sanitizeText(parsed.web || '', 160),
    createdAt: new Date().toISOString()
  };
  const metaBuf = Buffer.from(JSON.stringify(meta), 'utf8');

  try {
    await ghPutFile(`${GITHUB_DIR}/${id}.gif`, gifBuf.toString('base64'), `Add card gif ${id}`);
    await ghPutFile(`${GITHUB_DIR}/${id}.json`, metaBuf.toString('base64'), `Add card meta ${id}`);
    cacheSet(`gif:${id}`, gifBuf);
    cacheSet(`meta:${id}`, meta);
    return sendJson(res, 200, {
      ok: true,
      id,
      cardPath: `/card/${id}`,
      gifPath: `/sig/${id}.gif`,
      sizeKb: Number((gifBuf.length / 1024).toFixed(1))
    });
  } catch (err) {
    console.error('Create card error:', err.message);
    return sendJson(res, 502, { error: 'שגיאה בשמירה ל-GitHub (בדוק הרשאות Token ושם הריפו הפרטי)' });
  }
}

async function handleServeGif(res, id) {
  let buf = cacheGet(`gif:${id}`);
  if (!buf) {
    try {
      buf = await ghGetFileBuffer(`${GITHUB_DIR}/${id}.gif`);
      if (buf) cacheSet(`gif:${id}`, buf);
    } catch (err) {
      console.error('Fetch gif error:', err.message);
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Error loading signature');
    }
  }
  if (!buf) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not Found');
  }
  res.writeHead(200, {
    'Content-Type': 'image/gif',
    'Cache-Control': 'public, max-age=86400',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(buf);
}

async function handleServeCard(res, id) {
  let meta = cacheGet(`meta:${id}`);
  if (!meta) {
    try {
      const buf = await ghGetFileBuffer(`${GITHUB_DIR}/${id}.json`);
      if (buf) {
        meta = JSON.parse(buf.toString('utf8'));
        cacheSet(`meta:${id}`, meta);
      }
    } catch (err) {
      console.error('Fetch card meta error:', err.message);
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Error loading card');
    }
  }
  if (!meta) {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end('<!DOCTYPE html><html lang="he" dir="rtl"><body style="font-family:sans-serif;text-align:center;padding:50px"><h2>כרטיס הביקור לא נמצא</h2></body></html>');
  }

  const nm = escapeHtml(meta.name);
  const rl = escapeHtml(meta.role);
  const ph = escapeHtml(meta.phone);
  const wb = escapeHtml(meta.web);
  const telHref = meta.phone ? `tel:${meta.phone.replace(/[^+\d]/g, '')}` : '';
  const waHref = buildWhatsappHref(meta.phone);
  const webHref = buildSafeWebHref(meta.web);
  const isMail = webHref.startsWith('mailto:');

  const html = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${nm} — כרטיס ביקור דיגיטלי</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:linear-gradient(135deg,#0f172a 0%,#1e1b4b 100%);color:#0f172a}
.card{background:#fff;width:100%;max-width:440px;border-radius:20px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.35);text-align:center}
.sig-wrap{background:#f8fafc;padding:26px 20px;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;justify-content:center;min-height:140px}
.sig-wrap img{max-width:100%;max-height:140px;object-fit:contain;display:block}
.body{padding:24px 22px 26px;display:flex;flex-direction:column;gap:8px}
h1{font-size:1.4rem;color:#0f172a;font-weight:800}
.role{font-size:.95rem;color:#475569;font-weight:600}
.actions{display:flex;flex-direction:column;gap:10px;margin-top:16px}
.btn{display:flex;align-items:center;justify-content:center;gap:8px;padding:12px 16px;border-radius:12px;text-decoration:none;font-weight:700;font-size:.92rem;transition:.15s}
.btn.web{background:#4f46e5;color:#fff}
.btn.web:hover{background:#4338ca}
.btn.tel{background:#0f172a;color:#fff}
.btn.tel:hover{background:#1e293b}
.btn.wa{background:#059669;color:#fff}
.btn.wa:hover{background:#047857}
.foot{padding:12px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:.75rem;color:#64748b}
.foot a{color:#4f46e5;text-decoration:none;font-weight:600}
</style>
</head>
<body>
  <main class="card">
    <div class="sig-wrap">
      <img src="/sig/${id}.gif" alt="חתימה מונפשת של ${nm}">
    </div>
    <div class="body">
      <h1>${nm}</h1>
      ${rl ? `<div class="role">${rl}</div>` : ''}
      <div class="actions">
        ${webHref ? `<a class="btn web" href="${escapeHtml(webHref)}" ${isMail ? '' : 'target="_blank" rel="noopener noreferrer"'}>${isMail ? '✉️ שלח מייל' : '🌐 כניסה לאתר'} — ${wb}</a>` : ''}
        ${telHref ? `<a class="btn tel" href="${escapeHtml(telHref)}">📞 התקשר — ${ph}</a>` : ''}
        ${waHref ? `<a class="btn wa" href="${escapeHtml(waHref)}" target="_blank" rel="noopener noreferrer">💬 שלח הודעת וואטסאפ</a>` : ''}
      </div>
    </div>
    <div class="foot">נוצר באמצעות <a href="/">סטודיו חתימה מונפשת PRO 3D</a></div>
  </main>
</body>
</html>`;

  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'public, max-age=300'
  });
  res.end(html);
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    return res.end();
  }

  if (req.method === 'GET' && urlPath === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      uploadEnabled: Boolean(GITHUB_TOKEN && GITHUB_OWNER && GITHUB_REPO)
    });
  }

  if (req.method === 'POST' && urlPath === '/api/create-card') {
    return handleCreateCard(req, res);
  }

  const gifMatch = req.method === 'GET' && urlPath.match(/^\/sig\/([a-f0-9]{16})\.gif$/);
  if (gifMatch) return handleServeGif(res, gifMatch[1]);

  const cardMatch = req.method === 'GET' && urlPath.match(/^\/card\/([a-f0-9]{16})$/);
  if (cardMatch) return handleServeCard(res, cardMatch[1]);

  if (req.method === 'GET' && (urlPath === '/' || urlPath === '/index.html')) {
    fs.readFile(INDEX_PATH, (err, content) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('index.html not found');
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(content);
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
});

server.listen(PORT, () => {
  console.log(`Signature Studio server running on port ${PORT}`);
});
