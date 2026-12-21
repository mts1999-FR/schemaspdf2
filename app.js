// Simulateur de schémas électriques — déclaration manuelle des composants et simulation logique.
import * as pdfjsLib from './pdf.min.js';
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.js', import.meta.url).href;

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------------------------------------------------------- fonctions de composant
// sw : se comporte comme un contact (NO/NF) ; cond : peut recevoir des conditions d'activation
const TYPES = {
  contact: { fr: 'Contact', sw: true, cond: true },
  bouton: { fr: 'Bouton poussoir', sw: true, cond: true },
  sectionneur: { fr: 'Sectionneur / disjoncteur', sw: true, cond: true },
  relais: { fr: 'Relais / bobine', cond: true },
  voyant: { fr: 'Voyant / récepteur', cond: true },
  autre: { fr: 'Autre', cond: true }
};
const COND_FR = { '1': 'à 1', '0': 'à 0', 'f': 'fermé', 'o': 'ouvert' };
const COND_SHORT = { '1': '= 1', '0': '= 0', 'f': 'fermé', 'o': 'ouvert' };

// ---------------------------------------------------------------- état
let pdf = null, photos = null, sizes = [], fp = '', docName = '', cur = 0, zoom = 1, fitZoom = 1, mode = 'decl', renderTask = null;
let comps = new Map();          // id -> déclaration (enregistrée)
let rt = new Map();             // id -> { on, st, forced } (simulation, non enregistrée)
let sel = null, lastType = 'contact', unstable = false, flashPt = null;
const logItems = [];

let fnames = [];               // nom affiché de chaque folio (vide = numéro de page)
const fol = n => String((fnames[n] || '').trim() || n + 1);
// nom affiché + page du PDF entre parenthèses quand le folio a été renommé
const folp = n => fol(n) === String(n + 1) ? fol(n) : `${fol(n)} (p.${n + 1})`;
const ready = () => !!(pdf || photos);
const nid = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const R = id => { let r = rt.get(id); if (!r) { r = { on: false, st: false, forced: null }; rt.set(id, r); } return r; };
const label = c => c ? (c.tag || '(sans repère)') : '?';
const longLabel = c => `${label(c)} — ${TYPES[c.type].fr}${TYPES[c.type].sw ? ' ' + (c.nf ? 'NF' : 'NO') : ''}${c.bornes ? ' ' + c.bornes : ''} · f.${folp(c.page)}`;
const sorted = () => [...comps.values()].sort((a, b) => label(a).localeCompare(label(b), 'fr', { numeric: true }) || a.page - b.page);

// ---------------------------------------------------------------- logique
function kind(c) {
  return c.conds && c.conds.some(b => b.some(x => x.id && comps.has(x.id))) ? 'cond' : 'manual';
}
const state = c => !!R(c.id).st;
const closed = c => TYPES[c.type].sw ? (c.nf ? !state(c) : state(c)) : state(c);
function evalCond(cd) {
  const t = comps.get(cd.id); if (!t) return false;
  return cd.v === '1' ? state(t) : cd.v === '0' ? !state(t) : cd.v === 'f' ? closed(t) : !closed(t);
}
function target(c) {
  const r = R(c.id);
  if (r.forced != null) return !!r.forced;
  if (kind(c) === 'cond') return c.conds.some(b => { const v = b.filter(x => x.id); return v.length && v.every(evalCond); });
  return !!r.on;
}
function solve(silent) {
  const before = new Map([...comps.keys()].map(id => [id, R(id).st]));
  let it = 0, changed = true;
  for (; changed && it < 200; it++) {
    changed = false;
    for (const c of comps.values()) { const v = target(c), r = R(c.id); if (v !== r.st) { r.st = v; changed = true; } }
  }
  unstable = changed;
  if (unstable) log('⚠ Oscillation : les conditions se contredisent (une bobine coupe sa propre alimentation ?)');
  if (!silent) for (const c of comps.values()) if (before.get(c.id) !== R(c.id).st && kind(c) !== 'manual') log(`${label(c)}${c.bornes ? ' ' + c.bornes : ''} ${word(c)}`);
  refresh();
}
function word(c) {
  const s = state(c);
  if (c.type === 'voyant') return s ? 'allumé' : 'éteint';
  if (c.type === 'relais') return s ? 'excité' : 'retombé';
  if (TYPES[c.type].sw) return closed(c) ? 'fermé' : 'ouvert';
  return s ? 'actif' : 'inactif';
}
function log(msg) {
  const hh = new Date().toTimeString().slice(0, 8);
  logItems.unshift(`<span class="mono">${hh}</span> ${esc(msg)}`); logItems.length = Math.min(logItems.length, 80);
  $('log').innerHTML = logItems.map(x => `<li>${x}</li>`).join('');
}

// ---------------------------------------------------------------- enregistrement (sur l'appareil, IndexedDB)
// projects : { fp, name, kind: 'pdf'|'photos', pdf?: Blob, pages?: [{ blob, w, h }], folios, n, updated }
// comps    : { fp, id, ...déclaration }
const IDB = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('simulateur-schemas', 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('projects', { keyPath: 'fp' }); d.createObjectStore('comps', { keyPath: ['fp', 'id'] }).createIndex('fp', 'fp'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const run = async (store, mode, fn) => { const d = await open(); return new Promise((res, rej) => { const t = d.transaction(store, mode), q = fn(t.objectStore(store)); t.oncomplete = () => res(q && 'result' in q ? q.result : undefined); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); }); };
  return {
    get: (st, k) => run(st, 'readonly', s => s.get(k)),
    put: (st, v) => run(st, 'readwrite', s => s.put(v)),
    del: (st, k) => run(st, 'readwrite', s => s.delete(k)),
    all: st => run(st, 'readonly', s => s.getAll()),
    comps: f => run('comps', 'readonly', s => s.index('fp').getAll(f)),
    dropComps: async f => { const l = await IDB.comps(f); await run('comps', 'readwrite', s => { for (const c of l) s.delete([f, c.id]); }); }
  };
})();
let pending = new Map(), chains = new Map(), demoUnsaved = false, persisted = false;
const withTimeout = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r('timeout'), ms))]);
function setSave(t) { $('save').textContent = t; }
async function loadDecl(f) {
  try { const l = await IDB.comps(f); return l.length ? l.map(({ fp: _, ...c }) => c) : null; }
  catch (e) { setSave('Stockage de l\'appareil indisponible (navigation privée ?)'); return null; }
}
const clean = c => {
  let conds = (c.conds || []).map(b => b.map(x => ({ id: x.id || '', v: x.v || '1' }))).filter(b => b.length);
  if (c.link) conds = conds.length ? conds.map(b => [{ id: c.link, v: '1' }, ...b]) : [[{ id: c.link, v: '1' }]];
  return { page: c.page, r: c.r, type: c.type, tag: c.tag || '', nf: !!c.nf, bornes: c.bornes || '', link: '', mode: c.mode || 'impulsion', init: !!c.init, conds };
};
function persist(id) {
  if (demoUnsaved) { demoUnsaved = false; saveMeta().catch(() => { }); for (const k of comps.keys()) if (k !== id) persist(k); }
  clearTimeout(pending.get(id));
  pending.set(id, setTimeout(() => { pending.delete(id); write(id); }, 400));
  setSave('Enregistrement…');
}
function write(id) {
  const f = fp, c = comps.get(id);
  const job = async () => {
    try {
      if (c) await IDB.put('comps', { ...clean(c), id, fp: f }); else await IDB.del('comps', [f, id]);
      await touchMeta(f);
      if (!pending.size) setSave('Enregistré sur cet appareil');
      if (!persisted && navigator.storage && navigator.storage.persist) { persisted = true; navigator.storage.persist().catch(() => { }); }
    } catch (e) { setSave(/quota/i.test(e && e.name) ? 'Stockage du téléphone plein — exportez une sauvegarde' : 'Échec de l\'enregistrement sur l\'appareil'); }
  };
  const p = (chains.get(id) || Promise.resolve()).then(job); chains.set(id, p);
}
// métadonnées du projet (nombre de composants, date) sans réécrire le PDF ou les photos
async function touchMeta(f = fp) {
  const rec = await IDB.get('projects', f); if (!rec) return;
  rec.n = f === fp ? comps.size : rec.n; rec.updated = Date.now(); rec.name = f === fp ? docName : rec.name;
  await IDB.put('projects', rec);
}
// projet complet : PDF d'origine ou photos
async function saveMeta(f = fp, extra = {}) {
  const old = await IDB.get('projects', f) || {};
  const rec = { ...old, ...extra, fp: f, name: docName, kind: photos ? 'photos' : 'pdf', folios: sizes.length, n: comps.size, updated: Date.now() };
  if (photos) rec.pages = photos.map(p => ({ blob: p.blob, w: p.w, h: p.h }));
  rec.fnames = fnames.map(x => x || '');
  await IDB.put('projects', rec);
}
async function saveNames() { try { await saveMeta(); setSave('Enregistré sur cet appareil'); } catch (e) { setSave('Échec de l\'enregistrement sur l\'appareil'); } }
async function listSchemas() {
  let out = [];
  try { out = (await IDB.all('projects')).filter(p => p.fp !== fp && p.kind === 'pdf' && p.n); } catch (e) { }
  $('reuse').hidden = !out.length || !!photos;
  $('reusesel').innerHTML = out.map(o => `<option value="${esc(o.fp)}">${esc(o.name)} (${o.n} composants)</option>`).join('');
}

