{
  const $ = id => document.getElementById(id), inClaude = !!window.claude;
  const MAX_SRC = 3200, MAX_OUT = 2600;
  let pages = [], doc = 1, nextId = 1, prefs = { mode: 'color', paper: 'a4', ocr: false };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem('scan-prefs') || '{}')); } catch {}
  const savePrefs = () => { try { localStorage.setItem('scan-prefs', JSON.stringify(prefs)); } catch {} };

  // ---------- επεξεργασία εικόνας (μία δουλειά τη φορά) ----------
  let worker = null, local = null, seq = 0; const wait = new Map();
  try {
    worker = new Worker('imaging.js');
    worker.onmessage = ({ data: d }) => { const p = wait.get(d.id); wait.delete(d.id); if (p) d.err ? p.no(Error(d.err)) : p.ok(d.res); };
    worker.onerror = () => { worker = null; sourceOf = null; for (const p of wait.values()) p.no(Error('worker')); wait.clear(); };
  } catch { worker = null; }
  const call = (m, move) => new Promise((ok, no) => { const id = ++seq; wait.set(id, { ok, no }); worker.postMessage({ id, ...m }, move || []); });
  let chain = Promise.resolve(), sourceOf = null;
  const queue = fn => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };

  async function pixels(blob, max) {
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }), s = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * s)); c.height = Math.max(1, Math.round(bmp.height * s));
    const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
    return { c, x, w: c.width, h: c.height };
  }
  const raw = ({ c, x, w, h }) => { const d = { data: x.getImageData(0, 0, w, h).data, w, h }; c.width = c.height = 0; return d; };
  function render(p, opt) {
    const job = async () => {
      if (sourceOf !== p.id) {
        const img = raw(await pixels(p.src, MAX_SRC));
        if (worker) await call({ op: 'source', img }, [img.data.buffer]); else local = img;
        sourceOf = p.id;
      }
      const o = { quad: p.quad, rot: p.rot, mode: p.mode, level: p.level, clean: p.clean, ...opt };
      return worker ? call({ op: 'render', opt: o }) : Imaging.render(local, o);
    };
    return queue(() => job().catch(e => { if (e.message !== 'worker') throw e; sourceOf = null; return job(); }));
  }
  function toCanvas({ data, w, h }, c = document.createElement('canvas')) {
    c.width = w; c.height = h; c.getContext('2d').putImageData(new ImageData(data, w, h), 0, 0); return c;
  }
  const toBlob = (c, type, q) => new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(Error('blob')), type, q));
  const FULL = () => [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
  const detect = async blob => Imaging.detect(raw(await pixels(blob, 340)));

  // ---------- πρόχειρο στο κινητό, για να μη χαθεί τίποτα αν κλείσει η σελίδα ----------
  const db = new Promise(ok => {
    try {
      const r = indexedDB.open('scanner', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('src'); r.result.createObjectStore('meta'); };
      r.onsuccess = () => ok(r.result); r.onerror = () => ok(null);
    } catch { ok(null); }
  });
  const tx = async (store, mode, fn) => {
    const d = await db; if (!d) return;
    return new Promise(ok => { try { const t = d.transaction(store, mode), r = fn(t.objectStore(store)); t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => ok(); } catch { ok(); } });
  };
  const persist = () => tx('meta', 'readwrite', s => s.put({ nextId, doc, name: $('name').value, pages: pages.map(({ id, quad, rot, mode, level, clean, found }) => ({ id, quad, rot, mode, level, clean, found })) }, 'doc'));

  // ---------- λίστα σελίδων ----------
  const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  function mark(seg, val) { for (const b of seg.querySelectorAll('button')) b.setAttribute('aria-pressed', String((b.dataset.m || b.dataset.t) === val)); }
  function draw() {
    const any = pages.length > 0;
    $('empty').hidden = any; $('doc').hidden = !any; $('new').hidden = !any; $('make').hidden = !any;
    document.querySelector('footer').classList.toggle('full', any);
    $('camText').textContent = any ? 'Κι άλλη σελίδα' : 'Φωτογραφία';
    mark($('modeAll'), pages.every(p => p.mode === (pages[0] || {}).mode) ? (pages[0] || prefs).mode : '');
    $('pages').innerHTML = pages.map((p, i) => `<li data-id="${p.id}"><button class="open" aria-label="Επεξεργασία σελίδας ${i + 1}">${p.thumb ? `<img src="${p.thumb}" alt="">` : '<span>Επεξεργασία…</span>'}${p.found ? '' : '<span class="warn">Έλεγξε τις άκρες</span>'}</button>
      <div class="acts"><button data-a="-1" aria-label="Μετακίνηση πιο πριν" ${i ? '' : 'disabled'}>${icon('m14 6-6 6 6 6')}</button><b>${i + 1}</b><button data-a="1" aria-label="Μετακίνηση πιο μετά" ${i < pages.length - 1 ? '' : 'disabled'}>${icon('m10 6 6 6-6 6')}</button><button data-a="del" aria-label="Διαγραφή σελίδας ${i + 1}">${icon('M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13')}</button></div></li>`).join('');
  }
  async function thumb(p) {
    const v = p.v = (p.v || 0) + 1;
    try {
      const r = await render(p, { max: 560 }); if (p.v !== v) return;
      const b = await toBlob(toCanvas(r), 'image/jpeg', .85); if (p.v !== v) return;
      if (p.thumb) URL.revokeObjectURL(p.thumb); p.thumb = URL.createObjectURL(b); draw();
    } catch { toast('Μια σελίδα δεν μπόρεσε να επεξεργαστεί.'); }
  }
  async function add(files, openAfter) {
    let bad = 0, last = null; const mine = doc;
    for (const f of files) {
      try {
        const s = await pixels(f, MAX_SRC), src = await toBlob(s.c, 'image/jpeg', .92); s.c.width = 0;
        const quad = await detect(src); if (mine !== doc) return;
        const p = last = { id: nextId++, src, quad: quad || FULL(), found: !!quad, rot: 0, mode: prefs.mode, level: 0, clean: true };
        pages.push(p); await tx('src', 'readwrite', o => o.put(src, p.id)); persist(); draw();
        if (!openAfter) thumb(p);
      } catch { bad++; }
    }
    if (bad) toast(bad === 1 ? 'Μια εικόνα δεν άνοιξε. Δοκίμασε JPG ή PNG.' : `${bad} εικόνες δεν άνοιξαν. Δοκίμασε JPG ή PNG.`);
    if (openAfter && last) { thumb(last); openEditor(last, true); }
    else if (last) $('pages').lastElementChild?.scrollIntoView({ block: 'nearest' });
  }
  for (const [id, one] of [['cam', true], ['gal', false]]) $(id).onchange = e => { if ($('noCam').open) $('noCam').close(); const f = [...e.target.files]; e.target.value = ''; if (f.length) add(f, one || f.length === 1); };

  // ---------- κάμερα ----------
  const LINK = 'https://claude.ai/artifact/CcRfMABGK9B4T2F2LvYPV8';
  let stream = null, shots = 0, saving = Promise.resolve(), opening = false;
  function stopCam() { if (stream) for (const t of stream.getTracks()) t.stop(); stream = null; $('video').srcObject = null; $('snap').disabled = true; }
  function camFailed(e) {
    const none = e && e.name === 'NotFoundError', busy = e && e.name === 'NotReadableError';
    $('noCamWhy').textContent = none ? 'Δεν βρέθηκε κάμερα σε αυτή τη συσκευή.' : busy ? 'Τη χρησιμοποιεί άλλη εφαρμογή. Κλείσε την και δοκίμασε ξανά.'
      : inClaude ? 'Μέσα στην εφαρμογή Claude οι σελίδες δεν έχουν πρόσβαση στην κάμερα: άνοιξε τον σύνδεσμο στον Chrome. Αν είσαι ήδη στον Chrome, πάτα ξανά «Φωτογραφία» και δώσε άδεια.' : 'Δώσε άδεια για την κάμερα από τις ρυθμίσεις του browser και δοκίμασε ξανά.';
    $('copyLink').hidden = !inClaude || none || busy; document.querySelector('label[for=cam]').hidden = $('cam').hidden = inClaude; $('noCam').showModal(); $('noCam').focus();
  }
  $('shoot').onclick = async () => {
    if (opening) return; opening = true;
    try {
      if (!navigator.mediaDevices) throw Error('unavailable');
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
      shots = 0; $('count').textContent = ''; $('cDone').hidden = true; $('camera').showModal(); $('camera').focus();
      const v = $('video'), t = stream.getVideoTracks()[0]; v.srcObject = stream; await v.play();
      t.onended = () => $('camera').close();
      let caps = {}; try { caps = t.getCapabilities(); } catch {}
      $('torch').hidden = !caps.torch; $('torch').setAttribute('aria-pressed', 'false'); $('snap').disabled = false;
    } catch (e) { stopCam(); if ($('camera').open) $('camera').close(); camFailed(e); }
    opening = false;
  };
  $('torch').onclick = async () => {
    const b = $('torch'), on = b.getAttribute('aria-pressed') !== 'true';
    try { await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] }); b.setAttribute('aria-pressed', String(on)); } catch { b.hidden = true; }
  };
  async function grab() {
    const v = $('video'), c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0);
    // η κανονική λήψη έχει μεγαλύτερη ανάλυση από το βίντεο, αλλά δεν υπάρχει σε όλα τα κινητά
    if (window.ImageCapture) try {
      const b = await Promise.race([new ImageCapture(stream.getVideoTracks()[0]).takePhoto(), new Promise((_, no) => setTimeout(() => no(Error('slow')), 4000))]);
      if (b && b.size) { (await createImageBitmap(b)).close(); return b; }
    } catch {}
    return toBlob(c, 'image/jpeg', .94);
  }
  $('snap').onclick = async () => {
    $('snap').disabled = true; $('flash').className = 'on'; setTimeout(() => $('flash').className = '', 80);
    try {
      const b = await grab(); shots++; saving = saving.then(() => add([b]));
      $('count').textContent = shots === 1 ? '1 σελίδα' : `${shots} σελίδες`; $('cDone').hidden = false;
    } catch { $('count').textContent = 'Δεν βγήκε, ξαναπάτα'; }
    $('snap').disabled = !stream;
  };
  $('cClose').onclick = $('cDone').onclick = () => { stopCam(); $('camera').close(); };
  $('camera').onclose = async () => { const n = shots; shots = 0; stopCam(); await saving; if (n === 1 && pages.length && !document.querySelector('dialog[open]')) openEditor(pages[pages.length - 1], true); };
  document.addEventListener('visibilitychange', () => { if (document.hidden && $('camera').open) $('camera').close(); });
  $('noCamClose').onclick = () => $('noCam').close();
  $('copyLink').onclick = async () => {
    try { await navigator.clipboard.writeText(LINK); $('copyLink').textContent = 'Αντιγράφηκε. Επικόλλησέ τον στον Chrome'; } catch { $('copyLink').textContent = LINK; }
  };

  $('pages').onclick = e => {
    const li = e.target.closest('li'), b = e.target.closest('button'); if (!b) return;
    const i = pages.findIndex(p => p.id === +li.dataset.id), p = pages[i], a = b.dataset.a;
    if (!a) return openEditor(p);
    pages.splice(i, 1);
    if (a === 'del') toast('Η σελίδα σβήστηκε.', () => { pages.splice(Math.min(i, pages.length), 0, p); draw(); persist(); });
    else pages.splice(i + +a, 0, p);
    draw(); persist();
    if (a !== 'del') document.querySelector(`li[data-id="${p.id}"] [data-a="${a}"]`)?.focus();
  };
  $('modeAll').onclick = e => {
    const m = e.target.dataset.m; if (!m) return;
    prefs.mode = m; savePrefs(); for (const p of pages) if (p.mode !== m) { p.mode = m; thumb(p); } draw(); persist();
  };
  $('new').onclick = () => $('ask').showModal(); $('askNo').onclick = () => $('ask').close();
  $('askYes').onclick = () => { $('ask').close(); clearTimeout(tt); $('toast').hidden = true; for (const p of pages) p.thumb && URL.revokeObjectURL(p.thumb); pages = []; doc++; $('name').value = ''; tx('src', 'readwrite', s => s.clear()); persist(); draw(); };

  let tt; function toast(msg, undo) {
    const t = $('toast'), b = t.querySelector('button'); t.firstElementChild.textContent = msg; b.hidden = !undo; t.hidden = false;
    b.onclick = () => { t.hidden = true; undo(); }; clearTimeout(tt); tt = setTimeout(() => t.hidden = true, 6000);
  }

  // ---------- επεξεργασία μίας σελίδας ----------
  let E = null, box = null, look = 0;
  function openEditor(p, fresh) {
    E = { p, fresh, d: { id: p.id, src: p.src, quad: p.quad.map(q => ({ ...q })), rot: p.rot, mode: p.mode, level: p.level, clean: p.clean }, url: URL.createObjectURL(p.src) };
    $('raw').onload = layout; $('raw').src = E.url;
    $('cropHint').textContent = p.found ? 'Σύρε τις γωνίες αν δεν ταιριάζουν ακριβώς.' : 'Δεν βρέθηκαν καθαρές άκρες. Σύρε τις γωνίες πάνω στο χαρτί.';
    $('level').value = p.level; $('clean').checked = p.clean; $('edit').showModal(); $('edit').focus(); tab('crop');
  }
  function closeEditor() { if (!E) return; URL.revokeObjectURL(E.url); E = null; look++; if ($('edit').open) $('edit').close(); }
  $('edit').onclose = closeEditor; $('eCancel').onclick = closeEditor;
  $('eOk').onclick = () => {
    const { p, d } = E; Object.assign(p, { found: true, quad: d.quad, rot: d.rot, mode: d.mode, level: d.level, clean: d.clean });
    if (E.fresh) { prefs.mode = d.mode; savePrefs(); }
    closeEditor(); draw(); thumb(p); persist();
  };
  function tab(t) {
    mark($('tabs'), t); $('crop').hidden = $('cropTools').hidden = t !== 'crop'; $('look').hidden = $('lookTools').hidden = t !== 'look';
    if (t === 'crop') layout(); else preview();
  }
  $('tabs').onclick = e => e.target.dataset.t && tab(e.target.dataset.t);
  async function preview() {
    const v = ++look, d = E.d; mark($('mode'), d.mode); $('cleanRow').hidden = d.mode === 'bw';
    try { const r = await render(d, { max: 1300 }); if (v === look) toCanvas(r, $('look')); } catch { toast('Η προεπισκόπηση δεν βγήκε. Δοκίμασε ξανά.'); }
  }
  $('mode').onclick = e => { if (e.target.dataset.m) { E.d.mode = e.target.dataset.m; preview(); } };
  let lt; $('level').oninput = e => { E.d.level = +e.target.value; clearTimeout(lt); lt = setTimeout(() => E && preview(), 120); };
  $('clean').onchange = e => { E.d.clean = e.target.checked; preview(); };
  $('rot').onclick = () => { E.d.rot = (E.d.rot + 1) % 4; preview(); };
  $('full').onclick = () => { E.d.quad = FULL(); quad(); };
  $('auto').onclick = async () => {
    const mine = E, q = await detect(E.p.src); if (E !== mine) return;
    if (q) { E.d.quad = q; quad(); $('cropHint').textContent = 'Σύρε τις γωνίες αν δεν ταιριάζουν ακριβώς.'; } else $('cropHint').textContent = 'Δεν βρέθηκαν καθαρές άκρες. Σύρε τις γωνίες πάνω στο χαρτί.';
  };

  const names = ['Πάνω αριστερή γωνία', 'Πάνω δεξιά γωνία', 'Κάτω δεξιά γωνία', 'Κάτω αριστερή γωνία', 'Πάνω πλευρά', 'Δεξιά πλευρά', 'Κάτω πλευρά', 'Αριστερή πλευρά'];
  $('handles').innerHTML = names.map((n, i) => `<button data-i="${i}" class="${i > 3 ? 'mid' : ''}" aria-label="${n}. Μετακίνηση με τα βέλη"></button>`).join('');
  const hs = [...$('handles').children];
  function layout() {
    if (!E || $('crop').hidden || !$('raw').naturalWidth) return;
    const s = $('stage'), k = Math.min((s.clientWidth - 48) / $('raw').naturalWidth, (s.clientHeight - 48) / $('raw').naturalHeight);
    box = { w: $('raw').naturalWidth * k, h: $('raw').naturalHeight * k };
    Object.assign($('crop').style, { width: box.w + 'px', height: box.h + 'px', left: (s.clientWidth - box.w) / 2 + 'px', top: (s.clientHeight - box.h) / 2 + 'px' }); quad();
  }
  const ro = new ResizeObserver(layout); ro.observe($('stage'));
  function quad() {
    if (!box) return;
    const p = E.d.quad.map(q => [q.x * box.w, q.y * box.h]), d = 'M' + p.map(a => a.join(' ')).join('L') + 'Z';
    $('quad').setAttribute('d', d); $('shade').setAttribute('d', `M0 0H${box.w}V${box.h}H0Z${d}`);
    hs.forEach((h, i) => {
      const a = p[i % 4], b = p[(i + 1) % 4], c = i < 4 ? a : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      h.style.left = c[0] + 'px'; h.style.top = c[1] + 'px'; if (i > 3) h.style.setProperty('--a', Math.atan2(b[1] - a[1], b[0] - a[0]) + 'rad');
    });
  }
  function move(i, dx, dy, from) {
    const q = from.map(p => ({ ...p })), cl = v => Math.min(1, Math.max(0, v));
    for (const k of i < 4 ? [i] : [i - 4, (i - 3) % 4]) q[k] = { x: cl(from[k].x + dx), y: cl(from[k].y + dy) };
    if (Imaging.convex(q)) { E.d.quad = q; quad(); }
  }
  function loupe(i) {
    const l = $('loupe'), x = l.getContext('2d'), q = E.d.quad[i], im = $('raw'), z = 2.4 * box.w / im.naturalWidth, n = 132 / z;
    x.fillStyle = '#000'; x.fillRect(0, 0, 132, 132); x.drawImage(im, q.x * im.naturalWidth - n / 2, q.y * im.naturalHeight - n / 2, n, n, 0, 0, 132, 132);
    x.strokeStyle = '#ffd23e'; x.lineWidth = 2; x.beginPath();
    for (const k of [(i + 3) % 4, (i + 1) % 4]) { const o = E.d.quad[k]; x.moveTo(66, 66); x.lineTo(66 + (o.x - q.x) * box.w * 2.4, 66 + (o.y - q.y) * box.h * 2.4); } x.stroke();
    l.style.left = q.x < .5 ? box.w - 132 + 'px' : '0'; l.style.top = '0'; l.hidden = false;
  }
  for (const h of hs) {
    const i = +h.dataset.i; let g = null;
    h.onpointerdown = e => { h.setPointerCapture(e.pointerId); g = { x: e.clientX, y: e.clientY, q: E.d.quad }; if (i < 4) loupe(i); };
    h.onpointermove = e => { if (!g) return; move(i, (e.clientX - g.x) / box.w, (e.clientY - g.y) / box.h, g.q); if (i < 4) loupe(i); };
    h.onpointerup = h.onpointercancel = h.onlostpointercapture = () => { g = null; $('loupe').hidden = true; };
    h.onkeydown = e => { const k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (k) { e.preventDefault(); move(i, k[0] * .005, k[1] * .005, E.d.quad); } };
  }

  // ---------- αναγνώριση κειμένου ----------
  let ocr = null, onOcr = null;
  const script = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(Error('load')); document.head.append(s); });
  async function bytes(url, cb) {
    const r = await fetch(url); if (!r.ok) throw Error('load'); if (!r.body) return new Uint8Array(await r.arrayBuffer());
    const parts = [], rd = r.body.getReader(); for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); cb(value.length); }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  }
  function getOcr(cb) {
    return ocr ||= (async () => {
      // ocr/worker.min.js: μία διόρθωση στο tesseract.js 7.0.0 (t.data -> t.code), αλλιώς δεν δέχεται έτοιμα δεδομένα γλώσσας
      if (!window.Tesseract) await script('ocr/tesseract.min.js');
      let n = 0; const got = k => cb((n += k) / 7320135);
      const [ell, eng] = await Promise.all(['ell', 'eng'].map(l => bytes(`ocr/${l}.bin`, got)));
      const at = f => new URL('ocr/' + f, document.baseURI).href;
      const w = await Tesseract.createWorker([{ code: 'ell', data: ell }, { code: 'eng', data: eng }], 1, {
        workerPath: at('worker.min.js'), corePath: at('core.js'), cacheMethod: 'none', logger: m => m.status === 'recognizing text' && onOcr && onOcr(m.progress), errorHandler() {}
      });
      await w.setParameters({ tessedit_pageseg_mode: '3' }); // πλήρης ανάλυση σελίδας: τίτλοι, στήλες
      return w;
    })().catch(e => { ocr = null; throw e; });
  }
  async function read(p, cb) {
    const key = JSON.stringify([p.quad, p.rot, p.level]); if (p.ocr && p.ocr.key === key) return p.ocr;
    const w = await getOcr(() => {}), c = toCanvas(await render(p, { max: MAX_OUT, mode: 'bw' })); onOcr = cb;
    const { data } = await w.recognize(c, {}, { text: true, blocks: true }), words = [];
    for (const b of data.blocks || []) for (const g of b.paragraphs) for (const l of g.lines) for (const o of l.words)
      if (o.text.trim()) words.push({ t: o.text, x0: o.bbox.x0, x1: o.bbox.x1, y0: l.bbox.y0, y1: l.bbox.y1 });
    return p.ocr = { key, words, text: data.text.trim() };
  }

  // ---------- δημιουργία PDF ----------
  let file = null, run = 0; const pane = n => { for (const k of ['setup', 'busy', 'done']) $(k).hidden = k !== n; };
  const today = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return `Σάρωση ${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; };
  $('make').onclick = () => { if (!$('name').value) $('name').value = today(); $('paper').value = prefs.paper; $('ocr').checked = prefs.ocr; pane('setup'); $('out').showModal(); $('out').focus(); };
  $('name').onchange = persist;
  $('oCancel').onclick = $('close').onclick = () => $('out').close();
  $('stop').onclick = () => $('out').close();
  $('out').onclose = () => { run++; onOcr = null; };
  $('go').onclick = async () => {
    const me = ++run, list = pages.slice(), out = [], texts = [], useOcr = $('ocr').checked, live = () => me === run;
    prefs.paper = $('paper').value; prefs.ocr = useOcr; savePrefs(); persist(); pane('busy');
    const say = (t, v) => { if (live()) { $('step').textContent = t; $('prog').value = v; } };
    let noText = false;
    try {
      if (useOcr) {
        say('Κατεβαίνουν τα ελληνικά και τα αγγλικά…', 0);
        try { await getOcr(v => say(`Κατεβαίνουν τα ελληνικά και τα αγγλικά: ${Math.min(100, Math.round(v * 100))}%`, v)); } catch { noText = true; }
        if (!live()) return;
      }
      for (let i = 0; i < list.length; i++) {
        const p = list[i], n = `Σελίδα ${i + 1} από ${list.length}`, unit = 1 / list.length; let words;
        say(n, i * unit);
        if (useOcr && !noText) {
          try { const r = await read(p, v => say(`${n}: αναγνώριση κειμένου`, (i + v * .8) * unit)); words = r.words; if (r.text) texts.push(r.text); } catch { noText = true; }
          if (!live()) return;
        }
        const r = await render(p, { max: MAX_OUT }); if (!live()) return;
        const g = { w: r.w, h: r.h, words };
        if (p.mode === 'bw') { g.kind = 'bits'; g.data = Pdf.bits(r); }
        else { g.kind = 'jpeg'; const c = toCanvas(r); g.data = new Uint8Array(await (await toBlob(c, 'image/jpeg', .82)).arrayBuffer()); c.width = 0; }
        out.push(g);
      }
      const title = $('name').value.trim() || today(), blob = await Pdf.build(out, { title, paper: prefs.paper }); if (!live()) return;
      file = new File([blob], title.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-').replace(/\.pdf$/i, '') + '.pdf', { type: 'application/pdf' });
      const mb = blob.size / 1048576, size = mb >= 1 ? mb.toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(blob.size / 1024)) + ' KB';
      $('info').textContent = `${file.name}, ${out.length === 1 ? '1 σελίδα' : out.length + ' σελίδες'}, ${size}`;
      $('saveMsg').textContent = noText ? 'Η αναγνώριση κειμένου δεν ολοκληρώθηκε. Το PDF έχει μόνο τις εικόνες.' : useOcr && !texts.length ? 'Δεν βρέθηκε κείμενο που να διαβάζεται.' : '';
      $('textBox').hidden = !texts.length; $('text').value = texts.join('\n\n');
      let can = false; try { can = !!navigator.canShare && navigator.canShare({ files: [file] }); } catch {}
      $('share').hidden = !can || inClaude; $('save').hidden = false; pane('done');
    } catch (e) { console.error(e); if (live()) { $('out').close(); toast('Το PDF δεν δημιουργήθηκε. Δοκίμασε ξανά, ή με λιγότερες σελίδες.'); } }
  };
  const dl = inClaude ? window.claude.use('downloads') : null;
  $('save').onclick = async () => {
    const m = $('saveMsg');
    if (!inClaude) {
      const a = document.createElement('a'), u = URL.createObjectURL(file); a.href = u; a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 60000);
      m.textContent = 'Το αρχείο πηγαίνει στις Λήψεις.'; return;
    }
    $('save').disabled = true;
    try {
      const d = await dl; if (!d) throw { code: 'unavailable' };
      await d.save({ filename: file.name, data: file }); m.textContent = 'Αποθηκεύτηκε. Θα το βρεις στις Λήψεις, και από εκεί το στέλνεις όπου θέλεις.';
    } catch (e) {
      m.textContent = e.code === 'declined' ? 'Δεν αποθηκεύτηκε. Πάτα ξανά όταν θέλεις.' : e.code === 'rate_limited' ? 'Περίμενε λίγο και πάτα ξανά.' : e.code === 'too_large' ? 'Το αρχείο είναι πολύ μεγάλο. Δοκίμασε ασπρόμαυρο ή λιγότερες σελίδες.' : 'Εδώ δεν επιτρέπεται η αποθήκευση. Άνοιξε τη σελίδα στον Chrome του κινητού.';
    }
    $('save').disabled = false;
  };
  $('share').onclick = async () => { try { await navigator.share({ files: [file], title: file.name }); } catch (e) { if (e.name !== 'AbortError') $('saveMsg').textContent = 'Η κοινοποίηση δεν άνοιξε. Αποθήκευσε το αρχείο και στείλ’ το από τις Λήψεις.'; } };
  $('copy').onclick = async () => {
    try { await navigator.clipboard.writeText($('text').value); $('copy').textContent = 'Αντιγράφηκε'; setTimeout(() => $('copy').textContent = 'Αντιγραφή κειμένου', 2000); }
    catch { $('text').focus(); $('text').select(); }
  };

  // ---------- εκκίνηση ----------
  draw();
  (async () => {
    const m = await tx('meta', 'readonly', s => s.get('doc')); if (!m || !m.pages.length) return;
    const old = [];
    for (const p of m.pages) { const src = await tx('src', 'readonly', s => s.get(p.id)); if (src) old.push({ ...p, src }); }
    const taken = Math.max(m.nextId, nextId);
    for (const p of pages) { p.id += taken; tx('src', 'readwrite', s => s.put(p.src, p.id)); } sourceOf = null;
    nextId = taken * 2; pages = old.concat(pages); if (!$('name').value) $('name').value = m.name || ''; draw(); persist(); old.forEach(thumb);
  })();

  // Εκτός Claude: εγκατάσταση στην αρχική οθόνη και λειτουργία χωρίς ίντερνετ
  if (!inClaude && isSecureContext && window.top === window && 'serviceWorker' in navigator) {
    const l = document.createElement('link'); l.rel = 'manifest'; l.href = 'manifest.webmanifest'; document.head.append(l);
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
