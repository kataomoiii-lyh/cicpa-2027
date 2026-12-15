/* CICPA 2027 备考站 —— 原生 JS，无构建、无外部依赖。
 * 数据：data/index.json（清单）→ data/progress.json、data/problems/*.json、data/dates.json（可选）
 * 注意：data/ 由“CICPA备考管家”每日自动提交，请勿改动其结构（见 CLAUDE.md）。 */
(function () {
  'use strict';
  var EXAM_START = Date.parse('2027-08-27T16:00:00Z'); // 2027-08-28 00:00 北京时间
  var LS = { status: 'cicpa:status', cards: 'cicpa:cards' };
  var state = { progress: null, problems: [], dates: [], index: null, error: null };
  var app = document.getElementById('app');

  /* ---------- 工具 ---------- */
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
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
  function store(key, val) {
    try {
      if (val === undefined) return JSON.parse(localStorage.getItem(key) || '{}');
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) { return {}; }
  }
  function getJSON(path) {
    return fetch(path + '?v=' + Date.now(), { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error(path + ' → HTTP ' + r.status);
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
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtDate(iso) { var p = String(iso).split('-'); return p.length === 3 ? (+p[1]) + ' 月 ' + (+p[2]) + ' 日' : iso; }
  function bjNow() { return Date.now(); }
  function daysTo(ts) { return Math.ceil((ts - Date.now()) / 86400000); }
  function remoteStatus(id) {
    var l = (state.progress && state.progress.problemStatus) || [];
    for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i];
    return { id: id, status: '待做', note: '' };
  }
  function statusOf(id) {
    var loc = store(LS.status)[id];
    return loc ? { status: loc, note: '本机标记', local: true } : remoteStatus(id);
  }
  function para(lines, cls) { return h('div', { class: cls || 'pbody' }, (lines || []).map(function (t) { return h('p', { text: t }); })); }

  /* ---------- 组件 ---------- */
  function flash(item, key, withRate) {
    var ans = h('div', { class: 'fa', hidden: true }, h('p', { text: item.a }));
    var rate = store(LS.cards)[key];
    var ops = h('div', { class: 'row ops' });
    var show = h('button', { class: 'btn pri', type: 'button' }, '显示答案');
    function paintRate() {
      var r = store(LS.cards)[key];
      ops.querySelectorAll('.rate').forEach(function (b) { b.classList.toggle('sel', b.dataset.v === r); b.classList.toggle('ok', b.dataset.v === 'ok'); b.classList.toggle('warn', b.dataset.v === 'again'); });
    }
    function rateBtn(v, label) {
      return h('button', { class: 'btn rate', type: 'button', 'data-v': v, onclick: function () {
        var m = store(LS.cards); if (m[key] === v) delete m[key]; else m[key] = v; store(LS.cards, m); paintRate();
      } }, label);
    }
    show.addEventListener('click', function () {
      var open = ans.hidden; ans.hidden = !open; show.textContent = open ? '收起答案' : '显示答案';
      show.className = open ? 'btn' : 'btn pri';
      ops.querySelectorAll('.rate').forEach(function (b) { b.hidden = !open; });
    });
    ops.appendChild(show);
    if (withRate !== false) { ops.appendChild(rateBtn('ok', '记得 ✓')); ops.appendChild(rateBtn('again', '忘了 ✗')); ops.querySelectorAll('.rate').forEach(function (b) { b.hidden = true; }); }
    var box = h('div', { class: 'flash' }, h('div', { class: 'fq', text: item.q }), ans, ops);
    paintRate();
    return box;
  }

  function statusButtons(p) {
    var cur = statusOf(p.id);
    var wrap = h('div', { class: 'row' });
    ['待做', '已做完', '没懂，待复讲'].forEach(function (s) {
      var cls = 'btn' + (cur.status === s ? ' sel' + (s === '已做完' ? ' ok' : s !== '待做' ? ' warn' : '') : '');
      wrap.appendChild(h('button', { class: cls, type: 'button', onclick: function () {
        var m = store(LS.status); m[p.id] = s; store(LS.status, m); render();
      } }, s));
    });
    return wrap;
  }

  function renderProblem(p, opts) {
    opts = opts || {};
    var st = statusOf(p.id);
    var root = h('article', { class: 'card' });
    root.appendChild(h('div', { class: 'row' }, chip('大题 ' + p.n), h('span', { class: 'chip acc', text: p.subject + ' · ' + p.topic }), chip(p.type), chip(st.status)));
    root.appendChild(h('h1', { text: p.title }));
    root.appendChild(h('div', { class: 'muted', text: fmtDate(p.date) + (st.note ? ' · ' + st.note : '') }));
    root.appendChild(h('h2', { text: '题目' }));
    root.appendChild(h('div', { class: 'q' }, para(p.question)));
    if (p.requirements && p.requirements.length) {
      root.appendChild(h('div', { class: 'pbody' }, h('b', { text: '要求：' }), h('ol', { class: 'req' }, p.requirements.map(function (t) { return h('li', { text: t }); }))));
    }
    root.appendChild(h('div', { class: 'row', style: 'margin-top:12px' }, statusButtons(p)));
    (p.solution || []).forEach(function (s, i) {
      var lines = s.lines || [];
      root.appendChild(h('details', null, h('summary', { text: '解析 ' + (i + 1) + '：' + s.title }), h('div', { class: 'dbody' }, para(lines))));
    });
    if (p.journal && p.journal.length) {
      root.appendChild(h('details', null, h('summary', { text: '会计分录' }), h('div', { class: 'dbody' }, h('div', { class: 'jwrap' }, h('div', { class: 'journal', text: p.journal.join('\n') })))));
    }
    if (p.expansion && p.expansion.length) {
      root.appendChild(h('details', { open: opts.open ? true : null }, h('summary', { text: '考点发散' }), h('div', { class: 'dbody pbody' }, h('ol', null, p.expansion.map(function (t) { return h('li', { text: t }); })))));
    }
    if (p.points && p.points.length) {
      root.appendChild(h('h3', { text: '考点清单', style: 'margin-top:16px' }));
      root.appendChild(h('div', { class: 'tags' }, p.points.map(function (t) { return h('span', { class: 'chip acc', text: t }); })));
    }
    return root;
  }

  function cardsSection(p) {
    var frag = h('section', null);
    if (p.cards && p.cards.length) {
      frag.appendChild(h('h2', { text: '复习卡 · 大题 ' + p.n }));
      p.cards.forEach(function (c, i) { frag.appendChild(flash(c, p.id + ':c' + i)); });
    }
    if (p.variant && p.variant.length) {
      frag.appendChild(h('h2', { text: '变形小题' }));
      p.variant.forEach(function (c, i) { frag.appendChild(flash(c, p.id + ':v' + i, false)); });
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

  /* ---------- 页面 ---------- */
  function viewHome() {
    var v = h('div');
    var days = daysTo(EXAM_START);
    var ps = state.problems, done = ps.filter(function (p) { return statusOf(p.id).status === '已做完'; }).length;
    var total = ps.length;
    var hero = h('div', { class: 'hero' });
    hero.appendChild(h('div', { class: 'card' },
      h('div', { class: 'muted', text: '距专业阶段考试（2027-08-28 起，北京时间）' }),
      h('div', { class: 'count' }, h('span', { class: 'big', text: days > 0 ? String(days) : '0' }), h('span', { text: '天' })),
      h('div', { class: 'muted', text: state.progress ? state.progress.currentPhase : '' })));
    hero.appendChild(h('div', { class: 'card' },
      h('div', { class: 'stats' },
        h('div', { class: 'stat' }, h('b', { text: String(total) }), h('span', { text: '已推送大题' })),
        h('div', { class: 'stat' }, h('b', { text: String(done) }), h('span', { text: '已做完' })),
        h('div', { class: 'stat' }, h('b', { text: String(ps.filter(function (p) { return /没懂/.test(statusOf(p.id).status); }).length) }), h('span', { text: '待复讲' }))),
      h('div', { class: 'bar' }, h('i', { style: 'width:' + (total ? Math.round(done / total * 100) : 0) + '%' })),
      state.progress ? h('div', { class: 'muted', text: '当前：' + state.progress.currentSubject + ' · ' + state.progress.currentTopic }) : null));
    v.appendChild(hero);
    var nd = nextDate();
    if (nd) {
      var dd = new Date(nd.start);
      v.appendChild(h('a', { class: 'card nextdate', href: '#/dates', style: 'display:flex;text-decoration:none;color:inherit' },
        h('div', { class: 'd' }, h('b', { text: String(Math.max(0, daysTo(Date.parse(nd.start)))) }), '天后'),
        h('div', null, h('b', { text: nd.label }), h('div', { class: 'muted', text: nd.when }))));
    }
    var latest = ps[ps.length - 1];
    if (latest) {
      v.appendChild(h('div', { class: 'sechead' }, h('h2', { text: '最新大题' }), h('a', { class: 'btn', href: '#/problems' }, '全部大题')));
      v.appendChild(renderProblem(latest));
      v.appendChild(h('div', { class: 'row' }, h('a', { class: 'btn', href: '#/problem/' + latest.id }, '单独打开这道题')));
      var withCards = ps.slice().reverse().filter(function (p) { return p.cards && p.cards.length; })[0];
      if (withCards) { v.appendChild(cardsSection(withCards)); }
    } else v.appendChild(h('p', { class: 'empty', text: '还没有大题，等管家推送。' }));
    if (state.progress && state.progress.log && state.progress.log.length) {
      v.appendChild(h('h2', { text: '最近动态' }));
      v.appendChild(h('div', { class: 'card' }, h('ul', { class: 'tl' }, state.progress.log.slice(0, 5).map(function (l, i) { return h('li', { class: i === 0 ? 'on' : '' }, h('b', { text: l.date }), h('div', { text: l.text })); }))));
    }
    return v;
  }

  function viewProblems() {
    var v = h('div', null, h('h1', { text: '大题档案' }));
    var q = h('input', { class: 'search', type: 'search', placeholder: '搜索标题、专题或考点', 'aria-label': '搜索大题', enterkeyhint: 'search' });
    var list = h('div', { class: 'list two' });
    function paint() {
      var kw = q.value.trim().toLowerCase();
      list.textContent = '';
      var arr = state.problems.slice().reverse().filter(function (p) {
        return !kw || (p.title + p.topic + p.subject + (p.points || []).join(' ')).toLowerCase().indexOf(kw) >= 0;
      });
      if (!arr.length) list.appendChild(h('p', { class: 'empty', text: '没有匹配的大题' }));
      arr.forEach(function (p) {
        list.appendChild(h('a', { class: 'item', href: '#/problem/' + p.id },
          h('div', { class: 'no', text: String(p.n) }),
          h('div', { class: 'tx' }, h('b', { text: p.title }), h('span', { class: 'muted', text: p.subject + ' · ' + p.topic + ' · ' + fmtDate(p.date) })),
          chip(statusOf(p.id).status)));
      });
    }
    q.addEventListener('input', paint);
    v.appendChild(q); v.appendChild(list); paint();
    return v;
  }

  function viewProblem(id) {
    var i = state.problems.findIndex(function (p) { return p.id === id; });
    if (i < 0) return h('div', null, h('p', { class: 'empty', text: '找不到这道题' }), h('a', { class: 'btn', href: '#/problems' }, '返回大题档案'));
    var p = state.problems[i], v = h('div');
    v.appendChild(h('a', { class: 'btn', href: '#/problems' }, '← 大题档案'));
    v.appendChild(renderProblem(p, { open: true }));
    v.appendChild(cardsSection(p));
    var prev = state.problems[i - 1], next = state.problems[i + 1];
    v.appendChild(h('div', { class: 'pager' },
      prev ? h('a', { class: 'btn', href: '#/problem/' + prev.id }, '← 大题 ' + prev.n) : h('span'),
      next ? h('a', { class: 'btn', href: '#/problem/' + next.id }, '大题 ' + next.n + ' →') : h('span')));
    return v;
  }

  function viewCards() {
    var v = h('div', null, h('h1', { text: '复习卡' }));
    var withCards = state.problems.filter(function (p) { return p.cards && p.cards.length; }).reverse();
    if (!withCards.length) { v.appendChild(h('p', { class: 'empty', text: '还没有复习卡（每天下午 1 点推送）' })); return v; }
    var m = store(LS.cards), total = 0, ok = 0;
    withCards.forEach(function (p) { p.cards.forEach(function (c, i) { total++; if (m[p.id + ':c' + i] === 'ok') ok++; }); });
    v.appendChild(h('div', { class: 'card' }, h('div', { class: 'muted', text: '本机“记得”进度' }), h('div', { class: 'bar' }, h('i', { style: 'width:' + Math.round(ok / total * 100) + '%' })), h('div', { text: ok + ' / ' + total + ' 张已标记记得' })));
    withCards.forEach(function (p) {
      v.appendChild(h('h2', { text: '大题 ' + p.n + '：' + p.title }));
      p.cards.forEach(function (c, i) { v.appendChild(flash(c, p.id + ':c' + i)); });
      (p.variant || []).forEach(function (c, i) { v.appendChild(h('div', { class: 'muted', text: '变形小题' })); v.appendChild(flash(c, p.id + ':v' + i, false)); });
    });
    return v;
  }

  function viewProgress() {
    var P = state.progress, v = h('div', null, h('h1', { text: '学习进度' }));
    if (!P) return v;
    v.appendChild(h('div', { class: 'card' }, h('div', { class: 'muted', text: '截至 ' + P.asOf }), h('h3', { text: P.currentPhase }), h('div', null, '当前科目：' + P.currentSubject + ' · 专题：' + P.currentTopic)));
    function block(title, arr, nameKey, extra) {
      v.appendChild(h('h2', { text: title }));
      v.appendChild(h('div', { class: 'card' }, h('ul', { class: 'tl' }, (arr || []).map(function (x) {
        var cls = /已完成/.test(x.status) ? 'done' : /进行中/.test(x.status) ? 'on' : '';
        return h('li', { class: cls }, h('div', { class: 'row' }, h('b', { text: x[nameKey] }), chip(x.status)), extra(x) ? h('div', { class: 'muted', text: extra(x) }) : null);
      }))));
    }
    block('阶段安排', P.phases, 'name', function (x) { return x.focus; });
    block('五科进度', P.subjects, 'name', function (x) { return [x.phase, x.note].filter(Boolean).join(' · '); });
    block('会计专题', P.topics, 'name', function (x) { return x.note; });
    if (P.log && P.log.length) {
      v.appendChild(h('h2', { text: '动态记录' }));
      v.appendChild(h('div', { class: 'card' }, h('ul', { class: 'tl' }, P.log.map(function (l, i) { return h('li', { class: i === 0 ? 'on' : '' }, h('b', { text: l.date }), h('div', { text: l.text })); }))));
    }
    return v;
  }

  function viewDates() {
    var v = h('div', null, h('h1', { text: '关键日期' }));
    v.appendChild(h('p', { class: 'muted', text: '全部为北京时间。标“预估”的为按往年惯例推算，官方尚未公布。' }));
    var list = h('div', { class: 'list' });
    state.dates.forEach(function (d) {
      var past = Date.parse(d.end || d.start) < Date.now();
      list.appendChild(h('div', { class: 'card', style: 'margin:0;' + (past ? 'opacity:.55' : '') },
        h('div', { class: 'row', style: 'justify-content:space-between' }, h('b', { text: d.label }), d.estimate ? chip('预估') : h('span', { class: 'chip ok', text: '官方' })),
        h('div', { style: 'color:var(--accent);font-weight:700', text: d.when }),
        d.note ? h('div', { class: 'muted', text: d.note }) : null));
    });
    v.appendChild(list);
    v.appendChild(h('p', { class: 'muted' }, '官方公告：', h('a', { href: 'https://www.cicpa.org.cn/xxfb/tzgg/202612/t20261203_66207.html', target: '_blank', rel: 'noopener', text: '中注协 2027 年考试时间安排通知（2026-12-03）' })));
    return v;
  }

  /* ---------- 路由与启动 ---------- */
  var TABS = [['#/', '今日', '☀︎'], ['#/problems', '大题', '▤'], ['#/cards', '复习卡', '◧'], ['#/progress', '进度', '◔'], ['#/dates', '日期', '☷']];
  function route() { var m = (location.hash || '#/').match(/^#\/([^/]*)\/?(.*)$/); return { name: m ? m[1] : '', arg: m ? decodeURIComponent(m[2]) : '' }; }
  function renderTabs(cur) {
    var nav = document.getElementById('tabs'); nav.textContent = '';
    TABS.forEach(function (t) {
      var name = t[0].slice(2), on = (cur === name) || (cur === 'problem' && name === 'problems');
      nav.appendChild(h('a', { class: 'tab', href: t[0], 'aria-current': on ? 'page' : null }, h('span', { class: 'ic', 'aria-hidden': 'true', text: t[2] }), t[1]));
    });
  }
  function render() {
    var r = route(), view;
    renderTabs(r.name);
    app.textContent = '';
    if (state.error) app.appendChild(h('div', { class: 'err', text: '数据加载失败：' + state.error + '。请稍后点击页脚“刷新数据”。' }));
    if (!state.progress) { if (!state.error) app.appendChild(h('p', { class: 'loading', text: '加载中…' })); return; }
    switch (r.name) {
      case 'problems': view = viewProblems(); break;
      case 'problem': view = viewProblem(r.arg); break;
      case 'cards': view = viewCards(); break;
      case 'progress': view = viewProgress(); break;
      case 'dates': view = viewDates(); break;
      default: view = viewHome();
    }
    app.appendChild(view);
    var asof = document.getElementById('asof');
    asof.textContent = '数据截至 ' + state.progress.asOf;
  }
  var lastHash = null;
  window.addEventListener('hashchange', function () { render(); window.scrollTo(0, 0); });

  function load() {
    state.error = null;
    return getJSON('data/index.json').then(function (idx) {
      state.index = idx;
      var files = (idx.problems || []).map(function (f) { return getJSON('data/' + f); });
      return Promise.all([getJSON('data/progress.json'), Promise.all(files), idx.dates ? getJSON('data/' + idx.dates).catch(function () { return null; }) : null]);
    }).then(function (res) {
      state.progress = res[0];
      state.problems = res[1].reduce(function (a, x) { return a.concat(Array.isArray(x) ? x : [x]); }, []).sort(function (a, b) { return a.n - b.n; });
      state.dates = (res[2] && res[2].items) || [];
    }).catch(function (e) { state.error = e.message || String(e); });
  }
  document.getElementById('refresh').addEventListener('click', function () { load().then(render); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && state.progress) load().then(render); });
  render();
  load().then(render);
})();
