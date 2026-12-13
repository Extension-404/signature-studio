'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const GITHUB_TOKEN = (process.env.GITHUB_TOKEN || '').trim();
const GITHUB_OWNER = (process.env.GITHUB_OWNER || '').trim();
const GITHUB_REPO = (process.env.GITHUB_REPO || '').trim();
const GITHUB_BRANCH = (process.env.GITHUB_BRANCH || 'main').trim();
const GITHUB_DIR = (process.env.GITHUB_DIR || 'signatures').replace(/^\/+|\/+$/g, '');
const ALLOWED_ORIGIN = (process.env.ALLOWED_ORIGIN || '*').trim();

const MAX_GIF_BYTES = 600 * 1024; // 600 KB
const MAX_BODY_BYTES = 950 * 1024; // base64 overhead
const RATE_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const RATE_MAX_UPLOADS = 10;

const INDEX_PATH = path.join(__dirname, 'public', 'index.html');
const ipHits = new Map();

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

async function handleUpload(req, res) {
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
  } catch (e) {
    return sendJson(res, 413, { error: 'הקובץ גדול מדי (מקסימום 600KB)' });
  }

  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return sendJson(res, 400, { error: 'בקשת JSON לא תקינה' });
  }

  const gifBase64 = typeof parsed.gifBase64 === 'string' ? parsed.gifBase64.replace(/\s+/g, '') : '';
  if (!gifBase64) {
    return sendJson(res, 400, { error: 'לא התקבל קובץ GIF' });
  }

  const buf = Buffer.from(gifBase64, 'base64');
  if (buf.length < 100 || buf.length > MAX_GIF_BYTES) {
    return sendJson(res, 413, { error: 'גודל ה-GIF חורג מהמותר (מקסימום 600KB)' });
  }

  const header = buf.subarray(0, 6).toString('ascii');
  if (header !== 'GIF89a' && header !== 'GIF87a') {
    return sendJson(res, 400, { error: 'הקובץ שנשלח אינו GIF תקין' });
  }

  const id = `sig_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.gif`;
  const repoPath = `${GITHUB_DIR}/${id}`;
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(GITHUB_OWNER)}/${encodeURIComponent(GITHUB_REPO)}/contents/${repoPath}`;

  try {
    const ghRes = await fetch(apiUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'signature-studio-pro-3d'
      },
      body: JSON.stringify({
        message: `Add animated signature ${id}`,
        content: buf.toString('base64'),
        branch: GITHUB_BRANCH
      })
    });

    if (!ghRes.ok) {
      const errText = await ghRes.text();
      console.error('GitHub upload error:', ghRes.status, errText.slice(0, 300));
      return sendJson(res, 502, { error: 'שגיאה בשמירה ל-GitHub (בדוק הרשאות Token ושם ריפו)' });
    }

    const cdnUrl = `https://cdn.jsdelivr.net/gh/${GITHUB_OWNER}/${GITHUB_REPO}@${GITHUB_BRANCH}/${repoPath}`;
    const rawUrl = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/${GITHUB_BRANCH}/${repoPath}`;
    return sendJson(res, 200, {
      ok: true,
      url: cdnUrl,
      rawUrl,
      sizeKb: Number((buf.length / 1024).toFixed(1))
    });
  } catch (err) {
    console.error('Upload exception:', err.message);
    return sendJson(res, 500, { error: 'שגיאת שרת זמנית בהעלאה' });
  }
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

  if (req.method === 'POST' && urlPath === '/api/upload-gif') {
    return handleUpload(req, res);
  }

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
