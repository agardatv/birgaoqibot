require('dotenv').config();

const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const express = require('express');
const WebSocket = require('ws');
const TelegramBot = require('node-telegram-bot-api');

const PORT = Number(process.env.PORT) || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const WEBAPP_URL = (process.env.WEBAPP_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const BOT_USERNAME = process.env.BOT_USERNAME || 'birgaoqibot';
const DEV_MODE = process.env.DEV_MODE === 'true';
const ADMIN_IDS = (process.env.ADMIN_IDS || '')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter(Boolean);
const ADMIN_KEY = process.env.ADMIN_KEY || '';

if (!BOT_TOKEN && !DEV_MODE) {
  console.error('❌ BOT_TOKEN .env faylida ko‘rsatilmagan!');
  process.exit(1);
}

// ==========================================
// 1. DATABASE (Built-in node:sqlite)
// ==========================================
const DB_PATH = path.join(__dirname, 'birgaoqi.db');
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    telegram_id INTEGER PRIMARY KEY,
    first_name TEXT NOT NULL,
    username TEXT DEFAULT '',
    points INTEGER DEFAULT 0,
    total_minutes INTEGER DEFAULT 0,
    sessions_completed INTEGER DEFAULT 0,
    streak_days INTEGER DEFAULT 0,
    last_study_date TEXT DEFAULT '',
    active_frame TEXT DEFAULT 'default',
    active_badge TEXT DEFAULT 'none',
    unlocked_items TEXT DEFAULT '["frame_default","badge_none"]',
    reminders_enabled INTEGER DEFAULT 1,
    last_reminded_date TEXT DEFAULT '',
    daily_goal_minutes INTEGER DEFAULT 60,
    league TEXT DEFAULT '',
    exam_name TEXT DEFAULT '',
    exam_date TEXT DEFAULT '',
    streak_freezes INTEGER DEFAULT 0,
    bell_sound TEXT DEFAULT 'chime',
    friends TEXT DEFAULT '[]',
    secret_badges TEXT DEFAULT '[]',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id INTEGER NOT NULL,
    room_id TEXT NOT NULL,
    study_task TEXT DEFAULT '',
    duration_minutes INTEGER NOT NULL,
    points_earned INTEGER NOT NULL,
    completed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (telegram_id) REFERENCES users(telegram_id)
  );

  CREATE TABLE IF NOT EXISTS private_rooms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    creator_id INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS wall_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id INTEGER NOT NULL,
    author_name TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

const safeMigrations = [
  "ALTER TABLE users ADD COLUMN reminders_enabled INTEGER DEFAULT 1",
  "ALTER TABLE users ADD COLUMN last_reminded_date TEXT DEFAULT ''",
  "ALTER TABLE users ADD COLUMN daily_goal_minutes INTEGER DEFAULT 60",
  "ALTER TABLE users ADD COLUMN league TEXT DEFAULT ''",
  "ALTER TABLE users ADD COLUMN exam_name TEXT DEFAULT ''",
  "ALTER TABLE users ADD COLUMN exam_date TEXT DEFAULT ''",
  "ALTER TABLE users ADD COLUMN streak_freezes INTEGER DEFAULT 0",
  "ALTER TABLE users ADD COLUMN bell_sound TEXT DEFAULT 'chime'",
  "ALTER TABLE users ADD COLUMN friends TEXT DEFAULT '[]'",
  "ALTER TABLE users ADD COLUMN secret_badges TEXT DEFAULT '[]'",
  "ALTER TABLE sessions ADD COLUMN study_task TEXT DEFAULT ''",
];
for (const sql of safeMigrations) {
  try {
    db.exec(sql);
  } catch (_) {}
}

const PUBLIC_ROOMS = [
  { id: 'quiet-library', name: 'Sokin Kutubxona', emoji: '🤫', desc: 'Tinch va chalg‘ituvchilarsiz muhit' },
  { id: 'ielts-sat', name: 'IELTS & SAT', emoji: '🎓', desc: 'Imtihonlarga tayyorgarlik xonasi' },
  { id: 'coding-work', name: 'Dasturlash & Ish', emoji: '💻', desc: 'Deep work va kod yozish' },
  { id: 'night-owls', name: 'Tungi Smena', emoji: '🌙', desc: 'Kechki samarali o‘qish' },
];

const LEAGUES = [
  'TATU', 'TDYU', 'O‘zMU', 'TDIU', 'Westminster (WIUT)', 'INHA', 'Prezident maktabi', 'Maktab o‘quvchisi', 'Mustaqil o‘rganuvchi'
];

const SHOP_ITEMS = [
  { id: 'item_freeze', type: 'consumable', key: 'freeze', name: 'Streak Freeze (Himoya)', price: 300, preview: '❄️' },
  { id: 'frame_amber', type: 'frame', key: 'amber', name: 'Oltin Chiroq', price: 100, preview: '🟡' },
  { id: 'frame_cyan', type: 'frame', key: 'cyan', name: 'Zumrad Ramka', price: 200, preview: '🟢' },
  { id: 'frame_emerald', type: 'frame', key: 'emerald', name: 'O‘rmon Ruhi', price: 350, preview: '🌿' },
  { id: 'frame_royal', type: 'frame', key: 'royal', name: 'Terrakota Toji', price: 600, preview: '🟠' },
  { id: 'badge_fire', type: 'badge', key: '🔥', name: 'Olovli Fokus', price: 80, preview: '🔥' },
  { id: 'badge_owl', type: 'badge', key: '🦉', name: 'Donishmand Boyqush', price: 150, preview: '🦉' },
  { id: 'badge_bolt', type: 'badge', key: '⚡', name: 'Tezkor Aql', price: 250, preview: '⚡' },
  { id: 'badge_crown', type: 'badge', key: '👑', name: 'Kutubxona Qiroli', price: 500, preview: '👑' },
];

