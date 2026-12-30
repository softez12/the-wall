require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

/* ─── env ─── */
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_SERVICE_KEY = (process.env.SUPABASE_SERVICE_KEY || '').trim();
const BUCKET = process.env.SUPABASE_BUCKET || 'files';
// Админы: ADMIN_NAME может содержать несколько ников через запятую.
// По умолчанию админ — Show (ShowYT тоже принимается для совместимости).
const ADMIN_NAMES = (process.env.ADMIN_NAME || 'Show,ShowYT')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);
const LAUNCHER_URL = (process.env.LAUNCHER_URL || 'https://workupload.com/file/C98zpcuprnP').trim();
const LAUNCHER_VERSION = (process.env.LAUNCHER_VERSION || 'v2.0').trim();

const USE_SUPABASE = !!(SUPABASE_URL && SUPABASE_SERVICE_KEY && SUPABASE_URL.includes('supabase.co'));
if (!USE_SUPABASE) {
  console.warn('⚠️  Supabase не настроен — включён DEMO-режим (данные в памяти, сбросятся при рестарте).');
  console.warn('   Для продакшена задай SUPABASE_URL и SUPABASE_SERVICE_KEY (см. .env.example).');
} else {
  console.log('✅ Supabase:', SUPABASE_URL);
}

let supabase = null;
if (USE_SUPABASE) {
  const { createClient } = require('@supabase/supabase-js');
  async function safeFetch(url, opts = {}) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    try {
      return await fetch(url, {
        ...opts,
        signal: ctrl.signal,
        headers: { 'User-Agent': 'the-wall-backend/3.0 (+vercel/render)', ...(opts.headers || {}) }
      });
    } finally { clearTimeout(t); }
  }
  supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false },
    global: { fetch: safeFetch }
  });
}

/* ─── DEMO-хранилище (когда нет Supabase) ─── */
const sha = s => crypto.createHash('sha256').update(String(s || '')).digest('hex');
const demo = { users: [], chat: [], posts: [], files: [], seq: 100 };
function demoSeed() {
  if (demo.users.length) return;
  const now = new Date().toISOString().slice(0, 10);
  demo.users.push(
    { name: 'Show', email: 'show@the-wall.local', pass_hash: sha('show123'), bio: 'Основатель The Wall. Пишет новости и апдейты.', joined: now, avatar: '', banner: '', tags: [{ text: '@admin', emoji: '👑' }], color: '#a98bff', effect: 'glow', score: 20, hours: 500, messages: 120, achievements: ['founder', 'verified', 'elite'], banned: false },
    { name: 'PlayerOne', email: 'player@example.com', pass_hash: sha('player123'), bio: 'Игрок CS2 и Minecraft', joined: now, avatar: '', banner: '', tags: [], color: '#4ade80', effect: 'none', score: 5, hours: 42, messages: 18, achievements: ['score5'], banned: false }
  );
  demo.posts.push(
    { id: 1, author: 'Show', kind: 'news', title: 'Добро пожаловать на The Wall!', text: 'Мы запустили обновлённый форум: новости, апдейты лаунчера, КФГ, Lua и живой чат. Регистрируйся и делись своими конфигами!', date: now, ts: Date.now() - 86400000, views: 128 },
    { id: 2, author: 'Show', kind: 'loader', title: 'Wall Launcher ' + LAUNCHER_VERSION + ' — обновление', text: 'В этом обновлении: новые читы, исправлены баги, ускорена загрузка и добавлен автоапдейт. Скачай новую версию по кнопке ниже!', date: now, ts: Date.now() - 3600000, views: 342 }
  );
  demo.files.push(
    { id: 1, category: 'cfg', title: 'Best Rage Config CS2', description: 'Сбалансированный рейдж-конфиг для CS2: аим, анти-аим и триггеры. Подходит для HvH.', file_name: 'best-rage.cfg', file_size: 2048, file_url: '#', author: 'PlayerOne', date: now, ts: Date.now() - 7200000 },
    { id: 2, category: 'lua', title: 'Auto Buy Lua', description: 'Lua-скрипт: автоматическая закупка в начале раунда. Работает в Gamesense.', file_name: 'auto-buy.lua', file_size: 5120, file_url: '#', author: 'Show', date: now, ts: Date.now() - 1800000 }
  );
  demo.chat.push(
    { id: 1, author: 'Show', text: 'Всем привет! Добро пожаловать в чат The Wall 👋', date: new Date().toISOString().slice(0, 16).replace('T', ' '), ts: Date.now() - 600000 },
    { id: 2, author: 'PlayerOne', text: 'Привет! Когда выйдет новый апдейт лаунчера?', date: new Date().toISOString().slice(0, 16).replace('T', ' '), ts: Date.now() - 300000 }
  );
}
demoSeed();