// ---------------------------------------------------------------- exemple
function demoDecl() {
  const C = (id, page, r, type, tag, extra = {}) => ({ id, page, r, type, tag, nf: false, bornes: '', link: '', mode: 'impulsion', init: false, conds: [], ...extra });
  return [
    C('d_s1', 0, [126, 91, 34, 38], 'bouton', 'S1', { nf: true, bornes: '11-12' }),
    C('d_s2', 0, [126, 151, 34, 38], 'bouton', 'S2', { bornes: '13-14' }),
    C('d_km1a', 0, [196, 151, 34, 38], 'contact', 'KM1', { bornes: '13-14', link: 'd_km1' }),
    C('d_km1', 2, [126, 291, 34, 38], 'relais', 'KM1', { conds: [[{ id: 'd_s1', v: 'f' }, { id: 'd_s2', v: 'f' }], [{ id: 'd_s1', v: 'f' }, { id: 'd_km1a', v: 'f' }]] }),
    C('d_km1b', 1, [126, 111, 34, 38], 'contact', 'KM1', { bornes: '23-24', link: 'd_km1' }),
    C('d_km1c', 1, [360, 111, 34, 38], 'contact', 'KM1', { nf: true, bornes: '21-22', link: 'd_km1' }),
    C('d_h1', 1, [126, 191, 34, 38], 'voyant', 'H1', { conds: [[{ id: 'd_km1b', v: 'f' }]] }),
    C('d_h2', 1, [360, 191, 34, 38], 'voyant', 'H2', { conds: [[{ id: 'd_km1c', v: 'f' }]] })
  ];
}

// ---------------------------------------------------------------- chargement
async function load(data, name, isDemo) {
  try {
    $('stat').textContent = 'Ouverture…'; closeDlg();
    const keep = isDemo ? null : new Blob([data], { type: 'application/pdf' });   // pdf.js peut vider le tableau d'origine
    pdf = await pdfjsLib.getDocument({ data }).promise; photos = null; textCache.clear(); drawPhotoTools();
    fp = (pdf.fingerprints && pdf.fingerprints[0]) || ('n' + name.replace(/[^\w.-]/g, '_'));
    docName = name; sizes = []; fnames = [];
    for (let i = 0; i < pdf.numPages; i++) { const p = await pdf.getPage(i + 1); const v = p.getViewport({ scale: 1 }); sizes.push([v.width, v.height]); }
    comps = new Map(); rt = new Map(); sel = null; logItems.length = 0; $('log').innerHTML = '';
    $('empty').hidden = true; $('stage').hidden = false;
    $('stat').textContent = `${name} · ${pdf.numPages} folio(s) · lecture des déclarations…`;
    await showPage(0, true);
    if (keep) { try { const old = await IDB.get('projects', fp); if (!old || !old.pdf) await saveMeta(fp, { pdf: keep }); } catch (e) { } }
    const saved = await loadDecl(fp);
    try { const rec = await IDB.get('projects', fp); fnames = rec && rec.fnames ? rec.fnames.slice() : []; } catch (e) { fnames = []; }
    drawFolios();
    let list = saved || [];
    demoUnsaved = false;
    if (isDemo && !list.length) { list = demoDecl(); demoUnsaved = true; }
    for (const c of list) if (c && c.id && TYPES[c.type] && c.page < sizes.length) comps.set(c.id, { ...clean(c), id: c.id });
    for (const c of comps.values()) if (c.type === 'sectionneur' && c.init) R(c.id).on = true;
    setSave(comps.size && !demoUnsaved ? `${comps.size} composant(s) déclaré(s) retrouvé(s)` : '');
    $('savenote').textContent = 'Le PDF et ses déclarations sont gardés sur cet appareil : rouvrez-les depuis « Mes schémas », même hors ligne. Exportez une sauvegarde complète pour les garder ailleurs ou les transférer.';
    status();
    solve(true);
    listSchemas();
  } catch (e) { console.error(e); $('stat').textContent = 'Erreur : ' + e.message; }
}
function status() { if (ready()) $('stat').textContent = `${docName} · ${sizes.length} folio(s)${photos ? ' photo' : ''} · ${comps.size} composant(s)`; const n = $('ncount'); if (n) n.textContent = comps.size || ''; }