const UZ_WEEKDAYS = ['Ya', 'Du', 'Se', 'Ch', 'Pa', 'Ju', 'Sh'];

function getUzDateOffset(daysOffset = 0) {
  return new Date(Date.now() + 5 * 3600 * 1000 + daysOffset * 24 * 3600 * 1000);
}

function getTodayStats(telegramId) {
  const today = getUzTodayDateString();
  return db.prepare(`
    SELECT COALESCE(SUM(duration_minutes), 0) AS minutes, COUNT(*) AS sessions
    FROM sessions
    WHERE telegram_id = ? AND date(completed_at, '+5 hours') = ?
  `).get(telegramId, today);
}

function getUzTodayDateString() {
  return getUzDateOffset(0).toISOString().slice(0, 10);
}

function getUzYesterdayDateString() {
  return getUzDateOffset(-1).toISOString().slice(0, 10);
}

function getUzTwoDaysAgoDateString() {
  return getUzDateOffset(-2).toISOString().slice(0, 10);
}

function isGoldenHourUz() {
  const uzHour = getUzDateOffset(0).getUTCHours();
  return uzHour === 21; // 21:00 - 21:59 Tashkent time
}

function getWeeklyStats(telegramId) {
  const rows = db.prepare(`
    SELECT date(completed_at, '+5 hours') AS d, COALESCE(SUM(duration_minutes), 0) AS mins
    FROM sessions
    WHERE telegram_id = ? AND date(completed_at, '+5 hours') >= ?
    GROUP BY d
  `).all(telegramId, getUzDateOffset(-6).toISOString().slice(0, 10));

  const map = new Map(rows.map((r) => [r.d, r.mins]));
  const result = [];
  for (let i = -6; i <= 0; i++) {
    const dt = getUzDateOffset(i);
    const iso = dt.toISOString().slice(0, 10);
    result.push({
      date: iso,
      label: UZ_WEEKDAYS[dt.getUTCDay()],
      minutes: map.get(iso) || 0,
    });
  }
  return result;
}

function upsertUser(tgUser) {
  const existing = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(tgUser.id);
  const firstName = tgUser.first_name || 'Talaba';
  const username = tgUser.username || '';

  if (!existing) {
    db.prepare(`
      INSERT INTO users (telegram_id, first_name, username)
      VALUES (?, ?, ?)
    `).run(tgUser.id, firstName, username);
  } else {
    db.prepare(`
      UPDATE users SET first_name = ?, username = ? WHERE telegram_id = ?
    `).run(firstName, username, tgUser.id);
  }
  return db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(tgUser.id);
}

function safeJsonArray(str, fallback = []) {
  try {
    const parsed = JSON.parse(str || '[]');
    return Array.isArray(parsed) ? parsed : fallback;
  } catch (_) {
    return fallback;
  }
}

function formatUser(row) {
  if (!row) return null;
  return {
    telegram_id: row.telegram_id,
    first_name: row.first_name,
    username: row.username,
    points: row.points,
    total_minutes: row.total_minutes,
    sessions_completed: row.sessions_completed,
    streak_days: row.streak_days,
    last_study_date: row.last_study_date,
    active_frame: row.active_frame,
    active_badge: row.active_badge,
    unlocked_items: safeJsonArray(row.unlocked_items, ['frame_default', 'badge_none']),
    reminders_enabled: Boolean(row.reminders_enabled),
    daily_goal_minutes: row.daily_goal_minutes || 60,
    league: row.league || '',
    exam_name: row.exam_name || '',
    exam_date: row.exam_date || '',
    streak_freezes: row.streak_freezes || 0,
    bell_sound: row.bell_sound || 'chime',
    friends: safeJsonArray(row.friends, []),
    secret_badges: safeJsonArray(row.secret_badges, []),
  };
}