/* ─── helpers ─── */
const isAdmin = name => ADMIN_NAMES.includes(name);
function publicUser(u) {
  if (!u) return null;
  const { pass_hash, ...rest } = u;
  return rest;
}
async function dbGetUser(name) {
  if (!USE_SUPABASE) return demo.users.find(u => u.name === name) || null;
  const { data } = await supabase.from('users').select('*').eq('name', name).maybeSingle();
  return data || null;
}
async function verifyUser(name, pass) {
  if (!name || !pass) return null;
  const u = await dbGetUser(name);
  if (!u || u.pass_hash !== sha(pass)) return null;
  return u;
}
function needAuth(req, res) {
  const { auth_name, pass } = req.body || {};
  return verifyUser(auth_name, pass);
}

/* ─── middleware ─── */
app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

/* ─── config (для фронтенда) ─── */
app.get('/api/config', (_req, res) => {
  res.json({ adminNames: ADMIN_NAMES, launcherUrl: LAUNCHER_URL, launcherVersion: LAUNCHER_VERSION, demo: !USE_SUPABASE });
});

/* ─── health ─── */
app.get('/api/health', async (_req, res) => {
  if (!USE_SUPABASE) return res.json({ ok: true, demo: true, supabase: 'demo-mode' });
  try {
    const { error } = await supabase.from('users').select('name').limit(1);
    if (error) return res.status(500).json({ ok: false, error: error.message, code: error.code });
    return res.json({ ok: true, supabase: 'reachable', url: SUPABASE_URL });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message, cause: e.cause?.message });
  }
});