// ---------------------------------------------------------------- folios photo
// Chaque photo est réduite (2400 px max), redressée selon l'appareil, puis enregistrée comme fichier de l'application.
const imgCache = new Map();
function photoImg(p) {
  if (!p.url && p.blob) p.url = URL.createObjectURL(p.blob);
  const url = p.url || '';
  if (imgCache.has(url)) return imgCache.get(url);
  const pr = new Promise(res => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(i); i.src = url; });
  imgCache.set(url, pr); return pr;
}
async function shrink(file, rot = 0) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch (e) { const i = await photoImg({ url: URL.createObjectURL(file) }); bmp = i; }
  const iw = bmp.width || bmp.naturalWidth, ih = bmp.height || bmp.naturalHeight;
  const k = Math.min(1, 2400 / Math.max(iw, ih)), w = Math.round(iw * k), h = Math.round(ih * k);
  const turn = rot % 180 !== 0, cv = document.createElement('canvas');
  cv.width = turn ? h : w; cv.height = turn ? w : h;
  const g = cv.getContext('2d');
  g.translate(cv.width / 2, cv.height / 2); g.rotate(rot * Math.PI / 180); g.drawImage(bmp, -w / 2, -h / 2, w, h);
  const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.85));
  return { blob, pw: cv.width, ph: cv.height };
}
// unités de page : grand côté = 1000, pour garder des cadres et étiquettes lisibles
const pageDims = (pw, ph) => { const k = 1000 / Math.max(pw, ph); return [Math.round(pw * k), Math.round(ph * k)]; };
async function storePhoto(blob) { return { blob, url: URL.createObjectURL(blob) }; }
async function addPhotos(files) {
  if (!photos) return;
  const list = [...files].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name));
  if (!list.length) return;
  for (let k = 0; k < list.length; k++) {
    $('stat').textContent = `Ajout de la photo ${k + 1} / ${list.length}…`;
    try {
      const { blob, pw, ph } = await shrink(list[k]);
      const st = await storePhoto(blob), [w, h] = pageDims(pw, ph);
      photos.push({ ...st, w, h }); sizes.push([w, h]);
    } catch (e) { toast('Image illisible : ' + list[k].name); }
  }
  await saveMetaSafe(); status();
  $('empty').hidden = true; $('stage').hidden = false; $('toast').hidden = true;
  await showPage(sizes.length - 1, true);
  log(`${list.length} folio(s) photo ajouté(s)`);
}
async function saveMetaSafe() { try { await saveMeta(); setSave('Enregistré sur cet appareil'); } catch (e) { setSave(/quota/i.test(e && e.name) ? 'Stockage du téléphone plein — exportez une sauvegarde' : 'Échec de l\'enregistrement sur l\'appareil'); } }
let busy = false;
async function rotateFolio() {
  const n = cur, p = photos && photos[n]; if (!p || busy) return;
  busy = true; try { await rotateFolio_(n, p); } finally { busy = false; }
}
async function rotateFolio_(n, p) {
  const img = await photoImg(p);
  if (!img.naturalWidth) return;
  $('stat').textContent = 'Rotation…';
  const blob0 = await new Promise(r => { const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d').drawImage(img, 0, 0); c.toBlob(r, 'image/jpeg', 0.92); });
  const { blob, pw, ph } = await shrink(blob0, 90);
  const st = await storePhoto(blob), [W, H] = sizes[n], [w, h] = pageDims(pw, ph), k = w / H;   // rotation horaire
  for (const c of comps.values()) if (c.page === n) { const [x, y, cw, ch] = c.r; c.r = [(H - y - ch) * k, x * k, ch * k, cw * k]; persist(c.id); }
  photos[n] = { ...st, w, h }; sizes[n] = [w, h];
  await saveMetaSafe(); status(); await showPage(n, true);
}
function moveFolio(d) {
  const n = cur, m = n + d; if (!photos || busy || m < 0 || m >= photos.length) return;
  [photos[n], photos[m]] = [photos[m], photos[n]]; [sizes[n], sizes[m]] = [sizes[m], sizes[n]]; [fnames[n], fnames[m]] = [fnames[m], fnames[n]];
  for (const c of comps.values()) { if (c.page === n) { c.page = m; persist(c.id); } else if (c.page === m) { c.page = n; persist(c.id); } }
  saveMetaSafe(); showPage(m);
}
let delArmed = false;
async function deleteFolio() {
  if (!photos || busy) return;
  if (!delArmed) { delArmed = true; drawPhotoTools(); setTimeout(() => { delArmed = false; drawPhotoTools(); }, 4000); return; }
  delArmed = false;
  const n = cur, p = photos[n], nm = folp(n);
  for (const c of [...comps.values()]) { if (c.page === n) { comps.delete(c.id); rt.delete(c.id); persist(c.id); } else if (c.page > n) { c.page--; persist(c.id); } }
  photos.splice(n, 1); sizes.splice(n, 1); fnames.splice(n, 1); sel = null;
  await saveMetaSafe();
  log(`Folio ${nm} supprimé`); status(); drawInspector(); solve(true);
  if (sizes.length) showPage(Math.min(n, sizes.length - 1), true); else { $('stage').hidden = true; drawFolios(); drawPhotoTools(); }
}
function drawPhotoTools() {
  const t = $('fotools'); if (!t) return;
  t.hidden = !photos;
  if (!photos) return;
  const has = sizes.length > 0;
  t.innerHTML = `<button class="pri sm" id="fo_cam">Prendre une photo</button><button class="sm" id="fo_gal">Ajouter des images</button>` +
    (has ? `<div class="row" style="margin:0"><button class="sm" id="fo_rot" title="Pivoter d'un quart de tour">Pivoter</button><button class="sm" id="fo_up" aria-label="Monter">↑</button><button class="sm" id="fo_dn" aria-label="Descendre">↓</button></div><button class="sm" id="fo_del">${delArmed ? 'Confirmer la suppression' : 'Supprimer le folio'}</button>` : '');
}
$('folios').addEventListener('click', ev => {
  const b = ev.target.closest('button'); if (!b) return;
  if (b.id === 'fo_cam') $('cam').click();
  if (b.id === 'fo_gal') $('gal').click();
  if (b.id === 'fo_rot') rotateFolio();
  if (b.id === 'fo_up') moveFolio(-1);
  if (b.id === 'fo_dn') moveFolio(1);
  if (b.id === 'fo_del') deleteFolio();
});
for (const id of ['cam', 'gal']) $(id).onchange = async () => { const f = [...$(id).files]; $(id).value = ''; await addPhotos(f); };
async function openPhotoProject(meta) {
  pdf = null; textCache.clear(); fp = meta.fp; docName = meta.name || 'Projet photo';
  photos = (meta.pages || []).map(p => ({ ...p })); sizes = photos.map(p => [p.w, p.h]); fnames = (meta.fnames || []).slice();
  comps = new Map(); rt = new Map(); sel = null; logItems.length = 0; $('log').innerHTML = '';
  $('empty').hidden = true; $('stage').hidden = !sizes.length; closeDlg();
  cur = 0; drawPhotoTools();
  if (sizes.length) await showPage(0, true); else { drawFolios(); toast('Ajoutez une première photo de folio'); }
  const saved = await loadDecl(fp);
  for (const c of saved || []) if (c && c.id && TYPES[c.type] && c.page < sizes.length) comps.set(c.id, { ...clean(c), id: c.id });
  setSave(comps.size ? `${comps.size} composant(s) déclaré(s) retrouvé(s)` : '');
  $('savenote').textContent = 'Photos et déclarations sont gardées sur cet appareil : rouvrez ce projet depuis « Mes schémas », même hors ligne. Exportez une sauvegarde complète pour les garder ailleurs ou les transférer.';
  status(); solve(true); listSchemas();
}
async function newPhotoProject() {
  const name = $('pj_name').value.trim() || 'Projet photo ' + new Date().toLocaleDateString('fr-FR');
  const meta = { fp: 'ph' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, pages: [] };
  await openPhotoProject(meta); await saveMetaSafe(); setMode('decl');
}
let delProj = null;
async function openDlg() {
  $('dlg').hidden = false; $('pj_name').value = '';
  let list = [];
  try { list = (await IDB.all('projects')).filter(p => p.kind === 'photos' || p.pdf).sort((a, b) => (b.updated || 0) - (a.updated || 0)); } catch (e) { }
  let used = '';
  try { const e = await navigator.storage.estimate(); used = ` · ${Math.round(e.usage / 1e6)} Mo utilisés sur cet appareil`; } catch (e) { }
  $('pj_info').textContent = `${list.length} schéma(s)${used}`;
  $('pj_list').innerHTML = list.length ? list.map((m, i) => `<li><span><b>${esc(m.name)}</b><br><span class="sub">${m.kind === 'photos' ? 'Photos' : 'PDF'} · ${m.folios || 0} folio(s) · ${m.n || 0} composant(s)${m.updated ? ' · ' + new Date(m.updated).toLocaleDateString('fr-FR') : ''}</span></span><span class="row" style="margin:0;flex-wrap:nowrap"><button class="sm" data-pj="${i}">Ouvrir</button><button class="sm" data-pjdel="${i}">${delProj === m.fp ? 'Confirmer' : 'Supprimer'}</button></span></li>`).join('')
    : '<li class="sub">Aucun schéma sur cet appareil pour l\'instant.</li>';
  $('pj_list').onclick = async e => {
    const b = e.target.closest('[data-pj]'), d = e.target.closest('[data-pjdel]');
    if (b) openProject(list[+b.dataset.pj]);
    if (d) {
      const m = list[+d.dataset.pjdel];
      if (delProj !== m.fp) { delProj = m.fp; openDlg(); setTimeout(() => { if (delProj === m.fp) { delProj = null; if (!$('dlg').hidden) openDlg(); } }, 4000); return; }
      delProj = null; await IDB.dropComps(m.fp); await IDB.del('projects', m.fp); toast(`« ${m.name} » supprimé de l'appareil`); openDlg();
    }
  };
}
async function openProject(m) {
  if (m.kind === 'photos') return openPhotoProject({ fp: m.fp, name: m.name, pages: m.pages || [], fnames: m.fnames || [] });
  load(new Uint8Array(await m.pdf.arrayBuffer()), m.name);
}
function closeDlg() { $('dlg').hidden = true; }
$('photo').onclick = openDlg; $('pj_close').onclick = closeDlg; $('pj_new').onclick = newPhotoProject;
$('dlg').addEventListener('click', e => { if (e.target.id === 'dlg') closeDlg(); });

// ---------------------------------------------------------------- tactile : deux doigts pour zoomer / déplacer, un doigt pour déplacer en simulation
const touches = new Map(); let pinch = null, pan = null;
function startPinch() {
  const [a, b] = [...touches.values()], v = $('view'), sr = $('stage').getBoundingClientRect();
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y), z0: zoom, mx0: mx, my0: my, sl: v.scrollLeft, st: v.scrollTop, px: (mx - sr.left) / zoom, py: (my - sr.top) / zoom, sr, s: 1, mx, my };
  $('stage').style.transformOrigin = `${mx - sr.left}px ${my - sr.top}px`;
}
function movePinch() {
  const [a, b] = [...touches.values()], v = $('view');
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  pinch.s = Math.max(fitZoom * 0.5 / pinch.z0, Math.min(fitZoom * 8 / pinch.z0, Math.hypot(a.x - b.x, a.y - b.y) / pinch.d0));
  pinch.mx = mx; pinch.my = my;
  v.scrollLeft = pinch.sl - (mx - pinch.mx0); v.scrollTop = pinch.st - (my - pinch.my0);
  $('stage').style.transform = `scale(${pinch.s})`;
}
async function endPinch() {
  const p = pinch; pinch = null; $('stage').style.transform = '';
  if (Math.abs(p.s - 1) < 0.02) return;
  zoom = p.z0 * p.s; await showPage(cur);
  const v = $('view'), vr = v.getBoundingClientRect();
  v.scrollLeft = p.px * zoom + 16 - (p.mx - vr.left); v.scrollTop = p.py * zoom + 16 - (p.my - vr.top);
}

