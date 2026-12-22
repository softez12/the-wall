require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const PORT = process.env.PORT || 3000;

/* ─── env ─── */
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_SERVICE_KEY = (process.env.SUPABASE_SERVICE_KEY || '').trim();

if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
  console.error('❌ FATAL: SUPABASE_URL и SUPABASE_SERVICE_KEY обязательны');
  process.exit(1);
}

console.log('✅ SUPABASE_URL:', SUPABASE_URL);
console.log('✅ SUPABASE_SERVICE_KEY:', SUPABASE_SERVICE_KEY.slice(0, 12) + '...');
if (SUPABASE_SERVICE_KEY.startsWith('sb_secret_')) {
  console.warn('⚠️  используется новый sb_secret_ ключ. если fetch failed не уходит — возьми Legacy service_role (eyJ...) в Supabase → Settings → API Keys → Legacy.');
}

/* ─── кастомный fetch: таймаут + User-Agent + ретрай ─── */
async function safeFetch(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(url, {
      ...opts,
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'the-wall-backend/2.0 (+render)',
        ...(opts.headers || {})
      }
    });
    return res;
  } finally {
    clearTimeout(t);
  }
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
  auth: { persistSession: false },
  global: { fetch: safeFetch }
});

const BUCKET = process.env.SUPABASE_BUCKET || 'files';
const ADMIN_NAME = process.env.ADMIN_NAME || 'ShowYT';

app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

/* ─── health ─── */
app.get('/api/health', async (_req, res) => {
  let lastErr = null;
  for (let i = 0; i < 3; i++) {
    try {
      const { error } = await supabase.from('users').select('name').limit(1);
      if (error) {
        lastErr = { stage: 'supabase', error: error.message, details: error.details, hint: error.hint, code: error.code };
      } else {
        return res.json({ ok: true, supabase: 'reachable', url: SUPABASE_URL });
      }
    } catch (e) {
      lastErr = {
        stage: 'fetch',
        error: e.message,
        cause: e.cause?.message,
        code: e.cause?.code,
        errno: e.cause?.errno
      };
    }
    await new Promise(r => setTimeout(r, 1000));
  }
  res.status(500).json({ ok: false, ...lastErr });
});

/* ─── users ─── */
app.post('/api/register', async (req, res) => {
  try {
    const { name, email, pass } = req.body || {};
    if (!name || !email || !pass) return res.status(400).json({ error: 'Заполни все поля' });
    if (name.length < 2) return res.status(400).json({ error: 'Имя короткое' });
    if (pass.length < 7) return res.status(400).json({ error: 'Пароль мин. 7 символов' });
    if (!/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: 'Некорректный email' });

    const { data: exist, error: exErr } = await supabase.from('users').select('name').eq('name', name).maybeSingle();
    if (exErr) return res.status(500).json({ error: 'Supabase: ' + exErr.message, code: exErr.code });
    if (exist) return res.status(409).json({ error: 'Ник занят' });

    const row = {
      name, email, pass_hash: sha(pass),
      bio: 'Новый участник The Wall',
      joined: new Date().toISOString().slice(0, 10),
      avatar: '', banner: '', tags: [], color: '#a98bff', effect: 'none',
      score: 0, hours: 0, messages: 0,
      achievements: [],
      banned: false
    };
    const { error } = await supabase.from('users').insert(row);
    if (error) return res.status(500).json({ error: 'Supabase: ' + error.message, code: error.code });
    res.json({ ok: true, user: { ...row, pass_hash: undefined } });
  } catch (e) {
    res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { name, pass } = req.body || {};
    const { data: u, error } = await supabase.from('users').select('*').eq('name', name).maybeSingle();
    if (error || !u) return res.status(401).json({ error: 'Неверное имя или пароль' });
    if (u.pass_hash !== sha(pass)) return res.status(401).json({ error: 'Неверное имя или пароль' });
    if (u.banned) return res.status(403).json({ error: 'Вы забанены' });
    res.json({ ok: true, user: { ...u, pass_hash: undefined } });
  } catch (e) {
    res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code });
  }
});