// ==========================================
// 2. TELEGRAM & ADMIN AUTH MIDDLEWARE
// ==========================================
function verifyTelegramInitData(initData) {
  if (!initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;

  params.delete('hash');
  const dataCheckString = Array.from(params.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const computedHex = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  const computedBuf = Buffer.from(computedHex, 'hex');
  const hashBuf = Buffer.from(hash, 'hex');
  if (computedBuf.length !== hashBuf.length || !crypto.timingSafeEqual(computedBuf, hashBuf)) return null;

  const authDate = Number(params.get('auth_date') || 0);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!authDate || Math.abs(nowSec - authDate) > 86400) return null;

  const userStr = params.get('user');
  if (!userStr) return null;
  try {
    return JSON.parse(userStr);
  } catch (_) {
    return null;
  }
}

function authMiddleware(req, res, next) {
  const initData = req.headers['x-telegram-init-data'] || '';
  if (BOT_TOKEN && initData) {
    const tgUser = verifyTelegramInitData(initData);
    if (tgUser) {
      req.tgUser = tgUser;
      return next();
    }
  }
  if (DEV_MODE) {
    req.tgUser = { id: 999999, first_name: 'Test Talaba', username: 'test_talaba' };
    return next();
  }
  return res.status(401).json({ error: 'Telegram autentifikatsiyasi muvaffaqiyatsiz' });
}

function adminMiddleware(req, res, next) {
  const key = req.headers['x-admin-key'] || '';
  if (ADMIN_KEY && key === ADMIN_KEY) return next();
  const initData = req.headers['x-telegram-init-data'] || '';
  if (BOT_TOKEN && initData) {
    const tgUser = verifyTelegramInitData(initData);
    if (tgUser && ADMIN_IDS.includes(Number(tgUser.id))) {
      req.tgUser = tgUser;
      return next();
    }
  }
  if (DEV_MODE) return next();
  return res.status(403).json({ error: 'Admin huquqi talab qilinadi' });
}

// ==========================================
// 3. EXPRESS APP & REST API
// ==========================================
const rateBuckets = new Map();
function rateLimit(keyPrefix, maxHits, windowMs) {
  return (req, res, next) => {
    const id = req.tgUser?.id || req.ip || 'anon';
    const key = `${keyPrefix}:${id}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key) || { count: 0, resetAt: now + windowMs };
    if (now > bucket.resetAt) {
      bucket.count = 0;
      bucket.resetAt = now + windowMs;
    }
    bucket.count += 1;
    rateBuckets.set(key, bucket);
    if (bucket.count > maxHits) {
      return res.status(429).json({ error: 'Juda ko‘p so‘rov yuborildi. Biroz kutib qayta urinib ko‘ring.' });
    }
    next();
  };
}

const app = express();
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/admin', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('/api/bootstrap', authMiddleware, (req, res) => {
  const user = formatUser(upsertUser(req.tgUser));
  const today = getUzTodayDateString();
  const startRoomId = (req.query.startRoom || '').trim();

  const todayStats = db.prepare(`
    SELECT COALESCE(SUM(duration_minutes), 0) AS minutes, COUNT(*) AS sessions
    FROM sessions
    WHERE telegram_id = ? AND date(completed_at, '+5 hours') = ?
  `).get(user.telegram_id, today);

  let joinedPrivateRoom = null;
  if (startRoomId.startsWith('rm_')) {
    const pRoom = db.prepare('SELECT id, name, creator_id FROM private_rooms WHERE id = ?').get(startRoomId);
    if (pRoom) {
      joinedPrivateRoom = {
        id: pRoom.id,
        name: pRoom.name,
        emoji: '🔒',
        desc: 'Shaxsiy xona (+20% jamoaviy bonus)',
        isPrivate: true,
      };
    }
  }

  res.json({
    user,
    todayStats,
    weeklyStats: getWeeklyStats(user.telegram_id),
    rooms: PUBLIC_ROOMS,
    leagues: LEAGUES,
    joinedPrivateRoom,
    shopItems: SHOP_ITEMS,
    botUsername: BOT_USERNAME,
    goldenHour: isGoldenHourUz(),
  });
});

app.post('/api/rooms/create', authMiddleware, (req, res) => {
  const rawName = String(req.body.name || '').trim().slice(0, 32);
  if (!rawName) return res.status(400).json({ error: 'Xona nomini kiriting' });

  const user = upsertUser(req.tgUser);
  const roomId = `rm_${crypto.randomBytes(3).toString('hex')}`;

  db.prepare(`
    INSERT INTO private_rooms (id, name, creator_id)
    VALUES (?, ?, ?)
  `).run(roomId, rawName, user.telegram_id);

  res.json({
    room: {
      id: roomId,
      name: rawName,
      emoji: '🔒',
      desc: 'Shaxsiy xona (+20% jamoaviy bonus)',
      isPrivate: true,
    },
    inviteUrl: `https://t.me/${BOT_USERNAME}?startapp=${roomId}`,
  });
});

app.get('/api/leaderboard', authMiddleware, (req, res) => {
  const period = req.query.period === 'today' ? 'today' : req.query.period === 'leagues' ? 'leagues' : 'all';
  const today = getUzTodayDateString();

  if (period === 'leagues') {
    const leagueRows = db.prepare(`
      SELECT league, COUNT(*) AS members, COALESCE(SUM(total_minutes), 0) AS minutes
      FROM users
      WHERE league != ''
      GROUP BY league
      ORDER BY minutes DESC
      LIMIT 20
    `).all();
    return res.json({ period, leaderboard: leagueRows });
  }

  let rows;
  if (period === 'today') {
    rows = db.prepare(`
      SELECT u.telegram_id, u.first_name, u.username, u.active_frame, u.active_badge, u.league,
             COALESCE(SUM(s.duration_minutes), 0) AS minutes
      FROM users u
      JOIN sessions s ON u.telegram_id = s.telegram_id
      WHERE date(s.completed_at, '+5 hours') = ?
      GROUP BY u.telegram_id
      ORDER BY minutes DESC
      LIMIT 30
    `).all(today);
  } else {
    rows = db.prepare(`
      SELECT telegram_id, first_name, username, active_frame, active_badge, league,
             total_minutes AS minutes, points, streak_days
      FROM users
      ORDER BY total_minutes DESC
      LIMIT 30
    `).all();
  }

  res.json({ period, leaderboard: rows });
});