// ---------------------------------------------------------------- affichage
async function showPage(n, fit) {
  cur = n; const [W, H] = sizes[n];
  const vw = $('view').clientWidth - 32, vh = $('view').clientHeight - 32;
  fitZoom = Math.max(0.2, Math.min(vw / W, vh / H));
  if (fit) zoom = fitZoom;
  const dpr = window.devicePixelRatio || 1, cv = $('cv');
  $('stage').style.width = W * zoom + 'px';
  const ov = $('ov');
ov.setAttribute('viewBox', `0 0 ${W} ${H}`); ov.setAttribute('width', W * zoom); ov.setAttribute('height', H * zoom);
  $('zl').textContent = Math.round(zoom / fitZoom * 100) + ' %';
  if (renderTask) { try { renderTask.cancel(); } catch (e) { } renderTask = null; }
  if (photos) {
    const img = await photoImg(photos[n]);
    if (cur !== n) return;
    const s = Math.min(zoom * dpr, (img.naturalWidth || W) / W * 2);   // inutile de dépasser 2× la résolution de la photo
    cv.width = Math.round(W * s); cv.height = Math.round(H * s); cv.style.width = W * zoom + 'px'; cv.style.height = H * zoom + 'px';
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
    if (img.naturalWidth) g.drawImage(img, 0, 0, cv.width, cv.height);
    else { g.fillStyle = '#888'; g.font = `${16 * s}px sans-serif`; g.fillText('Photo introuvable', 20 * s, 40 * s); }
    drawOverlay(); drawFolios(); drawPhotoTools();
    return;
  }
  const page = await pdf.getPage(n + 1), vp = page.getViewport({ scale: zoom * dpr });
  cv.width = vp.width; cv.height = vp.height; cv.style.width = W * zoom + 'px'; cv.style.height = H * zoom + 'px';
  renderTask = page.render({ canvasContext: cv.getContext('2d'), viewport: vp, canvas: cv });
  drawOverlay(); drawFolios();
  try { await renderTask.promise; } catch (e) { }
}
let band = null;
function drawOverlay() {
  if (!ready()) return;
  let h = '';
  for (const c of comps.values()) {
    if (c.page !== cur) continue;
    const r = R(c.id), cls = ['c'];
    if (r.forced != null) cls.push('frc');
    else if (TYPES[c.type].sw ? closed(c) : state(c)) cls.push(c.type === 'voyant' ? 'lit' : 'on');
    if (sel === c.id) cls.push('sel');
    if (pk && pk.exclude === c.id) cls.push('self');
    const [x, y, w, hh] = c.r;
    const txt = `${label(c)}${TYPES[c.type].sw ? (c.nf ? ' NF' : ' NO') : ''}${r.forced != null ? ' · F' + r.forced : ''}`;
    h += `<g class="${cls.join(' ')}" data-id="${esc(c.id)}"><rect class="b" x="${x}" y="${y}" width="${w}" height="${hh}" rx="2"/><text x="${x}" y="${y - 2}">${esc(txt)}</text><title>${esc(longLabel(c))}</title></g>`;
    if (sel === c.id && mode === 'decl') h += `<rect class="hd" data-h="${esc(c.id)}" x="${x + w - 3}" y="${y + hh - 3}" width="6" height="6"/>`;
  }
 if (band) h += `<rect class="band${band.read ? ' rd' : ''}" x="${Math.min(band.x0, band.x1)}" y="${Math.min(band.y0, band.y1)}" width="${Math.abs(band.x1 - band.x0)}" height="${Math.abs(band.y1 - band.y0)}"/>`;
  if (flashPt && flashPt.page === cur) h += `<circle class="flash" cx="${flashPt.x}" cy="${flashPt.y}" r="6"/>`;
  $('ov').innerHTML = h;
}
function drawFolios() {
  if (!ready()) return;
  let h = '';
  for (let i = 0; i < sizes.length; i++) {
    const cs = [...comps.values()].filter(c => c.page === i);
    const a = cs.filter(c => R(c.id).forced == null && (TYPES[c.type].sw ? false : state(c))).length;
    const f = cs.filter(c => R(c.id).forced != null).length;
    const k = cs.filter(c => R(c.id).forced == null && TYPES[c.type].sw && state(c)).length;   // contacts à 1 (actionnés)
    const dots = '<i class="dot a"></i>'.repeat(Math.min(a, 4)) + '<i class="dot k"></i>'.repeat(Math.min(k, 4)) + '<i class="dot f"></i>'.repeat(Math.min(f, 4));
    const renamed = fol(i) !== String(i + 1);
    h += `<button class="fol${i === cur ? ' cur' : ''}" data-p="${i}" title="Page ${i + 1}${cs.length ? ' · ' + cs.length + ' composant(s)' : ''}${a ? ' · ' + a + ' bobine(s)/voyant(s) à 1' : ''}${k ? ' · ' + k + ' contact(s) à 1' : ''}${f ? ' · ' + f + ' forcé(s)' : ''}"><span>Folio ${esc(fol(i))}${renamed ? ` <small>(p.${i + 1})</small>` : ''}</span><span class="dots">${dots}</span></button>`;
  }
  $('flist').innerHTML = h; $('legend').hidden = !sizes.length;
  const fn = $('fname');
  if (fn && document.activeElement !== fn) { fn.value = fnames[cur] || ''; fn.placeholder = String(cur + 1); }
  if ($('fpage')) $('fpage').textContent = `Page ${cur + 1}${photos ? ' (photo)' : ' du PDF'}`;
  $('frename').hidden = !sizes.length;
}
let fnTimer = null;
$('fname').addEventListener('input', () => {
  fnames[cur] = $('fname').value.trim();
  for (let i = 0; i < sizes.length; i++) if (fnames[i] == null) fnames[i] = '';
  drawFolios(); drawList(); drawInspector(); status();
  clearTimeout(fnTimer); fnTimer = setTimeout(saveNames, 600);
});
$('fname').addEventListener('keydown', e => { if (e.key === 'Enter') $('fname').blur(); });
function drawList() {
  const q = $('q').value.trim().toLowerCase();
  const rows = sorted().filter(c => !q || label(c).toLowerCase().includes(q) || TYPES[c.type].fr.toLowerCase().includes(q));
  $('dlist').innerHTML = rows.map(c => {
    const r = R(c.id), on = TYPES[c.type].sw ? closed(c) : state(c);
    const st = r.forced != null ? `<span class="state f">F${r.forced}</span>` : `<span class="state${on ? ' a' : ''}">${TYPES[c.type].sw ? (on ? 'fermé' : 'ouvert') : (on ? '1' : '0')}</span>`;
    return `<tr class="dv${sel === c.id ? ' sel' : ''}" data-id="${esc(c.id)}"><td class="mono">${esc(label(c))}</td><td>${esc(TYPES[c.type].fr)}${TYPES[c.type].sw ? ' ' + (c.nf ? 'NF' : 'NO') : ''}${c.bornes ? ` <span class="sub mono">${esc(c.bornes)}</span>` : ''}</td><td>${esc(folp(c.page))}</td><td>${st}</td></tr>`;
  }).join('') || `<tr><td colspan="4" class="sub">${comps.size ? 'Aucun résultat.' : 'Aucun composant déclaré.'}</td></tr>`;
}
function refresh() { drawOverlay(); drawFolios(); drawList(); drawState(); }