app.get('/api/users', async (_req, res) => {
  try {
    const { data, error } = await supabase.from('users')
      .select('name,email,bio,joined,avatar,banner,tags,color,effect,score,hours,messages,achievements,banned')
      .order('joined', { ascending: true });
    if (error) return res.status(500).json({ error: 'Supabase: ' + error.message, code: error.code });
    res.json(data || []);
  } catch (e) {
    res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code });
  }
});

app.get('/api/user/:name', async (req, res) => {
  try {
    const { data, error } = await supabase.from('users')
      .select('name,email,bio,joined,avatar,banner,tags,color,effect,score,hours,messages,achievements,banned')
      .eq('name', req.params.name).maybeSingle();
    if (error || !data) return res.status(404).json({ error: 'Не найден' });
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code });
  }
});

app.put('/api/user/:name', async (req, res) => {
  try {
    const { auth_name, pass } = req.body || {};
    const { data: u } = await supabase.from('users').select('*').eq('name', auth_name).maybeSingle();
    if (!u || u.pass_hash !== sha(pass)) return res.status(403).json({ error: 'Нет доступа' });

    const patch = {};
    const p = req.body.patch || {};
    ['email','bio','avatar','banner','tags','color','effect'].forEach(k => { if (p[k] !== undefined) patch[k] = p[k]; });
    if (p.name && p.name !== auth_name) {
      const { data: ex } = await supabase.from('users').select('name').eq('name', p.name).maybeSingle();
      if (ex) return res.status(409).json({ error: 'Ник занят' });
      patch.name = p.name;
    }
    const { error } = await supabase.from('users').update(patch).eq('name', auth_name);
    if (error) return res.status(500).json({ error: error.message, code: error.code });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code });
  }
});

app.post('/api/user/:name/heartbeat', async (req, res) => {
  try {
    const { minutes } = req.body || {};
    const { data: u } = await supabase.from('users').select('hours').eq('name', req.params.name).maybeSingle();
    if (!u) return res.status(404).json({ error: 'no' });
    const add = Math.max(0, Number(minutes) || 0);
    const { error } = await supabase.from('users').update({ hours: (u.hours || 0) + add }).eq('name', req.params.name);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code });
  }
});

/* ─── chat ─── */
app.get('/api/chat', async (_req, res) => {
  try {
    const { data, error } = await supabase.from('chat').select('*').order('ts', { ascending: true }).limit(200);
    if (error) return res.status(500).json({ error: error.message });
    res.json(data || []);
  } catch (e) { res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code }); }
});
app.post('/api/chat', async (req, res) => {
  try {
    const { author, text } = req.body || {};
    if (!author || !text) return res.status(400).json({ error: 'Пусто' });
    const { data: u } = await supabase.from('users').select('messages,banned').eq('name', author).maybeSingle();
    if (!u || u.banned) return res.status(403).json({ error: 'Нельзя' });
    const { error } = await supabase.from('chat').insert({
      author, text: text.slice(0, 500),
      date: new Date().toISOString().slice(0, 16).replace('T', ' '),
      ts: Date.now()
    });
    if (error) return res.status(500).json({ error: error.message });
    await supabase.from('users').update({ messages: (u.messages || 0) + 1 }).eq('name', author);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code }); }
});

/* ─── posts ─── */
app.get('/api/posts', async (_req, res) => {
  try {
    const { data, error } = await supabase.from('posts').select('*').order('ts', { ascending: false }).limit(200);
    if (error) return res.status(500).json({ error: error.message });
    res.json(data || []);
  } catch (e) { res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code }); }
});
app.post('/api/posts', async (req, res) => {
  try {
    const { author, kind, title, text } = req.body || {};
    if (author !== ADMIN_NAME) return res.status(403).json({ error: 'Только админ' });
    if (!title || !text || !['news','loader'].includes(kind)) return res.status(400).json({ error: 'Заполни поля' });
    const { error } = await supabase.from('posts').insert({
      author, kind, title: title.slice(0, 120), text: text.slice(0, 1000),
      date: new Date().toISOString().slice(0, 10), ts: Date.now(), views: 0
    });
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code }); }
});
app.post('/api/posts/:id/view', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { data: p } = await supabase.from('posts').select('views').eq('id', id).maybeSingle();
    if (!p) return res.status(404).json({ error: 'no' });
    await supabase.from('posts').update({ views: (p.views || 0) + 1 }).eq('id', id);
    res.json({ ok: true, views: (p.views || 0) + 1 });
  } catch (e) { res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code }); }
});