app.get('/api/user/:id', authMiddleware, (req, res) => {
  const targetId = Number(req.params.id);
  const row = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(targetId);
  if (!row) return res.status(404).json({ error: 'Foydalanuvchi topilmadi' });
  const u = formatUser(row);
  res.json({
    profile: {
      telegram_id: u.telegram_id,
      first_name: u.first_name,
      total_minutes: u.total_minutes,
      sessions_completed: u.sessions_completed,
      streak_days: u.streak_days,
      active_frame: u.active_frame,
      active_badge: u.active_badge,
      league: u.league,
      secret_badges: u.secret_badges,
    },
  });
});

app.post('/api/friends/toggle', authMiddleware, (req, res) => {
  const friendId = Number(req.body.friendId);
  const user = formatUser(upsertUser(req.tgUser));
  if (!friendId || friendId === user.telegram_id) {
    return res.status(400).json({ error: 'Noto‘g‘ri do‘st ID' });
  }
  const exists = user.friends.includes(friendId);
  const nextFriends = exists
    ? user.friends.filter((id) => id !== friendId)
    : [...user.friends, friendId];

  db.prepare('UPDATE users SET friends = ? WHERE telegram_id = ?').run(JSON.stringify(nextFriends), user.telegram_id);
  const updated = formatUser(db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(user.telegram_id));
  res.json({ added: !exists, user: updated });
});

app.get('/api/wall', authMiddleware, (_req, res) => {
  const notes = db.prepare(`
    SELECT id, author_name, text, created_at
    FROM wall_notes
    ORDER BY id DESC
    LIMIT 15
  `).all();
  res.json({ notes });
});

app.post('/api/wall', authMiddleware, rateLimit('wall', 10, 300000), (req, res) => {
  const text = String(req.body.text || '').trim().slice(0, 120);
  if (!text) return res.status(400).json({ error: 'Matn kiriting' });
  const user = upsertUser(req.tgUser);
  db.prepare(`
    INSERT INTO wall_notes (telegram_id, author_name, text)
    VALUES (?, ?, ?)
  `).run(user.telegram_id, user.first_name, text);

  const notes = db.prepare(`
    SELECT id, author_name, text, created_at
    FROM wall_notes
    ORDER BY id DESC
    LIMIT 15
  `).all();
  res.json({ notes });
});

