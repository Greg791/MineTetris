/* =====================================================================
 *  data_base.js — локальная «база данных» игроков MineTetris
 *
 *  Авторизация: EMAIL + пароль. У каждого игрока есть постоянный ID,
 *  который генерируется при регистрации и НЕ меняется при смене имени.
 *  Пароль хранится как SHA-256 хеш.
 *
 *  Структура пользователя (ключ в объекте = email в нижнем регистре):
 *  {
 *    id:        "STEEVE" | "STEEVE_2" | ...   // постоянный
 *    name:      "Steve",                      // можно менять
 *    email:     "steve@mine.ru",              // логин
 *    passHash:  "sha256...",
 *    records:   { easy:[], normal:[], hard:[], insane:[] },
 *    hardBest:  number,
 *    created:   number
 *  }
 * ===================================================================== */
(function (global) {
  'use strict';

  const KEY_USERS   = 'minetetris_users_v3';
  const KEY_SESSION = 'minetetris_session_v3';
  const KEY_OLD_USERS_V2   = 'minetetris_users_v2';
  const KEY_OLD_SESSION_V2 = 'minetetris_session_v2';

  const MAX_RECORDS = 1;
  const TOP_GLOBAL  = 10;

  const MODES = ['easy', 'normal', 'hard', 'insane'];
  const MODE_LABELS = {
    easy:   'ЛЕГКО',
    normal: 'НОРМАЛЬНО',
    hard:   'СЛОЖНО',
    insane: 'НЕВОЗМОЖНО'
  };

  const INSANE_UNLOCK_SCORE = 1000;
  const LEGACY_DEFAULT_PASSWORD = 'changeme';

  /* ---------- утилиты ---------- */
  function normalizeEmail(email) {
    return String(email || '').trim().toLowerCase();
  }

  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizeEmail(email));
  }

  function isValidName(name) {
    if (typeof name !== 'string') return false;
    const t = name.trim();
    return t.length >= 2 && t.length <= 16;
  }

  function isValidPassword(p) {
    return typeof p === 'string' && p.length >= 4 && p.length <= 64;
  }

  /* ID из имени: A-Z, 0-9, дефис, апперкейс. Если пусто — fallback. */
  function nameToIdBase(name) {
    let s = String(name || '')
      .toUpperCase()
      .replace(/[^A-Z0-9-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (s.length < 2) s = 'PLAYER';
    if (s.length > 24) s = s.slice(0, 24);
    return s;
  }

  function idTaken(id, users) {
    if (!users) users = loadUsers();
    for (const email in users) {
      if (!Object.prototype.hasOwnProperty.call(users, email)) continue;
      if (users[email] && users[email].id === id) return true;
    }
    return false;
  }

  function makeUniqueId(base, users) {
    let id = base;
    let n = 2;
    while (idTaken(id, users)) {
      id = base + '_' + n;
      n++;
      if (id.length > 32) {
        id = base.slice(0, 20) + '_' + Date.now().toString(36).toUpperCase();
        break;
      }
    }
    return id;
  }

  async function hashPassword(password) {
    const enc = new TextEncoder().encode(String(password));
    if (global.crypto && global.crypto.subtle) {
      try {
        const buf = await global.crypto.subtle.digest('SHA-256', enc);
        return Array.from(new Uint8Array(buf))
          .map(function (b) { return b.toString(16).padStart(2, '0'); })
          .join('');
      } catch (e) {}
    }
    let h = 0;
    for (let i = 0; i < enc.length; i++) h = ((h << 5) - h + enc[i]) | 0;
    return 'fallback_' + (h >>> 0).toString(16);
  }

  function emptyRecords() {
    return { easy: [], normal: [], hard: [], insane: [] };
  }

  /* ---------- хранилище ---------- */
  function loadUsers() {
    try {
      const raw = localStorage.getItem(KEY_USERS);
      const obj = raw ? JSON.parse(raw) : {};
      return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
    } catch (e) { return {}; }
  }

  function saveUsers(users) {
    try { localStorage.setItem(KEY_USERS, JSON.stringify(users)); }
    catch (e) {}
  }

  function getSession() {
    try { return localStorage.getItem(KEY_SESSION) || null; }
    catch (e) { return null; }
  }

  function setSession(email) {
    try {
      if (email) localStorage.setItem(KEY_SESSION, email);
      else localStorage.removeItem(KEY_SESSION);
    } catch (e) {}
  }

  /* ---------- миграция ---------- */
  function migrateUserRecord(u, email) {
    if (!u || typeof u !== 'object') {
      u = { name: '—', records: emptyRecords(), hardBest: 0, created: Date.now() };
    }

    if (Array.isArray(u.records)) {
      const flat = u.records.slice();
      let best = null;
      for (let i = 0; i < flat.length; i++) {
        if (!flat[i] || typeof flat[i].score !== 'number') continue;
        if (!best || flat[i].score > best.score) best = flat[i];
      }
      u.records = emptyRecords();
      u.records.easy = best ? [best] : [];
    }
    if (!u.records || typeof u.records !== 'object' || Array.isArray(u.records)) {
      u.records = emptyRecords();
    }
    for (let i = 0; i < MODES.length; i++) {
      const m = MODES[i];
      let arr = u.records[m];
      if (!Array.isArray(arr)) arr = [];
      let best = null;
      for (let j = 0; j < arr.length; j++) {
        const r = arr[j];
        if (!r || typeof r.score !== 'number') continue;
        if (!best || r.score > best.score) best = r;
      }
      u.records[m] = best ? [best] : [];
    }

    let hardBest = (typeof u.hardBest === 'number') ? u.hardBest : 0;
    const hardRec = u.records.hard[0];
    if (hardRec && hardRec.score > hardBest) hardBest = hardRec.score;
    u.hardBest = hardBest;

    if (typeof u.created !== 'number') u.created = Date.now();
    if (typeof u.name !== 'string' || !u.name) u.name = '—';

    if (typeof u.id !== 'string' || !u.id) {
      u.id = nameToIdBase(u.name || (email ? email.split('@')[0] : 'PLAYER'));
    }
    if (typeof u.email !== 'string' || !u.email) {
      u.email = normalizeEmail(email || '');
    }

    return u;
  }

  function migrateFromV2() {
    let oldUsers = null;
    try {
      const raw = localStorage.getItem(KEY_OLD_USERS_V2);
      oldUsers = raw ? JSON.parse(raw) : null;
    } catch (e) { oldUsers = null; }
    if (!oldUsers || typeof oldUsers !== 'object') return;

    const users = loadUsers();
    let changed = false;

    for (const oldId in oldUsers) {
      if (!Object.prototype.hasOwnProperty.call(oldUsers, oldId)) continue;
      const old = oldUsers[oldId];
      if (!old) continue;

      const email = normalizeEmail(oldId + '@local');
      if (users[email]) continue;

      const migrated = migrateUserRecord({
        name: old.name || '—',
        records: old.records || emptyRecords(),
        hardBest: old.hardBest || 0,
        created: old.created || Date.now()
      }, email);

      migrated.id = String(oldId).toUpperCase();
      migrated.email = email;

      if (old.passHash) {
        migrated.passHash = old.passHash;
      } else if (old.legacyPassword) {
        migrated.legacyPassword = old.legacyPassword;
      } else {
        migrated.legacyPassword = LEGACY_DEFAULT_PASSWORD;
      }

      users[email] = migrated;
      changed = true;
    }
    if (changed) saveUsers(users);

    try {
      const oldSession = localStorage.getItem(KEY_OLD_SESSION_V2);
      if (oldSession && !getSession()) {
        const oldIdUpper = String(oldSession).toUpperCase();
        for (const email in users) {
          if (users[email] && users[email].id === oldIdUpper) {
            setSession(email);
            break;
          }
        }
      }
    } catch (e) {}
  }

  function migrateAll() {
    migrateFromV2();
    const users = loadUsers();
    let changed = false;
    for (const email in users) {
      if (!Object.prototype.hasOwnProperty.call(users, email)) continue;
      const before = JSON.stringify(users[email]);
      users[email] = migrateUserRecord(users[email], email);
      if (JSON.stringify(users[email]) !== before) changed = true;
    }
    if (changed) saveUsers(users);
  }

  /* ---------- поиск ---------- */
  function findUser(email) {
    const key = normalizeEmail(email);
    if (!key) return null;
    const users = loadUsers();
    const u = users[key];
    if (!u) return null;

    const recs = (u.records && typeof u.records === 'object' && !Array.isArray(u.records))
      ? u.records : emptyRecords();

    return {
      email: key,
      id: u.id,
      name: u.name,
      hardBest: typeof u.hardBest === 'number' ? u.hardBest : 0,
      records: {
        easy:   Array.isArray(recs.easy)   ? recs.easy.slice()   : [],
        normal: Array.isArray(recs.normal) ? recs.normal.slice() : [],
        hard:   Array.isArray(recs.hard)   ? recs.hard.slice()   : [],
        insane: Array.isArray(recs.insane) ? recs.insane.slice() : []
      }
    };
  }

  function emailExists(email) {
    const key = normalizeEmail(email);
    if (!key) return false;
    return !!loadUsers()[key];
  }

  /* ---------- регистрация ---------- */
  async function register(email, name, password) {
    const emailKey = normalizeEmail(email);
    if (!isValidEmail(emailKey)) return { ok: false, error: 'Некорректный email' };
    if (!isValidName(name))      return { ok: false, error: 'Имя — от 2 до 16 символов' };
    if (!isValidPassword(password)) return { ok: false, error: 'Пароль — от 4 до 64 символов' };

    const users = loadUsers();
    if (users[emailKey]) return { ok: false, error: 'Игрок с таким email уже существует' };

    const baseId = nameToIdBase(name);
    const id = makeUniqueId(baseId, users);
    const passHash = await hashPassword(password);

    users[emailKey] = {
      id: id,
      name: name.trim(),
      email: emailKey,
      passHash: passHash,
      records: emptyRecords(),
      hardBest: 0,
      created: Date.now()
    };
    saveUsers(users);
    setSession(emailKey);

    return {
      ok: true,
      user: { email: emailKey, id: id, name: users[emailKey].name }
    };
  }

  /* ---------- вход ---------- */
  async function login(email, password) {
    const emailKey = normalizeEmail(email);
    if (!isValidEmail(emailKey)) return { ok: false, error: 'Некорректный email' };
    if (typeof password !== 'string' || !password) return { ok: false, error: 'Введите пароль' };

    const users = loadUsers();
    if (!users[emailKey]) return { ok: false, error: 'Игрок с таким email не найден' };

    users[emailKey] = migrateUserRecord(users[emailKey], emailKey);
    const u = users[emailKey];

    let passHash = u.passHash;

    if (!passHash && u.legacyPassword) {
      if (String(password) !== String(u.legacyPassword)) {
        return { ok: false, error: 'Неверный пароль' };
      }
      passHash = await hashPassword(password);
      u.passHash = passHash;
      delete u.legacyPassword;
      saveUsers(users);
    } else {
      const tryHash = await hashPassword(password);
      if (tryHash !== passHash) return { ok: false, error: 'Неверный пароль' };
    }

    saveUsers(users);
    setSession(emailKey);
    return { ok: true, user: { email: emailKey, id: u.id, name: u.name } };
  }

  function logout() { setSession(null); }

  /* ---------- смена имени / пароля ---------- */
  function changeName(email, newName) {
    const key = normalizeEmail(email);
    if (!key) return { ok: false, error: 'Нет сессии' };
    if (!isValidName(newName)) return { ok: false, error: 'Имя — от 2 до 16 символов' };

    const users = loadUsers();
    if (!users[key]) return { ok: false, error: 'Аккаунт не найден' };
    users[key] = migrateUserRecord(users[key], key);
    users[key].name = newName.trim();
    saveUsers(users);
    return { ok: true, name: users[key].name, id: users[key].id };
  }

  async function changePassword(email, oldPassword, newPassword) {
    const key = normalizeEmail(email);
    if (!key) return { ok: false, error: 'Нет сессии' };
    if (!isValidPassword(newPassword)) return { ok: false, error: 'Новый пароль — от 4 до 64 символов' };

    const users = loadUsers();
    if (!users[key]) return { ok: false, error: 'Аккаунт не найден' };
    users[key] = migrateUserRecord(users[key], key);
    const u = users[key];

    if (u.passHash) {
      const oldHash = await hashPassword(oldPassword || '');
      if (oldHash !== u.passHash) return { ok: false, error: 'Текущий пароль неверный' };
    } else if (u.legacyPassword) {
      if (String(oldPassword) !== String(u.legacyPassword)) {
        return { ok: false, error: 'Текущий пароль неверный' };
      }
      delete u.legacyPassword;
    }

    u.passHash = await hashPassword(newPassword);
    saveUsers(users);
    return { ok: true };
  }

  /* ---------- рекорды ---------- */
  function getRecords(email, mode) {
    if (!email) return [];
    if (MODES.indexOf(mode) === -1) mode = 'easy';
    const users = loadUsers();
    const u = users[normalizeEmail(email)];
    if (!u) return [];
    const recs = u.records;
    if (!recs || typeof recs !== 'object' || Array.isArray(recs)) return [];
    return Array.isArray(recs[mode]) ? recs[mode].slice() : [];
  }

  function getBest(email, mode) {
    const recs = getRecords(email, mode);
    return recs.length > 0 ? recs[0].score : 0;
  }

  function getBestAnyMode(email) {
    if (!email) return 0;
    let best = 0;
    for (let i = 0; i < MODES.length; i++) {
      const b = getBest(email, MODES[i]);
      if (b > best) best = b;
    }
    return best;
  }

  function getLeaderboard(mode, currentEmail) {
    if (MODES.indexOf(mode) === -1) mode = 'easy';
    const users = loadUsers();
    const myEmail = normalizeEmail(currentEmail || '');
    const rows = [];

    for (const email in users) {
      if (!Object.prototype.hasOwnProperty.call(users, email)) continue;
      const u = users[email];
      if (!u) continue;
      const recs = u.records;
      if (!recs || typeof recs !== 'object' || Array.isArray(recs)) continue;
      const arr = recs[mode];
      if (!Array.isArray(arr) || arr.length === 0) continue;

      let best = null;
      for (let i = 0; i < arr.length; i++) {
        const r = arr[i];
        if (!r || typeof r.score !== 'number') continue;
        if (!best || r.score > best.score) best = r;
      }
      if (!best) continue;

      rows.push({
        email: email,
        id: u.id || '—',
        name: u.name || '—',
        score: best.score,
        date: best.date || 0,
        isMe: (email === myEmail)
      });
    }

    rows.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return a.date - b.date;
    });

    return rows.slice(0, TOP_GLOBAL);
  }

  function saveRecord(email, mode, value) {
    const noop = {
      saved: false, updated: false, unlockedInsane: false,
      hardBest: 0, previousBest: 0
    };
    if (!email) return noop;
    if (MODES.indexOf(mode) === -1) mode = 'easy';

    const v = Number(value);
    if (!isFinite(v) || v <= 0) return noop;

    const users = loadUsers();
    const key = normalizeEmail(email);
    if (!users[key]) return noop;

    users[key] = migrateUserRecord(users[key], key);

    const arr = users[key].records[mode];
    const prev = arr.length > 0 ? arr[0].score : 0;

    let updated = false;
    if (v > prev) {
      users[key].records[mode] = [{ score: v, date: Date.now() }];
      updated = true;
    }

    let unlockedInsane = false;
    if (mode === 'hard') {
      const current = users[key].hardBest || 0;
      if (v > current) users[key].hardBest = v;
      if (users[key].hardBest >= INSANE_UNLOCK_SCORE) unlockedInsane = true;
    }

    saveUsers(users);

    return {
      saved: true,
      updated: updated,
      unlockedInsane: unlockedInsane,
      hardBest: users[key].hardBest || 0,
      previousBest: prev
    };
  }

  function getHardBest(email) {
    if (!email) return 0;
    const users = loadUsers();
    const u = users[normalizeEmail(email)];
    if (!u) return 0;
    let hb = (typeof u.hardBest === 'number') ? u.hardBest : 0;
    const recs = u.records && u.records.hard;
    if (Array.isArray(recs) && recs[0] && typeof recs[0].score === 'number') {
      if (recs[0].score > hb) hb = recs[0].score;
    }
    return hb;
  }

  function isInsaneUnlocked(email) {
    return getHardBest(email) >= INSANE_UNLOCK_SCORE;
  }

  /* ---------- экспорт ---------- */
  migrateAll();

  global.DB = {
    KEYS: { USERS: KEY_USERS, SESSION: KEY_SESSION },
    MAX_RECORDS: MAX_RECORDS,
    TOP_GLOBAL: TOP_GLOBAL,
    MODES: MODES.slice(),
    MODE_LABELS: Object.assign({}, MODE_LABELS),
    INSANE_UNLOCK_SCORE: INSANE_UNLOCK_SCORE,
    LEGACY_DEFAULT_PASSWORD: LEGACY_DEFAULT_PASSWORD,

    normalizeEmail: normalizeEmail,
    isValidEmail: isValidEmail,
    isValidName: isValidName,
    isValidPassword: isValidPassword,
    nameToIdBase: nameToIdBase,

    login: login,
    register: register,
    logout: logout,
    getSession: getSession,
    findUser: findUser,
    emailExists: emailExists,

    changeName: changeName,
    changePassword: changePassword,

    getRecords: getRecords,
    getBest: getBest,
    getBestAnyMode: getBestAnyMode,
    saveRecord: saveRecord,
    getLeaderboard: getLeaderboard,

    getHardBest: getHardBest,
    isInsaneUnlocked: isInsaneUnlocked
  };

})(window);