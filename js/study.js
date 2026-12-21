/* 学习记录：计时、自测、清单、备份。只读写本机 localStorage，不碰页面；页面部分在 app.js。
 *
 * 每类记录是一个“键 → 值”的表，存成 cicpa:<类名>：
 *   status 大题状态  cards 复习卡  sum 总结状态  quiz 自测  tasks 每日清单  goals 每周目标  log 学习时长
 * cicpa:mt 记下每个键最后改动的时间。导入备份时，同一个键谁新听谁的，删除也算一次改动。
 * cicpa:timer 是正在进行的计时，不进备份。 */
(function (root) {
  'use strict';
  var PRE = 'cicpa:', MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
  var NS = ['status', 'cards', 'sum', 'quiz', 'tasks', 'goals', 'log'];
  var APP = 'cicpa-2027';
  var ASK_AFTER = 3 * HOUR;   // 连续计时这么久，就问是不是忘了停
  var PASS = 0.8;             // 自测达标线
  var S = { failed: false, PASS: PASS };

  /* ---------- 存取 ---------- */
  function get(ns) {
    try { var v = JSON.parse(localStorage.getItem(PRE + ns) || '{}'); return v && typeof v === 'object' ? v : {}; }
    catch (e) { return {}; }
  }
  function put(ns, val) {
    try { localStorage.setItem(PRE + ns, JSON.stringify(val)); return true; }
    catch (e) { S.failed = true; return false; }
  }
  function drop(ns) { try { localStorage.removeItem(PRE + ns); } catch (e) { S.failed = true; } }
  // val 为 null 表示删除
  function setKey(ns, key, val) {
    var m = get(ns), mt = get('mt');
    if (val == null) delete m[key]; else m[key] = val;
    mt[ns + '/' + key] = Date.now();
    return put(ns, m) && put('mt', mt);
  }
  S.get = get; S.setKey = setKey;
  S.changedOn = function (ns, key) { var t = get('mt')[ns + '/' + key]; return t ? day(t) : null; };   // 哪天改的

  /* ---------- 日期（按设备所在时区） ---------- */
  function two(n) { return (n < 10 ? '0' : '') + n; }
  function day(t) { var d = t == null ? new Date() : new Date(t); return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()); }
  function toDate(s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(s, n) { var d = toDate(s); d.setDate(d.getDate() + n); return day(d); }
  function weekStart(s) { return addDays(s, -((toDate(s).getDay() + 6) % 7)); }   // 周一
  S.day = day; S.addDays = addDays; S.weekStart = weekStart; S.toDate = toDate;

  S.text = function (ms) {
    var m = Math.floor(ms / MIN), hh = Math.floor(m / 60);
    return hh ? hh + ' 小时' + (m % 60 ? ' ' + m % 60 + ' 分' : '') : m + ' 分钟';
  };
  S.clock = function (ms) {
    var s = Math.floor(ms / 1000);
    return Math.floor(s / 3600) + ':' + two(Math.floor(s / 60) % 60) + ':' + two(s % 60);
  };

  /* ---------- 计时：只记开始时刻，时长现算，所以锁屏、切走、关掉页面都不影响 ---------- */
  function timer() { var t = get('timer'); return t.sub && Array.isArray(t.parts) ? t : null; }
  function sum(parts) { return parts.reduce(function (a, p) { return a + Math.max(0, p[1] - p[0]); }, 0); }
  S.timer = timer;
  S.elapsed = function (t) { return sum(t.parts) + (t.run ? Math.max(0, Date.now() - t.run) : 0); };
  S.start = function (sub, act) {
    if (timer()) return false;
    var now = Date.now();
    return put('timer', { sub: sub, act: act, parts: [], run: now, ack: now });
  };
  S.pause = function () {
    var t = timer(); if (!t || !t.run) return;
    var now = Date.now(); if (now > t.run) t.parts.push([t.run, now]);
    t.run = null; put('timer', t);
  };
  S.resume = function () { var t = timer(); if (!t || t.run) return; t.run = t.ack = Date.now(); put('timer', t); };
  S.keepGoing = function () { var t = timer(); if (!t) return; t.ack = Date.now(); put('timer', t); };
  S.forgot = function () { var t = timer(); return !!(t && t.run && Date.now() - Math.max(t.run, t.ack || 0) >= ASK_AFTER); };
  S.discard = function () { drop('timer'); };
  // minutes：忘了停时改成的实际分钟数，只能比记下的短。
  // 返回存下的毫秒数；不足 1 分钟不存，返回 0；存储失败返回 -1，计时保留
  S.finish = function (minutes) {
    var t = timer(); if (!t) return 0;
    var parts = t.parts.slice(), now = Date.now();
    if (t.run && now > t.run) parts.push([t.run, now]);
    if (minutes != null) {
      var left = minutes * MIN;
      parts = parts.reduce(function (a, p) {
        var len = Math.min(left, p[1] - p[0]); left -= len;
        if (len > 0) a.push([p[0], p[0] + len]);
        return a;
      }, []);
    }
    var total = sum(parts);
    if (total >= MIN && !setKey('log', newId(), { sub: t.sub, act: t.act, parts: parts })) return -1;
    drop('timer');
    return total >= MIN ? total : 0;
  };
  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  S.addManual = function (d, sub, act, min) { return setKey('log', newId(), { sub: sub, act: act, day: d, min: min }); };

  /* ---------- 统计 ---------- */
  function eachDay(s, fn) {
    if (s.day) return fn(s.day, s.min * MIN);
    s.parts.forEach(function (p) {          // 跨过午夜的，拆到两天
      var a = p[0];
      while (a < p[1]) {
        var d = new Date(a), next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(), b = Math.min(p[1], next);
        fn(day(a), b - a); a = b;
      }
    });
  }
  S.totals = function (from, to) {
    var out = { total: 0, by: {}, days: {} }, log = get('log'), list = Object.keys(log).map(function (k) { return log[k]; });
    var t = timer();
    if (t) list.push({ sub: t.sub, act: t.act, parts: t.parts.concat(t.run ? [[t.run, Math.max(t.run, Date.now())]] : []) });
    list.forEach(function (s) {
      eachDay(s, function (d, ms) {
        if (d < from || d > to) return;
        out.total += ms; out.by[s.sub] = (out.by[s.sub] || 0) + ms; out.days[d] = (out.days[d] || 0) + ms;
      });
    });
    return out;
  };
  S.records = function () {
    var log = get('log');
    return Object.keys(log).map(function (k) {
      var s = log[k];
      return { id: k, sub: s.sub, act: s.act, manual: !!s.day, day: s.day || day(s.parts[0][0]), at: s.day ? toDate(s.day).getTime() : s.parts[0][0], ms: s.day ? s.min * MIN : sum(s.parts) };
    }).sort(function (a, b) { return b.at - a.at || (a.id < b.id ? 1 : -1); });
  };
  // 每周目标按“从哪天起”生效
  S.goal = function (d) {
    var g = get('goals'), k = Object.keys(g).filter(function (x) { return x <= d; }).sort().pop();
    return k ? g[k] : null;
  };

  /* ---------- 自测 ---------- */
  // “【单选】题干\nA. …\nB. …” + “B。解析” → 可以判分的题；格式不对返回 null，页面退回翻卡
  S.parseQuestion = function (item) {
    var stem = [], opts = [];
    String(item.q || '').split('\n').forEach(function (l) {
      var m = l.match(/^\s*([A-F])[.．、]\s*(.+)$/);
      if (m) opts.push({ k: m[1], t: m[2] }); else if (!opts.length && l.trim()) stem.push(l);
    });
    var a = String(item.a || '').match(/^\s*([A-F]+)[。.．，,\s]\s*([\s\S]*)$/);
    if (!a || opts.length < 2) return null;
    var letters = a[1].split('').sort();
    if (letters.some(function (x) { return !opts.some(function (o) { return o.k === x; }); })) return null;
    var head = stem.join('\n');
    return { multi: /【多选】/.test(head) || letters.length > 1, stem: head.replace(/^【(单选|多选)】/, ''), opts: opts, ans: letters.join(''), why: a[2] };
  };
  S.passed = function (rec) { return !!rec && (rec.best || 0) >= PASS - 1e-9; };
  S.grade = function (qs, rec) {
    var wrong = [];
    qs.forEach(function (q, i) { if (rec.ans[i] !== q.ans) wrong.push(i); });
    return { ok: qs.length - wrong.length, total: qs.length, wrong: wrong };
  };

  /* ---------- 章节状态：未学 → 已读总结 → 刷题中 → 已完成 ---------- */
  S.chapterStatus = function (ch, x) {   // x: { read, rec, hasQuiz, problems:[状态] }
    if (ch.status === '已完成') return '已完成';
    var done = x.problems.filter(function (s) { return s === '已做完'; }).length;
    var tried = x.problems.some(function (s) { return s !== '待做'; });
    var need = Math.max(ch.need || 0, x.problems.length);
    if (x.read && (!x.hasQuiz || S.passed(x.rec)) && done >= need) return '已完成';
    if (tried || (x.rec && x.rec.best != null)) return '刷题中';
    return x.read ? '已读总结' : '未学';
  };
  // 当天所在的段；还没开始或在两段之间，就给下一段
  S.current = function (segs, d) {
    var now = segs.filter(function (s) { return s.start <= d && d <= s.end; });
    if (now.length) return { list: now, upcoming: false };
    var next = segs.filter(function (s) { return s.start > d; }).sort(function (a, b) { return a.start < b.start ? -1 : 1; })[0];
    return { list: next ? [next] : [], upcoming: true };
  };

  /* ---------- 备份 ---------- */
  var KEY = /^[\w.:|\-]{1,80}$/, DATE = /^\d{4}-\d{2}-\d{2}$/;
  function short(s) { return typeof s === 'string' && s.length > 0 && s.length <= 20; }
  function num(n, a, b) { return typeof n === 'number' && isFinite(n) && n >= a && n <= b; }
  function oneOf() { var l = [].slice.call(arguments); return function (v) { return l.indexOf(v) >= 0; }; }
  var VALID = {
    status: oneOf('待做', '已做完', '没懂，待复讲'),
    cards: oneOf('ok', 'again'),
    sum: oneOf('未读', '已读', '需重读'),
    tasks: oneOf(1),
    goals: function (v, k) { return DATE.test(k) && num(v, 0.5, 120); },
    quiz: function (v) {
      return !!v && typeof v === 'object' && !!v.ans && typeof v.ans === 'object' &&
        Object.keys(v.ans).every(function (k) { return /^\d{1,3}$/.test(k) && /^[A-F]{1,6}$/.test(v.ans[k]); }) &&
        (v.best == null || num(v.best, 0, 1)) && (v.ok == null || num(v.ok, 0, 999)) && (v.total == null || num(v.total, 1, 999));
    },
    log: function (v) {
      if (!v || !short(v.sub) || !short(v.act)) return false;
      if (v.day != null) return DATE.test(v.day) && num(v.min, 1, 1440);
      return Array.isArray(v.parts) && v.parts.length > 0 && v.parts.every(function (p) { return Array.isArray(p) && num(p[0], 1, 1e14) && num(p[1], p[0], p[0] + 7 * DAY); });
    }
  };
  function safeKey(k) { return KEY.test(k) && k !== '__proto__' && k !== 'constructor' && k !== 'prototype'; }
  S.dump = function () {
    var data = {};
    NS.forEach(function (ns) { data[ns] = get(ns); });
    return JSON.stringify({ app: APP, v: 1, at: new Date().toISOString(), data: data, mt: get('mt') });
  };
  // 检查备份内容。返回 { error } 或 { data, mt, skipped }
  S.read = function (text) {
    var d;
    try { d = JSON.parse(String(text).trim()); } catch (e) { return { error: '内容不完整，或者不是备份文件' }; }
    if (!d || d.app !== APP || !d.data || typeof d.data !== 'object') return { error: '这不是本站的备份' };
    if (d.v !== 1) return { error: '备份版本较新，请先刷新网页再导入' };
    var out = { data: {}, mt: {}, skipped: 0 }, limit = Date.now() + DAY;
    NS.forEach(function (ns) {
      var src = d.data[ns], ok = out.data[ns] = {};
      if (!src || typeof src !== 'object') return;
      Object.keys(src).forEach(function (k) { if (safeKey(k) && VALID[ns](src[k], k)) ok[k] = src[k]; else out.skipped++; });
    });
    if (d.mt && typeof d.mt === 'object') Object.keys(d.mt).forEach(function (k) {
      var i = k.indexOf('/'), ns = k.slice(0, i), key = k.slice(i + 1);
      if (i > 0 && NS.indexOf(ns) >= 0 && safeKey(key) && num(d.mt[k], 1, limit)) out.mt[k] = d.mt[k];
    });
    return out;
  };
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  // 返回改动的条数；存不下返回 -1，现有记录不变
  S.merge = function (b) {
    var before = { mt: get('mt') }, mt = get('mt'), changed = 0;
    NS.forEach(function (ns) { before[ns] = get(ns); });
    if (!put('undo', before)) return -1;
    var saved = NS.every(function (ns) {
      var mine = get(ns), theirs = b.data[ns], keys = {};
      Object.keys(theirs).forEach(function (k) { keys[k] = 1; });
      Object.keys(b.mt).forEach(function (k) { if (k.indexOf(ns + '/') === 0) keys[k.slice(ns.length + 1)] = 1; });
      Object.keys(keys).forEach(function (k) {
        var id = ns + '/' + k, a = mt[id] || 0, t = b.mt[id] || 0, inc = has(theirs, k);
        if (!(t > a || (t === a && inc && !has(mine, k)))) return;
        if (t) mt[id] = t;
        if (JSON.stringify(mine[k]) === JSON.stringify(theirs[k])) return;
        changed++;
        if (inc) mine[k] = theirs[k]; else delete mine[k];
      });
      return put(ns, mine);
    });
    if (!saved || !put('mt', mt)) { S.undo(); return -1; }
    return changed;
  };
  S.canUndo = function () { return !!get('undo').mt; };
  S.undo = function () {
    var u = get('undo'); if (!u.mt) return false;
    NS.concat('mt').forEach(function (ns) { put(ns, u[ns] || {}); });
    drop('undo'); return true;
  };
  S.lastBackup = function () { return get('bk').at || null; };
  S.markBackup = function () { put('bk', { at: Date.now() }); };

  // 清单只留最近 60 天，免得越积越多
  (function prune() {
    var m = get('tasks'), mt = get('mt'), old = addDays(day(), -60), hit = false;
    Object.keys(m).forEach(function (k) { if (k.slice(0, 10) < old) { delete m[k]; delete mt['tasks/' + k]; hit = true; } });
    if (hit) { put('tasks', m); put('mt', mt); }
  })();

  root.Study = S;
})(window);