app.post('/api/session/complete', authMiddleware, (req, res) => {
  const { roomId, durationMinutes, studyTask } = req.body;
  const allowedDurations = [15, 25, 50];
  const mins = Number(durationMinutes);

  if (!allowedDurations.includes(mins)) {
    return res.status(400).json({ error: 'Noto‘g‘ri taymer davomiyligi' });
  }

  if (!DEV_MODE) {
    const lastSess = db.prepare(`
      SELECT strftime('%s', completed_at) AS ts FROM sessions WHERE telegram_id = ? ORDER BY id DESC LIMIT 1
    `).get(req.tgUser.id);
    if (lastSess && lastSess.ts) {
      const elapsedSec = Math.floor(Date.now() / 1000) - Number(lastSess.ts);
      const minRequiredSec = Math.floor(mins * 60 * 0.75);
      if (elapsedSec < minRequiredSec) {
        return res.status(429).json({ error: 'Sessiya hali tugamagan. Halol fokus qiling!' });
      }
    }
  }

  const cleanRoomId = String(roomId || 'quiet-library');
  const cleanTask = String(studyTask || '').trim().slice(0, 60);
  const user = formatUser(upsertUser(req.tgUser));

  const snapshot = buildRoomSnapshot();
  const roomParticipants = snapshot.roomsData[cleanRoomId] || [];
  const hasTeamBonus = roomParticipants.length >= 2;
  const goldenHour = isGoldenHourUz();

  let pointsEarned = mins * 2;
  if (hasTeamBonus) pointsEarned = Math.round(pointsEarned * 1.2);
  if (goldenHour) pointsEarned = pointsEarned * 2;

  const today = getUzTodayDateString();
  const yesterday = getUzYesterdayDateString();
  const twoDaysAgo = getUzTwoDaysAgoDateString();

  let newStreak = user.streak_days || 0;
  let freezesLeft = user.streak_freezes || 0;
  let usedFreeze = false;

  if (user.last_study_date === today) {
    newStreak = Math.max(1, newStreak);
  } else if (user.last_study_date === yesterday) {
    newStreak += 1;
  } else if (user.last_study_date === twoDaysAgo && freezesLeft > 0) {
    freezesLeft -= 1;
    newStreak += 1;
    usedFreeze = true;
  } else {
    newStreak = 1;
  }

  // Secret badges check (Tashkent time)
  const uzHour = getUzDateOffset(0).getUTCHours();
  const secretBadges = [...user.secret_badges];
  let newSecretBadge = null;
  if (uzHour >= 5 && uzHour < 8 && !secretBadges.includes('🌅 Tonggi Qush')) {
    secretBadges.push('🌅 Tonggi Qush');
    newSecretBadge = '🌅 Tonggi Qush';
  }
  if ((uzHour >= 23 || uzHour < 2) && !secretBadges.includes('🦉 Tungi Boyqush')) {
    secretBadges.push('🦉 Tungi Boyqush');
    newSecretBadge = '🦉 Tungi Boyqush';
  }

  db.exec('BEGIN');
  try {
    db.prepare(`
      INSERT INTO sessions (telegram_id, room_id, study_task, duration_minutes, points_earned)
      VALUES (?, ?, ?, ?, ?)
    `).run(user.telegram_id, cleanRoomId, cleanTask, mins, pointsEarned);

    db.prepare(`
      UPDATE users
      SET points = points + ?,
          total_minutes = total_minutes + ?,
          sessions_completed = sessions_completed + 1,
          streak_days = ?,
          streak_freezes = ?,
          last_study_date = ?,
          secret_badges = ?
      WHERE telegram_id = ?
    `).run(pointsEarned, mins, newStreak, freezesLeft, today, JSON.stringify(secretBadges), user.telegram_id);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updatedUser = formatUser(db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(user.telegram_id));
  const todayStats = db.prepare(`
    SELECT COALESCE(SUM(duration_minutes), 0) AS minutes, COUNT(*) AS sessions
    FROM sessions
    WHERE telegram_id = ? AND date(completed_at, '+5 hours') = ?
  `).get(user.telegram_id, today);

  res.json({
    pointsEarned,
    hasTeamBonus,
    goldenHour,
    usedFreeze,
    newSecretBadge,
    user: updatedUser,
    todayStats,
    weeklyStats: getWeeklyStats(user.telegram_id),
  });
});

app.post('/api/user/goal', authMiddleware, (req, res) => {
  const allowedGoals = [30, 60, 90, 120, 180];
  const mins = Number(req.body.minutes);
  if (!allowedGoals.includes(mins)) return res.status(400).json({ error: 'Noto‘g‘ri maqsad qiymati' });
  const user = upsertUser(req.tgUser);
  db.prepare('UPDATE users SET daily_goal_minutes = ? WHERE telegram_id = ?').run(mins, user.telegram_id);
  res.json({ user: formatUser(db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(user.telegram_id)) });
});

app.post('/api/user/exam', authMiddleware, (req, res) => {
  const examName = String(req.body.examName || '').trim().slice(0, 24);
  const examDate = String(req.body.examDate || '').trim().slice(0, 10);
  const user = upsertUser(req.tgUser);
  db.prepare('UPDATE users SET exam_name = ?, exam_date = ? WHERE telegram_id = ?').run(examName, examDate, user.telegram_id);
  res.json({ user: formatUser(db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(user.telegram_id)) });
});

app.post('/api/user/league', authMiddleware, (req, res) => {
  const league = String(req.body.league || '').trim().slice(0, 32);
  const user = upsertUser(req.tgUser);
  db.prepare('UPDATE users SET league = ? WHERE telegram_id = ?').run(league, user.telegram_id);
  res.json({ user: formatUser(db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(user.telegram_id)) });
});

app.post('/api/user/bell', authMiddleware, (req, res) => {
  const bell = ['chime', 'piano', 'gong'].includes(req.body.bellSound) ? req.body.bellSound : 'chime';
  const user = upsertUser(req.tgUser);
  db.prepare('UPDATE users SET bell_sound = ? WHERE telegram_id = ?').run(bell, user.telegram_id);
  res.json({ user: formatUser(db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(user.telegram_id)) });
});

app.post('/api/user/reminders', authMiddleware, (req, res) => {
  const enabled = req.body.enabled ? 1 : 0;
  const user = upsertUser(req.tgUser);
  db.prepare('UPDATE users SET reminders_enabled = ? WHERE telegram_id = ?').run(enabled, user.telegram_id);
  res.json({ user: formatUser(db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(user.telegram_id)) });
});

app.post('/api/shop/buy', authMiddleware, (req, res) => {
  const { itemId } = req.body;
  const item = SHOP_ITEMS.find((i) => i.id === itemId);
  if (!item) return res.status(404).json({ error: 'Mahsulot topilmadi' });

  const user = formatUser(upsertUser(req.tgUser));
  if (user.points < item.price) return res.status(400).json({ error: 'Ballar yetarli emas' });

  if (item.type === 'consumable' && item.key === 'freeze') {
    db.prepare(`
      UPDATE users SET points = points - ?, streak_freezes = streak_freezes + 1 WHERE telegram_id = ?
    `).run(item.price, user.telegram_id);
    return res.json({ user: formatUser(db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(user.telegram_id)) });
  }

  if (user.unlocked_items.includes(item.id)) {
    return res.status(400).json({ error: 'Bu bezak allaqachon sotib olingan' });
  }

  const nextUnlocked = [...user.unlocked_items, item.id];
  const frameVal = item.type === 'frame' ? item.key : user.active_frame;
  const badgeVal = item.type === 'badge' ? item.key : user.active_badge;

  db.prepare(`
    UPDATE users
    SET points = points - ?, unlocked_items = ?, active_frame = ?, active_badge = ?
    WHERE telegram_id = ?
  `).run(item.price, JSON.stringify(nextUnlocked), frameVal, badgeVal, user.telegram_id);

  res.json({ user: formatUser(db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(user.telegram_id)) });
});

app.post('/api/shop/equip', authMiddleware, (req, res) => {
  const { itemId } = req.body;
  const user = formatUser(upsertUser(req.tgUser));

  if (itemId === 'frame_default') {
    db.prepare('UPDATE users SET active_frame = ? WHERE telegram_id = ?').run('default', user.telegram_id);
  } else if (itemId === 'badge_none') {
    db.prepare('UPDATE users SET active_badge = ? WHERE telegram_id = ?').run('none', user.telegram_id);
  } else {
    const item = SHOP_ITEMS.find((i) => i.id === itemId);
    if (!item || !user.unlocked_items.includes(item.id)) {
      return res.status(400).json({ error: 'Bu bezak sizda ochilmagan' });

    }
    if (item.type === 'frame') {
      db.prepare('UPDATE users SET active_frame = ? WHERE telegram_id = ?').run(item.key, user.telegram_id);
    } else if (item.type === 'badge') {
      db.prepare('UPDATE users SET active_badge = ? WHERE telegram_id = ?').run(item.key, user.telegram_id);
    }
  }

  res.json({ user: formatUser(db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(user.telegram_id)) });
});

app.post('/api/certificate/send', authMiddleware, rateLimit('cert', 5, 60000), async (req, res) => {
  const { imageBase64 } = req.body || {};
  if (!imageBase64 || typeof imageBase64 !== 'string') {
    return res.status(400).json({ error: 'Sertifikat rasmi topilmadi.' });
  }
  const base64Data = imageBase64.replace(/^data:image\/png;base64,/, '');
  const buffer = Buffer.from(base64Data, 'base64');
  if (!buffer.length || buffer.length > 4 * 1024 * 1024) {
    return res.status(400).json({ error: 'Rasm hajmi noto‘g‘ri.' });
  }

  if (!bot) {
    return res.json({ ok: true, dev: true, botUsername: BOT_USERNAME });
  }

  const user = upsertUser(req.tgUser);
  const todayStats = getTodayStats(req.tgUser.id);
  try {
    await bot.sendPhoto(
      req.tgUser.id,
      buffer,
      {
        caption: `🎓 <b>${user.first_name}</b>, bugungi BirgaO‘qi sertifikatingiz!\n⏱ Bugun: <b>${todayStats.minutes} daqiqa</b> · 🔥 Streak: <b>${user.streak_days} kun</b>\n\nDo‘stlaringizni ham chaqiring: @${BOT_USERNAME}`,
        parse_mode: 'HTML',
      },
      { filename: 'birgaoqi-sertifikat.png', contentType: 'image/png' }
    );
    return res.json({ ok: true, botUsername: BOT_USERNAME });
  } catch (err) {
    console.error('Certificate send error:', err.message);
    return res.status(500).json({ error: 'Bot chatiga yuborib bo‘lmadi. Avval botda /start bosing.' });
  }
});

// ==========================================
// 3B. ADMIN PANEL API
// ==========================================
app.get('/api/admin/overview', adminMiddleware, (req, res) => {
  const today = getUzTodayDateString();
  const totals = db.prepare(`
    SELECT COUNT(*) AS totalUsers, COALESCE(SUM(total_minutes), 0) AS totalMinutes, COALESCE(SUM(sessions_completed), 0) AS totalSessions
    FROM users
  `).get();

  const todayActive = db.prepare(`
    SELECT COUNT(DISTINCT telegram_id) AS activeToday, COALESCE(SUM(duration_minutes), 0) AS todayMinutes
    FROM sessions
    WHERE date(completed_at, '+5 hours') = ?
  `).get(today);

  const recentSessions = db.prepare(`
    SELECT s.id, s.room_id, s.study_task, s.duration_minutes, s.points_earned, s.completed_at, u.first_name, u.username
    FROM sessions s JOIN users u ON s.telegram_id = u.telegram_id
    ORDER BY s.id DESC LIMIT 15
  `).all();

  const privateRooms = db.prepare('SELECT id, name, creator_id, created_at FROM private_rooms ORDER BY created_at DESC LIMIT 30').all();
  const snapshot = buildRoomSnapshot();
  const onlineCount = Object.values(snapshot.counts).reduce((a, b) => a + b, 0);

  res.json({ totals, todayActive, onlineCount, roomCounts: snapshot.counts, recentSessions, privateRooms });
});

app.get('/api/admin/users', adminMiddleware, (req, res) => {
  const q = String(req.query.q || '').trim();
  const like = `%${q}%`;
  const rows = q
    ? db.prepare(`SELECT telegram_id, first_name, username, points, total_minutes, sessions_completed, streak_days, created_at FROM users WHERE first_name LIKE ? OR username LIKE ? OR CAST(telegram_id AS TEXT) LIKE ? ORDER BY total_minutes DESC LIMIT 50`).all(like, like, like)
    : db.prepare(`SELECT telegram_id, first_name, username, points, total_minutes, sessions_completed, streak_days, created_at FROM users ORDER BY total_minutes DESC LIMIT 50`).all();
  res.json({ users: rows });
});

app.post('/api/admin/users/points', adminMiddleware, (req, res) => {
  const telegramId = Number(req.body.telegramId);
  const delta = Number(req.body.delta);
  if (!telegramId || Number.isNaN(delta)) return res.status(400).json({ error: 'Noto‘g‘ri ma’lumot' });
  db.prepare('UPDATE users SET points = MAX(0, points + ?) WHERE telegram_id = ?').run(delta, telegramId);
  res.json({ user: formatUser(db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(telegramId)) });
});

app.post('/api/admin/rooms/delete', adminMiddleware, (req, res) => {
  db.prepare('DELETE FROM private_rooms WHERE id = ?').run(String(req.body.roomId || ''));
  res.json({ ok: true });
});

app.use((err, _req, res, _next) => {
  console.error('Express error:', err.message);
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Yuborilgan rasm hajmi juda katta.' });
  }
  return res.status(err.status || 500).json({ error: err.message || 'Serverda ichki xatolik yuz berdi.' });
});

