/* CICPA 2027 备考站 —— 原生 JS，无构建、无外部依赖。
 * 数据：data/index.json（清单）→ data/progress.json、data/problems/*.json、data/dates.json（可选）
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
  var LS = { status: 'cicpa:status', cards: 'cicpa:cards' };
  var STATUSES = ['待做', '已做完', '没懂，待复讲'];
  var state = { progress: null, problems: [], dates: [], index: null, error: null, offline: false, partial: false, loadedAt: 0 };
  var files = {};            // 'problems/0001.json' → 题目对象（或数组）
  var ui = { open: {}, shown: {}, q: '' }; // 重绘时保留：展开的折叠块、翻开的答案、搜索词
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
  function store(key, val) {
    try {
      if (val === undefined) return JSON.parse(localStorage.getItem(key) || '{}');
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) { return {}; }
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
    if (/已完成|已做完|记得/.test(s)) return 'chip ok';
    if (/没懂|待复讲/.test(s)) return 'chip warn';
    if (/进行中/.test(s)) return 'chip acc';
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
    var loc = store(LS.status)[id];
    return loc ? { status: loc, note: '本机标记', local: true } : remoteStatus(id);
  }
  function counts() {
    var ps = state.problems, total = Math.max(ps.length, ((state.index && state.index.problems) || []).length);
    var done = 0, again = [];
    ps.forEach(function (p) { var s = statusOf(p.id).status; if (s === '已做完') done++; else if (/没懂/.test(s)) again.push(p); });
    return { total: total, done: done, again: again };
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
      var r = store(LS.cards)[key];
      ops.querySelectorAll('.rate').forEach(function (b) {
        var on = b.dataset.v === r;
        b.classList.toggle('sel', on); b.classList.toggle('ok', b.dataset.v === 'ok'); b.classList.toggle('warn', b.dataset.v === 'again');
        b.setAttribute('aria-pressed', String(on));
      });
    }
    function rateBtn(v, label) {
      return h('button', { class: 'btn rate', type: 'button', 'data-v': v, hidden: !shown, onclick: function () {
        var m = store(LS.cards); if (m[key] === v) delete m[key]; else m[key] = v; store(LS.cards, m); paintRate();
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
        var m = store(LS.status); m[p.id] = s; store(LS.status, m); render();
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
      folds.appendChild(fold(p.id + ':s' + i, s.title, h('div', { class: 'dbody' }, para(s.lines)), false, i + 1));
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

  // 备考周历：从第一道大题那周起，到考试那周止，每格一周
  function weeks() {
    var first = state.problems.length ? Date.parse(state.problems[0].date + 'T00:00:00+08:00') : Date.now();
    if (isNaN(first) || first > Date.now()) first = Date.now();
    var total = Math.min(80, Math.max(1, Math.ceil((EXAM_START - first) / WEEK)));
    var cur = Math.min(total - 1, Math.max(0, Math.floor((Date.now() - first) / WEEK)));
    var strip = h('div', { class: 'weeks', 'aria-hidden': 'true' });
    for (var i = 0; i < total; i++) strip.appendChild(h('i', { class: i < cur ? 'past' : i === cur ? 'now' : i === total - 1 ? 'exam' : null }));
    return h('div', { class: 'weeksbox' },
      h('div', { class: 'weeks-h' }, h('span', { text: '备考第 ' + (cur + 1) + ' 周，共 ' + total + ' 周' }), h('span', { text: '考试周 →' })),
      strip);
  }

  /* ---------- 页面 ---------- */
  function viewHome() {
    var days = daysTo(EXAM_START), c = counts(), P = state.progress;
    var head = band('hero',
      h('div', { class: 'hero-in' },
        h('div', { class: 'cd' },
          h('div', { class: 'cd-l', text: '距 CICPA 专业阶段考试' }),
          h('div', { class: 'cd-num' }, h('span', { class: 'big', text: days > 0 ? String(days) : '0' }), h('span', { class: 'unit', text: '天' })),
          h('div', { class: 'sub', text: '2027 年 8 月 28 日起 · 北京时间' })),
        h('div', { class: 'kpis' },
          h('div', { class: 'kpi' }, h('b', { text: String(c.total) }), h('span', { text: '已推送大题' })),
          h('div', { class: 'kpi' }, h('b', { text: String(c.done) }), h('span', { text: '已做完' })),
          h('div', { class: 'kpi' }, h('b', { text: String(c.again.length) }), h('span', { text: '待复讲' })),
          h('div', { class: 'kbar' }, bar(c.done, c.total, '做题进度'))),
        weeks(),
        P ? h('div', { class: 'phase' }, h('span', { class: 'chip acc', text: P.currentPhase }), h('span', { text: '当前：' + P.currentSubject + ' · ' + P.currentTopic })) : null));

    var body = [];
    var latest = state.problems[state.problems.length - 1];
    if (latest) {
      var nc = (latest.cards || []).length, nv = (latest.variant || []).length;
      body.push(h('div', { class: 'sechead' }, h('h2', { text: '今日大题' }), h('a', { class: 'btn ghost', href: '#/problems' }, '全部大题 →')));
      body.push(h('article', { class: 'card today' },
        probChips(latest),
        h('h3', { text: latest.title }),
        h('div', { class: 'q' }, h('p', { class: 'clamp', text: (latest.question || []).join('\n') })),
        h('div', { class: 'muted', text: fmtDate(latest.date) + ' · 共 ' + (latest.requirements || []).length + ' 问' + (latest.journal && latest.journal.length ? ' · 含会计分录' : '') }),
        h('div', { class: 'row actions' },
          h('a', { class: 'btn cta', href: '#/problem/' + latest.id }, '开始做题 →'),
          nc || nv ? h('a', { class: 'btn', href: '#/problem/' + latest.id + '/cards' }, '复习卡 ' + nc + ' 张' + (nv ? ' · 变形 ' + nv + ' 道' : ''))
            : h('span', { class: 'muted', text: '复习卡下午 1 点推送' }))));
    } else body.push(h('p', { class: 'empty', text: '还没有大题，等管家推送。' }));

    if (c.again.length) {
      body.push(h('h2', { text: '待复讲' }));
      body.push(h('div', { class: 'list two' }, c.again.slice().reverse().map(problemItem)));
    }

    var cols = h('div', { class: 'grid two' });
    var nd = nextDate();
    if (nd) cols.appendChild(h('section', null, h('div', { class: 'sechead' }, h('h2', { text: '下一个关键日期' }), h('a', { class: 'btn ghost', href: '#/dates' }, '全部 →')), dateRow(nd, 'a', '#/dates')));
    if (P && P.log && P.log.length) {
      cols.appendChild(h('section', null, h('h2', { text: '最近动态' }), h('div', { class: 'card' }, timeline(P.log.slice(0, 4).map(function (l) {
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
    var head = band('', h('h1', { text: '大题档案' }), h('div', { class: 'sub', text: '共 ' + c.total + ' 道 · 已做完 ' + c.done + ' 道 · 待复讲 ' + c.again.length + ' 道' }), q);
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
      h('div', { class: 'sub', text: fmtDate(p.date) + (st.note ? ' · ' + st.note : '') }));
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
    var m = store(LS.cards), total = 0, ok = 0;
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
      })) : null);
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

  function skeleton() {
    return [band('', h('div', { class: 'sk sk-t' }), h('div', { class: 'sk sk-h' }), h('div', { class: 'sk sk-t' })),
      h('div', { class: 'wrap body' }, h('div', { class: 'sk sk-block' }), h('div', { class: 'sk sk-block' }))];
  }

  /* ---------- 路由与启动 ---------- */
  var TABS = [['#/', '今日'], ['#/problems', '大题'], ['#/cards', '复习卡'], ['#/progress', '进度'], ['#/dates', '日期']];
  function route() { var m = (location.hash || '#/').match(/^#\/([^/]*)\/?([^/]*)\/?(.*)$/); return { name: m ? m[1] : '', arg: m ? decodeURIComponent(m[2]) : '', sub: m ? m[3] : '' }; }
  var tabsBuilt = false;
  function renderTabs(cur) {
    var nav = document.getElementById('tabs');
    if (!tabsBuilt) {
      TABS.forEach(function (t) {
        var name = t[0].slice(2);
        nav.appendChild(h('a', { class: 'tab', href: t[0], 'data-tab': name, 'aria-label': t[1] }, h('span', { class: 'ic', html: icon(name) }), h('span', { text: t[1] })));
      });
      tabsBuilt = true;
    }
    nav.querySelectorAll('.tab').forEach(function (a) {
      var name = a.getAttribute('data-tab'), on = (cur === name) || (cur === 'problem' && name === 'problems');
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
  }
  function render() {
    var r = route(), v, key = location.hash || '#/';
    var y = key === lastRoute && lastHadView ? window.scrollY : null;
    renderTabs(r.name);
    document.body.setAttribute('data-route', r.name || 'home');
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
      default: v = viewHome();
    }
    app.appendChild(v.head);
    app.appendChild(h('div', { class: 'wrap body' }, alerts, v.body));
    document.getElementById('asof').textContent = '数据截至 ' + state.progress.asOf;
    if (y != null) window.scrollTo(0, y);
    else if (v.jump) { var t = document.getElementById(v.jump); if (t) t.scrollIntoView(); }
    else if (lastRoute != null) window.scrollTo(0, 0);
    lastRoute = key; lastHadView = true;
  }
  window.addEventListener('hashchange', render);

  // 数据有变化才重绘，避免切回页面时打断阅读
  function commit() {
    var paths = (state.index && state.index.problems) || [];
    state.problems = paths.reduce(function (a, f) { var x = files[f]; return x ? a.concat(Array.isArray(x) ? x : [x]) : a; }, [])
      .sort(function (a, b) { return a.n - b.n; });
    state.partial = paths.some(function (f) { return !(f in files); });
    var sig = JSON.stringify([state.progress, state.problems, state.dates, state.error, state.offline, state.partial]);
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
      var cold = paths.filter(function (f) { return hot.indexOf(f) < 0 && (full || !(f in files)); });
      return Promise.all([
        getJSON('data/progress.json', true),
        idx.dates ? getJSON('data/' + idx.dates, true).catch(function () { return null; }) : null,
        Promise.all(hot.map(function (f) { return getJSON('data/' + f, true).then(function (x) { files[f] = x; }, fail); }))
      ]).then(function (res) {
        state.progress = res[0];
        if (res[1]) state.dates = res[1].items || [];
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
