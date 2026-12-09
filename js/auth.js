/* ==========================================================================
   js/auth.js — accounts + per-user data
   * When js/config.js provides a Supabase URL and anon key, accounts, profiles
     and all user data (readings, predictions, payments) are stored in Supabase
     (Postgres + Auth) so they work across devices.
   * When Supabase is not configured, the app falls back to the previous
     browser-local storage so the site keeps working.
   ========================================================================== */
(function () {
  "use strict";
  window.VP = window.VP || {};

  /* ----------------------------- Supabase client ----------------------------- */
  var CFG = window.VP_CONFIG || {};
  var SUPABASE_URL = CFG.supabaseUrl || window.SUPABASE_URL || "";
  var SUPABASE_ANON_KEY = CFG.supabaseAnonKey || window.SUPABASE_ANON_KEY || "";

  var client = null;
  if (window.supabase && SUPABASE_URL && SUPABASE_ANON_KEY) {
    try { client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY); }
    catch (e) { client = null; }
  }
  var supabaseEnabled = !!client;

  /* ----------------------------- localStorage fallback ----------------------- */
  var USERS_KEY = "voltpredict.users.v1";
  var SESSION_KEY = "voltpredict.session.v1";
  var DATA_PREFIX = "voltpredict.data.v1.";
  var ITERATIONS = 150000;
  var SESSION_TTL_MS = 12 * 60 * 60 * 1000;
  var MAX_ATTEMPTS = 5;
  var LOCK_MS = 60 * 1000;

  var memory = {};
  var attempts = {};

  function hasLocalStorage() {
    try {
      var k = "__vp_probe__";
      window.localStorage.setItem(k, "1");
      window.localStorage.removeItem(k);
      return true;
    } catch (e) { return false; }
  }
  var persistent = hasLocalStorage();

  function rawGet(key) {
    if (persistent) { try { return window.localStorage.getItem(key); } catch (e) {} }
    return Object.prototype.hasOwnProperty.call(memory, key) ? memory[key] : null;
  }
  function rawSet(key, value) {
    if (persistent) { try { window.localStorage.setItem(key, value); return true; } catch (e) {} }
    memory[key] = value;
    return false;
  }
  function rawRemove(key) {
    if (persistent) { try { window.localStorage.removeItem(key); } catch (e) {} }
    delete memory[key];
  }
  function readJSON(key, fallback) {
    var raw = rawGet(key);
    if (!raw) return fallback;
    try { var parsed = JSON.parse(raw); return parsed == null ? fallback : parsed; }
    catch (e) { return fallback; }
  }
  function writeJSON(key, value) { return rawSet(key, JSON.stringify(value)); }

  function bytesToHex(bytes) {
    var out = "";
    for (var i = 0; i < bytes.length; i++) out += ("0" + bytes[i].toString(16)).slice(-2);
    return out;
  }
  function hexToBytes(hex) {
    var out = new Uint8Array(hex.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }
  function randomHex(size) {
    var bytes = new Uint8Array(size);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (var i = 0; i < size; i++) bytes[i] = Math.floor(Math.random() * 256);
    return bytesToHex(bytes);
  }
  function fallbackHash(password, saltHex, rounds) {
    var input = saltHex + "|" + password;
    var h1 = 0x811c9dc5, h2 = 0x1000193, i, j;
    for (i = 0; i < rounds; i++) {
      for (j = 0; j < input.length; j++) {
        h1 ^= input.charCodeAt(j);
        h1 = Math.imul(h1, 16777619) >>> 0;
        h2 = (h2 + h1) >>> 0;
        h2 = Math.imul(h2, 2654435761) >>> 0;
      }
      input = h1.toString(16) + h2.toString(16) + saltHex;
    }
    return (h1.toString(16) + h2.toString(16) + input.length.toString(16)).padStart(24, "0");
  }
  function derive(password, saltHex, iterations, algo) {
    var subtle = window.crypto && window.crypto.subtle;
    if (algo === "fallback-v1" || !subtle) {
      return Promise.resolve({ hash: fallbackHash(password, saltHex, algo === "fallback-v1" ? 20000 : iterations), algo: "fallback-v1" });
    }
    var enc = new TextEncoder();
    return subtle.importKey("raw", enc.encode(password), { name: "PBKDF2" }, false, ["deriveBits"])
      .then(function (key) {
        return subtle.deriveBits({ name: "PBKDF2", salt: hexToBytes(saltHex), iterations: iterations, hash: "SHA-256" }, key, 256);
      })
      .then(function (bits) { return { hash: bytesToHex(new Uint8Array(bits)), algo: "pbkdf2-sha256" }; })
      .catch(function () { return { hash: fallbackHash(password, saltHex, iterations), algo: "fallback-v1" }; });
  }
  function safeEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
    var diff = 0;
    for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }
  function loadUsers() {
    var list = readJSON(USERS_KEY, []);
    return Array.isArray(list) ? list : [];
  }
  function saveUsers(list) { return writeJSON(USERS_KEY, list); }
  function normalizeEmail(email) { return String(email || "").trim().toLowerCase(); }
  function uid() { return "u_" + Date.now().toString(36) + "_" + randomHex(4); }
  function makeConsumerNumber() { return "TN" + String(Math.floor(100000000 + Math.random() * 899999999)); }
  function upsertUser(record) {
    var list = loadUsers();
    var at = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === record.id || normalizeEmail(list[i].email) === normalizeEmail(record.email)) { at = i; break; }
    }
    if (at >= 0) list[at] = record; else list.push(record);
    if (!saveUsers(list)) throw new Error("This browser blocked local storage, so the account could not be saved.");
    if (!findUser(loadUsers(), record.email)) {
      throw new Error("This browser did not keep the new account — storage is full, blocked, or cleared when the page reloads.");
    }
    return record;
  }
  function findUser(users, email) {
    var target = normalizeEmail(email);
    for (var i = 0; i < users.length; i++) if (normalizeEmail(users[i].email) === target) return users[i];
    return null;
  }
  function validateEmail(email) { return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(String(email || "").trim()); }

  function localCurrentUser() {
    var s = readJSON(SESSION_KEY, null);
    if (!s || !s.userId || !s.expiresAt) return null;
    if (Date.now() > s.expiresAt) { rawRemove(SESSION_KEY); return null; }
    var user = loadUsers().filter(function (u) { return u.id === s.userId; })[0];
    return user ? localPublicUser(user) : null;
  }
  function localPublicUser(user) {
    if (!user) return null;
    return { id: user.id, email: user.email, name: user.name, city: user.city, occupants: user.occupants, tariff: user.tariff, consumerNumber: user.consumerNumber || null, createdAt: user.createdAt, lastLoginAt: user.lastLoginAt };
  }
  function localRegister(input) {
    var name = String(input.name || "").trim();
    var email = normalizeEmail(input.email);
    var password = String(input.password || "");
    var city = String(input.city || "").trim() || "Bengaluru";
    var occupants = parseInt(input.occupants, 10);
    var tariff = ["domestic", "commercial", "industrial"].indexOf(input.tariff) >= 0 ? input.tariff : "domestic";
    if (name.length < 2) return Promise.reject(new Error("Please enter your full name."));
    if (!validateEmail(email)) return Promise.reject(new Error("That email address does not look valid."));
    if (password.length < 8) return Promise.reject(new Error("Choose a password with at least 8 characters."));
    if (!isFinite(occupants) || occupants < 1 || occupants > 30) occupants = 4;
    var users = loadUsers();
    if (findUser(users, email)) return Promise.reject(new Error("An account with this email already exists. Try signing in."));
    var salt = randomHex(16);
    var createdAt = new Date().toISOString();
    return derive(password, salt, ITERATIONS).then(function (result) {
      var user = { id: uid(), email: email, name: name, city: city, occupants: occupants, tariff: tariff, consumerNumber: makeConsumerNumber(), salt: salt, hash: result.hash, algo: result.algo, iterations: result.algo === "fallback-v1" ? 20000 : ITERATIONS, createdAt: createdAt, lastLoginAt: createdAt };
      upsertUser(user);
      writeJSON(SESSION_KEY, { userId: user.id, issuedAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS });
      return localPublicUser(user);
    });
  }
  function localLogin(email, password) {
    var target = normalizeEmail(email);
    var guard = attempts[target];
    if (guard && guard.until && Date.now() < guard.until) {
      var secs = Math.ceil((guard.until - Date.now()) / 1000);
      return Promise.reject(new Error("Too many failed attempts. Try again in " + secs + "s."));
    }
    var users = loadUsers();
    var user = findUser(users, target);
    if (!user) {
      bump(target);
      var saved = users.map(function (u) { return u.email; });
      var hint = saved.length ? " Accounts saved in this browser: " + saved.slice(0, 5).join(", ") + (saved.length > 5 ? ", …" : "") + "." : " No account is saved in this browser.";
      return Promise.reject(new Error("No account found for " + target + "." + hint));
    }
    return derive(String(password || ""), user.salt, user.iterations || ITERATIONS, user.algo).then(function (result) {
      if (!safeEqual(result.hash, user.hash)) { bump(target); return Promise.reject(new Error("Incorrect password. Please try again.")); }
      delete attempts[target];
      user.lastLoginAt = new Date().toISOString();
      saveUsers(users);
      writeJSON(SESSION_KEY, { userId: user.id, issuedAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS });
      return localPublicUser(user);
    });
  }
  function bump(email) {
    var entry = attempts[email] || { count: 0, until: 0 };
    entry.count += 1;
    if (entry.count >= MAX_ATTEMPTS) { entry.until = Date.now() + LOCK_MS; entry.count = 0; }
    attempts[email] = entry;
  }
  function localLoginDemo() {
    return localEnsureDemoAccount().then(function () { return localLogin("admin@voltpredict.in", "Demo@1234"); });
  }
  function localLogout() { rawRemove(SESSION_KEY); }
  function localUpdateUser(patch) {
    var user = localCurrentUser();
    if (!user) return Promise.reject(new Error("Your session has expired. Please sign in again."));
    var users = loadUsers();
    var record = users.filter(function (u) { return u.id === user.id; })[0];
    if (!record) return Promise.reject(new Error("Account not found."));
    if (patch.name != null) { var name = String(patch.name).trim(); if (name.length < 2) return Promise.reject(new Error("Please enter your full name.")); record.name = name; }
    if (patch.city != null) record.city = String(patch.city).trim() || record.city;
    if (patch.occupants != null) { var occ = parseInt(patch.occupants, 10); if (isFinite(occ) && occ >= 1 && occ <= 30) record.occupants = occ; }
    if (patch.tariff != null && ["domestic", "commercial", "industrial"].indexOf(patch.tariff) >= 0) record.tariff = patch.tariff;
    saveUsers(users);
    return Promise.resolve(localPublicUser(record));
  }
  function localDataKey(userId) { return DATA_PREFIX + userId; }
  function localGetUserData() {
    var user = localCurrentUser();
    if (!user) return { readings: [], predictions: [], payments: [] };
    var data = readJSON(localDataKey(user.id), null);
    if (!data || typeof data !== "object") return { readings: [], predictions: [], payments: [] };
    return { readings: Array.isArray(data.readings) ? data.readings : [], predictions: Array.isArray(data.predictions) ? data.predictions : [], payments: Array.isArray(data.payments) ? data.payments : [] };
  }
  function localSaveUserData(data) {
    var user = localCurrentUser();
    if (!user) return false;
    return writeJSON(localDataKey(user.id), { readings: data.readings || [], predictions: data.predictions || [], payments: data.payments || [], updatedAt: new Date().toISOString() });
  }
  function localCountUsers() { return loadUsers().length; }
  function localEnsureDemoAccount() {
    var users = loadUsers();
    if (findUser(users, "admin@voltpredict.in")) return Promise.resolve();
    var salt = randomHex(16);
    return derive("Demo@1234", salt, ITERATIONS).then(function (result) {
      if (findUser(loadUsers(), "admin@voltpredict.in")) return;
      try { upsertUser({ id: uid(), email: "admin@voltpredict.in", name: "Demo Examiner", city: "Bengaluru", occupants: 4, tariff: "domestic", consumerNumber: "TN402718365", salt: salt, hash: result.hash, algo: result.algo, iterations: result.algo === "fallback-v1" ? 20000 : ITERATIONS, createdAt: new Date().toISOString(), lastLoginAt: null }); }
      catch (e) {}
    });
  }
  function localIsPersistent() { return persistent; }

  /* ----------------------------- Supabase path ------------------------------- */
  var sbUserCache = null;
  var sbProfileCache = null;

  function publicUserFromSb(u, p) {
    p = p || {};
    return {
      id: u.id,
      email: u.email,
      name: p.name || (u.user_metadata && u.user_metadata.name) || u.email,
      city: p.city || "Bengaluru",
      occupants: p.occupants || 4,
      tariff: p.tariff || "domestic",
      consumerNumber: p.consumer_number || (u.user_metadata && u.user_metadata.consumer_number) || null,
      createdAt: u.created_at,
      lastLoginAt: u.last_sign_in_at
    };
  }

  function fetchProfile(userId) {
    return client.from("profiles").select("*").eq("id", userId).maybeSingle()
      .then(function (res) { if (res.error) return null; return res.data; });
  }
  function ensureProfile(user) {
    return fetchProfile(user.id).then(function (p) {
      if (p) { sbProfileCache = p; return p; }
      var rec = {
        id: user.id,
        email: user.email,
        name: (user.user_metadata && user.user_metadata.name) || user.email,
        city: "Bengaluru",
        occupants: 4,
        tariff: "domestic",
        consumer_number: "TN" + String(Math.floor(100000000 + Math.random() * 899999999))
      };
      return client.from("profiles").upsert(rec).then(function () { sbProfileCache = rec; return rec; });
    });
  }

  function sbRegister(input) {
    var name = String(input.name || "").trim();
    var email = normalizeEmail(input.email);
    var password = String(input.password || "");
    var city = String(input.city || "").trim() || "Bengaluru";
    var occupants = parseInt(input.occupants, 10);
    var tariff = ["domestic", "commercial", "industrial"].indexOf(input.tariff) >= 0 ? input.tariff : "domestic";
    if (name.length < 2) return Promise.reject(new Error("Please enter your full name."));
    if (!validateEmail(email)) return Promise.reject(new Error("That email address does not look valid."));
    if (password.length < 8) return Promise.reject(new Error("Choose a password with at least 8 characters."));
    if (!isFinite(occupants) || occupants < 1 || occupants > 30) occupants = 4;

    return client.auth.signUp({ email: email, password: password, options: { data: { name: name } } })
      .then(function (res) {
        if (res.error) throw res.error;
        var user = res.data.user;
        if (!user) throw new Error("Check your email to confirm the account, then sign in.");
        return ensureProfile(user).then(function (p) {
          if (p && (city || occupants || tariff)) {
            var patch = { city: city, occupants: occupants, tariff: tariff };
            client.from("profiles").update(patch).eq("id", user.id).then(function () {});
            Object.assign(p, patch);
          }
          sbUserCache = user;
          sbProfileCache = p;
          client.from("user_data").upsert({ user_id: user.id, data: { readings: [], predictions: [], payments: [] } }).then(function () {});
          return publicUserFromSb(user, p);
        });
      });
  }

  function sbLogin(email, password) {
    return client.auth.signInWithPassword({ email: normalizeEmail(email), password: String(password || "") })
      .then(function (res) {
        if (res.error) throw res.error;
        var user = res.data.user;
        sbUserCache = user;
        return ensureProfile(user).then(function (p) { sbProfileCache = p; return publicUserFromSb(user, p); });
      });
  }

  function sbLoginDemo() {
    return sbLogin("admin@voltpredict.in", "Demo@1234").catch(function () {
      return sbRegister({ name: "Demo Examiner", email: "admin@voltpredict.in", city: "Bengaluru", occupants: 4, tariff: "domestic", password: "Demo@1234" })
        .then(function () { return sbLogin("admin@voltpredict.in", "Demo@1234"); });
    });
  }

  function sbLogout() {
    sbUserCache = null; sbProfileCache = null;
    try { client.auth.signOut(); } catch (e) {}
  }

  function sbUpdateUser(patch) {
    var user = sbCurrentUser();
    if (!user) return Promise.reject(new Error("Your session has expired. Please sign in again."));
    var updates = {};
    if (patch.name != null) { var name = String(patch.name).trim(); if (name.length < 2) return Promise.reject(new Error("Please enter your full name.")); updates.name = name; }
    if (patch.city != null) updates.city = String(patch.city).trim() || sbProfileCache.city;
    if (patch.occupants != null) { var occ = parseInt(patch.occupants, 10); if (isFinite(occ) && occ >= 1 && occ <= 30) updates.occupants = occ; }
    if (patch.tariff != null && ["domestic", "commercial", "industrial"].indexOf(patch.tariff) >= 0) updates.tariff = patch.tariff;
    return client.from("profiles").update(updates).eq("id", user.id).then(function (res) {
      if (res.error) throw res.error;
      if (sbProfileCache) Object.assign(sbProfileCache, updates);
      var u = sbUserCache;
      return publicUserFromSb(u, sbProfileCache);
    });
  }

  function sbCurrentUser() {
    return sbUserCache ? publicUserFromSb(sbUserCache, sbProfileCache) : null;
  }

  function sbGetUserData() {
    if (!sbUserCache) return Promise.resolve({ readings: [], predictions: [], payments: [] });
    return client.from("user_data").select("data").eq("user_id", sbUserCache.id).maybeSingle()
      .then(function (res) {
        if (res.error) return { readings: [], predictions: [], payments: [] };
        var data = (res.data && res.data.data) || {};
        return { readings: Array.isArray(data.readings) ? data.readings : [], predictions: Array.isArray(data.predictions) ? data.predictions : [], payments: Array.isArray(data.payments) ? data.payments : [] };
      });
  }

  function sbSaveUserData(data) {
    if (!sbUserCache) return false;
    client.from("user_data").upsert({ user_id: sbUserCache.id, data: { readings: data.readings || [], predictions: data.predictions || [], payments: data.payments || [] }, updated_at: new Date().toISOString() }).then(function () {});
    return true;
  }

  function sbInit() {
    return client.auth.getSession().then(function (res) {
      var session = res.data && res.data.session;
      if (!session) { sbUserCache = null; sbProfileCache = null; return null; }
      sbUserCache = session.user;
      return ensureProfile(session.user).then(function (p) { sbProfileCache = p; return publicUserFromSb(session.user, p); });
    }).catch(function () { sbUserCache = null; return null; });
  }

  /* ----------------------------- Public API -------------------------------- */
  function currentUser() {
    if (supabaseEnabled) return sbCurrentUser();
    return localCurrentUser();
  }

  function register(input) {
    if (supabaseEnabled) return sbRegister(input);
    return localRegister(input);
  }
  function login(email, password) {
    if (supabaseEnabled) return sbLogin(email, password);
    return localLogin(email, password);
  }
  function loginDemo() {
    if (supabaseEnabled) return sbLoginDemo();
    return localLoginDemo();
  }
  function logout() {
    if (supabaseEnabled) sbLogout(); else localLogout();
  }
  function updateUser(patch) {
    if (supabaseEnabled) return sbUpdateUser(patch);
    return localUpdateUser(patch);
  }
  function getUserData() {
    if (supabaseEnabled) return sbGetUserData();
    return Promise.resolve(localGetUserData());
  }
  function saveUserData(data) {
    if (supabaseEnabled) return sbSaveUserData(data);
    return localSaveUserData(data);
  }
  function countUsers() {
    if (supabaseEnabled) return sbUserCache ? 1 : 0;
    return localCountUsers();
  }
  function ensureDemoAccount() {
    if (supabaseEnabled) return Promise.resolve();
    return localEnsureDemoAccount();
  }
  function init() {
    if (supabaseEnabled) return sbInit();
    return Promise.resolve(localCurrentUser());
  }
  function isPersistent() {
    if (supabaseEnabled) return true;
    return localIsPersistent();
  }
  function listEmails() {
    if (supabaseEnabled) return sbUserCache ? [sbUserCache.email] : [];
    return loadUsers().map(function (u) { return u.email; });
  }

  window.VP.auth = {
    init: init,
    register: register,
    login: login,
    loginDemo: loginDemo,
    logout: logout,
    current: currentUser,
    updateUser: updateUser,
    getUserData: getUserData,
    saveUserData: saveUserData,
    ensureDemoAccount: ensureDemoAccount,
    countUsers: countUsers,
    listEmails: listEmails,
    validateEmail: validateEmail,
    isPersistent: isPersistent
  };
})();