// ==========================================
// 4. WEBSOCKET (REAL-TIME STUDY ROOMS & CHEERS)
// ==========================================
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
const clients = new Map();

function buildRoomSnapshot() {
  const counts = {};
  const roomsData = {};
  for (const r of PUBLIC_ROOMS) { counts[r.id] = 0; roomsData[r.id] = []; }

  const seenUsers = new Map();
  for (const state of clients.values()) {
    if (!state || !state.roomId) continue;
    seenUsers.set(`${state.roomId}:${state.telegram_id}`, state);
  }

  for (const state of seenUsers.values()) {
    if (!roomsData[state.roomId]) { counts[state.roomId] = 0; roomsData[state.roomId] = []; }
    counts[state.roomId] += 1;
    roomsData[state.roomId].push({
      telegram_id: state.telegram_id,
      first_name: state.first_name,
      active_frame: state.active_frame,
      active_badge: state.active_badge,
      study_task: state.study_task || '',
      focusing: Boolean(state.focusing),
      endsAt: state.endsAt || null,
      durationMinutes: state.durationMinutes || 25,
    });
  }
  return { counts, roomsData };
}

function broadcastState() {
  const payload = JSON.stringify({ type: 'state_update', ...buildRoomSnapshot() });
  for (const ws of wss.clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(payload);
  }
}

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'state_update', ...buildRoomSnapshot() }));

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'presence' && msg.user) {
        let verifiedTgUser = null;
        if (BOT_TOKEN && msg.initData) {
          verifiedTgUser = verifyTelegramInitData(msg.initData);
          if (!verifiedTgUser) return;
        } else if (!DEV_MODE) {
          return;
        }
        const uid = verifiedTgUser ? verifiedTgUser.id : Number(msg.user.telegram_id);
        const dbUser = db.prepare('SELECT telegram_id, first_name, active_frame, active_badge FROM users WHERE telegram_id = ?').get(uid);
        clients.set(ws, {
          telegram_id: dbUser ? dbUser.telegram_id : uid,
          first_name: String((dbUser ? dbUser.first_name : msg.user.first_name) || 'Talaba').slice(0, 40),
          active_frame: dbUser ? dbUser.active_frame : (msg.user.active_frame || 'default'),
          active_badge: dbUser ? dbUser.active_badge : (msg.user.active_badge || 'none'),
          study_task: String(msg.studyTask || '').trim().slice(0, 60),
          roomId: String(msg.roomId || 'quiet-library').slice(0, 40),
          focusing: Boolean(msg.focusing),
          endsAt: msg.endsAt || null,
          durationMinutes: msg.durationMinutes || 25,
        });
        broadcastState();
      } else if (msg.type === 'cheer' && msg.toUserId && msg.emoji) {
        const sender = clients.get(ws);
        if (!sender || !['👏', '🔥', '💪'].includes(msg.emoji)) return;
        const payload = JSON.stringify({
          type: 'cheer_event',
          roomId: sender.roomId,
          toUserId: Number(msg.toUserId),
          fromName: sender.first_name,
          emoji: msg.emoji,
        });
        for (const clientWs of wss.clients) {
          if (clientWs.readyState === WebSocket.OPEN) clientWs.send(payload);
        }
      }
    } catch (_) {}
  });

  ws.on('close', () => {
    clients.delete(ws);
    broadcastState();
  });
});