// ---------------------------------------------------------------- inspecteur
const shortLabel = o => `${label(o)}${o.bornes ? ' ' + o.bornes : ''}${TYPES[o.type].sw ? ' ' + (o.nf ? 'NF' : 'NO') : o.type === 'relais' ? ' bobine' : ''} · f.${folp(o.page)}`;
const opts = (selId, exclude, empty, short) => `<option value="">${empty}</option>` + sorted().filter(o => o.id !== exclude).map(o => `<option value="${esc(o.id)}"${o.id === selId ? ' selected' : ''} title="${esc(longLabel(o))}">${esc(short ? shortLabel(o) : longLabel(o))}</option>`).join('');
const pickBtn = (key, id, empty) => { const o = comps.get(id); return `<button type="button" class="pick${o ? '' : ' empty'}" data-pick="${key}" title="${esc(o ? longLabel(o) : '')}" aria-haspopup="listbox">${esc(o ? shortLabel(o) : empty)}</button>`; };
function condText(c) {
  if (!c.conds || !c.conds.some(b => b.length)) return '';
  const nm = o => o ? label(o) + (o.type === 'relais' ? ' bobine' : o.bornes ? ' ' + o.bornes : '') : '?';
  return c.conds.filter(b => b.length).map(b => '(' + b.map(x => `${nm(comps.get(x.id))} ${COND_SHORT[x.v]}`).join(' ET ') + ')').join(' OU ');
}
function drawInspector() {
  const c = comps.get(sel);
  if (!c) {
    $('insp').innerHTML = `<div class="card empty"><h3>Aucun composant sélectionné</h3><p class="sub">${mode === 'decl'
      ? 'Tracez un rectangle autour d\'un composant sur le schéma pour le déclarer, ou cliquez sur un cadre existant pour le modifier.'
      : 'Cliquez sur un bouton, un sectionneur ou un contact sans pilote pour l\'actionner. Clic droit (ou boutons ci-dessous après sélection) pour forcer un composant.'}</p></div>`;
    return;
  }
  const T = TYPES[c.type], k = kind(c);
  const typeOpts = Object.entries(TYPES).map(([v, t]) => `<option value="${v}"${v === c.type ? ' selected' : ''}>${t.fr}</option>`).join('');
  const seg = (attr, items, curv) => `<div class="seg">${items.map(([v, t]) => `<button ${attr}="${v}" class="${v === curv ? 'on' : ''}">${t}</button>`).join('')}</div>`;
  let h = `<div class="ihead"><div><div class="tag">${esc(label(c))}</div><div class="sub">${esc(T.fr)}${T.sw ? ' ' + (c.nf ? 'NF' : 'NO') : ''}${c.bornes ? ' · ' + esc(c.bornes) : ''} · folio ${esc(folp(c.page))}</div></div><span id="stbadge"></span></div>`;

  // identification
  h += `<section class="card"><h3>Identification</h3><div class="f">
    <label for="i_tag">Repère</label><div class="inb"><input id="i_tag" value="${esc(c.tag)}" placeholder="ex. KM1" autocomplete="off" list="taglist"><button class="sm${reading && reading.field === 'tag' ? ' on' : ''}" data-read="tag" title="Encadrer le texte du repère sur le schéma">Lire</button></div>
    <label for="i_type">Fonction</label><select id="i_type">${typeOpts}</select>
    ${T.sw ? `<label>Type</label>${seg('data-nf', [['0', 'NO'], ['1', 'NF']], c.nf ? '1' : '0')}` : ''}
    <label for="i_bornes">Bornes</label><div class="inb"><input id="i_bornes" value="${esc(c.bornes)}" placeholder="ex. 13-14"><button class="sm${reading && reading.field === 'bornes' ? ' on' : ''}" data-read="bornes" title="Encadrer les numéros de bornes sur le schéma">Lire</button></div>
    ${k === 'manual' && c.type === 'bouton' ? `<label>Commande</label>${seg('data-md', [['impulsion', 'Impulsion'], ['maintenu', 'Maintenu']], c.mode === 'maintenu' ? 'maintenu' : 'impulsion')}` : ''}
    ${k === 'manual' && c.type === 'sectionneur' ? `<label>Au démarrage</label>${seg('data-in', [['1', 'Fermé'], ['0', 'Ouvert']], c.init ? '1' : '0')}` : ''}
  </div></section>`;

  // pilotage
  const conds = c.conds && c.conds.length ? c.conds : [];
  h += `<section class="card"><h3>Pilotage</h3><p class="sub help">${conds.length
    ? (T.sw ? `Actionné quand au moins une branche est vraie : ${c.nf ? 'ce NF s\'ouvre' : 'ce NO se ferme'}.` : 'Passe à 1 quand au moins une branche est vraie.') + ' Dans une branche, les conditions sont en série (ET) ; les branches sont en parallèle (OU).'
    : 'Aucune condition : ' + (T.sw ? 'commandé à la main pendant la simulation.' : 'reste à 0 (sauf forçage).') + (T.sw ? ' Pour un contact de relais, choisissez sa bobine comme pilote.' : '')}</p>`;
  conds.forEach((b, bi) => {
    if (bi) h += `<div class="or"><span>OU</span></div>`;
    h += `<div class="br"><div class="brh"><span>Branche ${bi + 1}${b.length > 1 ? ' · en série' : ''}</span><button class="sm ghost" data-delb="${bi}" aria-label="Supprimer la branche ${bi + 1}">Supprimer</button></div>`;
    b.forEach((x, xi) => {
      if (xi) h += `<div class="et">ET</div>`;
      h += `<div class="cd">${pickBtn('cid:' + bi + ':' + xi, x.id, 'Choisir un composant…')}<select data-cv="${bi}:${xi}" aria-label="État attendu" title="à 1 = actionné, à 0 = repos">${Object.entries(COND_FR).map(([v, t]) => `<option value="${v}"${v === x.v ? ' selected' : ''}>${t}</option>`).join('')}</select><button class="sm ghost x" data-delc="${bi}:${xi}" aria-label="Retirer cette condition">×</button></div>`;
    });
    h += `<button class="sm link" data-addc="${bi}">+ Condition en série (ET)</button></div>`;
  });
  if (!conds.length) h += `<div class="quick">${pickBtn('quick', '', 'Pilote : choisir un composant…')}</div>`;
  h += `<button class="sm add" id="addb">${conds.length ? '+ Branche en parallèle (OU)' : '+ Conditions détaillées (ET / OU)'}</button>`;
  const t = condText(c); if (t) h += `<div class="eq"><span class="sub">Équation</span><span class="mono">${esc(label(c))} = ${esc(t)}</span></div>`;
  h += `</section>`;

  // liens
  const deps = [...new Set((c.conds || []).flat().map(x => x.id))].map(id => comps.get(id)).filter(Boolean);
  const users = sorted().filter(o => o.conds && o.conds.some(b => b.some(x => x.id === c.id)));
  const li = o => `<li><a class="go" data-go="${esc(o.id)}"><b class="mono">${esc(label(o))}</b> <span>${esc(TYPES[o.type].fr)}${TYPES[o.type].sw ? ' ' + (o.nf ? 'NF' : 'NO') : ''}${o.bornes ? ' ' + esc(o.bornes) : ''}</span></a><small>f.${esc(folp(o.page))}</small></li>`;
  if (deps.length || users.length) {
    h += `<section class="card"><h3>Liens</h3>`;
    if (deps.length) h += `<div class="lgrp">Dépend de</div><ul class="links">${deps.map(li).join('')}</ul>`;
    if (users.length) h += `<div class="lgrp">Pilote ou conditionne</div><ul class="links">${users.map(li).join('')}</ul>`;
    h += `</section>`;
  }

  // simulation
  h += `<section class="card"><h3>Simulation</h3><div class="seg wide"><button data-f="1">Forcer à 1</button><button data-f="0">Forcer à 0</button><button data-f="x">Libérer</button></div></section>
    <div class="acts"><button id="dup" class="sm">Dupliquer</button><button id="del" class="sm danger">Supprimer le composant</button></div>
    <datalist id="taglist">${[...new Set(sorted().map(o => o.tag).filter(Boolean))].map(t => `<option value="${esc(t)}">`).join('')}</datalist>`;
  $('insp').innerHTML = h;
  drawState();
}
function drawState() {
  const c = comps.get(sel), b = $('stbadge'); if (!c || !b) return;
  const r = R(c.id);
  b.innerHTML = r.forced != null ? `<span class="state f">Forcé à ${r.forced}</span>` : `<span class="state${(TYPES[c.type].sw ? closed(c) : state(c)) ? ' a' : ''}">${esc(word(c))}</span>`;
}
function select(id) { if (reading && reading.id !== id) stopReading(); sel = id; if (id) setTab('insp'); drawInspector(); drawOverlay(); drawList(); }
function changed(c, structural) { persist(c.id); solve(true); if (structural) drawInspector(); status(); }

