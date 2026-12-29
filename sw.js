// Κρατά την εφαρμογή στο κινητό, ώστε να ανοίγει και χωρίς ίντερνετ.
const V = 'scan-2', CORE = ['./', 'index.html', 'app.css', 'app.js', 'imaging.js', 'pdf.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
oninstall = e => e.waitUntil(caches.open(V).then(c => c.addAll(CORE)).then(() => skipWaiting()));
onactivate = e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('scan-') && n !== V).map(n => caches.delete(n)))).then(() => clients.claim()));
onfetch = e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => {
    const net = fetch(e.request).then(r => { if (r.ok) { const k = r.clone(); e.waitUntil(caches.open(V).then(c => c.put(e.request, k))); } return r; });
    if (hit) { if (!e.request.url.includes('/ocr/')) e.waitUntil(net.catch(() => {})); return hit; }
    return net;
  }));
};