// ==========================================
// 5. TELEGRAM BOT, TOP-15, BACKUP & REMINDERS
// ==========================================
let bot = null;

if (BOT_TOKEN) {
  bot = new TelegramBot(BOT_TOKEN, { polling: true });

  bot.onText(/\/start/, (msg) => {
    const user = upsertUser(msg.from);
    const welcomeText =
      `👋 Salom, <b>${user.first_name}</b>!\n\n` +
      `📚 <b>BirgaO‘qi</b> — yolg‘iz dars qilishga qiynaladiganlar uchun virtual kutubxona.\n\n` +
      `• Umumiy yoki shaxsiy xonalarga kiring va Pomodoro taymerini yoqing\n` +
      `• Jonli reytingda boshqalar bilan bellashing\n` +
      `• Har bir sessiya uchun ball yig‘ib, profilingizni bezang\n\n` +
      `Boshlash uchun pastdagi tugmani bosing 👇`;

    bot.sendMessage(msg.chat.id, welcomeText, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '📚 Xonaga kirish (Mini App)', web_app: { url: WEBAPP_URL } }],
          [
            { text: '📊 Statistikam', callback_data: 'my_stats' },
            { text: '🏆 TOP-15 Reyting', callback_data: 'top_users' },
          ],
        ],
      },
    });
  });

  bot.onText(/\/admin/, (msg) => {
    if (!ADMIN_IDS.includes(Number(msg.from.id))) {
      return bot.sendMessage(msg.chat.id, '⛔ Sizda admin huquqi yo‘q.');
    }
    const totals = db.prepare('SELECT COUNT(*) AS users, COALESCE(SUM(total_minutes), 0) AS mins FROM users').get();
    bot.sendMessage(
      msg.chat.id,
      `🛡 <b>BirgaO‘qi Admin Panel</b>\n\n👥 Foydalanuvchilar: <b>${totals.users}</b>\n⏱ Jami o‘qilgan: <b>${totals.mins} daqiqa</b>\n\nBazani yuklab olish uchun /backup yozing.`,
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: '⚙️ Admin Panelni ochish', web_app: { url: `${WEBAPP_URL}/admin` } }]],
        },
      }
    );
  });

  bot.onText(/\/backup/, async (msg) => {
    if (!ADMIN_IDS.includes(Number(msg.from.id))) return;
    try {
      await bot.sendDocument(msg.chat.id, DB_PATH, { caption: `💾 BirgaO‘qi DB backup (${getUzTodayDateString()})` });
    } catch (err) {
      bot.sendMessage(msg.chat.id, `❌ Backup xatosi: ${err.message}`);
    }
  });

  function sendUserStats(chatId, tgUser) {
    const user = formatUser(upsertUser(tgUser));
    const today = getUzTodayDateString();
    const todayRow = db.prepare(`
      SELECT COALESCE(SUM(duration_minutes), 0) AS minutes
      FROM sessions WHERE telegram_id = ? AND date(completed_at, '+5 hours') = ?
    `).get(user.telegram_id, today);

    const text =
      `📊 <b>Sizning natijalaringiz:</b>\n\n` +
      `⏱ Bugungi fokus: <b>${todayRow.minutes} / ${user.daily_goal_minutes} daqiqa</b>\n` +
      `📚 Umumiy o‘qish: <b>${user.total_minutes} daqiqa</b>\n` +
      `✅ Tugatilgan sessiyalar: <b>${user.sessions_completed} ta</b>\n` +
      `🔥 Streak: <b>${user.streak_days} kun</b> (❄️ ${user.streak_freezes} himoya)\n` +
      `🪙 Virtual ballar: <b>${user.points} ball</b>`;

    bot.sendMessage(chatId, text, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: '🚀 O‘qishni davom ettirish', web_app: { url: WEBAPP_URL } }]],
      },
    });
  }

  function sendLeaderboard(chatId) {
    const rows = db.prepare(`
      SELECT first_name, total_minutes, active_badge
      FROM users
      ORDER BY total_minutes DESC
      LIMIT 15
    `).all();

    if (!rows.length) {
      return bot.sendMessage(chatId, 'Hozircha reyting bo‘sh. Birinchi bo‘lib dars boshlang!');
    }

    const lines = rows.map((r, i) => {
      const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
      const badge = r.active_badge && r.active_badge !== 'none' ? ` ${r.active_badge}` : '';
      return `${medal} <b>${r.first_name}</b>${badge} — ${r.total_minutes} daqiqa`;
    });

    bot.sendMessage(chatId, `🏆 <b>TOP-15 Fokusdoshlar:</b>\n\n${lines.join('\n')}`, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: '📚 Xonaga qo‘shilish', web_app: { url: WEBAPP_URL } }]],
      },
    });
  }

  bot.onText(/\/stats/, (msg) => sendUserStats(msg.chat.id, msg.from));
  bot.onText(/\/profile/, (msg) => sendUserStats(msg.chat.id, msg.from));
  bot.onText(/\/top/, (msg) => sendLeaderboard(msg.chat.id));

  bot.on('callback_query', (query) => {
    bot.answerCallbackQuery(query.id).catch(() => {});
    if (query.data === 'my_stats') sendUserStats(query.message.chat.id, query.from);
    else if (query.data === 'top_users') sendLeaderboard(query.message.chat.id);
  });

  bot.on('polling_error', (err) => {
    console.error('Bot polling xatosi:', err.message);
  });

  setInterval(async () => {
    const uzNow = getUzDateOffset(0);
    const uzHour = uzNow.getUTCHours();
    if (uzHour < 20 || uzHour >= 22) return;

    const today = getUzTodayDateString();
    const atRiskUsers = db.prepare(`
      SELECT telegram_id, first_name, streak_days
      FROM users
      WHERE reminders_enabled = 1 AND streak_days > 0 AND last_study_date != ? AND last_reminded_date != ?
      LIMIT 50
    `).all(today, today);

    for (const u of atRiskUsers) {
      try {
        await bot.sendMessage(
          u.telegram_id,
          `🔥 <b>${u.first_name}</b>, ${u.streak_days} kunlik streakingiz kuyib ketmasin!\n\nBugun hali birorta ham fokus sessiyasi qilmadingiz. Hech bo‘lmasa 15 daqiqa birga o‘qib qo‘ying 👇`,
          {
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [[{ text: '⏱ 15 daqiqa boshlash', web_app: { url: WEBAPP_URL } }]],
            },
          }
        );
        db.prepare('UPDATE users SET last_reminded_date = ? WHERE telegram_id = ?').run(today, u.telegram_id);
      } catch (_) {}
    }
  }, 15 * 60 * 1000);
}

app.post('/api/admin/broadcast', adminMiddleware, async (req, res) => {
  const message = String(req.body.message || '').trim();
  if (!message) return res.status(400).json({ error: 'Xabar matnini kiriting' });
  if (!bot) return res.status(400).json({ error: 'Bot ulanmagan (BOT_TOKEN yo‘q)' });

  const users = db.prepare('SELECT telegram_id FROM users').all();
  let sent = 0;
  let failed = 0;

  for (const u of users) {
    try {
      await bot.sendMessage(u.telegram_id, message, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: '📚 Xonaga kirish', web_app: { url: WEBAPP_URL } }]] },
      });
      sent += 1;
    } catch (_) {
      failed += 1;
    }
    await new Promise((r) => setTimeout(r, 40));
  }

  res.json({ total: users.length, sent, failed });
});

server.listen(PORT, () => {
  console.log(`✅ BirgaO‘qi serveri http://localhost:${PORT} da ishga tushdi`);
});