$('insp').addEventListener('input', ev => {
  const c = comps.get(sel); if (!c) return;
  if (ev.target.id === 'i_tag') { c.tag = ev.target.value.trim(); persist(c.id); drawOverlay(); drawList(); $('insp').querySelector('.tag').textContent = label(c); }
  if (ev.target.id === 'i_bornes') { c.bornes = ev.target.value.trim(); persist(c.id); }
});
$('insp').addEventListener('change', ev => {
  const c = comps.get(sel); if (!c) return;
  const t = ev.target;
  if (t.id === 'i_tag') { autoPilot(c); changed(c, true); }
  if (t.id === 'i_type') { c.type = lastType = t.value; changed(c, true); }
  if (t.id === 'i_quick' && t.value) { c.conds = [[{ id: t.value, v: '1' }]]; changed(c, true); }
  if (t.dataset.cid) { const [b, i] = t.dataset.cid.split(':').map(Number); c.conds[b][i].id = t.value; changed(c, true); }
  if (t.dataset.cv) { const [b, i] = t.dataset.cv.split(':').map(Number); c.conds[b][i].v = t.value; changed(c, true); }
});
$('insp').addEventListener('click', ev => {
  const c = comps.get(sel); if (!c) return;
  const b = ev.target.closest('button, a'); if (!b) return;
  const d = b.dataset;
  if (d.nf) { c.nf = d.nf === '1'; changed(c, true); }
  else if (d.md) { c.mode = d.md; R(c.id).on = false; changed(c, true); }
  else if (d.in) { c.init = d.in === '1'; R(c.id).on = c.init; changed(c, true); }
  else if (d.addc) { c.conds[+d.addc].push({ id: '', v: '1' }); changed(c, true); }
  else if (d.delc) { const [bi, i] = d.delc.split(':').map(Number); c.conds[bi].splice(i, 1); if (!c.conds[bi].length) c.conds.splice(bi, 1); changed(c, true); }
  else if (d.delb) { c.conds.splice(+d.delb, 1); changed(c, true); }
  else if (b.id === 'addb') { (c.conds = c.conds || []).push([{ id: '', v: '1' }]); changed(c, true); }
  else if (d.pick) {
    const k = d.pick;
    openPicker(b, c.id, id => {
      if (k === 'quick') c.conds = [[{ id, v: '1' }]];
      else { const [, bi, i] = k.split(':').map(Number); c.conds[bi][i].id = id; }
      changed(c, true);
    });
  }
  else if (d.read) startReading(c, d.read);
  else if (d.f) { setForce(c, d.f === 'x' ? null : +d.f); }
  else if (d.go) goComp(d.go);
  else if (b.id === 'dup') {
    const n = { ...clean(c), id: nid(), r: [c.r[0] + 8, c.r[1] + 8, c.r[2], c.r[3]] };
    comps.set(n.id, n); persist(n.id); log(`${label(c)} dupliqué`); select(n.id); solve(true); status();
  }
  else if (b.id === 'del') removeComp(c.id);
});
const norm = t => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
let pk = null;
function openPicker(anchor, exclude, onPick) {
  closePicker();
  const box = document.createElement('div'); box.id = 'picker'; box.setAttribute('role', 'dialog');
  box.innerHTML = `<div class="pkh"><input id="pk_q" placeholder="Rechercher (repère, bornes…)" autocomplete="off" aria-label="Rechercher un composant"><button type="button" class="sm" id="pk_pick" title="Replier la liste et cliquer le composant sur le schéma">Sur le schéma</button></div><div class="sub pkn">… ou cliquez directement un composant sur le schéma (tous folios).</div><ul id="pk_l" role="listbox"></ul>`;
  document.body.appendChild(box);
  placePicker(box, anchor);
  const all = sorted().filter(o => o.id !== exclude);
  pk = { box, list: [], i: 0, onPick, anchor, exclude };
  ov.classList.add('picking'); drawOverlay();
  $('hint').textContent = 'Choix d\'un composant : cliquez-le sur le schéma (changez de folio si besoin) ou tapez son nom. Échap pour annuler.';
  $('hint').style.display = 'block';
  $('pk_pick').onclick = designate;
  const draw = () => {
    const q = norm($('pk_q').value.trim()), words = q.split(/\s+/).filter(Boolean);
    const hay = o => norm(`${shortLabel(o)} ${longLabel(o)} folio ${fol(o.page)} p.${o.page + 1}`);
    pk.list = all.filter(o => words.every(w => hay(o).includes(w)))
      .sort((a, b) => (q && norm(label(b)).startsWith(q)) - (q && norm(label(a)).startsWith(q)));
    pk.i = Math.min(pk.i, Math.max(0, pk.list.length - 1));
    $('pk_l').innerHTML = pk.list.length ? pk.list.slice(0, 200).map((o, i) => `<li role="option" data-i="${i}" class="${i === pk.i ? 'cur' : ''}" aria-selected="${i === pk.i}"><b class="mono">${esc(label(o))}</b> <span>${esc(TYPES[o.type].fr)}${TYPES[o.type].sw ? ' ' + (o.nf ? 'NF' : 'NO') : ''}${o.bornes ? ' ' + esc(o.bornes) : ''}</span> <small>f.${esc(folp(o.page))}</small></li>`).join('') : '<li class="none">Aucun composant ne correspond.</li>';
    const cur_ = $('pk_l').querySelector('.cur'); if (cur_) cur_.scrollIntoView({ block: 'nearest' });
  };
  pk.draw = draw;
  $('pk_q').addEventListener('input', () => { pk.i = 0; draw(); });
  $('pk_q').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { pk.i = Math.min(pk.i + 1, pk.list.length - 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { pk.i = Math.max(pk.i - 1, 0); draw(); e.preventDefault(); }
    else if (e.key === 'Enter') { if (pk.list[pk.i]) choosePick(pk.list[pk.i].id); e.preventDefault(); }
    else if (e.key === 'Escape') { const a = pk.anchor; closePicker(); a.focus(); e.preventDefault(); }
  });
  $('pk_l').addEventListener('pointerdown', e => { const li = e.target.closest('[data-i]'); if (li) { e.preventDefault(); choosePick(pk.list[+li.dataset.i].id); } });
  draw(); $('pk_q').focus();
}
function placePicker(box, anchor) {
  const r = anchor.getBoundingClientRect(), W = Math.min(innerWidth - 16, Math.max(r.width, 340));
  box.style.width = W + 'px'; box.style.top = box.style.bottom = '';
  box.style.left = Math.max(8, Math.min(r.left, innerWidth - W - 8)) + 'px';
  const below = innerHeight - r.bottom;
  if (below < 260 && r.top > below) box.style.bottom = (innerHeight - r.top + 4) + 'px'; else box.style.top = (r.bottom + 4) + 'px';
}
// désignation sur le schéma : la liste se replie, un bandeau fixe reste jusqu'au choix ou à l'annulation
function designate() {
  if (!pk) return;
  pk.box.hidden = true; pk.designating = true;
  $('pickbar').hidden = false;
  $('view').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
$('pb_list').onclick = () => { if (!pk) return; pk.designating = false; $('pickbar').hidden = true; pk.box.hidden = false; placePicker(pk.box, pk.anchor); $('pk_q').focus(); };
$('pb_cancel').onclick = () => closePicker();
function choosePick(id) { const f = pk.onPick; closePicker(); f(id); }
function closePicker() {
  if (!pk) return;
  pk.box.remove(); pk = null; ov.classList.remove('picking'); $('pickbar').hidden = true;
  $('hint').style.display = ''; setMode(mode);
}
// Fermeture au clic (pas au simple toucher : un défilement sur mobile n'est pas un clic), jamais pendant la désignation
document.addEventListener('click', e => {
  if (!pk || pk.designating) return;
  if (pk.box.contains(e.target) || pk.anchor.contains(e.target) || e.target.closest('#view, #folios, #toast, #tools, #pickbar')) return;
  closePicker();
}, true);
const followPicker = () => { if (pk && !pk.box.hidden) placePicker(pk.box, pk.anchor); };
$('side').addEventListener('scroll', followPicker); window.addEventListener('scroll', followPicker); window.addEventListener('resize', followPicker);

// un contact qui porte le repère d'une bobine déjà déclarée : pilote proposé automatiquement
function autoPilot(c) {
  if (TYPES[c.type].sw && !(c.conds && c.conds.length) && c.tag) {
    const coil = sorted().find(o => o.id !== c.id && o.type === 'relais' && o.tag.toLowerCase() === c.tag.toLowerCase());
    if (coil) { c.conds = [[{ id: coil.id, v: '1' }]]; log(`${label(c)} piloté par la bobine ${label(coil)} (même repère)`); }
  }
}

// ---------------------------------------------------------------- lecture du texte sur le schéma
let reading = null, readCtl = null;
const textCache = new Map();
function startReading(c, field) {
  if (readCtl) { readCtl.abort(); readCtl = null; }
  reading = reading && reading.id === c.id && reading.field === field ? null : { id: c.id, field };
  ov.classList.toggle('reading', !!reading);
  $('hint').textContent = reading ? `Tracez un cadre autour du texte à lire pour « ${field === 'tag' ? 'Repère' : 'Bornes'} » (Échap pour annuler).` : '';
  if (reading) $('hint').style.display = 'block'; else { $('hint').style.display = ''; setMode(mode); }
  drawInspector();
}
function stopReading() { reading = null; ov.classList.remove('reading'); $('hint').style.display = ''; setMode(mode); }
async function pageWords(n) {
  if (textCache.has(n)) return textCache.get(n);
  const page = await pdf.getPage(n + 1), vp = page.getViewport({ scale: 1 }), tc = await page.getTextContent(), out = [];
  for (const it of tc.items) {
    if (!it.str || !it.str.trim()) continue;
    const tx = pdfjsLib.Util.transform(vp.transform, it.transform), fs = Math.hypot(tx[2], tx[3]) || 6, ul = Math.hypot(tx[0], tx[1]) || 1;
    const u = [tx[0] / ul, tx[1] / ul], up = [tx[2] / fs, tx[3] / fs], horiz = Math.abs(u[0]) > 0.7;
    let L = it.width; if (!horiz && it.height > it.width) L = it.height; if (!L) L = it.str.length * fs * 0.55;
    const re = /\S+/g, nn = it.str.length; let m;
    while ((m = re.exec(it.str))) {
      const t = L * (m.index + m[0].length / 2) / nn;
      out.push({ s: m[0], x: tx[4] + u[0] * t + up[0] * fs * 0.35, y: tx[5] + u[1] * t + up[1] * fs * 0.35, u, up, fs });
    }
  }
  textCache.set(n, out); return out;
}
// texte du PDF dans le cadre, dans l'ordre de lecture (gère le texte vertical)
async function pdfTextIn([x, y, w, h]) {
  const ws = (await pageWords(cur)).filter(t => t.x >= x - 1 && t.x <= x + w + 1 && t.y >= y - 1 && t.y <= y + h + 1);
  if (!ws.length) return '';
  const u = ws[0].u, up = ws[0].up, fs = ws[0].fs;
  const k = ws.map(t => ({ s: t.s, a: t.x * u[0] + t.y * u[1], b: -(t.x * up[0] + t.y * up[1]) })).sort((p, q) => p.b - q.b);
  const lines = [];
  for (const t of k) { const l = lines.find(l => Math.abs(l.b - t.b) < fs * 0.6); if (l) l.w.push(t); else lines.push({ b: t.b, w: [t] }); }
  return lines.map(l => l.w.sort((p, q) => p.a - q.a).map(t => t.s).join(' ')).join(' ').trim();
}
async function cropImage([x, y, w, h]) {
  const pad = 2; x -= pad; y -= pad; w += 2 * pad; h += 2 * pad;
  const s = Math.min(10, Math.max(2, 1000 / Math.max(w, h)));
  const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(w * s)); cv.height = Math.max(1, Math.round(h * s));
  const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
  if (photos) {
    const img = await photoImg(photos[cur]), k = img.naturalWidth / sizes[cur][0];
    g.drawImage(img, x * k, y * k, w * k, h * k, 0, 0, cv.width, cv.height);
  } else {
    const page = await pdf.getPage(cur + 1);
    await page.render({ canvasContext: g, canvas: cv, viewport: page.getViewport({ scale: s, offsetX: -x * s, offsetY: -y * s }) }).promise;
  }
  return new Promise(r => cv.toBlob(r, 'image/png'));
}
// Tesseract tourne sur l'appareil ; ses fichiers (~11 Mo) sont téléchargés une fois puis gardés hors ligne par le service worker.
const OCR_FILES = ['ocr/tesseract.min.js', 'ocr/worker.min.js', 'ocr/core/tesseract-core-simd-lstm.wasm.js', 'ocr/core/tesseract-core-lstm.wasm.js', 'ocr/lang/eng.traineddata.gz'];
const abs = p => new URL(p, location.href).href;
let tessW = null;
function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej({ code: 'ocr_missing' }); document.head.appendChild(s); }); }
async function ocrReady() {
  try { const c = await caches.open('ocr-v1'); for (const f of OCR_FILES) if (!(await c.match(abs(f)))) return false; return true; } catch (e) { return false; }
}
async function prepareOcr(btn) {
  if (!navigator.serviceWorker || !navigator.serviceWorker.controller) { toast('Rechargez la page une fois, puis réessayez.'); return; }
  btn.disabled = true;
  try {
    for (let i = 0; i < OCR_FILES.length; i++) {
      btn.textContent = `Téléchargement ${i + 1} / ${OCR_FILES.length}…`;
      const r = await fetch(OCR_FILES[i]); if (!r.ok) throw 0; await r.arrayBuffer();
    }
    toast('Lecture des photos disponible hors ligne');
  } catch (e) { toast('Téléchargement impossible : vérifiez la connexion et réessayez.'); }
  btn.disabled = false; drawOcrState();
}
async function drawOcrState() {
  const ok = await ocrReady();
  $('ocrstate').textContent = ok ? 'Lecture des photos : installée, fonctionne hors ligne.' : 'Lecture des photos : à installer une fois avec du réseau (≈ 11 Mo).';
  $('ocrbtn').hidden = ok;
}
async function ocr(rect, field) {
  if (!window.Tesseract) await loadScript('ocr/tesseract.min.js');
  if (!tessW) {
    tessW = await Tesseract.createWorker('eng', 1, { workerPath: abs('ocr/worker.min.js'), corePath: abs('ocr/core'), langPath: abs('ocr/lang'), workerBlobURL: false, gzip: true });
    await tessW.setParameters({ tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.=+/: ', preserve_interword_spaces: '0' });
  }
  const blob = await cropImage(rect);
  await tessW.setParameters({ tessedit_pageseg_mode: field === 'tag' ? '7' : '6' });
  let { data } = await tessW.recognize(blob);
  let t = (data.text || '').trim().replace(/\s+/g, ' ');
  if (!t && field === 'tag') { await tessW.setParameters({ tessedit_pageseg_mode: '6' }); ({ data } = await tessW.recognize(blob)); t = (data.text || '').trim().replace(/\s+/g, ' '); }
  return t;
}
async function finishReading(rect) {
  const r = reading; stopReading();
  const c = comps.get(r.id); if (!c) return;
  let text = '', how = '';
  try {
    if (pdf) { text = await pdfTextIn(rect); how = 'pdf'; }
    if (!text) {
      toast('Lecture du texte sur l\'image…');
      text = await ocr(rect, r.field); how = 'ocr';
      $('toast').hidden = true;
    }
  } catch (e) {
    readCtl = null;
    console.error(e); tessW = null;
    const msg = e && e.code === 'ocr_missing' || !navigator.onLine ? 'Lecture des photos pas encore installée : avec du réseau, appuyez sur « Installer la lecture des photos » (onglet Fichier).' : 'Lecture impossible sur cette image : saisissez le texte à la main.';
    toast(msg); return;
  }
  if (!text) { toast(how === 'ocr' ? 'Aucun texte lisible dans ce cadre.' : 'Aucun texte dans ce cadre.'); return; }
  if (r.field === 'tag') { c.tag = text; autoPilot(c); } else c.bornes = text.replace(/\s+/g, '-');
  log(`${r.field === 'tag' ? 'Repère' : 'Bornes'} lu${how === 'ocr' ? ' sur l\'image' : ' dans le PDF'} : ${text}`);
  sel = c.id; changed(c, true);
  const i = $(r.field === 'tag' ? 'i_tag' : 'i_bornes');
  if (i) { i.classList.add('justread'); i.focus(); i.select(); }
  if (how === 'ocr') toast(`Lu : « ${text} » — vérifiez avant de continuer`);
}

function removeComp(id) {
  const c = comps.get(id); if (!c) return;
  comps.delete(id); rt.delete(id); persist(id);
  if (sel === id) sel = null;
  log(`${label(c)} supprimé (folio ${folp(c.page)})`); drawInspector(); solve(true); status();
  toast(`${label(c)} supprimé`, 'Annuler', () => { comps.set(id, c); persist(id); select(id); solve(true); status(); });
}
let toastT = null;
function toast(msg, act, fn) {
  const t = $('toast'); t.hidden = false;
  t.innerHTML = `<span>${esc(msg)}</span>` + (act ? `<button>${esc(act)}</button>` : '');
  if (act) t.querySelector('button').onclick = () => { t.hidden = true; fn(); };
  clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 6000);
}
function setForce(c, v) {
  R(c.id).forced = v;
  log(v == null ? `${label(c)} : forçage levé` : `${label(c)} forcé à ${v}`);
  solve(); drawInspector();
}
function goComp(id) {
  const c = comps.get(id); if (!c) return;
  sel = id; setTab('insp'); flashPt = { page: c.page, x: c.r[0] + c.r[2] / 2, y: c.r[1] + c.r[3] / 2 };
  const go = () => { const v = $('view'); v.scrollTo({ left: flashPt.x * zoom - v.clientWidth / 2 + 16, top: flashPt.y * zoom - v.clientHeight / 2 + 16, behavior: 'smooth' }); };
  drawInspector(); drawList();
  if (c.page !== cur) showPage(c.page).then(go); else { drawOverlay(); go(); }
}

// ---------------------------------------------------------------- souris sur le schéma
const ov = $('ov');
const cap = id => { try { ov.setPointerCapture(id); } catch (e) { } };
function pt(ev) { const r = ov.getBoundingClientRect(), [W, H] = sizes[cur]; return [(ev.clientX - r.left) / r.width * W, (ev.clientY - r.top) / r.height * H]; }
let drag = null, pressed = null;
ov.addEventListener('pointerdown', ev => {
  if (!ready() || ev.button !== 0) return;
  if (ev.pointerType === 'touch') {
    touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (touches.size === 2) {
      // deuxième doigt : on abandonne le tracé ou le déplacement commencé
      if (drag && drag.kind !== 'new' && drag.r0) drag.c.r = drag.r0;
      drag = null; band = null; pan = null;
      if (pressed) { R(pressed.id).on = false; pressed = null; solve(); }
      drawOverlay(); startPinch(); return;
    }
    if (touches.size > 2) return;
  }
  if (pk) {
    const g = ev.target.closest('[data-id]'), v = $('view');
    pan = { x: ev.clientX, y: ev.clientY, sl: v.scrollLeft, st: v.scrollTop, moved: false, pick: g ? g.dataset.id : null, picking: true };
    cap(ev.pointerId); ev.preventDefault(); return;
  }
  const [x, y] = pt(ev);
  if (reading) { cap(ev.pointerId); band = { x0: x, y0: y, x1: x, y1: y, read: true }; drag = { kind: 'read' }; ev.preventDefault(); return; }
  const g = ev.target.closest('[data-id]'), hd = ev.target.closest('[data-h]');
  if (mode === 'decl') {
    cap(ev.pointerId);
    if (hd) { const c = comps.get(hd.dataset.h); drag = { kind: 'size', c, x, y, r0: c.r.slice() }; }
    else if (g) { const c = comps.get(g.dataset.id); select(c.id); drag = { kind: 'move', c, x, y, r0: c.r.slice(), moved: false }; }
    else { band = { x0: x, y0: y, x1: x, y1: y }; drag = { kind: 'new' }; }
    ev.preventDefault(); return;
  }
  // simulation
  if (!g) { const v = $('view'); pan = { x: ev.clientX, y: ev.clientY, sl: v.scrollLeft, st: v.scrollTop, moved: false }; cap(ev.pointerId); return; }
  const c = comps.get(g.dataset.id); sel = c.id;
  if (kind(c) === 'manual' && R(c.id).forced == null) {
    const r = R(c.id);
    if (c.type === 'bouton' && c.mode !== 'maintenu') { r.on = true; pressed = c; log(`${label(c)} appuyé`); }
    else { r.on = !r.on; log(`${label(c)} ${TYPES[c.type].sw ? (r.on ? 'actionné' : 'au repos') : (r.on ? 'activé' : 'désactivé')}`); }
    solve();
  }
  drawInspector(); drawList(); ev.preventDefault();
});
ov.addEventListener('pointermove', ev => {
  if (touches.has(ev.pointerId)) touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  if (pinch) { if (touches.size === 2) movePinch(); return; }
  if (pan) { const v = $('view'), dx = ev.clientX - pan.x, dy = ev.clientY - pan.y; if (Math.abs(dx) + Math.abs(dy) > 4) pan.moved = true; v.scrollLeft = pan.sl - dx; v.scrollTop = pan.st - dy; return; }
  if (!drag) return;
  const [x, y] = pt(ev);
  if (drag.kind === 'new' || drag.kind === 'read') { band.x1 = x; band.y1 = y; drawOverlay(); }
  else if (drag.kind === 'move') { const dx = x - drag.x, dy = y - drag.y; if (Math.abs(dx) + Math.abs(dy) > 1) drag.moved = true; drag.c.r = [drag.r0[0] + dx, drag.r0[1] + dy, drag.r0[2], drag.r0[3]]; drawOverlay(); }
  else if (drag.kind === 'size') { drag.c.r = [drag.r0[0], drag.r0[1], Math.max(4, drag.r0[2] + x - drag.x), Math.max(4, drag.r0[3] + y - drag.y)]; drawOverlay(); }
});
const endDrag = ev => {
  if (ev && touches.has(ev.pointerId)) { touches.delete(ev.pointerId); if (pinch) { if (touches.size < 2) endPinch(); return; } }
  if (pan) {
    const pn = pan; pan = null;
    if (pn.picking) {
      if (!pn.moved && pn.pick && pk) {
        if (pn.pick === pk.exclude) toast('Un composant ne peut pas dépendre de lui-même');
        else { const c = comps.get(pn.pick); log(`Choisi sur le schéma : ${label(c)}${c.bornes ? ' ' + c.bornes : ''}`); choosePick(pn.pick); }
      }
      return;
    }
    if (!pn.moved) select(null);
    return;
  }
  if (!drag) return;
  if (drag.kind === 'read') {
    const x = Math.min(band.x0, band.x1), y = Math.min(band.y0, band.y1), w = Math.abs(band.x1 - band.x0), h = Math.abs(band.y1 - band.y0);
    band = null; drag = null; drawOverlay();
    if (w > 2 && h > 2) finishReading([x, y, w, h]);
    return;
  }
  if (drag.kind === 'new') {
    const x = Math.min(band.x0, band.x1), y = Math.min(band.y0, band.y1), w = Math.abs(band.x1 - band.x0), h = Math.abs(band.y1 - band.y0);
    band = null;
    if (w > 3 && h > 3) {
      const c = { id: nid(), page: cur, r: [x, y, w, h], type: lastType, tag: '', nf: false, bornes: '', link: '', mode: 'impulsion', init: false, conds: [] };
      comps.set(c.id, c); persist(c.id); select(c.id); solve(true); status();
      const i = $('i_tag'); if (i) i.focus();
    } else { select(null); }
  } else if ((drag.kind === 'move' && drag.moved) || drag.kind === 'size') persist(drag.c.id);
  drag = null; drawOverlay();
};
ov.addEventListener('pointerup', endDrag);
ov.addEventListener('pointercancel', endDrag);
window.addEventListener('pointerup', () => {
  if (!pressed) return;
  const c = pressed; pressed = null;
  if (comps.has(c.id)) { R(c.id).on = false; log(`${label(c)} relâché`); solve(); drawInspector(); }
});
ov.addEventListener('contextmenu', ev => {
  ev.preventDefault();
  const g = ev.target.closest('[data-id]'); if (!g) return;
  const c = comps.get(g.dataset.id); sel = c.id;
  const f = R(c.id).forced; setForce(c, f == null ? 1 : f === 1 ? 0 : null);
});
window.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && pk && pk.designating) { closePicker(); return; }
  if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  if ((ev.key === 'Delete' || ev.key === 'Backspace') && sel && mode === 'decl') { ev.preventDefault(); removeComp(sel); }
  if (ev.key === 'Escape') { if (reading) { stopReading(); drawInspector(); } else select(null); }
});

