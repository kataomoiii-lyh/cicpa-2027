/* CICPA 2027 备考站 —— 原生 JS，无构建、无外部依赖。
 * 数据：data/index.json（清单）→ data/progress.json、data/problems/*.json、data/summaries/*.json、data/dates.json、data/roadmap.json（后三类可选）
 * 本机记录（计时、自测、清单、备份）的读写都在 js/study.js（window.Study，下面简称 S）。
 * 注意：data/ 由“CICPA备考管家”每日自动提交，请勿改动其结构（见 CLAUDE.md）。
 *
 * 取数策略（见 CLAUDE.md“前端取数方式”）：
 *  - index.json、progress.json、dates.json、最新 HOT 道题：每次都取最新（?v=时间戳 + no-store）；
 *  - 更早的题：用浏览器缓存 + ETag 校验（cache:'no-cache'），没变化时服务器只回 304；
 *  - 先取“最新几道 + 进度”就渲染，更早的题在后台补齐；
 *  - 切回页面时只更新清单、进度和最新几道；点页脚“刷新数据”才全部重新校验。
 *
 * 页面结构：每个视图返回 { head, body }。head 是深色页头（.band），body 放在 .wrap 内容区。 */
(function () {
  'use strict';
  var EXAM_START = Date.parse('2027-08-27T16:00:00Z'); // 2027-08-28 00:00 北京时间
  var DAY = 86400000, WEEK = 7 * DAY;
  var HOT = 3; // 每次都强制取最新的题目数量（下午补卡片的通常是最新一题）
  var S = window.Study;
  if (!S) {      // 刚发布时，浏览器可能还拿着没有 study.js 的旧首页：补载一次再启动
    if (window.cicpaRetry) return;
    window.cicpaRetry = true;
    var js = function (src, next) { var e = document.createElement('script'); e.src = src; e.onload = next; document.body.appendChild(e); };
    js('js/study.js', function () { js('js/app.js?again', null); });
    return;
  }
  var ACTS = ['看书', '客观题', '大题', '复习'];
  var STATUSES = ['待做', '已做完', '没懂，待复讲'];
  var state = { progress: null, problems: [], summaries: [], roadmap: null, dates: [], index: null, error: null, offline: false, partial: false, loadedAt: 0 };
  var files = {};            // 'problems/0001.json' → 题目对象（或数组）
  var ui = { open: {}, shown: {}, q: '', form: {} }; // 重绘时保留：展开的折叠块、翻开的答案、搜索词、没填完的表单
  var app = document.getElementById('app');
  var lastSig = '', lastRoute = null, lastHadView = false, inflight = null;

  /* ---------- 工具 ---------- */
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(function (x) { add(el, x); });
    else el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
  function band(cls) {
    var w = h('div', { class: 'wrap' });
    for (var i = 1; i < arguments.length; i++) add(w, arguments[i]);
    return h('section', { class: 'band ' + (cls || '') }, w);
  }
  function getJSON(path, fresh) {
    var url = fresh ? path + '?v=' + Date.now() : path;
    return fetch(url, { cache: fresh ? 'no-store' : 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error(path.replace(/^data\//, '') + ' → HTTP ' + r.status);
      if (r.headers.get('x-sw-cache')) state.offline = true;
      return r.json();
    });
  }
  function chipClass(s) {
    s = String(s || '');
    if (/已完成|已做完|记得|^已读$/.test(s)) return 'chip ok';
    if (/没懂|待复讲|需重读|补做/.test(s)) return 'chip warn';
    if (/进行中|刷题中|已读总结/.test(s)) return 'chip acc';
    return 'chip';
  }
  function chip(s) { return h('span', { class: chipClass(s), text: s }); }
  function fmtDate(iso) { var p = String(iso).split('-'); return p.length === 3 ? (+p[1]) + ' 月 ' + (+p[2]) + ' 日' : iso; }
  function daysTo(ts) { return Math.ceil((ts - Date.now()) / DAY); }
  function remoteStatus(id) {
    var l = (state.progress && state.progress.problemStatus) || [];
    for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i];
    return { id: id, status: '待做', note: '' };
  }
  function statusOf(id) {
    var loc = S.get('status')[id];
    return loc ? { status: loc, note: '本机标记', local: true } : remoteStatus(id);
  }
  function counts() {
    var ps = state.problems, total = Math.max(ps.length, ((state.index && state.index.problems) || []).length);
    var done = 0, again = [];
    ps.forEach(function (p) { var s = statusOf(p.id).status; if (s === '已做完') done++; else if (/没懂/.test(s)) again.push(p); });
    return { total: total, done: done, again: again };
  }
  function sumStatus(id) {
    var loc = S.get('sum')[id];
    if (loc) return loc;
    var l = ((state.progress && state.progress.summaryStatus) || []).filter(function (x) { return x.id === id; })[0];
    return (l && l.status) || '未读';
  }
  function sumById(id) { return state.summaries.filter(function (s) { return s.id === id; })[0] || null; }
  function sumFor(pid) { return state.summaries.filter(function (s) { return (s.related || []).indexOf(pid) >= 0; })[0] || null; }
  function probById(id) { return state.problems.filter(function (p) { return p.id === id; })[0] || null; }
  // 路线图：章节、所属大题、自动状态
  function chapters() { return (state.roadmap && state.roadmap.chapters) || []; }
  function segments() { return (state.roadmap && state.roadmap.segments) || []; }
  function chapterById(id) { return chapters().filter(function (c) { return c.id === id; })[0] || null; }
  function shortName(sub) {
    var l = ((state.roadmap && state.roadmap.subjects) || []).filter(function (x) { return x.name === sub; })[0];
    return l ? l.short : sub;
  }
  function chapterProblems(ch) {
    var t = ch.topics || [ch.name];
    return state.problems.filter(function (p) { return p.subject === ch.subject && t.indexOf(p.topic) >= 0; });
  }
  function chapterStatus(ch) {
    var s = sumById(ch.summary);
    return S.chapterStatus(ch, {
      read: sumStatus(ch.summary) === '已读', rec: S.get('quiz')[ch.summary], hasQuiz: !!(s && s.selfTest && s.selfTest.length),
      problems: chapterProblems(ch).map(function (p) { return statusOf(p.id).status; })
    });
  }
  // 一排页头链接
  function links() {
    return h('div', { class: 'hlinks' }, [].slice.call(arguments).map(function (l) { return h('a', { class: 'btn', href: l[0] }, l[1], h('span', { class: 'arr', 'aria-hidden': 'true', text: '›' })); }));
  }
  function md(iso) { var p = String(iso).split('-'); return (+p[1]) + '-' + p[2]; }
  function toast(text) {
    var t = document.getElementById('toast');
    if (!t) { t = h('div', { id: 'toast', class: 'toast', role: 'status' }); document.body.appendChild(t); }
    t.textContent = text; t.classList.add('on');
    clearTimeout(toast.t); toast.t = setTimeout(function () { t.classList.remove('on'); }, 3200);
  }
  function para(lines, cls) { return h('div', { class: cls || 'pbody' }, (lines || []).map(function (t) { return h('p', { text: t }); })); }
  function fold(key, title, body, openByDefault, num) {
    var open = key in ui.open ? ui.open[key] : !!openByDefault;
    var d = h('details', { open: open }, h('summary', null, num != null ? h('span', { class: 'n', text: String(num) }) : null, h('span', { text: title })), body);
    d.addEventListener('toggle', function () { ui.open[key] = d.open; });
    return d;
  }
  function bar(done, total, label) {
    var pct = total ? Math.round(done / total * 100) : 0;
    return h('div', { class: 'bar', role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(done) }, h('i', { style: 'width:' + pct + '%' }));
  }

  var ICONS = {
    '': '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2.5 12h2M19.5 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    problems: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
    cards: '<rect x="3" y="7" width="14" height="14" rx="2"/><path d="M7 3.5h11.5A2.5 2.5 0 0 1 21 6v11.5"/>',
    progress: '<path d="M5 20v-8M12 20V4M19 20v-5M3 20.5h18"/>',
    roadmap: '<circle cx="6" cy="5.5" r="2.5"/><circle cx="18" cy="18.5" r="2.5"/><path d="M8.5 5.5H15a3.25 3.25 0 0 1 0 6.5H9a3.25 3.25 0 0 0 0 6.5h6.5"/>',
    timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 2M9.5 2.5h5"/>',
    summaries: '<path d="M12 6.5C10 5 7 4.5 3.5 4.5v14c3.5 0 6.5.5 8.5 2 2-1.5 5-2 8.5-2v-14C17 4.5 14 5 12 6.5zM12 6.5v14"/>',
    backup: '<path d="M12 3.5v11M8 7l4-3.5L16 7M4.5 14v5.5h15V14"/>',
    dates: '<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18M8 3v4M16 3v4"/>'
  };
  function icon(name) {
    return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + ICONS[name] + '</svg>';
  }

  /* ---------- 会计分录：拆成“科目 | 借方 | 贷方”三列，金额右对齐 ---------- */
  var AMT = /^(.*?\S)[\s　]+(-?[\d,，]+(?:\.\d+)?(?:\s*(?:万元|亿元|元))?)$/;
  function journal(lines) {
    var side = null, parsed = 0;
    var rows = lines.map(function (raw) {
      var line = String(raw).replace(/[\s　]+$/, '');
      var lead = line.match(/^[\s　]*/)[0], body = line.slice(lead.length);
      if (/^借/.test(body)) side = 'd'; else if (/^贷/.test(body)) side = 'c';
      var m = line.match(AMT);
      if (!m) { if (!/^[借贷]/.test(body)) side = null; return { text: line }; }
      parsed++;
      return { text: m[1], amt: m[2], side: side || 'd' };
    });
    if (!parsed) return h('div', { class: 'jwrap' }, h('div', { class: 'journal', text: lines.join('\n') }));
    var g = h('div', { class: 'jgrid', role: 'table', 'aria-label': '会计分录' });
    g.appendChild(h('div', { class: 'jrow jth', role: 'row' }, h('span', { role: 'columnheader', text: '科目' }), h('span', { class: 'jamt', role: 'columnheader', text: '借方' }), h('span', { class: 'jamt', role: 'columnheader', text: '贷方' })));
    rows.forEach(function (r) {
      if (r.amt == null) { g.appendChild(h('div', { class: 'jrow jhead', role: 'row' }, h('span', { role: 'cell', text: r.text }))); return; }
      g.appendChild(h('div', { class: 'jrow', role: 'row' },
        h('span', { class: 'jacc', role: 'cell', text: r.text }),
        h('span', { class: 'jamt', role: 'cell', text: r.side === 'd' ? r.amt : '' }),
        h('span', { class: 'jamt', role: 'cell', text: r.side === 'c' ? r.amt : '' })));
    });
    return h('div', { class: 'jwrap' }, g);
  }

  /* ---------- 组件 ---------- */
  function flash(item, key, withRate, label) {
    var shown = !!ui.shown[key];
    var ans = h('div', { class: 'fa', hidden: !shown }, h('p', { text: item.a }));
    var ops = h('div', { class: 'row ops' });
    var show = h('button', { class: shown ? 'btn' : 'btn pri', type: 'button', 'aria-expanded': String(shown) }, shown ? '收起答案' : '显示答案');
    function paintRate() {
      var r = S.get('cards')[key];
      ops.querySelectorAll('.rate').forEach(function (b) {
        var on = b.dataset.v === r;
        b.classList.toggle('sel', on); b.classList.toggle('ok', b.dataset.v === 'ok'); b.classList.toggle('warn', b.dataset.v === 'again');
        b.setAttribute('aria-pressed', String(on));
      });
    }
    function rateBtn(v, label) {
      return h('button', { class: 'btn rate', type: 'button', 'data-v': v, hidden: !shown, onclick: function () {
        S.setKey('cards', key, S.get('cards')[key] === v ? null : v); paintRate();
      } }, label);
    }
    show.addEventListener('click', function () {
      var open = ans.hidden; ans.hidden = !open; ui.shown[key] = open;
      show.textContent = open ? '收起答案' : '显示答案';
      show.className = open ? 'btn' : 'btn pri';
      show.setAttribute('aria-expanded', String(open));
      ops.querySelectorAll('.rate').forEach(function (b) { b.hidden = !open; });
    });
    ops.appendChild(show);
    if (withRate !== false) { ops.appendChild(rateBtn('ok', '记得 ✓')); ops.appendChild(rateBtn('again', '忘了 ✗')); }
    var box = h('div', { class: 'flash' }, label ? h('div', { class: 'flabel', text: label }) : null, h('div', { class: 'fq', text: item.q }), ans, ops);
    paintRate();
    return box;
  }

  // 做题状态：分段按钮
  function statusButtons(p) {
    var cur = statusOf(p.id);
    var seg = h('div', { class: 'seg', role: 'group', 'aria-label': '做题状态' });
    STATUSES.forEach(function (s) {
      var on = cur.status === s;
      seg.appendChild(h('button', { class: on ? 'on' + (s === '已做完' ? ' ok' : s !== '待做' ? ' warn' : '') : null, type: 'button', 'aria-pressed': String(on), onclick: function () {
        S.setKey('status', p.id, s); render();
      } }, s));
    });
    return seg;
  }

  function probChips(p) {
    return h('div', { class: 'row' }, chip('大题 ' + p.n), h('span', { class: 'chip acc', text: p.subject + ' · ' + p.topic }), chip(p.type), chip(statusOf(p.id).status));
  }

  // 题目详情：左栏“题目 + 要求 + 状态”，右栏“解析 + 分录 + 发散 + 考点”；≥1024px 时并排
  function renderProblem(p) {
    var root = h('article', { class: 'card split' });
    var left = h('div', { class: 'pcol pcol-q' });
    left.appendChild(h('h2', { text: '题目' }));
    left.appendChild(h('div', { class: 'q' }, para(p.question)));
    if (p.requirements && p.requirements.length) {
      left.appendChild(h('div', { class: 'pbody reqs' }, h('div', { class: 'lbl', text: '要求' }), h('ol', { class: 'req' }, p.requirements.map(function (t) { return h('li', { text: t }); }))));
    }
    left.appendChild(h('div', { class: 'status' }, h('div', { class: 'lbl', text: '做题状态' }), statusButtons(p)));
    var right = h('div', { class: 'pcol pcol-a' });
    right.appendChild(h('h2', { text: '解析' }));
    var folds = h('div', { class: 'folds' });
    (p.solution || []).forEach(function (s, i) {
      folds.appendChild(fold(p.id + ':s' + i, String(s.title || '').replace('(' + (i + 1) + ')', '').trim(), h('div', { class: 'dbody' }, para(s.lines)), false, i + 1));
    });
    if (p.journal && p.journal.length) {
      folds.appendChild(fold(p.id + ':j', '会计分录', h('div', { class: 'dbody' }, journal(p.journal)), false, '借'));
    }
    if (p.expansion && p.expansion.length) {
      folds.appendChild(fold(p.id + ':x', '考点发散', h('div', { class: 'dbody pbody' }, h('ol', null, p.expansion.map(function (t) { return h('li', { text: t }); }))), true, '拓'));
    }
    right.appendChild(folds);
    if (p.points && p.points.length) {
      right.appendChild(h('div', { class: 'lbl', style: 'margin-top:18px', text: '考点清单' }));
      right.appendChild(h('div', { class: 'tags' }, p.points.map(function (t) { return h('span', { class: 'chip acc', text: t }); })));
    }
    root.appendChild(left); root.appendChild(right);
    return root;
  }

  function cardsSection(p) {
    var frag = h('section', { id: 'cards-' + p.id });
    var nc = (p.cards || []).length, nv = (p.variant || []).length;
    if (nc) {
      frag.appendChild(h('h2', { text: '复习卡' }));
      frag.appendChild(h('div', { class: 'cgrid' }, p.cards.map(function (c, i) { return flash(c, p.id + ':c' + i, true, '第 ' + (i + 1) + ' 张 / 共 ' + nc + ' 张'); })));
    }
    if (nv) {
      frag.appendChild(h('h2', { text: '变形小题' }));
      frag.appendChild(h('div', { class: 'cgrid' }, p.variant.map(function (c, i) { return flash(c, p.id + ':v' + i, false, '变形 ' + (i + 1)); })));
    }
    return frag;
  }

  function nextDate() {
    var now = Date.now(), best = null;
    state.dates.forEach(function (d) {
      var end = Date.parse(d.end || d.start);
      if (end >= now && (!best || Date.parse(d.start) < Date.parse(best.start))) best = d;
    });
    return best;
  }
  function dateRow(d, tag, href) {
    var past = Date.parse(d.end || d.start) < Date.now();
    var n = daysTo(Date.parse(d.start));
    var blk = past ? h('div', { class: 'dblk' }, h('b', { text: '—' }), '已过')
      : n <= 0 ? h('div', { class: 'dblk now' }, h('b', { text: '进行' }), '中')
      : h('div', { class: 'dblk' }, h('b', { text: String(n) }), '天后');
    return h(tag || 'div', { class: 'card drow' + (past ? ' past' : ''), href: href },
      blk,
      h('div', { class: 'dtx' },
        h('div', { class: 'row between' }, h('b', { text: d.label }), d.estimate ? chip('预估') : h('span', { class: 'chip ok', text: '官方' })),
        h('div', { class: 'when', text: d.when }),
        d.note ? h('div', { class: 'muted', text: d.note }) : null));
  }
  function problemItem(p) {
    return h('a', { class: 'item', href: '#/problem/' + p.id },
      h('div', { class: 'no', text: String(p.n) }),
      h('div', { class: 'tx' }, h('b', { text: p.title }), h('span', { class: 'muted', text: p.subject + ' · ' + p.topic + ' · ' + fmtDate(p.date) })),
      chip(statusOf(p.id).status));
  }
  function timeline(arr, cls) {
    return h('ul', { class: 'tl' }, arr.map(function (x, i) { return h('li', { class: cls(x, i) }, x.node); }));
  }

  /* ---------- 今天做什么 ---------- */
  function task(type, id, day, i, text) {
    var t = { type: type, id: id, key: type === 'text' ? 'text:' + i : type + ':' + id };
    if (type === 'summary') {
      var s = sumById(id), ch = chapters().filter(function (c) { return c.summary === id; })[0];
      t.text = '读总结：' + (s ? s.title : ch ? ch.name : id); t.href = s ? '#/summary/' + id : null;
      t.note = s ? '约 ' + (s.minutes || 45) + ' 分钟' + ((s.selfTest || []).length ? ' · 自测 ' + s.selfTest.length + ' 题' : '') : '还没上线';
      t.done = sumStatus(id) === '已读';
      t.set = function (v) { S.setKey('sum', id, v ? '已读' : '未读'); };
    } else if (type === 'problem') {
      var p = probById(id), st = statusOf(id).status;
      t.text = p ? '大题 ' + p.n + '：' + p.title : '大题 ' + id.replace(/\D/g, ''); t.href = p ? '#/problem/' + id : null;
      t.note = p ? p.type + (st === '没懂，待复讲' ? ' · 没懂，待复讲' : '') : '还没上线';
      t.done = st !== '待做';
      t.set = function (v) { S.setKey('status', id, v ? '已做完' : '待做'); };
    } else {
      var c = type === 'cards' ? probById(id) : null, n = c ? (c.cards || []).length : 0;
      t.text = type === 'cards' ? '复习卡：大题 ' + (c ? c.n : id.replace(/\D/g, '')) : text;
      t.href = n ? '#/problem/' + id + '/cards' : null;
      t.note = type === 'cards' ? (n ? n + ' 张' : '还没上线') : '';
      t.done = !!S.get('tasks')[day + '|' + t.key];
      t.set = function (v) { S.setKey('tasks', day + '|' + t.key, v ? 1 : null); };
    }
    return t;
  }
  function todayPlan() {
    var today = S.day(), cur = S.current(segments(), today);
    if (!cur.list.length) return null;
    var day = cur.upcoming ? cur.list[0].start : today, items = [], late = [];
    cur.list.forEach(function (seg, k) {
      var set = (seg.days || []).filter(function (d) { return d.date === day; })[0];
      (seg.days || []).forEach(function (d) {          // 前几天没做完的总结和大题
        if (d.date < day) d.tasks.forEach(function (x, i) {
          if (x.type !== 'summary' && x.type !== 'problem') return;
          var t = task(x.type, x.id, d.date, i, x.text);
          // 今天补完的留在清单里，显示为已完成
          if (!t.done || S.changedOn(x.type === 'summary' ? 'sum' : 'status', x.id) === today) { t.late = !t.done; late.push(t); }
        });
      });
      if (set) { set.tasks.forEach(function (x, i) { items.push(task(x.type, x.id, day, k * 100 + i, x.text)); }); return; }
      // 没有逐日安排：先读总结；读完再做本段大题（一次最多两道）
      var chs = seg.chapters.map(chapterById).filter(Boolean), seen = {};
      var next = chs.filter(function (c) { return sumById(c.summary) && sumStatus(c.summary) !== '已读'; })[0];
      if (next) items.push(task('summary', next.summary, day));
      var probs = [];
      chs.forEach(function (c) { if (sumStatus(c.summary) === '已读' || !sumById(c.summary)) chapterProblems(c).forEach(function (p) { if (!seen[p.id]) { seen[p.id] = 1; probs.push(p); } }); });
      probs.filter(function (p) { return statusOf(p.id).status === '待做'; }).slice(0, 2).forEach(function (p) { items.push(task('problem', p.id, day)); });
      if (seg.daily) items.push(task('text', null, day, k * 100, shortName(seg.subject) + '：' + seg.daily));
      else if (!chs.length) items.push(task('text', null, day, k * 100, shortName(seg.subject) + '：' + seg.name + '，' + seg.title));
      var card = probs.filter(function (p) { return (p.cards || []).length && statusOf(p.id).status !== '待做'; }).pop();
      if (card) items.push(task('cards', card.id, day));
    });
    late = late.filter(function (t) { return !items.some(function (x) { return x.key === t.key; }); });
    return { segs: cur.list, upcoming: cur.upcoming, day: day, items: late.concat(items) };
  }
  function todayCard(plan) {
    var done = plan.items.filter(function (t) { return t.done; }).length, seg = plan.segs[0];
    return h('section', { class: 'card plan' },
      h('div', { class: 'plan-h' },
        h('div', null, h('h2', { text: plan.upcoming ? '下一步做什么' : '今天做什么' }),
          h('a', { class: 'muted', href: '#/roadmap', text: (plan.upcoming ? fmtDate(plan.day) + '开始，可以提前做 · ' : '') + shortName(seg.subject) + seg.name + '（' + md(seg.start) + ' 至 ' + md(seg.end) + '）' })),
        h('div', { class: 'count', 'aria-label': '已完成 ' + done + ' 项，共 ' + plan.items.length + ' 项' }, h('b', { text: String(done) }), ' / ' + plan.items.length)),
      h('ul', { class: 'tasks' }, plan.items.map(function (t) {
        var body = [h('span', { class: 'tt', text: t.text }), t.note || t.late ? h('span', { class: 'tn' }, t.late ? chip('补做') : null, t.note) : null];
        return h('li', { class: t.done ? 'done' : null },
          h('button', { class: 'check', type: 'button', role: 'checkbox', 'aria-checked': String(!!t.done), 'aria-label': t.text, onclick: function () { t.set(!t.done); render(); } }),
          t.href ? h('a', { class: 'tb', href: t.href }, body, h('span', { class: 'arr', 'aria-hidden': 'true', text: '›' })) : h('div', { class: 'tb' }, body));
      })));
  }

  /* ---------- 页面 ---------- */
  // 学习时长小结：今日、本周对目标
  function studyNow() {
    var today = S.day(), wk = S.weekStart(today);
    return { today: S.totals(today, today), week: S.totals(wk, S.addDays(wk, 6)), goal: S.goal(today), from: wk };
  }
  function hours(ms) { return (ms / 3600000).toFixed(1).replace(/\.0$/, ''); }
  function viewHome() {
    var days = daysTo(EXAM_START), c = counts(), n = studyNow(), t = S.timer();
    var head = band('hero',
      h('div', { class: 'hero-in' },
        h('div', { class: 'cd' },
          h('div', { class: 'cd-l', text: '距专业阶段考试' }),
          h('div', { class: 'cd-num' }, h('span', { class: 'big', text: days > 0 ? String(days) : '0' }), h('span', { class: 'unit', text: '天' })),
          h('div', { class: 'sub', text: '2027 年 8 月 28 日，北京时间' })),
        h('div', { class: 'kpis' },
          h('a', { class: 'kpi', href: '#/timer' }, h('span', { text: '今日学习' }), h('b', { 'data-today': '', text: S.text(n.today.total) })),
          h('a', { class: 'kpi', href: '#/timer' }, h('span', { text: '本周' }), h('b', { text: hours(n.week.total) + (n.goal ? ' / ' + n.goal : '') + ' 小时' })),
          h('a', { class: 'kpi', href: '#/problems' }, h('span', { text: '大题' }), h('b', { text: c.done + ' / ' + c.total })))));
    var body = [], plan = todayPlan();
    if (plan) body.push(todayCard(plan));
    body.push(h('a', { class: 'card go' + (t ? ' live' : ''), href: '#/timer' },
      h('span', { class: 'ic', html: icon('timer') }),
      h('span', { class: 'gt' }, h('b', { text: t ? (t.run ? '正在计时：' : '已暂停：') + shortName(t.sub) + ' · ' + t.act : '开始学习计时' }), h('span', { class: 'muted', 'data-elapsed': t ? '' : null, text: t ? S.clock(S.elapsed(t)) : '选科目，点开始，锁屏也照常计时' })),
      h('span', { class: 'arr', 'aria-hidden': 'true', text: '›' })));

    var latest = state.problems[state.problems.length - 1];
    if (latest) {
      var nc = (latest.cards || []).length, nv = (latest.variant || []).length;
      body.push(h('div', { class: 'sechead' }, h('h2', { text: '最新大题' }), h('a', { class: 'btn ghost', href: '#/problems' }, '全部大题')));
      body.push(h('article', { class: 'card today' },
        probChips(latest),
        h('h3', { text: latest.title }),
        h('p', { class: 'clamp', text: (latest.question || []).join('\n') }),
        h('div', { class: 'row actions' },
          h('a', { class: 'btn pri', href: '#/problem/' + latest.id }, '看这道题'),
          nc || nv ? h('a', { class: 'btn', href: '#/problem/' + latest.id + '/cards' }, '复习卡 ' + nc + ' 张' + (nv ? '，变形 ' + nv + ' 道' : ''))
            : h('span', { class: 'muted', text: '复习卡下午 1 点推送' }))));
    } else body.push(h('p', { class: 'empty', text: '还没有大题，等管家推送。' }));

    if (c.again.length) {
      body.push(h('h2', { text: '待复讲' }));
      body.push(h('div', { class: 'list two' }, c.again.slice().reverse().map(problemItem)));
    }
    var cols = h('div', { class: 'grid two' }), nd = nextDate(), P = state.progress;
    if (nd) cols.appendChild(h('section', null, h('div', { class: 'sechead' }, h('h2', { text: '下一个关键日期' }), h('a', { class: 'btn ghost', href: '#/dates' }, '全部日期')), dateRow(nd, 'a', '#/dates')));
    if (P && P.log && P.log.length) {
      cols.appendChild(h('section', null, h('div', { class: 'sechead' }, h('h2', { text: '最近动态' })), h('div', { class: 'card' }, timeline(P.log.slice(0, 3).map(function (l) {
        return { node: [h('b', { text: l.date }), h('div', { class: 'muted', text: l.text })] };
      }), function (x, i) { return i === 0 ? 'on' : ''; }))));
    }
    if (cols.children.length) body.push(cols);
    return { head: head, body: body };
  }

  function viewProblems() {
    var c = counts();
    var q = h('input', { class: 'search', type: 'search', id: 'search', placeholder: '搜索标题、专题或考点', 'aria-label': '搜索大题', enterkeyhint: 'search' });
    q.value = ui.q;
    var head = band('', h('h1', { text: '大题档案' }), h('div', { class: 'sub', text: '共 ' + c.total + ' 道 · 已做完 ' + c.done + ' 道 · 待复讲 ' + c.again.length + ' 道' }), links(['#/cards', '复习卡']), q);
    var list = h('div', { class: 'list two' });
    function paint() {
      var kw = q.value.trim().toLowerCase();
      ui.q = q.value;
      list.textContent = '';
      var arr = state.problems.slice().reverse().filter(function (p) {
        return !kw || (p.title + p.topic + p.subject + (p.points || []).join(' ')).toLowerCase().indexOf(kw) >= 0;
      });
      if (!arr.length) list.appendChild(h('p', { class: 'empty', text: '没有匹配的大题' }));
      arr.forEach(function (p) { list.appendChild(problemItem(p)); });
    }
    q.addEventListener('input', paint);
    paint();
    return { head: head, body: [list, state.partial ? h('p', { class: 'muted center', text: '正在加载更早的大题…' }) : null] };
  }

  function viewProblem(id, sub) {
    var i = state.problems.findIndex(function (p) { return p.id === id; });
    if (i < 0) return { head: band('', h('a', { class: 'back', href: '#/problems' }, '← 大题档案'), h('h1', { text: state.partial ? '正在加载这道题…' : '找不到这道题' })), body: [] };
    var p = state.problems[i], st = statusOf(p.id);
    var head = band('phead',
      h('a', { class: 'back', href: '#/problems' }, '← 大题档案'),
      probChips(p),
      h('h1', { text: p.title }),
      h('div', { class: 'sub', text: fmtDate(p.date) + (st.note ? ' · ' + st.note : '') }),
      sumFor(p.id) ? links(['#/summary/' + sumFor(p.id).id, '先看本章总结：' + sumFor(p.id).title]) : null);
    var prev = state.problems[i - 1], next = state.problems[i + 1];
    return {
      head: head,
      body: [renderProblem(p), cardsSection(p), h('div', { class: 'pager' },
        prev ? h('a', { class: 'btn', href: '#/problem/' + prev.id }, '← 大题 ' + prev.n) : h('span'),
        next ? h('a', { class: 'btn', href: '#/problem/' + next.id }, '大题 ' + next.n + ' →') : h('span'))],
      jump: sub === 'cards' ? 'cards-' + p.id : null
    };
  }

  function viewCards() {
    var withCards = state.problems.filter(function (p) { return (p.cards && p.cards.length) || (p.variant && p.variant.length); }).reverse();
    var m = S.get('cards'), total = 0, ok = 0;
    withCards.forEach(function (p) { (p.cards || []).forEach(function (c, i) { total++; if (m[p.id + ':c' + i] === 'ok') ok++; }); });
    var head = band('', h('h1', { text: '复习卡' }),
      total ? [h('div', { class: 'sub', text: '本机已标记“记得” ' + ok + ' / ' + total + ' 张' }), h('div', { class: 'hbar' }, bar(ok, total, '复习卡进度'))]
        : h('div', { class: 'sub', text: '每天下午 1 点随大题推送' }));
    if (!withCards.length) return { head: head, body: [h('p', { class: 'empty', text: '还没有复习卡' })] };
    var body = [];
    withCards.forEach(function (p) {
      var nc = (p.cards || []).length;
      body.push(h('div', { class: 'sechead' }, h('h2', { text: '大题 ' + p.n + '：' + p.title }), h('a', { class: 'btn ghost', href: '#/problem/' + p.id }, '看原题 →')));
      body.push(h('div', { class: 'cgrid' },
        (p.cards || []).map(function (c, i) { return flash(c, p.id + ':c' + i, true, '第 ' + (i + 1) + ' 张 / 共 ' + nc + ' 张'); }),
        (p.variant || []).map(function (c, i) { return flash(c, p.id + ':v' + i, false, '变形小题 ' + (i + 1)); })));
    });
    return { head: head, body: body };
  }

  function viewProgress() {
    var P = state.progress;
    var phases = P.phases || [];
    var head = band('', h('h1', { text: '学习进度' }),
      h('div', { class: 'sub', text: '截至 ' + P.asOf + ' · 当前科目：' + P.currentSubject + ' · 专题：' + P.currentTopic }),
      phases.length ? h('div', { class: 'steps' }, phases.map(function (x) {
        return h('div', { class: 'step' + (/已完成/.test(x.status) ? ' done' : /进行中/.test(x.status) ? ' on' : '') }, x.name);
      })) : null,
      links(['#/dates', '关键日期'], ['#/backup', '备份和同步']));
    function block(title, arr, nameKey, extra) {
      if (!arr || !arr.length) return null;
      return h('section', null, h('h2', { text: title }), h('div', { class: 'card' }, timeline(arr.map(function (x) {
        return { s: x.status, node: [h('div', { class: 'row' }, h('b', { text: x[nameKey] }), chip(x.status)), extra(x) ? h('div', { class: 'muted', text: extra(x) }) : null] };
      }), function (x) { return /已完成/.test(x.s) ? 'done' : /进行中/.test(x.s) ? 'on' : ''; })));
    }
    var body = [
      h('div', { class: 'grid two' },
        block('阶段安排', phases, 'name', function (x) { return x.focus; }),
        block('五科进度', P.subjects, 'name', function (x) { return [x.phase, x.note].filter(Boolean).join(' · '); })),
      block('会计专题', P.topics, 'name', function (x) { return x.note; })
    ];
    if (P.log && P.log.length) {
      body.push(h('h2', { text: '动态记录' }));
      body.push(h('div', { class: 'card' }, timeline(P.log.map(function (l) {
        return { node: [h('b', { text: l.date }), h('div', { class: 'muted', text: l.text })] };
      }), function (x, i) { return i === 0 ? 'on' : ''; })));
    }
    return { head: head, body: body };
  }

  function viewDates() {
    var head = band('', h('h1', { text: '关键日期' }), h('div', { class: 'sub', text: '全部为北京时间。标“预估”的按往年惯例推算，官方尚未公布。' }));
    return {
      head: head,
      body: [h('div', { class: 'list two' }, state.dates.map(function (d) { return dateRow(d); })),
        h('p', { class: 'muted' }, '官方公告：', h('a', { href: 'https://www.cicpa.org.cn/xxfb/tzgg/202612/t20261203_66207.html', target: '_blank', rel: 'noopener', text: '中注协 2027 年考试时间安排通知（2026-12-03）' }))]
    };
  }

  /* ---------- 路线图 ---------- */
  function viewRoadmap() {
    var segs = segments(), today = S.day();
    if (!segs.length) return { head: band('', h('h1', { text: '学习路线' })), body: [h('p', { class: 'empty', text: '路线图还没上线。' })] };
    var subs = state.roadmap.subjects || [], cur = S.current(segs, today), sub = ui.sub || (cur.list[0] ? cur.list[0].subject : subs[0].name);
    var t0 = S.toDate(segs.reduce(function (a, s) { return s.start < a ? s.start : a; }, '9999-12-31')).getTime();
    var t1 = S.toDate(segs.reduce(function (a, s) { return s.end > a ? s.end : a; }, '0000-01-01')).getTime() + DAY;
    function pos(iso, plus) { return Math.min(100, Math.max(0, (S.toDate(iso).getTime() + (plus || 0) - t0) / (t1 - t0) * 100)); }
    var months = [], d = new Date(t0); d.setDate(1); d.setMonth(d.getMonth() + 1);
    while (d.getTime() < t1) { months.push({ m: d.getMonth() + 1, x: (d.getTime() - t0) / (t1 - t0) * 100 }); d.setMonth(d.getMonth() + 1); }
    var inside = today >= S.day(t0) && today < S.day(t1);
    var gantt = h('div', { class: 'gantt' },
      h('div', { class: 'gm', 'aria-hidden': 'true' }, months.map(function (m) { return h('span', { style: 'left:' + m.x + '%', text: m.m + '月' }); })),
      subs.map(function (x) {
        var mine = segs.filter(function (s) { return s.subject === x.name; });
        return h('button', { class: 'gr' + (x.name === sub ? ' on' : ''), type: 'button', 'aria-pressed': String(x.name === sub), 'aria-label': x.short + '：' + mine.map(function (s) { return s.name + ' ' + md(s.start) + ' 至 ' + md(s.end); }).join('，'), onclick: function () { ui.sub = x.name; render(); } },
          h('span', { class: 'gn', text: x.short }),
          h('span', { class: 'gt' }, mine.map(function (s) {
            return h('i', { class: s.kind === '副线' ? 'side' : null, title: s.name + '：' + md(s.start) + ' 至 ' + md(s.end), style: 'left:' + pos(s.start) + '%;width:calc(' + (pos(s.end, DAY) - pos(s.start)) + '% - 2px)' });
          }), inside ? h('em', { style: 'left:' + pos(today) + '%' }) : null));
      }),
      h('p', { class: 'gk muted' }, h('i'), '主线', h('i', { class: 'side' }), '副线或二轮', inside ? [h('em'), '今天'] : null));
    var head = band('', h('h1', { text: '学习路线' }),
      h('div', { class: 'sub', text: cur.list.length ? (cur.upcoming ? '下一段：' : '当前：') + cur.list.map(function (s) { return shortName(s.subject) + s.name; }).join('、') : '全部学完，准备考试' }),
      links(['#/summaries', '全部章节总结']));
    var body = [h('section', { class: 'card' }, gantt)];
    segs.filter(function (s) { return s.subject === sub; }).forEach(function (s) {
      var chs = s.chapters.map(chapterById).filter(Boolean), st = chs.map(chapterStatus);
      var done = st.filter(function (x) { return x === '已完成'; }).length;
      var when = s.end < today ? '已结束' : s.start <= today ? '进行中' : '未开始';
      body.push(h('section', { class: 'card seg-c' + (when === '进行中' ? ' now' : '') },
        h('div', { class: 'row between' }, h('h2', null, h('span', { text: shortName(s.subject) + s.name })), chip(when)),
        h('p', { class: 'lead', text: s.title }),
        h('p', { class: 'muted', text: fmtDate(s.start) + ' 至 ' + fmtDate(s.end) + ' · ' + s.kind + (chs.length ? ' · 完成 ' + done + ' / ' + chs.length + ' 章' : '') }),
        chs.length ? bar(done, chs.length, s.name + '完成进度') : null,
        chs.length ? h('ul', { class: 'chs' }, chs.map(function (c, i) {
          var sm = sumById(c.summary), ps = chapterProblems(c), rec = S.get('quiz')[c.summary];
          return h('li', null,
            h('div', { class: 'row between' }, h('b', { text: '第 ' + c.ch + ' 章 ' + c.name }), chip(st[i])),
            h('div', { class: 'muted', text: c.pace + (rec && rec.best != null ? ' · 自测最好 ' + Math.round(rec.best * 100) + '%' : '') + (sm ? '' : ' · 总结还没上线') }),
            sm || ps.length ? h('div', { class: 'row' },
              sm ? h('a', { class: 'btn', href: '#/summary/' + sm.id }, '看总结') : null,
              ps.map(function (p) { var ps1 = statusOf(p.id).status; return h('a', { class: 'btn pb' + (ps1 === '已做完' ? ' ok' : ps1 !== '待做' ? ' warn' : ''), href: '#/problem/' + p.id, 'aria-label': '大题 ' + p.n + '，' + ps1 }, '大题 ' + p.n); })) : null);
        })) : null));
    });
    return { head: head, body: body };
  }

  /* ---------- 章节总结 ---------- */
  function viewSummaries() {
    var l = state.summaries, read = l.filter(function (s) { return sumStatus(s.id) === '已读'; }).length;
    return {
      head: band('', h('a', { class: 'back', href: '#/roadmap' }, '‹ 学习路线'), h('h1', { text: '章节总结' }), h('div', { class: 'sub', text: '共 ' + l.length + ' 份，已读 ' + read + ' 份' })),
      body: [l.length ? h('div', { class: 'list two' }, l.map(function (s) {
        var rec = S.get('quiz')[s.id];
        return h('a', { class: 'item', href: '#/summary/' + s.id },
          h('div', { class: 'no', text: s.chapter || '总' }),
          h('div', { class: 'tx' }, h('b', { text: s.title }), h('span', { class: 'muted', text: s.subject + (s.minutes ? ' · 约 ' + s.minutes + ' 分钟' : '') + (rec && rec.best != null ? ' · 自测最好 ' + Math.round(rec.best * 100) + '%' : '') })),
          chip(sumStatus(s.id)));
      })) : h('p', { class: 'empty', text: state.partial ? '正在加载…' : '还没有章节总结。' })]
    };
  }
  var EXAMPLE = /^(?:.{0,8}例|如果是[^：]{2,8}|[①-⑥][^：]{2,20})：/, LEAD = /^([^：。，=]{2,16})：(?=.)/;
  function leadText(t) { var m = t.match(LEAD); return m ? [h('strong', { text: m[1] + '：' }), t.slice(m[0].length)] : t; }
  function block(b) {
    if (b.type === 'text') { var m = b.text.match(EXAMPLE); return m ? h('p', { class: 'ex' }, h('strong', { text: m[0] }), b.text.slice(m[0].length)) : h('p', { text: b.text }); }
    if (b.type === 'warn') return h('div', { class: 'hot' }, h('strong', { text: '注意' }), b.text);
    if (b.type === 'list') return h(b.ordered ? 'ol' : 'ul', { class: b.ordered ? 'nums' : 'dots' }, (b.items || []).map(function (x) { return h('li', null, leadText(x)); }));
    if (b.type === 'table') return h('div', { class: 'tw' }, h('table', null,
      h('thead', null, h('tr', null, (b.head || []).map(function (x) { return h('th', { scope: 'col', text: x }); }))),
      h('tbody', null, (b.rows || []).map(function (r) { return h('tr', null, r.map(function (x) { return h('td', { text: x }); })); }))));
    if (b.type === 'journal') return journal(b.lines || []);
    return null;      // 不认识的类型跳过
  }
  function plain(items, cls, ordered) { return h(ordered ? 'ol' : 'ul', { class: cls }, items.map(function (x) { return h('li', { text: x }); })); }
  function viewSummary(id, sub) {
    var s = sumById(id), back = h('a', { class: 'back', href: '#/summaries' }, '‹ 章节总结');
    if (!s) return { head: band('', back, h('h1', { text: state.partial ? '正在加载…' : '找不到这份总结' })), body: [] };
    var st = sumStatus(id), nq = (s.selfTest || []).length;
    function sec(key, title, node, num, cls) { return h('section', { class: 'card sec ' + (cls || '') }, fold(id + ':' + key, title, h('div', { class: 'dbody prose' }, node), key === 's0' || key === 'goal', num)); }
    function all(open) { ['goal', 'trap', 'gaap'].concat(s.sections.map(function (x, i) { return 's' + i; })).forEach(function (k) { ui.open[id + ':' + k] = open; }); render(); }
    var body = [h('div', { class: 'row tools' }, h('button', { class: 'btn ghost', type: 'button', onclick: function () { all(true); } }, '全部展开'), h('button', { class: 'btn ghost', type: 'button', onclick: function () { all(false); } }, '全部收起'),
      nq ? h('a', { class: 'btn ghost', href: '#/summary/' + id + '/quiz' }, '直接自测') : null)];
    if ((s.goals || []).length) body.push(sec('goal', '学完能做到', plain(s.goals, 'ticks')));
    s.sections.forEach(function (x, i) { body.push(sec('s' + i, x.title.replace(/^\d+\.\s*/, ''), (x.blocks || []).map(block), i + 1)); });
    if ((s.traps || []).length) body.push(sec('trap', '易错点', plain(s.traps, 'nums', true), '!', 'hotsec'));
    if ((s.usgaap || []).length) body.push(sec('gaap', 'US GAAP 差异', plain(s.usgaap, 'dots'), 'US'));
    body.push(h('section', { class: 'card readbox' }, h('b', { text: '读完了吗？' }),
      h('div', { class: 'seg', role: 'group', 'aria-label': '总结状态' }, ['未读', '已读', '需重读'].map(function (x) {
        return h('button', { class: st === x ? 'on' + (x === '已读' ? ' ok' : x === '需重读' ? ' warn' : '') : null, type: 'button', 'aria-pressed': String(st === x), onclick: function () { S.setKey('sum', id, x); render(); } }, x);
      })), h('p', { class: 'muted', text: '只记在这台设备上。用「备份和同步」里的「复制今日进度」发给管家，网站的正式状态才会更新。' })));
    if (nq) body.push(quiz(s));
    return {
      head: band('phead', back, h('div', { class: 'row' }, h('span', { class: 'chip acc', text: s.subject + (s.chapter ? ' · 第 ' + s.chapter + ' 章' : '') }), chip(st)), h('h1', { text: s.title }),
        h('div', { class: 'sub', text: [s.minutes ? '读完约 ' + s.minutes + ' 分钟' : '', nq ? '自测 ' + nq + ' 题' : '', s.edition ? '按 ' + s.edition + ' 版教材' : ''].filter(Boolean).join(' · ') })),
      body: body, jump: sub === 'quiz' ? 'quiz' : null
    };
  }

  // 自测：边选边存，全部答完才能交卷
  function quiz(s) {
    var qs = [], flat = [];
    s.selfTest.forEach(function (t, i) { var q = S.parseQuestion(t); if (q) qs.push(q); else flat.push([t, i]); });
    var old = S.get('quiz')[s.id], rec = old && old.ans ? old : { ans: {} };
    if (rec.done && rec.total !== qs.length) rec = { ans: {}, best: rec.best };       // 题目换过，重新作答
    function save() { S.setKey('quiz', s.id, rec); }
    var g = rec.done ? S.grade(qs, rec) : null;
    var root = h('section', { id: 'quiz', class: 'quiz' }, h('h2', { text: '自测 ' + s.selfTest.length + ' 题' }));
    if (g) {
      var pass = g.ok / g.total >= S.PASS - 1e-9, rel = (s.related || []).map(probById).filter(Boolean);
      root.appendChild(h('div', { class: 'card result ' + (pass ? 'pass' : 'fail'), id: 'result', role: 'status' },
        h('div', { class: 'score' }, h('b', { text: Math.round(g.ok / g.total * 100) + '%' }), h('span', { text: '答对 ' + g.ok + ' / ' + g.total })),
        h('p', { text: pass ? '达到 80%，可以做大题了。' : '还没到 80%。先回看错题对应的小节，再重做。' }),
        pass && rel.length ? h('div', { class: 'row' }, rel.map(function (p) { return h('a', { class: 'btn pri', href: '#/problem/' + p.id }, '大题 ' + p.n); })) : null,
        g.wrong.length ? [h('div', { class: 'lbl', text: '错题' }), h('div', { class: 'row' }, g.wrong.map(function (i) { return h('button', { class: 'btn warnb', type: 'button', onclick: function () { document.getElementById('q' + i).scrollIntoView({ block: 'start' }); } }, '第 ' + (i + 1) + ' 题'); }))] : null,
        h('div', { class: 'row actions' },
          g.wrong.length ? h('button', { class: 'btn', type: 'button', onclick: function () { g.wrong.forEach(function (i) { delete rec.ans[i]; }); rec.done = false; save(); render(); jumpTo('q' + g.wrong[0]); } }, '只重做错题') : null,
          h('button', { class: 'btn', type: 'button', onclick: function () { rec.ans = {}; rec.done = false; save(); render(); jumpTo('quiz'); } }, '全部重做'))));
    } else root.appendChild(h('p', { class: 'muted', text: '选项会自动保存，全部答完再交卷。多选题要全部选对才得分。' }));
    var submit = h('button', { class: 'btn pri big-b', type: 'button', onclick: function () {
      var miss = qs.findIndex(function (q, i) { return !rec.ans[i]; });
      if (miss >= 0) { jumpTo('q' + miss); toast('第 ' + (miss + 1) + ' 题还没答'); return; }
      var r = S.grade(qs, rec); rec.done = true; rec.ok = r.ok; rec.total = r.total; rec.at = Date.now(); rec.best = Math.max(rec.best || 0, r.ok / r.total);
      save(); render(); jumpTo('result');
    } });
    function label() { var left = qs.filter(function (q, i) { return !rec.ans[i]; }).length; submit.textContent = left ? '还有 ' + left + ' 题没答' : '交卷'; submit.classList.toggle('wait', left > 0); }
    qs.forEach(function (q, i) {
      var mine = rec.ans[i] || '', right = mine === q.ans, box = h('article', { class: 'card qz' + (g ? (right ? ' right' : ' wrong') : ''), id: 'q' + i });
      box.appendChild(h('div', { class: 'qh' }, h('span', { class: 'qn', text: '第 ' + (i + 1) + ' 题' }), h('span', { class: 'chip', text: q.multi ? '多选' : '单选' }), g ? h('span', { class: 'chip ' + (right ? 'ok' : 'warn'), text: right ? '答对' : '答错' }) : null));
      box.appendChild(h('p', { class: 'qs', text: q.stem }));
      var ops = h('div', { class: 'ops', role: 'group', 'aria-label': '第 ' + (i + 1) + ' 题选项' });
      q.opts.forEach(function (o) {
        var on = mine.indexOf(o.k) >= 0, key = q.ans.indexOf(o.k) >= 0;
        var b = h('button', { type: 'button', class: 'op' + (g ? (key ? ' key' : on ? ' bad' : '') : ''), 'aria-pressed': String(on), disabled: !!g }, h('b', { text: o.k }), h('span', { text: o.t }), g && (key || on) ? h('em', { text: key ? (on ? '选对' : '正确答案') : '选错' }) : null);
        b.addEventListener('click', function () {
          var cur = rec.ans[i] || '';
          cur = q.multi ? (cur.indexOf(o.k) >= 0 ? cur.replace(o.k, '') : (cur + o.k).split('').sort().join('')) : o.k;
          if (cur) rec.ans[i] = cur; else delete rec.ans[i];
          ops.querySelectorAll('.op').forEach(function (x, j) { x.setAttribute('aria-pressed', String(cur.indexOf(q.opts[j].k) >= 0)); });
          save(); label();
        });
        ops.appendChild(b);
      });
      box.appendChild(ops);
      if (g) box.appendChild(h('div', { class: 'why' }, h('b', { text: q.ans }), q.why));
      root.appendChild(box);
    });
    if (!g && qs.length) { label(); root.appendChild(submit); }
    flat.forEach(function (f) { root.appendChild(flash(f[0], s.id + ':t' + f[1], false, '第 ' + (f[1] + 1) + ' 题（不计分）')); });
    return root;
  }
  function jumpTo(id) { var e = document.getElementById(id); if (e) e.scrollIntoView({ block: 'start' }); }

  /* ---------- 学习计时 ---------- */
  function subjectNames() {
    var l = ((state.roadmap && state.roadmap.subjects) || []).map(function (x) { return x.name; });
    return l.length ? l : ((state.progress && state.progress.subjects) || []).map(function (x) { return x.name; });
  }
  function picks(label, names, cur, on, show) {
    return h('div', { class: 'pickbox' }, h('div', { class: 'lbl', text: label }), h('div', { class: 'picks', role: 'group', 'aria-label': label }, names.map(function (n) {
      return h('button', { type: 'button', class: 'pick', 'aria-pressed': String(n === cur), onclick: function () { on(n); render(); } }, show ? show(n) : n);
    })));
  }
  function field(id, label, attrs) {
    var i = h('input', Object.assign({ id: id, class: 'in' }, attrs));
    i.value = ui.form[id] != null ? ui.form[id] : (attrs.value || '');
    i.addEventListener('input', function () { ui.form[id] = i.value; });
    return h('label', { class: 'field', for: id }, h('span', { text: label }), i);
  }
  function val(id) { return document.getElementById(id).value.trim(); }
  function finish(minutes) {
    var r = S.finish(minutes); ui.form['fix'] = null;
    toast(r < 0 ? '没有存上，计时还在，请先导出备份' : r ? '已记录 ' + S.text(r) : '不足 1 分钟，没有记录'); render();
  }
  // 连续计时超过 3 小时：可能忘了停
  function forgotBox() {
    var t = S.timer(), max = Math.floor(S.elapsed(t) / 60000);
    return h('section', { class: 'card forgot', role: 'alert' },
      h('b', { text: '已经连续计时 ' + S.text(Date.now() - t.run) + '，是不是忘了停？' }),
      h('div', { class: 'row' }, h('button', { class: 'btn pri', type: 'button', onclick: function () { S.keepGoing(); render(); } }, '还在学，继续')),
      h('div', { class: 'inline' }, field('fix', '改成实际学了多少分钟', { type: 'number', inputmode: 'numeric', min: '1', max: String(max) }),
        h('button', { class: 'btn', type: 'button', onclick: function () {
          var m = Number(val('fix')); if (!(m >= 1 && m <= max)) { toast('请填 1 到 ' + max + ' 之间的分钟数'); return; }
          finish(m);
        } }, '保存并结束')));
  }
  function viewTimer() {
    var t = S.timer(), n = studyNow(), today = S.day(), names = subjectNames(), recs = S.records();
    var sub = ui.tsub || (recs[0] && names.indexOf(recs[0].sub) >= 0 ? recs[0].sub : names[0]), act = ui.tact || ACTS[0];
    var clock = h('div', { class: 'clock', 'data-elapsed': '', text: S.clock(t ? S.elapsed(t) : 0) });
    var head = band('timer', h('h1', { text: '学习计时' }),
      h('div', { class: 'sub', text: t ? shortName(t.sub) + ' · ' + t.act + (t.run ? '' : ' · 已暂停') : '锁屏、切走、关掉网页，都照常计时' }), clock,
      t ? h('div', { class: 'row tbtn' },
        t.run ? h('button', { class: 'btn', type: 'button', onclick: function () { S.pause(); render(); } }, '暂停') : h('button', { class: 'btn', type: 'button', onclick: function () { S.resume(); render(); } }, '继续'),
        h('button', { class: 'btn cta', type: 'button', onclick: function () { finish(); } }, '结束并记录'))
        : h('div', { class: 'row tbtn' }, h('button', { class: 'btn cta', type: 'button', onclick: function () {
          if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
          if (!S.start(sub, act)) toast('没有存上，计时没有开始'); render();
        } }, '开始')));
    var body = [];
    if (S.forgot()) body.push(forgotBox());
    if (/iP(hone|ad|od)|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1 && navigator.standalone === false)
      body.push(h('div', { class: 'note', text: '建议从主屏幕图标打开：点 Safari 的「分享」，选「添加到主屏幕」。主屏幕版和 Safari 的记录不相通，请固定用一个。' }));
    if (!t) body.push(h('section', { class: 'card' }, picks('科目', names, sub, function (x) { ui.tsub = x; }, shortName), picks('在做什么', ACTS, act, function (x) { ui.tact = x; })));

    // 今日、本周、各科
    var max = Math.max.apply(null, [3600000].concat(Object.keys(n.week.days).map(function (k) { return n.week.days[k]; })));
    var bars = h('div', { class: 'wk', role: 'img', 'aria-label': '本周每天学习时长：' + '一二三四五六日'.split('').map(function (w, i) { return '周' + w + ' ' + S.text(n.week.days[S.addDays(n.from, i)] || 0); }).join('，') },
      '一二三四五六日'.split('').map(function (w, i) {
        var d = S.addDays(n.from, i), ms = n.week.days[d] || 0;
        return h('div', { class: d === today ? 'td' : null, title: '周' + w + '：' + S.text(ms) }, h('span', { class: 'wv', text: ms >= 360000 ? hours(ms) : '' }), h('i', { style: 'height:' + (ms / max * 100) + '%' }), h('span', { class: 'wl', text: w }));
      }));
    body.push(h('section', { class: 'card stats' },
      h('div', { class: 'two-n' },
        h('div', null, h('span', { class: 'lbl', text: '今日' }), h('b', { 'data-today': '', text: S.text(n.today.total) })),
        h('div', null, h('span', { class: 'lbl', text: '本周' }), h('b', { text: hours(n.week.total) + (n.goal ? ' / ' + n.goal : '') + ' 小时' }))),
      n.goal ? bar(Math.min(n.week.total / 3600000, n.goal), n.goal, '本周学习时长') : h('p', { class: 'muted', text: '还没设每周目标，在下面设一次就行。' }),
      h('div', { class: 'lbl', text: '本周每天（小时）' }), bars,
      Object.keys(n.week.by).length ? [h('div', { class: 'lbl', text: '本周各科' }), h('ul', { class: 'bysub' }, Object.keys(n.week.by).sort(function (a, b) { return n.week.by[b] - n.week.by[a]; }).map(function (k) {
        return h('li', null, h('span', { text: shortName(k) }), h('span', { class: 'bar' }, h('i', { style: 'width:' + n.week.by[k] / n.week.total * 100 + '%' })), h('b', { text: S.text(n.week.by[k]) }));
      }))] : null));

    // 补记
    var msub = ui.msub || sub, mact = ui.mact || act;
    body.push(h('section', { class: 'card sec' }, fold('timer:manual', '补记一段', h('div', { class: 'dbody' },
      h('div', { class: 'inline' }, field('m-day', '日期', { type: 'date', value: today, max: today }), field('m-min', '分钟', { type: 'number', inputmode: 'numeric', min: '1', max: '960', placeholder: '例如 45' })),
      picks('科目', names, msub, function (x) { ui.msub = x; }, shortName), picks('在做什么', ACTS, mact, function (x) { ui.mact = x; }),
      h('button', { class: 'btn pri', type: 'button', onclick: function () {
        var d = val('m-day'), m = Math.round(Number(val('m-min')));
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d > today) { toast('请选今天或以前的日期'); return; }
        if (!(m >= 1 && m <= 960)) { toast('请填 1 到 960 之间的分钟数'); return; }
        if (!S.addManual(d, msub, mact, m)) { toast('没有存上'); return; }
        ui.form['m-min'] = null; toast('已补记 ' + S.text(m * 60000)); render();
      } }, '保存')))));

    // 每周目标
    var goals = S.get('goals'), gk = Object.keys(goals).sort();
    body.push(h('section', { class: 'card sec' }, fold('timer:goal', '每周目标', h('div', { class: 'dbody' },
      h('p', { class: 'muted', text: '不同阶段可以设不同目标，到日期自动切换。只存在这台设备上。' }),
      gk.length ? h('ul', { class: 'rows' }, gk.map(function (k) {
        return h('li', null, h('span', { text: '从 ' + k + ' 起' }), h('b', { text: '每周 ' + goals[k] + ' 小时' }), h('button', { class: 'btn ghost', type: 'button', 'aria-label': '删除从 ' + k + ' 起的目标', onclick: function () { S.setKey('goals', k, null); render(); } }, '删除'));
      })) : null,
      h('div', { class: 'inline' }, field('g-day', '从哪天起', { type: 'date', value: S.weekStart(today) }), field('g-h', '每周小时', { type: 'number', inputmode: 'decimal', min: '1', max: '100', placeholder: '例如 25' }),
        h('button', { class: 'btn pri', type: 'button', onclick: function () {
          var d = val('g-day'), x = Number(val('g-h'));
          if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !(x >= 1 && x <= 100)) { toast('请填日期和 1 到 100 之间的小时数'); return; }
          S.setKey('goals', d, x); ui.form['g-h'] = ui.form['g-day'] = null; toast('已保存目标'); render();
        } }, '保存'))), !gk.length)));

    // 记录
    if (recs.length) body.push(h('section', { class: 'card' }, h('h2', { text: '最近记录' }), h('ul', { class: 'rows' }, recs.slice(0, ui.more ? 200 : 8).map(function (r) {
      return h('li', null, h('span', null, h('b', { text: shortName(r.sub) + ' · ' + r.act }), h('span', { class: 'muted', text: fmtDate(r.day) + (r.manual ? ' · 补记' : '') })), h('b', { text: S.text(r.ms) }),
        ui.del === r.id ? h('button', { class: 'btn warnb', type: 'button', onclick: function () { S.setKey('log', r.id, null); ui.del = null; toast('已删除'); render(); } }, '确认删除')
          : h('button', { class: 'btn ghost', type: 'button', 'aria-label': '删除 ' + fmtDate(r.day) + ' ' + shortName(r.sub) + ' ' + S.text(r.ms), onclick: function () { ui.del = r.id; render(); } }, '删除'));
    })), recs.length > 8 && !ui.more ? h('button', { class: 'btn ghost', type: 'button', onclick: function () { ui.more = true; render(); } }, '显示更多') : null));
    return { head: head, body: body };
  }

  /* ---------- 备份和同步 ---------- */
  function progressText() {
    var today = S.day(), n = studyNow(), out = ['【学习进度 ' + today + '】'], fix = [];
    function by(t) { var k = Object.keys(t.by); return k.length ? '（' + k.map(function (x) { return shortName(x) + ' ' + S.text(t.by[x]); }).join('，') + '）' : ''; }
    out.push('今日学习：' + S.text(n.today.total) + by(n.today));
    out.push('本周学习：' + S.text(n.week.total) + (n.goal ? '，目标 ' + n.goal + ' 小时' : ''));
    var plan = todayPlan();
    if (plan && !plan.upcoming) {
      out.push('今日清单：完成 ' + plan.items.filter(function (t) { return t.done; }).length + ' / ' + plan.items.length);
      plan.items.forEach(function (t) { out.push((t.done ? '✓ ' : '○ ') + t.text); });
    }
    var q = S.get('quiz');
    state.summaries.forEach(function (s) { var r = q[s.id]; if (r && r.done && r.total) out.push('自测《' + s.title + '》：' + r.ok + ' / ' + r.total + '（' + Math.round(r.ok / r.total * 100) + '%）'); });
    // 只列和网站正式状态不同的
    state.problems.forEach(function (p) { var a = S.get('status')[p.id]; if (a && a !== remoteStatus(p.id).status) fix.push(p.id + '（大题 ' + p.n + '）→ ' + a); });
    state.summaries.forEach(function (s) {
      var a = S.get('sum')[s.id], r = ((state.progress.summaryStatus || []).filter(function (x) { return x.id === s.id; })[0] || {}).status || '未读';
      if (a && a !== r) fix.push(s.id + '（' + s.title + '）→ ' + a);
    });
    out.push(fix.length ? '请更新网站状态：\n' + fix.join('\n') : '网站状态不用更新。');
    return out.join('\n');
  }
  function copy(text, ok) {
    function old() {
      var a = h('textarea', { class: 'offscreen', readonly: true }); a.value = text; document.body.appendChild(a); a.select(); a.setSelectionRange(0, text.length);
      var r = false; try { r = document.execCommand('copy'); } catch (e) { r = false; }
      a.remove(); return r;
    }
    (navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(text).then(function () { return true; }, old) : Promise.resolve(old()))
      .then(function (r) { if (r) ok(); else toast('没有复制成功，请再点一次'); });
  }
  function download(text, name) {
    var u = URL.createObjectURL(new Blob([text], { type: 'application/json' })), a = h('a', { href: u, download: name });
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(u); }, 60000);
  }
  function exportFile() {
    var text = S.dump(), name = 'cicpa-backup-' + S.day() + '.json', touch = navigator.maxTouchPoints > 1, file = null;
    function done() { S.markBackup(); toast('备份已导出'); render(); }
    // iPhone、iPad：走系统分享，可以隔空投送或存到“文件”
    if (touch && navigator.canShare) ['application/json', 'text/plain'].some(function (type) {
      var f; try { f = new File([text], type === 'text/plain' ? name.replace('.json', '.txt') : name, { type: type }); } catch (e) { return false; }
      if (navigator.canShare({ files: [f] })) { file = f; return true; }
      return false;
    });
    if (file) navigator.share({ files: [file] }).then(done, function (e) { if (e && e.name !== 'AbortError') { download(text, name); done(); } });
    else { download(text, name); done(); }
  }
  function importText(text) {
    var b = S.read(text);
    if (b.error) { ui.msg = { bad: true, text: '没有导入：' + b.error + '。' }; render(); return; }
    var n = S.merge(b);
    ui.msg = n < 0 ? { bad: true, text: '没有导入：这台设备存不下了，原来的记录没有变。' }
      : { text: (n ? '导入完成，更新了 ' + n + ' 条记录。' : '这台设备已经是最新的，没有需要更新的记录。') + (b.skipped ? '有 ' + b.skipped + ' 条格式不对，已跳过。' : '') };
    ui.form['paste'] = null; render();
  }
  function viewBackup() {
    var last = S.lastBackup();
    var pick = h('input', { type: 'file', id: 'pickfile', class: 'offscreen', accept: '.json,.txt,application/json,text/plain' });
    pick.addEventListener('change', function () {
      var f = pick.files[0]; if (!f) return;
      if (f.size > 5e6) { ui.msg = { bad: true, text: '没有导入：文件太大，不像是本站的备份。' }; render(); return; }
      var r = new FileReader(); r.onload = function () { importText(r.result); }; r.onerror = function () { toast('读不了这个文件'); }; r.readAsText(f);
    });
    var ta = h('textarea', { id: 'paste', class: 'in', rows: '3', placeholder: '把另一台设备复制的备份粘贴到这里', 'aria-label': '粘贴备份内容' });
    ta.value = ui.form.paste || ''; ta.addEventListener('input', function () { ui.form.paste = ta.value; });
    return {
      head: band('', h('a', { class: 'back', href: '#/progress' }, '‹ 学习进度'), h('h1', { text: '备份和同步' }),
        h('div', { class: 'sub', text: last ? '这台设备上次备份：' + fmtDate(S.day(last)) : '这台设备还没有备份过' })),
      body: [
        ui.msg ? h('div', { class: ui.msg.bad ? 'err' : 'note', role: 'status' }, ui.msg.text) : null,
        h('section', { class: 'card' }, h('h2', { text: '发给管家' }), h('p', { text: '复制今天的学习时长、清单和做题状态，粘贴给管家，由管家更新网站。' }),
          h('button', { class: 'btn pri', type: 'button', onclick: function () { copy(progressText(), function () { toast('已复制，去粘贴给管家'); }); } }, '复制今日进度'),
          fold('backup:preview', '看看会复制什么', h('pre', { class: 'pre', text: progressText() }))),
        h('div', { class: 'grid two' },
          h('section', { class: 'card' }, h('h2', { text: '从这台设备导出' }), h('p', { text: '包含学习时长、自测、清单和标记，不含正在进行的计时。建议每周导出一次。' }),
            h('div', { class: 'row' }, h('button', { class: 'btn pri', type: 'button', onclick: exportFile }, '导出备份文件'),
              h('button', { class: 'btn', type: 'button', onclick: function () { copy(S.dump(), function () { S.markBackup(); toast('已复制，去另一台设备粘贴'); }); } }, '复制备份内容')),
            h('p', { class: 'muted', text: 'iPhone 和 iPad 登录同一个 Apple 账号时，在一台上复制，另一台可以直接粘贴。' })),
          h('section', { class: 'card' }, h('h2', { text: '导入到这台设备' }), h('p', { text: '会和现有记录合并：同一条以较新的为准，不会重复计时。' }),
            ta, h('div', { class: 'row' }, h('button', { class: 'btn pri', type: 'button', onclick: function () { if (!val('paste')) { toast('先粘贴备份内容'); return; } importText(val('paste')); } }, '导入粘贴的内容'),
              pick, h('label', { class: 'btn', for: 'pickfile' }, '选择备份文件')),
            S.canUndo() ? h('button', { class: 'btn ghost', type: 'button', onclick: function () { S.undo(); ui.msg = { text: '已撤销，回到导入前的记录。' }; render(); } }, '撤销上次导入') : null))
      ]
    };
  }

  function skeleton() {
    return [band('', h('div', { class: 'sk sk-t' }), h('div', { class: 'sk sk-h' }), h('div', { class: 'sk sk-t' })),
      h('div', { class: 'wrap body' }, h('div', { class: 'sk sk-block' }), h('div', { class: 'sk sk-block' }))];
  }

  /* ---------- 路由与启动 ---------- */
  // 前 5 个是手机底栏；后面的只在宽屏顶栏显示，手机从对应页面的页头进入
  var TABS = [['#/', '今日'], ['#/roadmap', '路线'], ['#/problems', '大题'], ['#/timer', '计时'], ['#/progress', '进度'], ['#/summaries', '总结', 1], ['#/cards', '复习卡', 1], ['#/dates', '日期', 1], ['#/backup', '备份', 1]];
  var PARENT = { problem: ['problems'], summary: ['summaries', 'roadmap'], summaries: ['roadmap'], cards: ['problems'], dates: ['progress'], backup: ['progress'] };
  var wide = window.matchMedia('(min-width:1100px)');
  function route() { var m = (location.hash || '#/').match(/^#\/([^/]*)\/?([^/]*)\/?(.*)$/); return { name: m ? m[1] : '', arg: m ? decodeURIComponent(m[2]) : '', sub: m ? m[3] : '' }; }
  var tabsBuilt = false;
  function renderTabs(cur) {
    var nav = document.getElementById('tabs');
    if (!tabsBuilt) {
      TABS.forEach(function (t) {
        var name = t[0].slice(2);
        nav.appendChild(h('a', { class: 'tab' + (t[2] ? ' more' : ''), href: t[0], 'data-tab': name }, h('span', { class: 'ic', html: icon(name) }), h('span', { class: 'tl-t', text: t[1] })));
      });
      if (wide.addEventListener) wide.addEventListener('change', function () { renderTabs(route().name); });
      tabsBuilt = true;
    }
    var shown = TABS.filter(function (t) { return wide.matches || !t[2]; }).map(function (t) { return t[0].slice(2); });
    var on = [cur].concat(PARENT[cur] || []).filter(function (n) { return shown.indexOf(n) >= 0; })[0];
    nav.querySelectorAll('.tab').forEach(function (a) {
      if (a.getAttribute('data-tab') === on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
  }
  function render() {
    var r = route(), v, key = location.hash || '#/';
    var y = key === lastRoute && lastHadView ? window.scrollY : null;
    renderTabs(r.name);
    document.body.setAttribute('data-route', r.name || 'home');
    if (r.name !== 'timer') ui.del = null;
    app.textContent = '';
    var alerts = [];
    if (state.offline) alerts.push(h('div', { class: 'note', text: '当前离线，显示的是上次缓存的数据。联网后会自动更新。' }));
    if (state.error) alerts.push(h('div', { class: 'err', role: 'alert', text: '数据加载失败：' + state.error + '。请稍后点击页脚“刷新数据”。' }));
    if (!state.progress) {
      if (state.error) { app.appendChild(band('', h('h1', { text: '暂时打不开' }))); app.appendChild(h('div', { class: 'wrap body' }, alerts)); }
      else add(app, skeleton());
      lastRoute = key; lastHadView = false; return;
    }
    app.removeAttribute('aria-busy'); app.removeAttribute('aria-label');
    switch (r.name) {
      case 'problems': v = viewProblems(); break;
      case 'problem': v = viewProblem(r.arg, r.sub); break;
      case 'cards': v = viewCards(); break;
      case 'progress': v = viewProgress(); break;
      case 'dates': v = viewDates(); break;
      case 'roadmap': v = viewRoadmap(); break;
      case 'summaries': v = viewSummaries(); break;
      case 'summary': v = viewSummary(r.arg, r.sub); break;
      case 'timer': v = viewTimer(); break;
      case 'backup': v = viewBackup(); break;
      default: v = viewHome();
    }
    app.appendChild(v.head);
    if (S.failed) alerts.push(h('div', { class: 'err', role: 'alert', text: '这台设备现在存不下学习记录，可能是无痕浏览或存储已满。请先导出备份，再换普通窗口打开。' }));
    if (r.name !== 'timer' && S.forgot()) alerts.push(forgotBox());
    app.appendChild(h('div', { class: 'wrap body' }, alerts, v.body));
    tick();
    document.getElementById('asof').textContent = '数据截至 ' + state.progress.asOf;
    if (y != null) window.scrollTo(0, y);
    else if (v.jump) { var t = document.getElementById(v.jump); if (t) t.scrollIntoView(); }
    else if (lastRoute != null) window.scrollTo(0, 0);
    lastRoute = key; lastHadView = true;
  }
  window.addEventListener('hashchange', render);

  // 计时显示：只改数字，不重绘页面
  var asked = false;
  function tick() {
    var t = S.timer(), tab = document.querySelector('.tab[data-tab=timer]');
    if (tab) {
      tab.classList.toggle('live', !!(t && t.run));
      tab.querySelector('.tl-t').textContent = t ? S.clock(S.elapsed(t)).replace(/:\d\d$/, '') : '计时';
      tab.setAttribute('aria-label', t ? '计时，已学 ' + S.text(S.elapsed(t)) : '计时');
    }
    if (!t) { asked = false; return; }
    document.querySelectorAll('[data-elapsed]').forEach(function (e) { e.textContent = S.clock(S.elapsed(t)); });
    var d = S.day(), all = S.text(S.totals(d, d).total);
    document.querySelectorAll('[data-today]').forEach(function (e) { e.textContent = all; });
    var f = S.forgot(); if (f && !asked && state.progress) { asked = true; render(); } else if (!f) asked = false;
  }
  setInterval(function () { if (!document.hidden) tick(); }, 1000);
  var shownDay = S.day();
  function wake() { if (S.day() !== shownDay) { shownDay = S.day(); render(); } else tick(); }      // 跨天后换成新一天的清单
  document.addEventListener('visibilitychange', function () { if (!document.hidden) wake(); });
  window.addEventListener('pageshow', wake);
  window.addEventListener('storage', function (e) { if (e.key && e.key.indexOf('cicpa:') === 0 && state.progress) render(); });      // 同一设备开了两个窗口

  // 数据有变化才重绘，避免切回页面时打断阅读
  function commit() {
    var paths = (state.index && state.index.problems) || [];
    state.problems = paths.reduce(function (a, f) { var x = files[f]; return x ? a.concat(Array.isArray(x) ? x : [x]) : a; }, [])
      .sort(function (a, b) { return a.n - b.n; });
    state.partial = paths.concat((state.index && state.index.summaries) || []).some(function (f) { return !(f in files); });
    state.summaries = ((state.index && state.index.summaries) || []).map(function (f) { return files[f]; }).filter(function (x) { return x && x.id; });
    var sig = JSON.stringify([state.progress, state.problems, state.summaries, state.roadmap, state.dates, state.error, state.offline, state.partial]);
    if (sig !== lastSig) { lastSig = sig; render(); }
  }

  function load(full) {
    if (inflight) return inflight;
    var errs = [];
    function fail(e) { errs.push(e.message || String(e)); return null; }
    state.offline = false;
    inflight = getJSON('data/index.json', true).then(function (idx) {
      state.index = idx;
      var paths = idx.problems || [], hot = paths.slice(-HOT);
      var cold = paths.concat(idx.summaries || []).filter(function (f) { return hot.indexOf(f) < 0 && (full || !(f in files)); });
      return Promise.all([
        getJSON('data/progress.json', true),
        idx.dates ? getJSON('data/' + idx.dates, true).catch(function () { return null; }) : null,
        getJSON('data/' + (idx.roadmap || 'roadmap.json'), true).catch(function () { return null; }),
        Promise.all(hot.map(function (f) { return getJSON('data/' + f, true).then(function (x) { files[f] = x; }, fail); }))
      ]).then(function (res) {
        state.progress = res[0];
        if (res[1]) state.dates = res[1].items || [];
        if (res[2]) state.roadmap = res[2];
        state.error = errs.length ? errs.join('；') : null;
        commit();
        if (!cold.length) return;
        return Promise.all(cold.map(function (f) { return getJSON('data/' + f, false).then(function (x) { files[f] = x; }, fail); }))
          .then(function () { state.error = errs.length ? errs.join('；') : null; commit(); });
      });
    }).catch(function (e) {
      state.error = e.message || String(e);
      if (/Failed to fetch|NetworkError|Load failed/i.test(state.error)) state.error = '网络连接失败';
      commit();
    }).then(function () { state.loadedAt = Date.now(); inflight = null; });
    return inflight;
  }

  var refreshBtn = document.getElementById('refresh');
  refreshBtn.addEventListener('click', function () {
    refreshBtn.disabled = true; refreshBtn.textContent = '刷新中…';
    load(true).then(function () { refreshBtn.disabled = false; refreshBtn.textContent = '刷新数据'; });
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && state.loadedAt && Date.now() - state.loadedAt > 30000) load(false);
  });
  window.addEventListener('online', function () { load(false); });
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
  }
  render();
  load(true);
})();