/* ─── files ─── */
app.get('/api/files', async (_req, res) => {
  try {
    const { data, error } = await supabase.from('files').select('*').order('ts', { ascending: false }).limit(200);
    if (error) return res.status(500).json({ error: error.message });
    res.json(data || []);
  } catch (e) { res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code }); }
});
app.post('/api/files', upload.single('file'), async (req, res) => {
  try {
    const { author, category, title, desc } = req.body || {};
    if (!author || !category || !title || !desc || !req.file) return res.status(400).json({ error: 'Заполни всё' });
    const ext = path.extname(req.file.originalname || '');
    const key = `${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`;
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(key, req.file.buffer, {
      contentType: req.file.mimetype, upsert: false
    });
    if (upErr) return res.status(500).json({ error: upErr.message });
    const { data: pub } = supabase.storage.from(BUCKET).getPublicUrl(key);
    const row = {
      category, title: title.slice(0, 80), description: desc.slice(0, 500),
      file_name: req.file.originalname, file_size: req.file.size,
      file_url: pub.publicUrl, author,
      date: new Date().toISOString().slice(0, 10), ts: Date.now()
    };
    const { data, error } = await supabase.from('files').insert(row).select().single();
    if (error) return res.status(500).json({ error: error.message });
    res.json(data);
  } catch (e) { res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code }); }
});

/* ─── admin ─── */
app.post('/api/admin/ban', async (req, res) => {
  try {
    const { auth_name, target, banned } = req.body || {};
    if (auth_name !== ADMIN_NAME) return res.status(403).json({ error: 'Только админ' });
    await supabase.from('users').update({ banned: !!banned }).eq('name', target);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code }); }
});
app.post('/api/admin/score', async (req, res) => {
  try {
    const { auth_name, target, delta } = req.body || {};
    if (auth_name !== ADMIN_NAME) return res.status(403).json({ error: 'Только админ' });
    const { data: u } = await supabase.from('users').select('score').eq('name', target).maybeSingle();
    if (!u) return res.status(404).json({ error: 'no' });
    const ns = Math.max(0, (u.score || 0) + (Number(delta) || 0));
    await supabase.from('users').update({ score: ns }).eq('name', target);
    res.json({ ok: true, score: ns });
  } catch (e) { res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code }); }
});
app.post('/api/admin/achievements', async (req, res) => {
  try {
    const { auth_name, target, achievements } = req.body || {};
    if (auth_name !== ADMIN_NAME) return res.status(403).json({ error: 'Только админ' });
    await supabase.from('users').update({ achievements: achievements || [] }).eq('name', target);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code }); }
});

/* ─── sync achievements ─── */
app.post('/api/user/:name/sync-achievements', async (req, res) => {
  try {
    const { list } = req.body || {};
    const { data: u } = await supabase.from('users').select('achievements').eq('name', req.params.name).maybeSingle();
    if (!u) return res.status(404).json({ error: 'no' });
    const merged = Array.from(new Set([...(u.achievements || []), ...(list || [])]));
    await supabase.from('users').update({ achievements: merged }).eq('name', req.params.name);
    res.json({ ok: true, achievements: merged });
  } catch (e) { res.status(500).json({ error: e.message, cause: e.cause?.message, code: e.cause?.code }); }
});

/* ─── fallback ─── */
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'not found' });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => console.log(`🚀 The Wall running on ${PORT}`));