// ---------------------------------------------------------------- onglets du panneau de droite
function setTab(t) {
  for (const b of document.querySelectorAll('#tabs [data-tab]')) { const on = b.dataset.tab === t; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); }
  for (const p of document.querySelectorAll('#side .pane')) p.hidden = p.id !== 'p_' + t;
}
$('tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });

// ---------------------------------------------------------------- barre d'outils et panneaux
const setMode = m => {
  mode = m; $('mDecl').classList.toggle('on', m === 'decl'); $('mSim').classList.toggle('on', m === 'sim'); ov.classList.toggle('decl', m === 'decl');
  $('hint').textContent = m === 'decl'
    ? 'Mode Déclarer : tracez un rectangle autour d\'un composant, puis renseignez-le à droite. Glisser un cadre le déplace, le coin orange le redimensionne, Suppr l\'efface. Sur écran tactile : deux doigts pour zoomer et se déplacer.'
    : 'Mode Simuler : cliquez sur un bouton (maintenez pour une impulsion), un sectionneur ou un contact libre pour l\'actionner. Clic droit : forçage à 1, à 0, puis libération.';
  drawOverlay(); drawInspector();
};
$('mDecl').onclick = () => setMode('decl'); $('mSim').onclick = () => setMode('sim');
$('flist').addEventListener('click', ev => { const b = ev.target.closest('[data-p]'); if (b) showPage(+b.dataset.p, Math.abs(zoom - fitZoom) < 1e-3); });
$('dlist').addEventListener('click', ev => { const tr = ev.target.closest('[data-id]'); if (tr) goComp(tr.dataset.id); });
$('q').addEventListener('input', drawList);
$('pick').onclick = () => $('file').click();
$('file').onchange = async () => { const f = $('file').files[0]; if (f) load(new Uint8Array(await f.arrayBuffer()), f.name); $('file').value = ''; };
$('demo').onclick = async () => {
  const b64 = (await import('./demo.js')).default, bin = atob(b64), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  load(u, 'Exemple marche-arrêt', true);
};
$('view').addEventListener('dragover', e => e.preventDefault());
$('view').addEventListener('drop', async e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f && /pdf$/i.test(f.name)) load(new Uint8Array(await f.arrayBuffer()), f.name); });
const setZoom = z => { if (!ready()) return; zoom = Math.max(fitZoom * 0.5, Math.min(fitZoom * 8, z)); showPage(cur); };
$('zin').onclick = () => setZoom(zoom * 1.25); $('zout').onclick = () => setZoom(zoom / 1.25); $('zfit').onclick = () => { if (ready()) showPage(cur, true); };
$('view').addEventListener('wheel', e => { if (e.ctrlKey) { e.preventDefault(); setZoom(zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12)); } }, { passive: false });
$('unforce').onclick = () => { for (const r of rt.values()) r.forced = null; log('Tous les forçages levés'); solve(); drawInspector(); };
$('reset').onclick = () => {
  for (const [id, r] of rt) { const c = comps.get(id); r.forced = null; r.on = !!(c && c.type === 'sectionneur' && c.init); r.st = false; }
  logItems.length = 0; log('Simulation réinitialisée'); solve(); drawInspector();
};
window.addEventListener('resize', () => { if (ready()) showPage(cur, Math.abs(zoom - fitZoom) < 1e-3); });

