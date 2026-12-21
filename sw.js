/* CICPA 2027 备考站 —— 离线缓存（Service Worker）。
 * 策略：一律“联网优先”，联网成功就把结果存进缓存；断网或超时才用缓存，并加 x-sw-cache 响应头让页面显示“离线”提示。
 * 因此界面和数据更新都能立即生效，不需要改版本号；只有改了下面的 SHELL 列表时才需要把 CACHE 名字 +1。 */
var CACHE = 'cicpa-v2';
var SHELL = ['./', 'index.html', 'css/style.css', 'js/study.js', 'js/app.js', 'manifest.webmanifest', 'assets/icon-192.png', 'assets/apple-touch-icon.png'];
var TIMEOUT = 6000; // 网络超过 6 秒没响应且有缓存时，先用缓存

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(SHELL.map(function (u) { return new Request(u, { cache: 'reload' }); }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function keyOf(req) {
  var u = new URL(req.url);
  if (req.mode === 'navigate') return new URL('./', self.registration.scope).href; // 所有页面都是同一个 index.html
  return u.origin + u.pathname; // 去掉 ?v=时间戳
}
function fromCache(key) {
  return caches.match(key).then(function (r) {
    if (!r) return null;
    var hd = new Headers(r.headers); hd.set('x-sw-cache', '1');
    return r.blob().then(function (b) { return new Response(b, { status: r.status, statusText: r.statusText, headers: hd }); });
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  var key = keyOf(req);
  e.respondWith(new Promise(function (resolve, reject) {
    var settled = false, timer;
    function done(r) { if (!settled && r) { settled = true; clearTimeout(timer); resolve(r); } }
    var net = fetch(req).then(function (res) {
      if (res && res.ok && res.type === 'basic') {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { return c.put(key, copy); }).catch(function () {});
      }
      done(res);
      return res;
    });
    timer = setTimeout(function () { fromCache(key).then(done); }, TIMEOUT);
    net.catch(function (err) {
      fromCache(key).then(function (r) { if (r) done(r); else if (!settled) { settled = true; reject(err); } });
    });
  }));
});