/* ─── users ─── */
app.post('/api/register', async (req, res) => {
  try {
    const { name, email, pass } = req.body || {};
    if (!name || !email || !pass) return res.status(400).json({ error: 'Заполни все поля' });
    if (name.length < 2) return res.status(400).json({ error: 'Имя короткое' });
    if (pass.length < 7) return res.status(400).json({ error: 'Пароль мин. 7 символов' });
    if (!/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: 'Некорректный email' });
    if (await dbGetUser(name)) return res.status(409).json({ error: 'Ник занят' });
    const row = {
      name, email, pass_hash: sha(pass),
      bio: 'Новый участник The Wall', joined: new Date().toISOString().slice(0, 10),
      avatar: '', banner: '', tags: [], color: '#a98bff', effect: 'none',
      score: 0, hours: 0, messages: 0, achievements: [], banned: false
    };
    if (!USE_SUPABASE) { demo.users.push(row); return res.json({ ok: true, user: publicUser(row) }); }
    const { error } = await supabase.from('users').insert(row);
    if (error) return res.status(500).json({ error: 'Supabase: ' + error.message, code: error.code });
    res.json({ ok: true, user: publicUser(row) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/login', async (req, res) => {
  try {
    const { name, pass } = req.body || {};
    const u = await verifyUser(name, pass);
    if (!u) return res.status(401).json({ error: 'Неверное имя или пароль' });
    if (u.banned) return res.status(403).json({ error: 'Вы забанены' });
    res.json({ ok: true, user: publicUser(u) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/users', async (_req, res) => {
  try {
    if (!USE_SUPABASE) return res.json(demo.users.map(publicUser));
    const { data, error } = await supabase.from('users')
      .select('name,email,bio,joined,avatar,banner,tags,color,effect,score,hours,messages,achievements,banned')
      .order('joined', { ascending: true });
    if (error) return res.status(500).json({ error: error.message });
    res.json(data || []);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/user/:name', async (req, res) => {
  try {
    const u = await dbGetUser(req.params.name);
    if (!u) return res.status(404).json({ error: 'Не найден' });
    res.json(publicUser(u));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/user/:name', async (req, res) => {
  try {
    const u = await needAuth(req, res);
    if (!u || u.name !== req.params.name) return res.status(403).json({ error: 'Нет доступа' });
    const patch = {};
    const p = req.body.patch || {};
    ['email', 'bio', 'avatar', 'banner', 'tags', 'color', 'effect'].forEach(k => { if (p[k] !== undefined) patch[k] = p[k]; });
    if (p.name && p.name !== u.name) {
      if (await dbGetUser(p.name)) return res.status(409).json({ error: 'Ник занят' });
      patch.name = p.name;
    }
    if (!USE_SUPABASE) { Object.assign(u, patch); return res.json({ ok: true }); }
    const { error } = await supabase.from('users').update(patch).eq('name', u.name);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/user/:name/heartbeat', async (req, res) => {
  try {
    const u = await dbGetUser(req.params.name);
    if (!u) return res.status(404).json({ error: 'no' });
    const add = Math.max(0, Number((req.body || {}).minutes) || 0);
    if (!USE_SUPABASE) { u.hours = (u.hours || 0) + add; return res.json({ ok: true }); }
    const { error } = await supabase.from('users').update({ hours: (u.hours || 0) + add }).eq('name', req.params.name);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ─── chat ─── */
app.get('/api/chat', async (_req, res) => {
  try {
    if (!USE_SUPABASE) return res.json(demo.chat.slice(-200));
    const { data, error } = await supabase.from('chat').select('*').order('ts', { ascending: true }).limit(200);
    if (error) return res.status(500).json({ error: error.message });
    res.json(data || []);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/chat', async (req, res) => {
  try {
    const { author, text, pass } = req.body || {};
    if (!author || !text) return res.status(400).json({ error: 'Пусто' });
    const u = await verifyUser(author, pass);
    if (!u || u.banned) return res.status(403).json({ error: 'Нельзя писать в чат' });
    const row = {
      author, text: String(text).slice(0, 500),
      date: new Date().toISOString().slice(0, 16).replace('T', ' '), ts: Date.now()
    };
    if (!USE_SUPABASE) {
      row.id = ++demo.seq; demo.chat.push(row);
      u.messages = (u.messages || 0) + 1;
      return res.json({ ok: true, message: row });
    }
    const { data, error } = await supabase.from('chat').insert(row).select().single();
    if (error) return res.status(500).json({ error: error.message });
    await supabase.from('users').update({ messages: (u.messages || 0) + 1 }).eq('name', author);
    res.json({ ok: true, message: data });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/chat/:id', async (req, res) => {
  try {
    const u = await needAuth(req, res);
    if (!u || !isAdmin(u.name)) return res.status(403).json({ error: 'Только админ' });
    const id = Number(req.params.id);
    if (!USE_SUPABASE) { demo.chat = demo.chat.filter(m => m.id !== id); return res.json({ ok: true }); }
    const { error } = await supabase.from('chat').delete().eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ─── posts: новости + апдейты (пишет только Show) ─── */
app.get('/api/posts', async (_req, res) => {
  try {
    if (!USE_SUPABASE) return res.json([...demo.posts].sort((a, b) => b.ts - a.ts));
    const { data, error } = await supabase.from('posts').select('*').order('ts', { ascending: false }).limit(200);
    if (error) return res.status(500).json({ error: error.message });
    res.json(data || []);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/posts', async (req, res) => {
  try {
    const { author, pass, kind, title, text } = req.body || {};
    const u = await verifyUser(author, pass);
    if (!u || !isAdmin(u.name)) return res.status(403).json({ error: 'Писать новости и апдейты может только Show' });
    if (!title || !text || !['news', 'loader'].includes(kind)) return res.status(400).json({ error: 'Заполни поля' });
    const row = {
      author, kind, title: String(title).slice(0, 120), text: String(text).slice(0, 2000),
      date: new Date().toISOString().slice(0, 10), ts: Date.now(), views: 0
    };
    if (!USE_SUPABASE) { row.id = ++demo.seq; demo.posts.push(row); return res.json({ ok: true, post: row }); }
    const { data, error } = await supabase.from('posts').insert(row).select().single();
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true, post: data });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/posts/:id', async (req, res) => {
  try {
    const u = await needAuth(req, res);
    if (!u || !isAdmin(u.name)) return res.status(403).json({ error: 'Только админ' });
    const id = Number(req.params.id);
    const { title, text, kind } = req.body || {};
    const patch = {};
    if (title) patch.title = String(title).slice(0, 120);
    if (text) patch.text = String(text).slice(0, 2000);
    if (kind && ['news', 'loader'].includes(kind)) patch.kind = kind;
    if (!Object.keys(patch).length) return res.status(400).json({ error: 'Нечего обновлять' });
    if (!USE_SUPABASE) {
      const p = demo.posts.find(x => x.id === id);
      if (!p) return res.status(404).json({ error: 'no' });
      Object.assign(p, patch); return res.json({ ok: true });
    }
    const { error } = await supabase.from('posts').update(patch).eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/posts/:id', async (req, res) => {
  try {
    const u = await needAuth(req, res);
    if (!u || !isAdmin(u.name)) return res.status(403).json({ error: 'Только админ' });
    const id = Number(req.params.id);
    if (!USE_SUPABASE) { demo.posts = demo.posts.filter(p => p.id !== id); return res.json({ ok: true }); }
    const { error } = await supabase.from('posts').delete().eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/posts/:id/view', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!USE_SUPABASE) {
      const p = demo.posts.find(x => x.id === id);
      if (!p) return res.status(404).json({ error: 'no' });
      p.views = (p.views || 0) + 1;
      return res.json({ ok: true, views: p.views });
    }
    const { data: p } = await supabase.from('posts').select('views').eq('id', id).maybeSingle();
    if (!p) return res.status(404).json({ error: 'no' });
    await supabase.from('posts').update({ views: (p.views || 0) + 1 }).eq('id', id);
    res.json({ ok: true, views: (p.views || 0) + 1 });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ─── files: КФГ + Lua (добавляют все) ─── */
app.get('/api/files', async (_req, res) => {
  try {
    const q = String((_req.query.q || '')).toLowerCase();
    let rows;
    if (!USE_SUPABASE) rows = [...demo.files].sort((a, b) => b.ts - a.ts);
    else {
      const { data, error } = await supabase.from('files').select('*').order('ts', { ascending: false }).limit(200);
      if (error) return res.status(500).json({ error: error.message });
      rows = data || [];
    }
    if (q) rows = rows.filter(f => (f.title + ' ' + (f.description || '') + ' ' + f.author).toLowerCase().includes(q));
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/files', upload.single('file'), async (req, res) => {
  try {
    const { author, pass, category, title, desc } = req.body || {};
    const u = await verifyUser(author, pass);
    if (!u || u.banned) return res.status(403).json({ error: 'Нужна авторизация' });
    if (!category || !title || !desc || !req.file) return res.status(400).json({ error: 'Заполни название, описание и выбери файл' });
    if (!['cfg', 'lua'].includes(category)) return res.status(400).json({ error: 'Категория должна быть cfg или lua' });
    const row = {
      category, title: String(title).slice(0, 80), description: String(desc).slice(0, 500),
      file_name: req.file.originalname, file_size: req.file.size,
      file_url: '', author,
      date: new Date().toISOString().slice(0, 10), ts: Date.now()
    };
    if (!USE_SUPABASE) {
      row.id = ++demo.seq;
      row.file_url = 'data:application/octet-stream;base64,' + req.file.buffer.toString('base64').slice(0, 200) + '...';
      demo.files.push(row);
      return res.json(row);
    }
    const ext = path.extname(req.file.originalname || '');
    const key = `${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`;
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(key, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
    if (upErr) return res.status(500).json({ error: upErr.message });
    const { data: pub } = supabase.storage.from(BUCKET).getPublicUrl(key);
    row.file_url = pub.publicUrl;
    const { data, error } = await supabase.from('files').insert(row).select().single();
    if (error) return res.status(500).json({ error: error.message });
    res.json(data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/files/:id', async (req, res) => {
  try {
    const u = await needAuth(req, res);
    if (!u) return res.status(403).json({ error: 'Нужна авторизация' });
    const id = Number(req.params.id);
    if (!USE_SUPABASE) {
      const f = demo.files.find(x => x.id === id);
      if (!f) return res.status(404).json({ error: 'no' });
      if (f.author !== u.name && !isAdmin(u.name)) return res.status(403).json({ error: 'Можно удалять только свои файлы' });
      demo.files = demo.files.filter(x => x.id !== id);
      return res.json({ ok: true });
    }
    const { data: f } = await supabase.from('files').select('author').eq('id', id).maybeSingle();
    if (!f) return res.status(404).json({ error: 'no' });
    if (f.author !== u.name && !isAdmin(u.name)) return res.status(403).json({ error: 'Можно удалять только свои файлы' });
    const { error } = await supabase.from('files').delete().eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ─── admin (только Show) ─── */
app.post('/api/admin/stats', async (_req, res) => {
  try {
    const u = await needAuth(_req, res);
    if (!u || !isAdmin(u.name)) return res.status(403).json({ error: 'Только админ' });
    if (!USE_SUPABASE) {
      return res.json({ users: demo.users.length, posts: demo.posts.length, files: demo.files.length, chat: demo.chat.length, banned: demo.users.filter(x => x.banned).length });
    }
    const [users, posts, files, chat] = await Promise.all([
      supabase.from('users').select('name', { count: 'exact', head: true }),
      supabase.from('posts').select('id', { count: 'exact', head: true }),
      supabase.from('files').select('id', { count: 'exact', head: true }),
      supabase.from('chat').select('id', { count: 'exact', head: true })
    ]);
    res.json({ users: users.count || 0, posts: posts.count || 0, files: files.count || 0, chat: chat.count || 0 });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/ban', async (req, res) => {
  try {
    const u = await needAuth(req, res);
    if (!u || !isAdmin(u.name)) return res.status(403).json({ error: 'Только админ' });
    const { target, banned } = req.body || {};
    if (!USE_SUPABASE) {
      const t = demo.users.find(x => x.name === target);
      if (!t) return res.status(404).json({ error: 'no' });
      t.banned = !!banned; return res.json({ ok: true });
    }
    await supabase.from('users').update({ banned: !!banned }).eq('name', target);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/score', async (req, res) => {
  try {
    const u = await needAuth(req, res);
    if (!u || !isAdmin(u.name)) return res.status(403).json({ error: 'Только админ' });
    const { target, delta } = req.body || {};
    const t = await dbGetUser(target);
    if (!t) return res.status(404).json({ error: 'no' });
    const ns = Math.max(0, (t.score || 0) + (Number(delta) || 0));
    if (!USE_SUPABASE) { t.score = ns; return res.json({ ok: true, score: ns }); }
    await supabase.from('users').update({ score: ns }).eq('name', target);
    res.json({ ok: true, score: ns });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/achievements', async (req, res) => {
  try {
    const u = await needAuth(req, res);
    if (!u || !isAdmin(u.name)) return res.status(403).json({ error: 'Только админ' });
    const { target, achievements } = req.body || {};
    if (!USE_SUPABASE) {
      const t = demo.users.find(x => x.name === target);
      if (!t) return res.status(404).json({ error: 'no' });
      t.achievements = achievements || []; return res.json({ ok: true });
    }
    await supabase.from('users').update({ achievements: achievements || [] }).eq('name', target);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/user/:name/sync-achievements', async (req, res) => {
  try {
    const { list } = req.body || {};
    const u = await dbGetUser(req.params.name);
    if (!u) return res.status(404).json({ error: 'no' });
    const merged = Array.from(new Set([...(u.achievements || []), ...(list || [])]));
    if (!USE_SUPABASE) { u.achievements = merged; return res.json({ ok: true, achievements: merged }); }
    await supabase.from('users').update({ achievements: merged }).eq('name', req.params.name);
    res.json({ ok: true, achievements: merged });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ─── fallback ─── */
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'not found' });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Vercel: не слушать порт, а экспортировать app как serverless-функцию.
// Локально и на Render — слушать как обычный сервер.
if (!process.env.VERCEL) {
  app.listen(PORT, '0.0.0.0', () => console.log(`🚀 The Wall running on ${PORT}`));
}
module.exports = app;