// export / import
const b64 = blob => new Promise(r => { const f = new FileReader(); f.onload = () => r(String(f.result).split(',')[1]); f.readAsDataURL(blob); });
const unb64 = (s, type) => { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Blob([u], { type }); };
async function exportJSON() {
  const out = { format: 'simulateur-schemas', version: 2, schema: docName, fingerprint: fp, kind: photos ? 'photos' : 'pdf', folios: sizes.length, noms_folios: fnames, composants: sorted().map(c => ({ ...clean(c), id: c.id })) };
  if (photos) out.pages = await Promise.all(photos.map(async p => ({ w: p.w, h: p.h, jpeg: await b64(p.blob) })));
  else { const rec = await IDB.get('projects', fp).catch(() => null); if (rec && rec.pdf) out.pdf = await b64(rec.pdf); }
  return JSON.stringify(out);
}
$('exp').onclick = async () => {
  if (!ready()) return;
  setSave('Préparation de la sauvegarde…');
  const blob = new Blob([await exportJSON()], { type: 'application/json' }), a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = docName.replace(/\.pdf$/i, '').replace(/[^\w\- ]+/g, '_') + ' - sauvegarde.json';
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  setSave(`Sauvegarde exportée (${Math.round(blob.size / 1e5) / 10} Mo)`);
};
$('copy').hidden = true;
$('impb').onclick = () => $('imp').click();
$('imp').onchange = async () => {
  const f = $('imp').files[0]; $('imp').value = ''; if (!f) return;
  try {
    const j = JSON.parse(await f.text()), list = j.composants || j;
    // sauvegarde complète : on recrée le projet sur l'appareil
    if (j.pdf || j.pages) {
      const f2 = j.fingerprint || ('ph' + Date.now().toString(36));
      if (j.pages) { await IDB.put('projects', { fp: f2, name: j.schema || 'Projet importé', kind: 'photos', pages: j.pages.map(p => ({ w: p.w, h: p.h, blob: unb64(p.jpeg, 'image/jpeg') })), fnames: j.noms_folios || [], folios: j.pages.length, n: list.length, updated: Date.now() }); }
      else await IDB.put('projects', { fp: f2, name: j.schema || 'Schéma importé', kind: 'pdf', pdf: unb64(j.pdf, 'application/pdf'), fnames: j.noms_folios || [], folios: j.folios, n: list.length, updated: Date.now() });
      await IDB.dropComps(f2);
      for (const c of list) if (c && c.id && TYPES[c.type]) await IDB.put('comps', { ...clean(c), id: c.id, fp: f2 });
      await openProject(await IDB.get('projects', f2));
      toast(`Sauvegarde « ${j.schema || ''} » restaurée`); return;
    }
    if (!ready()) { toast('Ouvrez d\'abord le schéma correspondant'); return; }
    let n = 0; for (const c of list) if (c && c.id && TYPES[c.type] && c.page < sizes.length) { comps.set(c.id, { ...clean(c), id: c.id }); persist(c.id); n++; }
    if (Array.isArray(j.noms_folios)) { fnames = j.noms_folios.slice(0, sizes.length); saveNames(); drawFolios(); }
    log(`${n} composant(s) importé(s)`); solve(true); status(); drawInspector();
  } catch (e) { console.error(e); toast('Fichier de sauvegarde illisible'); }
};
$('reusebtn').onclick = async () => {
  const other = $('reusesel').value; if (!other) return;
  let list = [];
  try { list = await IDB.comps(other); } catch (e) { }
  let n = 0; for (const c of list) if (TYPES[c.type] && c.page < sizes.length) { comps.set(c.id, { ...clean(c), id: c.id }); persist(c.id); n++; }
  log(`${n} déclaration(s) reprise(s) d'un autre schéma`); solve(true); status(); drawInspector();
};

$('ocrbtn').onclick = e => prepareOcr(e.currentTarget);
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(reg => {
    const offer = w => toast('Nouvelle version disponible', 'Mettre à jour', () => w.postMessage('skip'));
    if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
    reg.addEventListener('updatefound', () => { const w = reg.installing; w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w); }); });
  }).catch(() => { });
  // rechargement seulement lors d'une mise à jour (pas à la toute première installation)
  const hadController = !!navigator.serviceWorker.controller; let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!hadController || reloading) return; reloading = true; location.reload(); });
}
drawOcrState();
window.addEventListener('online', drawOcrState);
window.__sim = { crop: r => cropImage(r), busy: () => busy, comps: () => comps, rt: () => rt, state, closed, solve };
