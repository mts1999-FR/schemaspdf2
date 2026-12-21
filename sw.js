// Service worker : l'application s'ouvre hors ligne, la lecture des photos (Tesseract) est gardée après un premier téléchargement.
const VERSION = 'v4';
const APP = 'app-' + VERSION, OCR = 'ocr-v1', FONTS = 'fonts-v1';
const SHELL = ['./', 'index.html', 'app.js', 'pdf.min.js', 'pdf.worker.min.js', 'demo.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];
// fichiers de Tesseract servis sous ./ocr/ mais téléchargés depuis jsDelivr la première fois
const OCR_SRC = [
  [/\/ocr\/tesseract\.min\.js$/, 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js', 'text/javascript'],
  [/\/ocr\/worker\.min\.js$/, 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js', 'text/javascript'],
  [/\/ocr\/core\/(tesseract-core[\w-]*\.wasm(\.js)?)$/, m => 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1/' + m[1], m => m[1].endsWith('.js') ? 'text/javascript' : 'application/wasm'],
  [/\/ocr\/lang\/eng\.traineddata\.gz$/, 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int/eng.traineddata.gz', 'application/octet-stream']
];

self.addEventListener('install', e => { e.waitUntil(caches.open(APP).then(c => c.addAll(SHELL))); });
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('app-') && k !== APP) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('message', e => { if (e.data === 'skip') self.skipWaiting(); });

async function ocrFile(req, rule, m) {
  const cache = await caches.open(OCR);
  const hit = await cache.match(req.url);
  if (hit) return hit;
  const src = typeof rule[1] === 'function' ? rule[1](m) : rule[1];
  const type = typeof rule[2] === 'function' ? rule[2](m) : rule[2];
  const r = await fetch(src, { mode: 'cors' });
  if (!r.ok) return new Response('', { status: 502 });
  // réponse recréée « de même origine » : utilisable comme script de worker
  const res = new Response(await r.blob(), { headers: { 'Content-Type': type } });
  await cache.put(req.url, res.clone());
  return res;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    for (const rule of OCR_SRC) { const m = url.pathname.match(rule[0]); if (m) { e.respondWith(ocrFile(req, rule, m)); return; } }
    // application : cache d'abord, réseau ensuite (les mises à jour passent par une nouvelle version du service worker)
    e.respondWith((async () => {
      const c = await caches.open(APP);
      const hit = await c.match(req, { ignoreSearch: true }) || (req.mode === 'navigate' ? await c.match('index.html') : null);
      if (hit) return hit;
      try { return await fetch(req); } catch (err) { return new Response('Hors ligne', { status: 503 }); }
    })());
    return;
  }
  // polices Google : gardées après le premier chargement
  if (/fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) {
    e.respondWith((async () => {
      const c = await caches.open(FONTS), hit = await c.match(req);
      if (hit) return hit;
      try { const r = await fetch(req); if (r.ok || r.type === 'opaque') c.put(req, r.clone()); return r; } catch (err) { return new Response('', { status: 503 }); }
    })());
  }
});
