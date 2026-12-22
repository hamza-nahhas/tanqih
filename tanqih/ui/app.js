'use strict';
/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const pad = (n, w = 2) => String(n).padStart(w, '0');
function fmt(t, dec = 0) {
  if (t == null || isNaN(t)) return '';
  const neg = t < 0; t = Math.abs(t);
  if (dec) t = +t.toFixed(dec);
  const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  const ss = dec ? s.toFixed(dec).padStart(3 + dec, '0') : pad(Math.floor(s));
  return (neg ? '-' : '') + (h ? `${h}:${pad(m)}:${ss}` : `${m}:${ss}`);
}
function dur(t) {
  if (t < 60) return `${t.toFixed(t < 10 ? 1 : 0)}ث`;
  return fmt(t);
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const STATUS = { approved: 'سيُقص', proposed: 'مقترح', pending: 'يحتاج قرارك', kept: 'لا يُقص' };
const CONF = { high: 'ثقة عالية', medium: 'ثقة متوسطة', low: 'ثقة منخفضة', none: 'غير محدد' };
function toast(msg, err = false, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
}


/* ---------- theme palette for the canvases ---------- */
let P = {};
function readPalette() {
  const cs = getComputedStyle(document.documentElement), v = n => cs.getPropertyValue('--' + n).trim();
  P = {
    pause: v('pause'), cutFill: v('cut-fill'), cutFill2: v('cut-fill2'), keptFill: v('kept-fill'), keptFill2: v('kept-fill2'),
    approx: v('approx'), approxText: v('approx-text'), wave: v('wave'), waveCut: v('wave-cut'), waveKept: v('wave-kept'),
    handle: v('handle'), rulerBg: v('ruler-bg'), rulerText: v('ruler-text'), playhead: v('playhead'), hover: v('hover-line'),
    sel: v('sel'), selFill: v('sel-fill'), ovBg: v('wave-bg'), ovBar: v('ov-bar'), ovFrame: v('ov-frame'),
    ok: v('ok'), prop: v('prop'), pend: v('pend'), kept: v('kept'), ben: v('ben'),
  };
}
readPalette();

/* ---------- app state ---------- */
const S = {
  fid: null, name: '', state: null, analysis: null, transcript: null,
  items: [], cur: null,            // cur: item object or {free:true, window:[a,b]}
  clip: null, clips: new Map(),    // clip: {from,to,sr,data,buffer,mn,mx,gain}
  view: [0, 1], playhead: 0,
  filter: 'all', tab: 'cut',       // tab: the kind shown in the list: cut | benefit | '' (not sorted)
};

/* ---------- cut or benefit ---------- */
// A benefit is never cut: its edges are set for the benefits file and «done» is status kept.
// Mirrors kind_of / set_kind / is_cut in tanqih/items.py.
const BENEFIT = 'فائدة';
const kindOf = it => it.kind != null ? it.kind : (it.category === BENEFIT ? 'benefit' : 'cut');
const isCut = it => it.status === 'approved' && (kindOf(it) === 'cut' || it.kind == null);
const benefitReady = i => kindOf(i) === 'benefit' && (i.status === 'kept' || i.kind == null) && i.end - i.start > 0.5;
const isOpen = it => it.status === 'proposed' || it.status === 'pending';
const keptLook = it => it.status === 'kept' || kindOf(it) !== 'cut';   // drawn as staying in the recording
function setKind(it, kind) {
  if (kindOf(it) === kind) { it.kind = kind; return; }   // an older item keeps its decision
  it.kind = kind;
  if (kind !== 'cut' && it.action !== 'decide') { it.act_was = it.action; it.action = 'decide'; }
  else if (kind === 'cut' && 'act_was' in it) { it.action = it.act_was || 'cut'; delete it.act_was; }
  if (kind === 'benefit') {
    if (it.category !== BENEFIT) it.cat_was = it.category;
    it.category = BENEFIT; it.status = 'pending'; return;
  }
  if (it.category === BENEFIT) { it.category = it.cat_was || 'أخرى'; delete it.cat_was; }
  it.status = kind === '' ? 'pending'
    : (['auto', 'ai', 'agent'].includes(it.proposed_by) || (!it.point && it.action !== 'decide')) ? 'proposed' : 'pending';
}
function statusText(it) {
  const k = kindOf(it);
  if (k === '') return 'لم يُفرز';
  if (k === 'benefit') return it.status === 'kept' ? 'حُددت' : 'لم تُحدد';
  return STATUS[it.status];
}
const TABS = [['cut', 'القصّات'], ['benefit', 'الفوائد'], ['', '؟ لم يُفرز']];
const FILTERS = {
  cut: [['all', 'الكل'], ['open', 'لم يُحسم'], ['approved', 'يُقص'], ['kept', 'لا يُقص']],
  benefit: [['all', 'الكل'], ['open', 'لم تُحدد'], ['kept', 'حُددت']],
  '': [],
};
function renderTabs() {
  const n = { cut: 0, benefit: 0, '': 0 };
  for (const i of S.items) n[kindOf(i)]++;
  $('#tabs').innerHTML = TABS.filter(([k]) => k !== '' || n[''] || S.tab === '')
    .map(([k, t]) => `<button data-k="${k}" class="${k === S.tab ? 'on' : ''}${k === '' ? ' todo' : ''}">${k ? icon(k) : ''}${t} <b>${n[k]}</b></button>`).join('');
  $('#filters').innerHTML = FILTERS[S.tab].map(([f, t]) => `<button data-f="${f}" class="${f === S.filter ? 'on' : ''}">${t}</button>`).join('');
  $('#filters').classList.toggle('hidden', !FILTERS[S.tab].length);
}
function setTab(k, select = true) {
  $('#queueSearch').value = '';
  S.tab = k; S.filter = 'all';
  renderTabs(); renderList();
  if (select) syncSelection(true);
}
// Sort the current item; in the unsorted tab go on to the next one, as in the list dialog.
function sortCur(kind) {
  const it = S.cur; if (!it || it.free) return;
  const vis = visibleItems(), at = vis.indexOf(it);
  snap(); stop(); setKind(it, kind); changed();
  if (!visibleItems().includes(it)) {
    const rest = visibleItems(), nxt = rest[Math.min(Math.max(at, 0), rest.length - 1)];
    if (nxt) selectItem(nxt);
    else if (S.tab === '') {
      setTab(S.items.some(i => kindOf(i) === 'cut') ? 'cut' : 'benefit');
      toast('فُرزت البنود كلها.');
    }
    else syncSelection();
  }
}
let ctx = null;
const audio = { sources: [], playing: false, segs: null, t0: 0 };

/* ---------- views: home (folders) and one recording ---------- */
const CFG = { settings: {}, categories: [], models: [] };
// "Lesson 04.mp3" in a right-to-left page shows as "Lesson mp3.04": put the extension in its own tag
function setName(el, name) {
  const i = name.lastIndexOf('.');
  el.textContent = '';
  const b = document.createElement('bdi'); b.textContent = i > 0 ? name.slice(0, i) : name; el.appendChild(b);
  if (i > 0) { const x = document.createElement('span'); x.className = 'ext'; x.textContent = name.slice(i + 1); el.appendChild(x); }
}
let LIB = [];
function localGet(k) { try { return localStorage.getItem('cut.' + k); } catch { return null; } }
function localSet(k, v) { try { localStorage.setItem('cut.' + k, v); } catch { } }

async function route() {
  const id = new URLSearchParams(location.hash.slice(1)).get('f');
  if (id) { if (id !== S.fid) await openFile(id); }
  else await showHome();
}
window.addEventListener('hashchange', () => route().catch(e => {
  if (S.fid) history.replaceState(null, '', '#f=' + S.fid);
  toast(e.message, true);
}));

function setView(v) {
  document.body.dataset.view = v;
  $('#home').classList.toggle('hidden', v !== 'home');
  $('#fileView').classList.toggle('hidden', v !== 'file');
  $('#crumb').classList.toggle('hidden', v !== 'file');
}

async function showHome() {
  if (S.fid) { await flushSave(); stop(); }
  $$('.modal:not(.hidden)').forEach(closeModal);
  if (new URLSearchParams(location.hash.slice(1)).has('f')) return;
  clearClips();
  S.fid = null; S.state = null; S.cur = null; S.items = [];
  setView('home'); document.title = 'تنقيح';
  await loadLibrary();
}
async function loadLibrary() {
  LIB = await api('/api/library');
  renderHome();
}
function fileStatus(f, job) {
  if (job && !job.done) return { cls: 'run', txt: job.queued ? 'في الانتظار' : `${{ prepare: 'تجهيز', transcribe: 'تفريغ', render: 'تصدير', assist: 'المساعد' }[job.kind] || ''} ${Math.round(job.pct || 0)}%` };
  if (job && job.done && job.error && job.error !== 'أُلغي' && Date.now() / 1000 - (job.finished || 0) < 3600) return { cls: 'err', txt: 'خطأ' };
  if (f.prepared && !f.open && f.benefits > f.benefits_done)
    return { cls: 'rev', txt: `فوائد لم تُحدّد: ${f.benefits - f.benefits_done}` };
  if (f.outdated) return { cls: 'todo', txt: 'عُدّل بعد التصدير' };
  if (f.rendered && !f.open) return { cls: 'done', txt: 'صُدّر' };
  if (!f.prepared) return f.has_list ? { cls: 'todo', txt: 'جاهز للتجهيز' } : { cls: 'none', txt: 'لا قائمة' };
  if (!f.items) return { cls: 'todo', txt: 'لا بنود' };
  if (f.open) return { cls: 'rev', txt: `يراجَع: بقي ${f.open}` };
  return { cls: 'ok', txt: 'رُوجع، لم يُصدَّر' };
}
function libraryAction(f, job) {
  if (job && !job.done) return ['review', 'متابعة العمل', 'run'];
  if (!f.prepared) return f.has_list ? ['prep', 'جهّز', 'todo'] : ['list', 'أضف الأوقات', 'todo'];
  if (f.open || f.benefits > f.benefits_done || !f.items)
    return ['review', f.cuts_done + f.benefits_done ? 'متابعة المراجعة' : 'ابدأ المراجعة', 'ready'];
  if (f.rendered && !f.outdated) return ['out', 'فتح النتيجة', 'done'];
  if (f.approved || (f.benefits_done && CFG.settings.export_benefits !== false)) return ['export', f.outdated ? 'أعد التصدير' : 'فحص وتصدير', 'ok'];
  return ['review', 'فتح التسجيل', 'ready'];
}
let exportOnOpen = null, importedItem = null;
$('#fileSearch').oninput = $('#fileFilter').onchange = () => renderHome();
function renderHome() {
  const query = $('#fileSearch').value.trim().toLowerCase(), filter = $('#fileFilter').value;
  $('#libraryTools').classList.toggle('hidden', !LIB.length);
  const last = LIB.flatMap(f => f.files).find(x => x.id === localGet('lastFile') && (x.open || x.benefits > x.benefits_done));
  $('#resume').classList.toggle('hidden', !last);
  if (last) {
    $('#resume').textContent = 'تابع · ' + last.name;
    $('#resume').onclick = () => { location.hash = 'f=' + last.id; };
  }
  const box = $('#folders'); box.innerHTML = '';
  $('#welcome').classList.toggle('hidden', LIB.length > 0);
  const todo = LIB.flatMap(f => f.files).filter(x => x.has_list && !x.prepared && !(JOBS[x.id] && !JOBS[x.id].done));
  $('#btnPrepAll').classList.toggle('hidden', todo.length < 1);
  $('#btnPrepAll').textContent = `جهّز كل ما له قائمة (${todo.length})`;
  for (const f of LIB) {
    const sec = document.createElement('section'); sec.className = 'folder';
    sec.innerHTML = `<div class="fHead"><span class="fName"></span><span class="fPath ltr"></span><span class="spacer"></span>
      <button class="ghost sm" data-a="share" title="حزمة لمراجع آخر، مع الصوت أو دونه">شارك للمراجعة</button><button class="ghost sm" data-a="open" title="افتح المجلد">فتح</button><button class="ghost sm" data-a="refresh" title="تحديث">↻</button><button class="ghost sm danger" data-a="remove" title="أزِله من القائمة (لا يحذف شيئًا من الجهاز)">إزالة</button></div>`;
    sec.querySelector('.fName').textContent = f.name;
    sec.querySelector('.fPath').textContent = f.path;
    sec.querySelector('.fHead').onclick = async e => {
      const a = e.target.closest('button')?.dataset.a; if (!a) return;
      if (a === 'share') openShare(f);
      if (a === 'open') api('/api/open', { path: f.path });
      if (a === 'refresh') loadLibrary();
      if (a === 'remove' && confirm(`إزالة «${f.name}» من القائمة؟ لن يُحذف أي ملف.`)) { await api('/api/library/remove', { path: f.path }); loadLibrary(); }
    };
    if (!f.exists) { sec.insertAdjacentHTML('beforeend', '<div class="hint pad">المجلد غير موجود الآن (هل هو على قرص خارجي؟).</div>'); box.appendChild(sec); continue; }
    if (!f.files.length) { sec.insertAdjacentHTML('beforeend', '<div class="hint pad">لا توجد ملفات صوتية في هذا المجلد.</div>'); box.appendChild(sec); continue; }
    const tb = document.createElement('table'); tb.className = 'files';
    tb.innerHTML = '<thead><tr><th>الملف</th><th>المدة</th><th>القائمة</th><th>المحسوم</th><th>الحالة</th><th></th></tr></thead><tbody></tbody>';
    for (const x of f.files) {
      const [action, label, state] = libraryAction(x, JOBS[x.id]);
      if ((filter && filter !== state) || !(x.name + ' ' + f.name).toLowerCase().includes(query)) continue;
      const tr = document.createElement('tr'); tr.dataset.id = x.id;
      const job = JOBS[x.id], stt = fileStatus(x, job);
      const prog = x.items ? `<span class="mini"><i style="width:${x.cuts ? x.cuts_done / x.cuts * 100 : 100}%"></i></span> ${x.cuts_done}/${x.cuts}` +
        (x.benefits ? ` <span class="hint">· ${icon('benefit')} ${x.benefits_done}/${x.benefits}</span>` : '') + (x.unsorted ? ` <span class="hint">· ؟ ${x.unsorted}</span>` : '') : '—';
      tr.innerHTML = `<td class="nm"></td><td class="ltr">${x.duration ? fmt(x.duration) : '—'}</td>
        <td>${x.has_list ? `${x.list_rows} وقتًا` : '<span class="hint">—</span>'}</td><td>${prog}</td>
        <td><span class="pill ${stt.cls}">${stt.txt}</span></td>
        <td class="acts">${action !== 'list' ? '<button class="sm ghost" data-a="list">القائمة</button>' : ''}
        <button class="sm primary" data-a="${action}">${label}</button></td>`;
      setName(tr.querySelector('.nm'), x.name);
      tr.title = job && job.error ? job.error : '';
      tr.onclick = e => {
        const a = e.target.closest('button')?.dataset.a;
        if (a === 'list') return openList(x.id, x.name, x.duration);
        if (a === 'prep') return startJob('prepare', {}, x.id);
        if (a === 'out') return api('/api/open', { id: x.id, what: 'output' });
        exportOnOpen = a === 'export' ? x.id : null;
        location.hash = 'f=' + x.id;
      };
      tb.tBodies[0].appendChild(tr);
    }
    if (tb.tBodies[0].rows.length) { sec.appendChild(tb); box.appendChild(sec); }
  }
  if (LIB.length && !box.children.length) box.textContent = 'لا تسجيلات مطابقة';
}

async function openFile(id) {
  stop();
  if (S.fid) await flushSave();
  const d = await api('/api/file/' + id);
  if (new URLSearchParams(location.hash.slice(1)).get('f') !== id) return;
  if (S.fid) await flushSave();
  setView('file');
  $('#queueSearch').value = '';
  localSet('lastFile', id);
  S.fid = id; S.name = d.name;
  setName($('#fileName'), d.name); document.title = d.name + ' — تنقيح';
  S.analysis = d.analysis; S.transcript = d.transcript; S.events = d.events || [];
  S.state = d.state && d.analysis ? d.state : null;
  S.listState = d.state ? d.state.list : null;
  if (S.state) S.state.duration = d.analysis.duration;
  clearClips(); S.cur = null; undoStack.length = 0;
  S.items = S.state ? S.state.items : [];
  $('#saveState').textContent = '';
  const lastId = localGet('item.' + id);
  const resume = S.items.find(i => i.id === lastId && isOpen(i));
  const requested = importedItem?.fid === id && S.items.find(i => i.id === importedItem.item);
  importedItem = null;
  const first = requested || resume || S.items.find(i => kindOf(i) === '') ||
    S.items.find(i => kindOf(i) === 'cut' && isOpen(i)) || S.items.find(isOpen) || S.items[0];
  S.tab = first ? kindOf(first) : 'cut'; S.filter = 'all';
  renderTabs(); renderList(); renderStats(); drawOverview();
  $('#panel').classList.add('hidden'); $('#empty').classList.remove('hidden');
  renderEmpty();
  if (first) selectItem(first, exportOnOpen !== id);
  if (exportOnOpen === id) { exportOnOpen = null; $('#btnRender').click(); }
}
function renderEmpty() {
  const e = $('#empty');
  const hasList = !!(S.listState && S.listState.text && S.listState.text.trim());
  const job = JOBS[S.fid];
  if (job && !job.done && !S.state) { e.innerHTML = 'يجري العمل على هذا الملف الآن… تابع التقدم في الشريط العلوي.'; return; }
  if (S.state) {
    e.innerHTML = S.items.length ? 'اختر بندًا من القائمة، أو انقر على الشريط العلوي لفتح أي موضع في التسجيل.'
      : 'لا بنود بعد.<br><br><button id="eList" class="primary">أضف قائمة الأوقات</button><div class="hint" style="margin-top:10px">أو انقر على الشريط العلوي لفتح أي موضع، وأضف القصّات بنفسك.</div>';
  } else {
    e.innerHTML = `<div class="emptyCard"><h3>هذا الملف لم يُجهّز بعد</h3>
      <p>${hasList ? 'قائمة الأوقات موجودة.' : 'لم تُضف قائمة أوقات بعد. يمكنك التجهيز بدونها ثم إضافة القصّات يدويًا.'}</p>
      <div class="row center"><button id="eList">${hasList ? 'عدّل القائمة' : 'أضف قائمة الأوقات'}</button>
      <button id="ePrep" class="primary">جهّز الملف</button></div>
      <p class="hint">التجهيز يستخرج الصوت ويحلل السكتات ويفرّغ ما حول كل وقت في القائمة. قد يأخذ دقائق، ويمكنك العمل على ملفات أخرى أثناءه.</p></div>`;
  }
  const l = $('#eList'); if (l) l.onclick = () => openList(S.fid, S.name, S.analysis?.duration);
  const p = $('#ePrep'); if (p) p.onclick = () => startJob('prepare');
}
// One writer at a time. A completion only acknowledges the revision it sent.
let revision = 0, savedRevision = 0, saving = null;
async function flushSave() {
  clearTimeout(saveTimer);
  while (savedRevision !== revision) {
    if (!saving) saving = saveRevision(revision).finally(() => { saving = null; });
    await saving;
  }
}
async function ensureSaved() {
  try { await flushSave(); return true; }
  catch (e) { toast(e.message, true, 5000); return false; }
}
$('#retrySave').onclick = ensureSaved;

/* ---------- list & stats ---------- */
function visibleItems() {
  const query = $('#queueSearch').value.trim().toLowerCase();
  return S.items.filter(i => kindOf(i) === S.tab &&
    (!query || [i.label, i.category, i.note, fmt(i.start)].join(' ').toLowerCase().includes(query)) &&
    (S.filter === 'all' || (S.filter === 'open' ? isOpen(i) : i.status === S.filter)));
}
function renderList() {
  const ol = $('#list');
  ol.innerHTML = '';
  for (const it of visibleItems()) {
    const li = document.createElement('li');
    const k = kindOf(it);
    li.className = 'st-' + (k === '' ? 'pending' : k === 'benefit' ? (it.status === 'kept' ? 'approved' : 'pending') : it.status) +
      (k === 'benefit' ? ' ben' : '') + (S.cur === it ? ' sel' : '');
    li.innerHTML = `<span class="n">${escapeHtml(it.n || '+')}</span><span class="l"></span><span class="d">${dur(it.end - it.start)}</span>` +
      `<span class="t">${fmt(it.start)} → ${fmt(it.end)}</span>`;
    li.querySelector('.l').textContent = it.label || it.category || 'بدون وصف';
    li.tabIndex = 0;
    li.setAttribute('role', 'button');
    li.onkeydown = e => {
      if (['Enter', ' '].includes(e.key)) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) { li.blur(); selectItem(it); } }
    };
    const status = document.createElement('span');
    status.className = 'rowStatus';
    status.textContent = statusText(it);
    li.appendChild(status);
    li.title = `${statusText(it)} — ${it.category || ''}`;
    li.onclick = () => { li.blur(); selectItem(it); };
    it._li = li;
    ol.appendChild(li);
  }
}
function renderStats() {
  if (!S.state) { $('#stats').innerHTML = ''; return; }
  const c = { approved: 0, proposed: 0, pending: 0, kept: 0 };
  const cuts = S.items.filter(i => kindOf(i) === 'cut'), bens = S.items.filter(i => kindOf(i) === 'benefit');
  for (const i of cuts) c[i.status]++;
  const removed = mergedCuts(S.items.filter(isCut)).reduce((a, [x, y]) => a + y - x, 0);
  const D = S.state.duration;
  const done = c.approved + c.kept + bens.filter(i => i.status === 'kept').length;
  const total = S.items.length;
  $('#stats').innerHTML = `<div class="queueHead"><strong>المراجعة</strong><bdi>${done} / ${total}</bdi></div>
    <div class="prog"><i style="width:${100 * (done - c.kept) / (total || 1)}%;background:var(--ok)"></i><i style="width:${100 * c.kept / (total || 1)}%;background:var(--kept)"></i></div>
    <div class="durations"><span>يُحذف <bdi>${fmt(removed)}</bdi></span><span>يبقى <bdi>${fmt(D - removed)}</bdi></span></div>`;
}
function mergedCuts(items) {
  const cuts = items.map(i => [i.start, i.end]).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
  const out = [];
  for (const [a, b] of cuts) { if (out.length && a <= out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], b); else out.push([a, b]); }
  return out;
}

/* ---------- saving ---------- */
let saveTimer = null;
function changed(rerenderList = true) {
  if (rerenderList) { renderTabs(); renderList(); }
  renderStats(); drawOverview(); drawWave(); renderTranscript(false); renderHead();
  scheduleSave();
}
function scheduleSave() {
  revision++;
  $('#saveState').textContent = 'جارٍ الحفظ…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(ensureSaved, 500);
}
function sameAudio(a, b) {
  return a.start === b.start && a.end === b.end &&
    a.window[0] === b.window[0] && a.window[1] === b.window[1];
}
async function saveRevision(version) {
  const clean = JSON.parse(JSON.stringify(S.state, (k, v) => k.startsWith('_') ? undefined : v));
  try {
    const result = await api('/api/save/' + S.fid, clean);
    if (result.replaced?.length) {
      // New proposals from a running assistant are a normal, successful merge.
      // Never replace edits typed after the request was sent.
      const sent = new Map(clean.items.map(i => [i.id, i]));
      let conflict = false, reload = false;
      for (const item of result.replaced) {
        const i = S.items.find(x => x.id === item.id), old = sent.get(item.id);
        if (!i) { S.items.push(item); continue; }
        if (JSON.stringify(old) !== JSON.stringify(i, (k, v) => k.startsWith('_') ? undefined : v)) continue;
        if (old.edited || !isOpen(old)) conflict = true;
        if (i === S.cur && !sameAudio(i, item)) reload = true;
        Object.keys(i).forEach(k => delete i[k]);
        Object.assign(i, item);
      }
      undoStack.length = 0;
      S.items.sort((a, b) => a.start - b.start);
      renderTabs(); renderStats(); renderList(); drawOverview();
      if (reload) selectItem(S.cur, false);
      else if (S.cur) { renderHead(); drawWave(); renderTranscript(false); }
      if (conflict) throw new Error('أُخذت قرارات من حزمة استيراد. راجع التحديثات ثم أعد الحفظ.');
    }
    savedRevision = version;
    $('#retrySave').classList.add('hidden');
    if (version === revision) $('#saveState').textContent = 'محفوظ ✓';
  } catch (e) {
    $('#saveState').textContent = 'تعذّر الحفظ';
    $('#retrySave').classList.remove('hidden');
    throw new Error('تعذّر الحفظ. ' + e.message);
  }
}

/* ---------- selecting ---------- */
let selectionId = 0;
function clearEditor() {
  selectionId++;
  stop();
  S.cur = S.clip = drag = null;
  $('#panel').classList.add('hidden');
  $('#empty').classList.remove('hidden');
  $('#menu').classList.add('hidden');
  renderEmpty();
  drawOverview();
}
function finishQueue() {
  clearEditor();
  const e = $('#empty'), remaining = S.items.filter(isOpen);
  const found = remaining.find(i => kindOf(i) === 'cut') || remaining[0];
  e.innerHTML = '<div class="emptyCard"><h3></h3><div class="row center"></div></div>';
  e.querySelector('h3').textContent = !found ? 'اكتملت المراجعة' : 'اكتملت مراجعة البنود المعروضة';
  const add = (label, fn, cls) => {
    const btn = document.createElement('button');
    btn.textContent = label; btn.onclick = fn; btn.className = cls;
    e.querySelector('.row').appendChild(btn);
  };
  if (found) add('تابع المراجعة · ' + remaining.length, () => selectItem(found), 'primary');
  if (S.items.some(isCut) || (CFG.settings.export_benefits !== false && S.items.some(benefitReady)))
    add('فحص وتصدير', () => $('#btnRender').click(), found ? '' : 'primary');
  add('التسجيلات', () => { location.hash = ''; }, '');
  add('تراجع', undo, 'ghost');
}
function syncSelection(reset = false) {
  const vis = visibleItems();
  if (!reset && vis.includes(S.cur)) return;
  if (vis.length) return selectItem(vis.find(isOpen) || vis[0], !$('#queueSearch').matches(':focus'));
  clearEditor();
  if (S.items.length) $('#empty').textContent = 'لا توجد بنود مطابقة في هذا القسم.';
}
function nextOpen(items, it) {
  const pos = items.indexOf(it);
  return [...items.slice(pos + 1), ...items.slice(0, Math.max(0, pos))].find(isOpen);
}
function exposeItem(it) {
  if (it.free || visibleItems().includes(it)) return;
  $('#queueSearch').value = '';
  S.tab = kindOf(it); S.filter = 'all';
  renderTabs(); renderList();
}
function setBusy(on) { for (const el of $$('#panel, .itemOnly')) el.inert = on; }
async function selectItem(it, autoplay = true) {
  stop();
  const token = ++selectionId;
  if (innerWidth <= 720 && !$('#queueSearch').matches(':focus')) collapseSide(true);
  drag = null;
  if (document.activeElement.closest('#list')) document.activeElement.blur();
  exposeItem(it);
  S.cur = it;
  S.clip = null;
  if (!it.free && isOpen(it)) localSet('item.' + S.fid, it.id);
  $('#selection').classList.add('hidden');
  $('#menu').classList.add('hidden');
  $('#iReason').classList.remove('expanded');
  $$('#list li').forEach(li => li.classList.remove('sel'));
  if (!it.free && it._li) { it._li.classList.add('sel'); it._li.scrollIntoView({ block: 'nearest' }); }
  $('#empty').classList.add('hidden'); $('#panel').classList.remove('hidden');
  $('#editor').scrollTop = 0;
  setBusy(true);
  $('#loading').classList.remove('hidden');
  $('#transcript').replaceChildren();
  renderHead();
  const [a, b] = it.window;
  $('#clock').textContent = '–:––';
  try {
    const clip = await loadClip(a, b);
    if (selectionId !== token) return;
    S.clip = clip;
  } catch (error) {
    if (selectionId !== token) return;
    $('#panel').classList.add('hidden'); $('#empty').classList.remove('hidden');
    $('#empty').innerHTML = 'تعذّر تحميل الصوت. <button>أعد المحاولة</button>';
    $('#empty button').onclick = () => selectItem(it);
    return;
  } finally {
    if (token === selectionId) {
      setBusy(false); $('#loading').classList.add('hidden');
    }
  }
  if (it.free) { S.view = [a, b]; S.playhead = (a + b) / 2; }
  else {
    const len = it.end - it.start;
    const m = Math.max(15, len * 0.35);
    S.view = [clamp(Math.min(it.start, it.approx[0]) - m, a, b), clamp(Math.max(it.end, it.approx[1]) + m, a, b)];
    if (S.view[1] - S.view[0] < 5) S.view = [a, b];
    S.playhead = clamp(it.start - 5, a, b);
  }
  drawWave(); drawOverview(); renderTranscript(true);
  if (!it.free && !anyModal()) {
    if (autoplay && $('#autoSeam').checked && isOpen(it) && kindOf(it) === 'cut') playSeam();
    const next = nextOpen(visibleItems(), it);
    if (next && next.window[1] - next.window[0] <= 360) {
      setTimeout(() => { if (token === selectionId) loadClip(...next.window).catch(() => {}); }, 120);
    }
  }
}
function openFree(t) {
  const D = S.state.duration;
  const it = { free: true, window: [clamp(t - 90, 0, D), clamp(t + 90, 0, D)] };
  selectItem(it).then(() => { if (S.cur !== it || !S.clip) return; S.playhead = t; drawWave(); scrollToTime(t); });
}

function renderHead() {
  const it = S.cur; if (!it) return;
  const free = !!it.free;
  $('.itemHead').classList.toggle('hidden', free);
  $('.decide').classList.toggle('hidden', free); $('#dReset').classList.toggle('hidden', free);
  $$('.edge, #bSeam, #bCut, #bSnap, #loop, #bEdges').forEach(e => e.classList.toggle('hidden', free));
  $('#freeBar').classList.toggle('hidden', !free);
  $('#iDur').textContent = free ? '' : dur(it.end - it.start);
  if (free) { $('#dDelete').classList.add('hidden'); return; }
  $('#iNum').textContent = it.n ? `بند ${it.n}` : 'بند مضاف';
  $('#iLabel').textContent = it.label || '(بدون وصف)';
  const cats = CFG.categories.includes(it.category) || !it.category ? CFG.categories : [it.category, ...CFG.categories];
  $('#iCat').innerHTML = cats.map(c => `<option${c === it.category ? ' selected' : ''}>${escapeHtml(c)}</option>`).join('');
  $('#iConf').textContent = CONF[it.confidence] || ''; $('#iConf').className = 'conf ' + (it.confidence || '');
  const k = kindOf(it);
  $('#panel').dataset.kind = k;
  for (const btn of $$('#loop, #bSeam')) btn.classList.toggle('hidden', k !== 'cut');
  $('#bEdges').disabled = free;
  $('#iStatus').textContent = statusText(it);
  $('#iStatus').className = 'status ' + (k === '' ? 'pending' : k === 'benefit' ? (it.status === 'kept' ? 'approved' : 'pending') : it.status);
  $$('#iKind button').forEach(b => b.classList.toggle('on', b.dataset.k === k));
  $('#dApprove').classList.toggle('hidden', k === ''); $('#dKeep').classList.toggle('hidden', k !== 'cut');
  $('#dSortCut').classList.toggle('hidden', k !== ''); $('#dSortBen').classList.toggle('hidden', k !== '');
  $('#dApprove').innerHTML = icon(k === 'benefit' ? 'benefit' : 'cut') + (k === 'benefit' ? 'تحديد الفائدة' : 'اعتماد القص') + ' <kbd>Enter</kbd>';
  $('#dApprove').title = k === 'benefit' ? 'Enter: حُدد مدى الفائدة. لا تُقص، وتُكتب في ملف الفوائد عند التصدير.' : 'Enter';
  const raw = it.raw || {};
  const listTxt = raw.start ? `في القائمة: <span class="ltr">${escapeHtml(raw.start)}${raw.end ? ' – ' + escapeHtml(raw.end) : ''}</span>` +
    (raw.time_ref === 'remaining' ? ' (وقت متبقٍّ، حُوّل إلى <span class="ltr">' + fmt(it.approx[0]) + (it.point ? '' : ' – ' + fmt(it.approx[1])) + '</span>)' : '') : it.source === 'ai' ? 'اقترحه المساعد' : 'أضيف يدويًا';
  $('#iMeta').innerHTML = ` · ${listTxt}` +
    (it.events && it.events.length ? ' · سُمع: ' + it.events.map(e => `${escapeHtml(e.kind)} <span class="ltr">${fmt(e.start)}</span>`).join('، ') : '') +
    (it.orphan ? ' · <b class="errc">حُذف من القائمة</b>' : '') + (it.proposed_by === 'ai' || it.proposed_by === 'agent' ? ' · حدّده ' + escapeHtml(it.proposed_name || 'المساعد') : it.proposed_by === 'auto' ? ' · اقتراح آلي' : '');
  const r = $('#iReason');
  r.textContent = (k === 'benefit' ? (it.status === 'kept' ? '' : 'حدّد بداية الفائدة ونهايتها ثم «تحديد الفائدة». الفائدة لا تُقص. ')
    : it.action === 'decide' && it.status === 'pending' ? 'يحتاج قرارك: ' : '') + (it.reason || '');
  r.classList.toggle('needsYou', k !== 'cut' || it.action === 'decide');
  $('#reasonMore').classList.toggle('hidden', r.textContent.length < 115 && r.scrollHeight <= r.clientHeight + 1);
  $('#reasonMore').textContent = r.classList.contains('expanded') ? 'اختصار' : 'عرض التفاصيل';
  if (document.activeElement !== $('#iNote')) $('#iNote').value = it.note || '';
  if (document.activeElement !== $('#tStart')) $('#tStart').value = fmt(it.start, 2);
  if (document.activeElement !== $('#tEnd')) $('#tEnd').value = fmt(it.end, 2);
  $('#dDelete').classList.toggle('hidden', it.source !== 'manual');
}
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

/* ---------- audio clips ---------- */
function parseWav(buf) {
  const dv = new DataView(buf); let p = 12, sr = 16000, data = null;
  while (p < dv.byteLength - 8) {
    const id = String.fromCharCode(dv.getUint8(p), dv.getUint8(p + 1), dv.getUint8(p + 2), dv.getUint8(p + 3));
    const sz = dv.getUint32(p + 4, true);
    if (id === 'fmt ') sr = dv.getUint32(p + 12, true);
    if (id === 'data') { data = new Int16Array(buf, p + 8, Math.min(sz, dv.byteLength - p - 8) >> 1); break; }
    p += 8 + sz + (sz & 1);
  }
  const f = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) f[i] = data[i] / 32768;
  return { sr, f };
}
const requests = new Map();
function clearClips() {
  selectionId++;
  for (const clip of S.clips.values()) URL.revokeObjectURL(clip.url);
  S.clips = new Map();
  S.clip = null;
  requests.clear();
}
function loadClip(a, b) {
  const key = [S.fid, a, b].join('/');
  if (S.clips.has(key)) return Promise.resolve(S.clips.get(key));
  if (requests.has(key)) return requests.get(key);
  const cache = S.clips;
  const request = (async () => {
    const r = await fetch(`/api/clip/${S.fid}?from=${a}&to=${b}`);
    if (!r.ok) throw new Error(r.statusText);
    const ab = await r.arrayBuffer();
    if (cache !== S.clips) return;
    const { sr, f } = parseWav(ab);
    if (!f.length) throw new Error('لا صوت في هذه النافذة');
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    const buffer = ctx.createBuffer(1, f.length, sr);
    buffer.copyToChannel(f, 0);
    const B = 32, nb = Math.ceil(f.length / B), mn = new Float32Array(nb), mx = new Float32Array(nb);
    for (let i = 0; i < nb; i++) {
      let lo = 1, hi = -1;
      for (let j = i * B, e = Math.min(f.length, j + B); j < e; j++) { const v = f[j]; if (v < lo) lo = v; if (v > hi) hi = v; }
      mn[i] = lo; mx[i] = hi;
    }
    const peaks = Array.from(mx).sort((x, y) => x - y);
    const ref = peaks[Math.floor(peaks.length * 0.995)] || 0.5;
    const clip = { from: a, to: a + f.length / sr, sr, data: f, buffer, mn, mx, B, gain: 0.95 / Math.max(ref, 0.02),
      url: URL.createObjectURL(new Blob([ab], { type: 'audio/wav' })) };
    cache.set(key, clip);
    if (cache.size > 4) {
      for (const [id, old] of cache) {
        if (old !== S.clip && old !== clip) {
          cache.delete(id);
          URL.revokeObjectURL(old.url);
          break;
        }
      }
    }
    return clip;
  })().finally(() => { if (cache === S.clips) requests.delete(key); });
  requests.set(key, request);
  return request;
}

/* ---------- playback ---------- */
// rate 1  -> Web Audio (sample-accurate, fades at joins)
// rate >1 -> <audio> element with pitch preserved; joins are followed by a frame loop
const el = new Audio();
el.preload = 'auto'; el.preservesPitch = true; el.mozPreservesPitch = true; el.webkitPreservesPitch = true;
const SPEEDS = [1, 1.25, 1.5, 1.75, 2, 2.5];
let speed = SPEEDS.includes(+localGet('speed')) ? +localGet('speed') : 1;
function stop() {
  for (const s of audio.sources) { try { s.onended = null; s.stop(); } catch { } }
  audio.sources = []; audio.playing = false; audio.segs = null; audio.list = null; audio.mode = null;
  el.pause();
  cancelAnimationFrame(audio.frame);
  highlightWord(null);
  $('#playingMode').textContent = '';
  setIcon('bPlay', 'play');
}
function trimPauses(segs) {
  // shorten every pause longer than 0.8 s to about 0.5 s
  if (!$('#skipPauses').checked) return segs;
  const out = [];
  for (const [a, b] of segs) {
    let p = a;
    for (const [s, e] of S.analysis.pauses) {
      if (e <= p) continue; if (s >= b) break;
      const s1 = Math.max(s, p) + 0.25, e1 = Math.min(e, b) - 0.25;
      if (e1 - s1 >= 0.3) { out.push([p, s1]); p = e1; }
    }
    if (b - p > 0.02) out.push([p, b]);
  }
  return out;
}
function playSegments(segs, rate = speed, fixed = false, label = 'الأصل') {
  stop();
  const c = S.clip; if (!c || !segs.length) return;
  segs = segs.map(([a, b]) => [clamp(a, c.from, c.to), clamp(b, c.from, c.to)]).filter(([a, b]) => b - a >= 0.02);
  if (!segs.length) return;
  $('#playingMode').textContent = label;
  audio.list = segs; audio.clip = c; audio.fixed = fixed; audio.rate = rate;
  if (rate === 1) {
    if (ctx.state === 'suspended') ctx.resume();
    const F = 0.012;
    let at = ctx.currentTime + 0.03;
    audio.mode = 'wa'; audio.segs = [];
    segs.forEach(([a, b], i) => {
      const src = ctx.createBufferSource(); src.buffer = c.buffer;
      const g = ctx.createGain(); src.connect(g).connect(ctx.destination);
      const len = b - a;
      g.gain.setValueAtTime(i ? 0 : 1, at);
      if (i) g.gain.linearRampToValueAtTime(1, at + F);
      if (i < segs.length - 1) { g.gain.setValueAtTime(1, at + len - F); g.gain.linearRampToValueAtTime(0, at + len); }
      src.start(at, a - c.from, len);
      audio.segs.push({ a, b, at });
      audio.sources.push(src);
      at += len;
    });
    const last = audio.sources[audio.sources.length - 1];
    last.onended = () => {
      stop();
      if (fixed && $('#loop').getAttribute('aria-pressed') === 'true') playSeam();
    };
  } else {
    audio.mode = 'el'; audio.idx = 0;
    if (el.src !== c.url) el.src = c.url;
    el.playbackRate = rate;
    el.currentTime = segs[0][0] - c.from;
    el.play().catch(e => {
      if (audio.list !== segs) return;
      stop(); toast('تعذّر التشغيل: ' + e.message, true);
    });
  }
  audio.playing = true; setIcon('bPlay', 'pause');
  audio.frame = requestAnimationFrame(tick);
}
function currentPlayTime() {
  if (audio.mode === 'el') return audio.clip.from + el.currentTime;
  if (!audio.segs) return null;
  const now = ctx.currentTime;
  let seg = audio.segs[0];
  for (const s of audio.segs) if (now >= s.at) seg = s;
  return clamp(seg.a + (now - seg.at), seg.a, seg.b);
}
let lastWordEl = null;
function tick() {
  if (!audio.playing) { highlightWord(null); return; }
  if (audio.mode === 'el') {
    const t = audio.clip.from + el.currentTime, seg = audio.list[audio.idx];
    if (t >= seg[1] - 0.01 || el.ended) {
      audio.idx++;
      if (audio.idx >= audio.list.length) { stop(); drawWave(); highlightWord(null); return; }
      el.currentTime = audio.list[audio.idx][0] - audio.clip.from;
      if (el.paused) el.play().catch(() => { });
    }
  }
  const t = currentPlayTime();
  if (t != null && audio.clip === S.clip) {
    S.playhead = t;
    const [v0, v1] = S.view;
    if (t > v1 || t < v0) { const w = v1 - v0; S.view = [clamp(t - w * 0.1, S.clip.from, S.clip.to - w), 0]; S.view[1] = S.view[0] + w; }
    drawWave(); highlightWord(t);
  }
  audio.frame = requestAnimationFrame(tick);
}
function setSpeed(r) {
  speed = r; localSet('speed', r);
  $('#bSpeed').textContent = r + '×';
  if (!audio.playing || audio.fixed) return;
  if (audio.mode === 'el' && r !== 1) { el.playbackRate = r; return; }
  // switch engine: continue from where we are with what is left
  const t = currentPlayTime(), list = audio.list;
  const i = Math.max(0, list.findIndex(([a, b]) => t < b));
  playSegments([[t, list[i][1]], ...list.slice(i + 1)], r, false, $('#playingMode').textContent);
}
function stepSpeed(d) {
  const i = SPEEDS.indexOf(speed);
  const r = SPEEDS[clamp((i < 0 ? 0 : i) + d, 0, SPEEDS.length - 1)];
  setSpeed(r); toast(`السرعة ${r}×`, false, 900);
}
// Playback and export use the same set of approved intervals. For a preview
// include only the current proposal as well, merging overlaps before listening.
function keptSegments(from, to, cuts) {
  let pos = from;
  const result = [];
  for (const [a, b] of cuts) {
    if (b <= pos) continue;
    if (a >= to) break;
    if (a > pos) result.push([pos, a]);
    pos = Math.max(pos, b);
  }
  if (pos < to) result.push([pos, to]);
  return result;
}
function playFrom(t) {
  const c = S.clip; if (!c) return;
  const skip = $('#skipCuts').checked;
  const segs = skip ? keptSegments(t, c.to, mergedCuts(S.items.filter(isCut))) : [[t, c.to]];
  playSegments(trimPauses(segs), speed, false, (skip ? 'تخطّي المعتمد' : 'الأصل') +
    ($('#skipPauses').checked ? ' · اختصار السكتات' : ''));
}
function togglePlay() { if (audio.playing) { stop(); drawWave(); } else playFrom(S.playhead); }
function playSeam() {
  const it = S.cur, c = S.clip;
  if (!c || !it || it.free || kindOf(it) !== 'cut') return;
  const cuts = mergedCuts(S.items.filter(i => i === it || isCut(i)));
  const range = cuts.find(([a, b]) => a <= it.start && b >= it.end);
  if (!range) return;
  const [start, end] = range;
  const context = +$('#context').value;
  const left = keptSegments(c.from, start, cuts).reverse(), right = keptSegments(end, c.to, cuts);
  // Walk outwards until each side contains the requested amount of retained audio.
  const take = (segments, before) => {
    const out = [];
    let remaining = context;
    for (const [a, b] of segments) {
      if (remaining <= 0) break;
      out.push(before ? [Math.max(a, b - remaining), b] : [a, Math.min(b, a + remaining)]);
      remaining -= b - a;
    }
    return out;
  };
  if ((!left.length && c.from > 0.01) || (!right.length && c.to < S.state.duration - 0.1))
    return toast('وسّع نافذة الصوت لسماع طرفي الوصلة', true);
  const segs = [...take(left, true).reverse(), ...take(right, false)];
  if (!segs.length) return toast('لا يوجد صوت متبقٍّ حول الوصلة');
  playSegments(segs, 1, true, 'معاينة الوصلة · 1×');
}
function playCut(edges = false) {
  const it = S.cur; if (!it || it.free || !S.clip) return;
  const n = +$('#context').value;
  const short = edges && it.end - it.start > 2 * n;
  playSegments(short ? [[it.start, it.start + n], [it.end - n, it.end]] : [[it.start, it.end]],
    speed, false, short ? 'طرفا المقطع' : 'المقطع كاملًا');
}

/* ---------- waveform ---------- */
const wave = $('#wave');
let drag = null, hoverT = null;
function x2t(x) { const [v0, v1] = S.view; return v0 + (x / wave.clientWidth) * (v1 - v0); }
function t2x(t) { const [v0, v1] = S.view; return (t - v0) / (v1 - v0) * wave.clientWidth; }
function niceStep(span, px) {
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800];
  for (const s of steps) if (s / span * px >= 75) return s;
  return 3600;
}
const GRIP = 10;   // width of an edge grip, drawn outside the item
function drawWave() {
  const c = S.clip; if (!c) return;
  const dpr = window.devicePixelRatio || 1;
  $('#clock').textContent = fmt(S.playhead, 2);
  const W = wave.clientWidth, H = wave.clientHeight;
  if (!W || !H) return;
  if (wave.width !== Math.round(W * dpr) || wave.height !== Math.round(H * dpr)) { wave.width = Math.round(W * dpr); wave.height = Math.round(H * dpr); }
  const g = wave.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const [v0, v1] = S.view, span = v1 - v0;
  const top = 18, h = H - top - 10, mid = top + h / 2;
  // pauses
  g.fillStyle = P.pause;
  for (const [a, b] of S.analysis.pauses) { if (b < v0) continue; if (a > v1) break; g.fillRect(t2x(a), top, Math.max(1, t2x(b) - t2x(a)), h); }
  // other items' cuts
  for (const it of S.items) {
    if (it === S.cur || it.end < v0 || it.start > v1) continue;
    g.fillStyle = keptLook(it) ? P.keptFill2 : P.cutFill2;
    g.fillRect(t2x(it.start), top, t2x(it.end) - t2x(it.start), h);
  }
  const it = S.cur;
  if (it && !it.free) {
    // approximate range
    g.strokeStyle = P.approx; g.setLineDash([5, 4]); g.lineWidth = 1;
    const ax0 = t2x(it.approx[0]), ax1 = t2x(it.approx[1]);
    g.strokeRect(ax0, top + 1, Math.max(2, ax1 - ax0), h - 2); g.setLineDash([]);
    if (ax0 > 0 && ax0 < W && Math.abs(it.start - it.approx[0]) > .2) {
      g.fillStyle = P.approxText; g.font = '11px Segoe UI'; g.fillText('وقت القائمة', ax0 + 3, H - 1);
    }
    // proposed cut
    const x0 = t2x(it.start), x1 = t2x(it.end);
    g.fillStyle = keptLook(it) ? P.keptFill : P.cutFill;
    g.fillRect(x0, top, x1 - x0, h);
  }
  // sounds named by the sound-event model
  for (const ev of S.events || []) {
    if (ev.end < v0 || ev.start > v1) continue;
    const x0 = t2x(ev.start), x1 = t2x(ev.end), col = EVCOL[ev.kind] || P.pend;
    g.fillStyle = col; g.globalAlpha = 0.85; g.fillRect(x0, top, Math.max(2, x1 - x0), 3); g.globalAlpha = 1;
    g.font = '11px Segoe UI'; g.fillText(ev.kind, Math.max(2, x0 + 2), top + 15);
  }
  // waveform
  const spp = span * c.sr / W;
  g.fillStyle = P.wave;
  for (let x = 0; x < W; x++) {
    const t = v0 + x / W * span;
    const i0 = Math.floor((t - c.from) * c.sr), i1 = Math.max(i0 + 1, Math.floor(i0 + spp));
    if (i1 <= 0 || i0 >= c.data.length) continue;
    let lo = 0, hi = 0;
    if (spp > c.B * 2) {
      for (let b = Math.max(0, Math.floor(i0 / c.B)), e = Math.min(c.mn.length, Math.ceil(i1 / c.B)); b < e; b++) { if (c.mn[b] < lo) lo = c.mn[b]; if (c.mx[b] > hi) hi = c.mx[b]; }
    } else {
      for (let j = Math.max(0, i0), e = Math.min(c.data.length, i1); j < e; j++) { const v = c.data[j]; if (v < lo) lo = v; if (v > hi) hi = v; }
    }
    const y0 = mid - clamp(hi * c.gain, -1, 1) * h / 2, y1 = mid - clamp(lo * c.gain, -1, 1) * h / 2;
    const inCut = it && !it.free && t >= it.start && t <= it.end;
    g.fillStyle = inCut ? (keptLook(it) ? P.waveKept : P.waveCut) : P.wave;
    g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
  }
  // the open item: a clip with a grip outside each edge
  if (it && !it.free) {
    const x0 = t2x(it.start), x1 = t2x(it.end);
    g.fillStyle = P.handle;
    g.fillRect(Math.max(0, x0), top, Math.min(W, x1) - Math.max(0, x0), 2);
    g.fillRect(Math.max(0, x0), top + h - 2, Math.min(W, x1) - Math.max(0, x0), 2);
    for (const [x, side] of [[x0, -1], [x1, 1]]) {
      if (x < -GRIP || x > W + GRIP) continue;
      const left = side < 0 ? x - GRIP : x, r = side < 0 ? [4, 0, 0, 4] : [0, 4, 4, 0];
      g.fillStyle = P.handle; g.beginPath(); g.roundRect(left, top, GRIP, h, r); g.fill();
      g.fillStyle = '#fff'; g.fillRect(left + GRIP / 2 - 1, mid - 9, 2, 18);
    }
  }
  // ruler
  g.fillStyle = P.rulerBg; g.fillRect(0, 0, W, top);
  const step = niceStep(span, W);
  g.fillStyle = P.rulerText; g.font = '11px Consolas'; g.textAlign = 'center';
  for (let t = Math.ceil(v0 / step) * step; t <= v1; t += step) {
    const x = t2x(t); g.fillRect(x, top - 5, 1, 5);
    g.fillText(fmt(t, step < 1 ? 1 : 0), x, 11);
  }
  g.textAlign = 'start';
  // playhead
  const px = t2x(S.playhead);
  if (px >= 0 && px <= W) {
    g.fillStyle = P.playhead; g.fillRect(px - 1, 0, 2, H);
    g.beginPath(); g.moveTo(px - 6, 0); g.lineTo(px + 6, 0); g.lineTo(px + 6, 6); g.lineTo(px, 12); g.lineTo(px - 6, 6); g.fill();
  }
  if (hoverT != null) { const hx = t2x(hoverT); g.fillStyle = P.hover; g.fillRect(hx, top, 1, h); }
  if (drag && drag.select) {
    const s0 = t2x(Math.min(drag.t0, drag.t1)), s1 = t2x(Math.max(drag.t0, drag.t1));
    g.fillStyle = P.selFill; g.fillRect(s0, top, s1 - s0, h);
    g.fillStyle = P.sel; g.fillRect(s0, top, 1.5, h); g.fillRect(s1 - 1.5, top, 1.5, h);
    g.font = '11px Consolas'; g.fillText(dur(Math.abs(drag.t1 - drag.t0)), s0 + 4, top + 12);
  }
}
function hitHandle(x) {
  const it = S.cur; if (!it || it.free) return null;
  const a = x - t2x(it.start), b = x - t2x(it.end);
  if (a >= -GRIP - 2 && a <= 4) return 'start';
  if (b >= -4 && b <= GRIP + 2) return 'end';
  return null;
}
wave.addEventListener('mousedown', e => {
  const x = e.offsetX, h = hitHandle(x);
  if (h) { snap(); drag = { edge: h }; e.preventDefault(); return; }
  if (e.shiftKey) { const t = x2t(x); drag = { select: true, t0: t, t1: t }; e.preventDefault(); return; }
  drag = { pan: true, x0: x, v: [...S.view], moved: false };
});
window.addEventListener('mousemove', e => {
  if (!drag) return;
  const r = wave.getBoundingClientRect(), x = e.clientX - r.left;
  if (drag.edge) {
    const t = clamp(x2t(x), S.clip.from, S.clip.to);
    const it = S.cur;
    if (drag.edge === 'start') it.start = Math.min(+t.toFixed(2), it.end - 0.05); else it.end = Math.max(+t.toFixed(2), it.start + 0.05);
    renderHead(); drawWave();
  } else if (drag.select) {
    drag.t1 = clamp(x2t(x), S.clip.from, S.clip.to); drawWave();
  } else if (drag.pan) {
    const dx = x - drag.x0;
    if (Math.abs(dx) > 3) drag.moved = true;
    if (drag.moved) {
      const span = drag.v[1] - drag.v[0], dt = -dx / wave.clientWidth * span;
      const a = clamp(drag.v[0] + dt, S.clip.from, S.clip.to - span);
      S.view = [a, a + span]; drawWave();
    }
  }
});
window.addEventListener('mouseup', e => {
  if (!drag) return;
  const d = drag; drag = null;
  if (d.edge) { touch(S.cur); changed(); return; }
  if (d.select) { drawWave(); const a = Math.min(d.t0, d.t1), b = Math.max(d.t0, d.t1); if (b - a > 0.2) showSelection(a, b); return; }
  if (d.pan && !d.moved && e.target === wave) {
    S.playhead = clamp(x2t(e.offsetX), S.clip.from, S.clip.to);
    if (audio.playing) playFrom(S.playhead); else drawWave();
  }
});
wave.addEventListener('dblclick', e => { S.playhead = x2t(e.offsetX); playFrom(S.playhead); });
wave.addEventListener('mousemove', e => {
  if (drag) return;
  hoverT = x2t(e.offsetX);
  wave.style.cursor = hitHandle(e.offsetX) ? 'ew-resize' : 'crosshair';
  const tip = $('#waveTip'); tip.textContent = fmt(hoverT, 2); tip.classList.remove('hidden');
  tip.style.left = Math.min(e.offsetX + 10, wave.clientWidth - 90) + 'px';
  drawWave();
});
wave.addEventListener('mouseleave', () => { hoverT = null; $('#waveTip').classList.add('hidden'); drawWave(); });
wave.addEventListener('wheel', e => {
  e.preventDefault();
  const c = S.clip; if (!c) return;
  const [v0, v1] = S.view, span = v1 - v0;
  if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
    const dt = (e.deltaX || e.deltaY) / 600 * span;
    const a = clamp(v0 + dt, c.from, c.to - span); S.view = [a, a + span];
  } else {
    const t = x2t(e.offsetX), k = Math.exp(e.deltaY / 400);
    const ns = clamp(span * k, 1, c.to - c.from);
    let a = t - (t - v0) * ns / span; a = clamp(a, c.from, c.to - ns);
    S.view = [a, a + ns];
  }
  drawWave();
}, { passive: false });
function showSelection(a, b) {
  stop();
  const bar = $('#selection');
  bar.classList.remove('hidden');
  $('#selTime').textContent = fmt(a, 2) + ' – ' + fmt(b, 2);
  $('#selCut').onclick = () => newCut(a, b);
  $('#selBen').onclick = () => newCut(a, b, BENEFIT, BENEFIT);
  $('#selEdit').onclick = () => openAdd(a, b);
  $('#selCancel').onclick = () => bar.classList.add('hidden');
}
function zoomAround(t, half = 6) {
  const c = S.clip; if (!c) return;
  half = Math.min((c.to - c.from) / 2, Math.max(.5, half));
  S.view = [clamp(t - half, c.from, c.to - 2 * half), 0]; S.view[1] = Math.min(c.to, S.view[0] + 2 * half); drawWave();
}

/* ---------- overview ---------- */
const ov = $('#overview');
function drawOverview() {
  const dpr = window.devicePixelRatio || 1, W = ov.clientWidth, H = 30;
  ov.width = Math.round(W * dpr); ov.height = Math.round(H * dpr);
  const g = ov.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = P.ovBg; g.fillRect(0, 0, W, H);
  if (!S.analysis) return;
  const A = S.analysis, D = A.duration, o = A.overview, step = A.overview_step;
  const lo = A.floor_db, hi = A.speech_db + 8;
  g.fillStyle = P.ovBar;
  for (let x = 0; x < W; x++) {
    const i0 = Math.floor(x / W * D / step), i1 = Math.max(i0 + 1, Math.floor((x + 1) / W * D / step));
    let m = -120; for (let i = i0; i < i1 && i < o.length; i++) if (o[i] > m) m = o[i];
    const v = clamp((m - lo) / (hi - lo), 0, 1);
    g.fillRect(x, H / 2 - v * H / 2 + 2, 1, Math.max(1, v * H - 4));
  }
  const col = { approved: P.ok, proposed: P.prop, pending: P.pend, kept: P.kept };
  for (const it of S.items) {
    const x0 = it.start / D * W, x1 = Math.max(x0 + 2, it.end / D * W);
    const k = kindOf(it);
    g.globalAlpha = 0.35; g.fillStyle = k === 'benefit' ? P.ben : k === '' ? P.pend : col[it.status]; g.fillRect(x0, 0, x1 - x0, H);
    g.globalAlpha = 1; g.fillRect(x0, 0, x1 - x0, 3);
  }
  for (const ev of S.events || []) {
    const x = (ev.start + ev.end) / 2 / D * W;
    g.fillStyle = EVCOL[ev.kind] || P.pend; g.beginPath(); g.arc(x, H - 4, 2.5, 0, 7); g.fill();
  }
  if (S.cur && S.clip) {
    g.strokeStyle = P.ovFrame; g.lineWidth = 1.5;
    g.strokeRect(S.view[0] / D * W, 1, Math.max(2, (S.view[1] - S.view[0]) / D * W), H - 2);
  }
}
ov.addEventListener('mousemove', e => {
  if (!S.analysis) return;
  const t = e.offsetX / ov.clientWidth * S.analysis.duration;
  const near = S.items.find(i => Math.abs((i.start + i.end) / 2 - t) / S.analysis.duration * ov.clientWidth < 6 || (t >= i.start && t <= i.end));
  const tip = $('#ovTip'); tip.classList.remove('hidden');
  tip.textContent = fmt(t) + (near ? ` — ${near.label || near.category}` : '');
  tip.style.left = Math.min(e.offsetX + 20, ov.clientWidth - 160) + 'px';
});
ov.addEventListener('mouseleave', () => $('#ovTip').classList.add('hidden'));
ov.addEventListener('click', e => {
  if (!S.state) return;
  const t = e.offsetX / ov.clientWidth * S.analysis.duration;
  const near = S.items.find(i => (t >= i.start && t <= i.end) || Math.abs((i.start + i.end) / 2 - t) / S.analysis.duration * ov.clientWidth < 6);
  if (near) selectItem(near); else openFree(t);
});

/* ---------- transcript ---------- */
function wordsInClip() {
  const c = S.clip; if (!c || !S.transcript) return [];
  return S.transcript.words.filter(w => w.e >= c.from && w.s <= c.to);
}
let trWords = [], trEls = [];
function renderTranscript(scroll) {
  const box = $('#transcript'), c = S.clip; if (!c) return;
  const keepScroll = box.scrollTop;
  const ws = wordsInClip(); trWords = ws; trEls = [];
  box.innerHTML = '';
  const covered = (S.transcript.windows || []).filter(([a, b]) => b > c.from && a < c.to);
  const cov = covered.reduce((s, [a, b]) => s + Math.min(b, c.to) - Math.max(a, c.from), 0);
  if (cov < (c.to - c.from) - 3) {
    const n = document.createElement('div'); n.className = 'noTr';
    n.innerHTML = `${ws.length ? 'جزء من هذه النافذة غير مفرّغ.' : 'هذه النافذة غير مفرّغة بعد.'} <button class="ghost">فرّغ هذه النافذة (${fmt(c.to - c.from)})</button>`;
    n.querySelector('button').onclick = () => startJob('transcribe', { from: c.from, to: c.to });
    box.appendChild(n);
  }
  const it = S.cur && !S.cur.free ? S.cur : null;
  const others = S.items.filter(i => i !== it && isCut(i) && i.end > c.from && i.start < c.to);
  const selectedClass = it && ({ cut: keptLook(it) ? 'retained' : 'incut', benefit: 'benefit' }[kindOf(it)] || 'unsorted');
  let para = null, prevEnd = null, markedStart = false, markedEnd = false;
  const newPara = t => {
    para = document.createElement('p'); para.className = 'para';
    const ts = document.createElement('span'); ts.className = 'ts'; ts.textContent = fmt(t);
    ts.onclick = () => { S.playhead = t; playFrom(t); };
    para.appendChild(ts); box.appendChild(para);
  };
  const mark = (txt) => { const m = document.createElement('span'); m.className = 'cutmark'; m.textContent = txt; para.appendChild(m); };
  ws.forEach((w, i) => {
    const gap = prevEnd == null ? 0 : w.s - prevEnd;
    if (!para || gap > 1.2) newPara(w.s);
    if (prevEnd != null && gap >= 1.5) {
      const g = document.createElement('span'); g.className = 'gap';
      const g0 = prevEnd, g1 = w.s;
      const silent = S.analysis.pauses.some(([s, e]) => s <= g0 + .1 && e >= g1 - .1);
      const known = covered.some(([s, e]) => s <= g0 && e >= g1);
      g.textContent = `⋯ ${gap.toFixed(1)}ث ${silent ? 'سكتة' : known ? 'بلا نص' : 'غير مفرّغ'}`;
      if (it && g0 >= it.start - 0.05 && g1 <= it.end + 0.05) g.classList.add(selectedClass);
      g.onclick = () => { S.playhead = g0; playFrom(g0); };
      g.dataset.s = g0; g.dataset.e = g1;
      para.appendChild(g);
      trEls.push({ s: g0, e: g1, el: g });
    }
    if (it && !markedStart && (w.s + w.e) / 2 >= it.start) { mark('⟦'); markedStart = true; }
    if (it && markedStart && !markedEnd && (w.s + w.e) / 2 > it.end) { mark('⟧'); markedEnd = true; }
    const sp = document.createElement('span');
    sp.className = 'w';
    const mid = (w.s + w.e) / 2;
    if (it && mid >= it.start && mid <= it.end) sp.classList.add(selectedClass);
    if (others.some(o => mid >= o.start && mid <= o.end)) sp.classList.add('othercut');
    if (w.p < 0.45) sp.classList.add('low');
    sp.textContent = w.w;
    sp.title = `${fmt(w.s, 2)}  (${Math.round(w.p * 100)}%)`;
    sp.dataset.i = i;
    para.appendChild(sp); para.appendChild(document.createTextNode(' '));
    trEls.push({ s: w.s, e: w.e, el: sp });
    prevEnd = w.e;
  });
  if (it && markedStart && !markedEnd && para) mark('⟧');
  trEls.sort((a, b) => a.s - b.s);
  if (scroll) scrollToTime(it ? it.start : (c.from + c.to) / 2); else box.scrollTop = keepScroll;
}
function scrollToTime(t) {
  const box = $('#transcript');
  const e = trEls.find(x => x.e >= t) || trEls[trEls.length - 1];
  if (e) box.scrollTop = Math.max(0, e.el.offsetTop - box.clientHeight / 3);
}
function highlightWord(t) {
  let found = null;
  if (t != null) {
    let lo = 0, hi = trEls.length - 1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (trEls[m].s <= t) { found = trEls[m]; lo = m + 1; } else hi = m - 1; }
    if (found && t > found.e + 0.6) found = null;
  }
  const el = found ? found.el : null;
  if (el === lastWordEl) return;
  if (lastWordEl) lastWordEl.classList.remove('now');
  lastWordEl = el;
  if (el) {
    el.classList.add('now');
    const box = $('#transcript'), y = el.offsetTop;
    if ($('#follow').checked && (y < box.scrollTop + 20 || y > box.scrollTop + box.clientHeight - 40)) box.scrollTop = y - box.clientHeight / 3;
  }
}
function gapBefore(i) { const w = trWords[i], p = trWords[i - 1]; if (!p) return Math.max(S.clip.from, w.s - 0.15); return +(Math.max(p.e, w.s - Math.min(0.4, (w.s - p.e) / 2))).toFixed(2); }
function gapAfter(i) { const w = trWords[i], n = trWords[i + 1]; if (!n) return Math.min(S.clip.to, w.e + 0.15); return +(Math.min(n.s, w.e + Math.min(0.4, (n.s - w.e) / 2))).toFixed(2); }
function wordAction(i, act) {
  const w = trWords[i]; if (!w) return;
  const it = S.cur;
  if (act === 'play') { S.playhead = w.s - 0.05; playFrom(S.playhead); return; }
  if (act === 'new') { openAdd(gapBefore(i), gapBefore(i) + 5); return; }
  if (!it || it.free) return;
  snap();
  if (act === 'start') { it.start = Math.min(gapBefore(i), it.end - 0.05); }
  if (act === 'end') { it.end = Math.max(gapAfter(i), it.start + 0.05); }
  touch(it); changed();
}
$('#transcript').addEventListener('click', e => {
  const sp = e.target.closest('.w'); if (!sp) return;
  const i = +sp.dataset.i;
  wordAction(i, e.shiftKey ? 'start' : (e.ctrlKey || e.metaKey) ? 'end' : 'play');
});
$('#transcript').addEventListener('contextmenu', e => {
  const sp = e.target.closest('.w'); if (!sp) return;
  e.preventDefault();
  const m = $('#menu'); m.classList.remove('hidden'); m.dataset.i = sp.dataset.i;
  m.style.left = Math.min(e.clientX, innerWidth - 240) + 'px'; m.style.top = Math.min(e.clientY, innerHeight - 160) + 'px';
});
$('#menu').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; wordAction(+$('#menu').dataset.i, b.dataset.a); $('#menu').classList.add('hidden'); });
window.addEventListener('click', e => { if (!e.target.closest('#menu')) $('#menu').classList.add('hidden'); });

/* ---------- edits ---------- */
/* ---------- undo (Ctrl+Z) ---------- */
const undoStack = [];
function snap() {
  if (!S.state) return;
  const j = JSON.stringify(S.items, (k, v) => k.startsWith('_') ? undefined : v);
  if (undoStack.at(-1)?.json !== j) undoStack.push({ json: j, id: S.cur?.id });
  if (undoStack.length > 200) undoStack.shift();
}
function undo() {
  if (!undoStack.length) return toast('لا يوجد ما يُتراجع عنه');
  const { json, id } = undoStack.pop();
  S.items = S.state.items = JSON.parse(json);
  const it = S.items.find(i => i.id === id);
  clearEditor();
  changed();
  if (it) selectItem(it, false); else syncSelection();
  toast('تم التراجع');
}
function touch(it) { if (it && !it.free && it.status === 'pending' && it.action !== 'decide' && kindOf(it) === 'cut') it.status = 'proposed'; if (it) it.edited = true; }
function refreshRange(it) {
  if (!it._li) return;
  it._li.querySelector('.t').textContent = `${fmt(it.start)} → ${fmt(it.end)}`;
  it._li.querySelector('.d').textContent = dur(it.end - it.start);
}
function nudge(edge, d) {
  const it = S.cur; if (!it || it.free) return;
  snap();
  if (edge === 'start') it.start = +clamp(it.start + d, S.clip.from, it.end - 0.05).toFixed(2);
  else it.end = +clamp(it.end + d, it.start + 0.05, S.clip.to).toFixed(2);
  touch(it); changed(false);
  refreshRange(it);
}
function setEdgeAtPlayhead(edge) {
  const it = S.cur; if (!it || it.free) return;
  snap();
  if (edge === 'start') it.start = +Math.min(S.playhead, it.end - 0.05).toFixed(2); else it.end = +Math.max(S.playhead, it.start + 0.05).toFixed(2);
  touch(it); changed();
}
function snapEdges() {
  const it = S.cur; if (!it || it.free) return;
  snap();
  const P = S.analysis.pauses;
  const near = (t, side) => {
    let best = t, bd = 1.5;
    for (const [a, b] of P) {
      if (b < t - 1.5) continue; if (a > t + 1.5) break;
      const c = side === 'start' ? Math.min(a + 0.12, (a + b) / 2) : Math.max(b - 0.12, (a + b) / 2);
      if (Math.abs(c - t) < bd) { best = c; bd = Math.abs(c - t); }
    }
    return +best.toFixed(2);
  };
  const start = it.start > .5 ? Math.max(S.clip.from, near(it.start, 'start')) : it.start;
  const end = it.end < S.state.duration - .5 ? Math.min(S.clip.to, near(it.end, 'end')) : it.end;
  if (end - start < .05 || (it.start === start && it.end === end)) return toast('لا توجد سكتة مناسبة أقرب');
  it.start = start; it.end = end;
  touch(it); changed(); toast('أُلصق الحدّان بأقرب سكتة');
}
function decide(status, next = true) {
  const it = S.cur; if (!it || it.free) return;
  const k = kindOf(it);
  if (k === '' && status !== 'pending') return toast('افرز البند أولًا: قص (1) أو فائدة (2)');
  if (k === 'benefit') { if (status === 'kept') return; if (status === 'approved') status = 'kept'; }
  if (!S.clip || drag) return;
  const vis = visibleItems();
  snap();
  stop();
  it.status = status; it.edited = true;
  changed();
  if (!next) return syncSelection();
  const nxt = nextOpen(vis, it);
  if (nxt) selectItem(nxt);
  else if (!S.items.some(i => kindOf(i) === S.tab && isOpen(i)) || S.filter === 'open' || $('#queueSearch').value.trim()) finishQueue();
  else syncSelection();
}
function step(d) {
  const vis = visibleItems(); if (!vis.length) return;
  const i = vis.indexOf(S.cur);
  const n = vis[clamp(i < 0 ? 0 : i + d, 0, vis.length - 1)];
  if (n) selectItem(n);
}
function newCut(a, b, label = 'قص مضاف', category = 'أخرى', approved = false) {
  if (!S.state) return;
  snap();
  const c = S.clip;
  const D = S.state.duration;
  a = clamp(a, 0, D); b = clamp(b, a + 0.05, D);
  const it = {
    id: `m${Date.now().toString(36)}`, n: '', label, category, action: 'cut', note_list: '',
    raw: {}, approx: [a, b], point: false, start: +a.toFixed(2), end: +Math.min(b, S.state.duration).toFixed(2),
    status: approved ? 'approved' : 'proposed', confidence: 'none', reason: 'أضيف يدويًا من الواجهة.', source: 'manual', note: '',
    window: c && a >= c.from && b <= c.to ? [c.from, c.to] : [Math.max(0, a - 60), Math.min(D, b + 60)], edited: true,
  };
  it.kind = 'cut';
  if (category === BENEFIT) setKind(it, 'benefit');
  S.items.push(it); S.items.sort((p, q) => p.start - q.start);
  if (kindOf(it) !== S.tab) { S.tab = kindOf(it); S.filter = 'all'; }
  changed(); selectItem(it);
  toast(kindOf(it) === 'benefit' ? 'أُضيفت فائدة. حدّد مداها.' : approved ? 'اعتُمد القص' : 'أُضيف مقترح. استمع للوصلة قبل اعتماده.');
}
function parseT(s) {
  s = String(s || '').trim().replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[٫,]/g, '.');
  if (!/^\d+(:\d+){0,2}(\.\d+)?$/.test(s)) return null;
  return s.split(':').reduce((t, x) => t * 60 + parseFloat(x), 0);
}
function openAdd(a, b) {
  if (!S.state || !S.analysis) return toast('جهّز الملف أولًا', true);
  stop();
  const has = a != null;
  $('#aStart').value = has ? fmt(a, 2) : ''; $('#aEnd').value = has ? fmt(b, 2) : '';
  $('#aLabel').value = ''; $('#aErr').textContent = '';
  $('#aCat').value = S.tab === 'benefit' ? BENEFIT : CFG.categories.includes('أخرى') ? 'أخرى' : CFG.categories.find(c => c !== BENEFIT);
  $('#aApprove').checked = false;
  $('#aCat').onchange = () => { $('#aApprove').disabled = $('#aCat').value === BENEFIT; };
  $('#aCat').onchange();
  $('#addDlg').classList.remove('hidden');
  setTimeout(() => (has ? $('#aLabel') : $('#aStart')).focus(), 0);
}
function closeAdd() { closeModal($('#addDlg')); }
function submitAdd() {
  const a = parseT($('#aStart').value), b = parseT($('#aEnd').value), D = S.state.duration;
  const err = m => { $('#aErr').textContent = m; };
  if (a == null) return err('وقت البداية غير مفهوم. مثال: 1:23:45 أو 23:45.5');
  if (b == null) return err('وقت النهاية غير مفهوم.');
  if (b <= a) return err('النهاية يجب أن تكون بعد البداية.');
  if (a >= D) return err(`البداية بعد نهاية التسجيل (${fmt(D)}).`);
  closeAdd();
  newCut(a, Math.min(b, D), $('#aLabel').value.trim() || $('#aCat').value, $('#aCat').value, $('#aApprove').checked);
}
$('#aOk').onclick = submitAdd;
$('#aCancel').onclick = closeAdd;
$('#addDlg').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.target.closest('button, select')) { e.preventDefault(); if (!e.repeat) submitAdd(); }
  if (e.key === 'Escape') { e.preventDefault(); closeAdd(); }
  e.stopPropagation();
});
$('#addDlg').addEventListener('mousedown', e => { if (e.target.id === 'addDlg') closeAdd(); });
$('#btnAdd').onclick = () => S.clip ? openAdd(S.playhead, S.playhead + 5) : openAdd();
async function widen() {
  const it = S.cur; if (!it) return;
  const D = S.state.duration;
  it.window = [Math.max(0, it.window[0] - 60), Math.min(D, it.window[1] + 60)];
  if (!it.free) changed(false);
  const v = [...S.view], t = S.playhead;
  await selectItem(it, false);
  if (S.cur === it && S.clip) { S.view = v; S.playhead = t; drawWave(); }
}

/* ---------- background jobs ---------- */
let JOBS = {};
const KIND = { render: 'التصدير', prepare: 'التجهيز', transcribe: 'التفريغ', assist: 'عمل المساعد', export: 'إنشاء الحزمة', import: 'استيراد الحزمة' };
const EVCOL = { 'ضحك': '#f2b544', 'عطاس': '#ff6b9a', 'سعال': '#c58cff', 'تصفيق': '#3ccf8e' };
async function startJob(kind, body, fid = S.fid) {
  if (!fid) return;
  try {
    if (fid === S.fid) await flushSave();
    await api(`/api/${kind}/${fid}`, body || {});
    JOBS[fid] = { kind, pct: 0, msg: 'في الانتظار…', done: false, queued: true };
    toast(kind === 'render' ? 'بدأ التصدير…' : 'أُضيف إلى قائمة العمل. يمكنك متابعة العمل على ملفات أخرى.');
    pollJobs(true);
  } catch (e) {
    if (/conflict/i.test(e.message)) {
      const j = JOBS[fid] || {};
      toast(`${KIND[j.kind] || 'عمل آخر'} جارٍ الآن لهذا الملف. انتظر حتى ينتهي.`, false, 5000);
      pollJobs(true);
    } else toast('تعذّر البدء: ' + e.message, true);
  }
}
let polling = false;
async function pollJobs(force) {
  if (polling && !force) return;
  polling = true;
  try {
    while (true) {
      const prev = JOBS;
      JOBS = await api('/api/jobs');
      for (const [fid, j] of Object.entries(JOBS)) {
        const p = prev[fid];
        if (j.done && p && !p.done) {
          try { await jobFinished(fid, j); }
          catch (e) { toast('تعذّر تحديث عرض النتائج. ' + e.message, true); }
        }
      }
      showJobBar();
      if (document.body.dataset.view === 'home') renderHome();
      if (!Object.values(JOBS).some(j => !j.done)) break;
      await new Promise(r => setTimeout(r, 1500));
    }
  } catch (e) { console.warn(e); } finally { polling = false; }
}
async function jobFinished(fid, j) {
  if (document.body.dataset.view === 'home') await loadLibrary();
  if (j.error) {
    if (j.error !== 'أُلغي') toast(`فشل ${KIND[j.kind] || 'العمل'} في «${j.name}»: ${j.error.split('\n').pop()}`, true, 9000);
    if (j.kind === 'assist' && fid === S.fid) await reloadData();   // the replies that came before it stopped
    return;
  }
  if (j.kind === 'export') {
    const file = JSON.parse(j.result).file;
    toast(`الحزمة جاهزة للإرسال: ${file.split(/[\\/]/).pop()}`, false, 8000);
    api('/api/open', { path: file.replace(/[\\/][^\\/]*$/, '') });
    return;
  }
  if (j.kind === 'import') {
    if (S.fid) await reloadData();
    showImported(JSON.parse(j.result).files);
    return;
  }
  if (j.kind === 'render') {
    toast(`تم التصدير: ${(j.result || '').split(/[\\/]/).pop()}`, false, 7000);
    api('/api/open', { id: fid, what: 'output' });
    return;
  }
  if (j.kind === 'assist') {
    if (fid === S.fid) await reloadData();
    const r = JSON.parse(j.result || '{}');
    toast(`${fid === S.fid ? '' : `«${j.name}»: `}حدّد ${r.who || 'المساعد'} ${r.applied || 0} بندًا` + (r.not_found ? ` · لم يجد ${r.not_found}` : '') +
      (r.decided ? ` · تُرك ${r.decided} حسمتَها أثناء عمله` : '') + (r.failed ? ` · تعذّر ${r.failed}` : '') + '. راجعها واحدًا واحدًا.', false, 9000);
    return;
  }
  if (fid === S.fid) { toast('اكتمل ' + (KIND[j.kind] || 'العمل')); await reloadData(); }
  else toast(`اكتمل ${KIND[j.kind] || 'العمل'}: ${j.name}`);
}
function showJobBar() {
  const box = $('#job');
  let fid = S.fid && JOBS[S.fid] && (!JOBS[S.fid].done || Date.now() / 1000 - (JOBS[S.fid].finished || 0) < 8) ? S.fid : null;
  if (!fid) fid = Object.keys(JOBS).find(k => !JOBS[k].done && !JOBS[k].queued) || null;
  if (!fid) { box.classList.add('hidden'); return; }
  const j = JOBS[fid];
  const waiting = Object.values(JOBS).filter(x => !x.done && x.queued).length;
  box.classList.remove('hidden');
  box.dataset.fid = fid;
  box.querySelector('i').style.width = (j.done ? 100 : j.pct || 0) + '%';
  const who = fid === S.fid ? '' : `«${j.name}»: `;
  box.querySelector('span').textContent = (j.error ? 'خطأ: ' + j.error.split('\n').pop() : who + (j.msg || '')) + (waiting ? ` · ${waiting} في الانتظار` : '');
  box.title = (j.log || []).join('\n');
  $('#jobCancel').classList.toggle('hidden', !!j.done);
}
$('#jobCancel').onclick = async () => {
  const fid = $('#job').dataset.fid; if (!fid) return;
  const j = JOBS[fid];
  if (!confirm(`إلغاء ${KIND[j.kind] || 'العمل'} في «${j.name}»؟ ${{ assist: 'ما حدّده حتى الآن يبقى محفوظًا.', export: '', import: 'ما استُورد حتى الآن يبقى.' }[j.kind] ?? 'ما فُرّغ حتى الآن يبقى محفوظًا.'}`)) return;
  await api('/api/cancel/' + fid, {}); pollJobs(true);
};
async function reloadData() {
  const fid = S.fid;
  await flushSave();
  const version = revision;
  const d = await api('/api/file/' + fid);
  if (fid !== S.fid) return;
  if (revision !== version) return reloadData();
  S.transcript = d.transcript; S.analysis = d.analysis; S.events = d.events || []; S.listState = d.state ? d.state.list : null;
  if (!S.state || !d.state) { const id = S.fid; S.fid = null; await openFile(id); return; }
  const curId = S.cur && !S.cur.free ? S.cur.id : null, free = S.cur && S.cur.free ? S.cur : null;
  undoStack.length = 0;
  S.state = d.state; S.state.duration = d.analysis.duration; S.items = S.state.items;
  renderTabs(); renderList(); renderStats(); drawOverview();
  const it = curId && S.items.find(i => i.id === curId);
  if (it && S.clip && sameAudio(it, S.cur)) {
    S.cur = it; exposeItem(it); renderList(); renderHead(); drawWave(); renderTranscript(false);
  } else if (it) selectItem(it, false);
  else if (free) renderTranscript(false);
  else syncSelection(true);
}

/* ---------- dialogs ---------- */
function openModal(id) {
  $$('.pop').forEach(x => x.classList.add('hidden'));
  stop();
  const modal = $(id);
  modal.classList.remove('hidden');
  modal.tabIndex = -1;
  modal.focus({ preventScroll: true });
}
function closeModal(el) {
  const modal = el.closest('.modal');
  if (modal.contains(document.activeElement)) document.activeElement.blur();
  modal.classList.add('hidden');
}
const anyModal = () => $$('.modal').some(m => !m.classList.contains('hidden'));
document.addEventListener('click', e => { if (e.target.matches('[data-close]')) closeModal(e.target); });
$$('.modal').forEach(m => m.addEventListener('mousedown', e => { if (e.target === m && m.id !== 'listDlg' && m.id !== 'assistDlg') m.classList.add('hidden'); }));

async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; }
  catch { const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok; }
}

/* list of times */
const LD = { fid: null, duration: null, timer: null, kinds: {}, rows: [], sel: 0 };
async function openList(fid, name, duration) {
  if (fid === S.fid && !await ensureSaved()) return;
  const d = await api('/api/list/' + fid);
  LD.fid = fid; LD.duration = d.duration || duration || null;
  setName($('#lName'), name);
  $('#lText').value = d.list.text || '';
  $('#lRemaining').checked = !!d.list.remaining;
  $('#lTwo').value = d.list.two_part || 'ms';
  $('#lNote').textContent = d.list.source ? `قُرئت من ${d.list.source}` : '';
  LD.kinds = { ...(d.list.kinds || {}) }; LD.sel = 0;
  openModal('#listDlg');
  previewList();
  setTimeout(() => $('#lText').focus(), 0);
}
function previewListSoon() { clearTimeout(LD.timer); LD.timer = setTimeout(previewList, 250); }
async function previewList() {
  const r = await api('/api/list/parse', { text: $('#lText').value, remaining: $('#lRemaining').checked, two_part: $('#lTwo').value, duration: LD.duration });
  const tb = $('#lPreview');
  const conv = r.rows.some(x => x.time_ref === 'remaining') && LD.duration;
  tb.innerHTML = `<thead><tr><th>#</th><th>الوقت</th>${conv ? '<th>بعد التحويل</th>' : ''}<th>الوصف</th><th>النوع</th></tr></thead><tbody></tbody>`;
  LD.rows = r.rows.filter(x => x.id);
  for (const x of LD.rows) if (!(x.id in LD.kinds)) LD.kinds[x.id] = x.kind;   // not sorted by anyone yet: the guess
  LD.sel = clamp(LD.sel, 0, Math.max(0, LD.rows.length - 1));
  for (const x of r.rows) {
    const tr = document.createElement('tr');
    if (x.problem) tr.className = 'bad';
    const t = x.start_txt + (x.end_txt ? ' – ' + x.end_txt : '') + (x.time_ref === 'remaining' ? ' ⟲' : '');
    tr.innerHTML = `<td>${x.n}</td><td class="ltr"></td>${conv ? `<td class="ltr">${x.resolved ? fmt(x.resolved[0]) + (x.end != null ? ' – ' + fmt(x.resolved[1]) : '') : ''}</td>` : ''}<td class="lb"></td>` +
      `<td class="kind">${x.id ? '<button data-k="cut" title="1">قص</button><button data-k="benefit" title="2">فائدة</button>' : ''}</td>`;
    tr.children[1].textContent = t;
    tr.querySelector('.lb').textContent = x.label + (x.problem ? ` ⚠ ${x.problem}` : '');
    if (x.id) { tr.dataset.id = x.id; x._tr = tr; }
    tb.tBodies[0].appendChild(tr);
  }
  paintKinds();
  const bad = r.rows.filter(x => x.problem).length;
  $('#lSummary').innerHTML = `<b>${r.rows.length}</b> بندًا` + (bad ? ` · <span class="errc">${bad} فيها مشكلة ولن تُضاف</span>` : '') +
    (r.ignored.length ? ` · ${r.ignored.length} سطرًا بلا وقت تُجوهل <details class="ign"><summary>عرضها</summary>${r.ignored.map(x => `<div>${escapeHtml(x.line)}</div>`).join('')}</details>` : '') +
    (!LD.duration ? '<div>المدة غير معروفة قبل التجهيز، فلا يمكن فحص الأوقات أو تحويل الوقت المتبقي بعد.</div>' : '') +
    (r.rows.length ? '<div>⟲ = من الوقت المتبقي</div>' : '');
}
// Sorting in the list dialog: a click, or ↑/↓ and 1/2 when the cursor is not in the text.
function paintKinds() {
  const n = { cut: 0, benefit: 0, '': 0 };
  LD.rows.forEach((x, i) => {
    const k = LD.kinds[x.id] ?? ''; n[k]++;
    x._tr.classList.toggle('unsorted', k === ''); x._tr.classList.toggle('cur', i === LD.sel);
    x._tr.querySelectorAll('.kind button').forEach(b => b.classList.toggle('on', b.dataset.k === k));
  });
  const bar = $('#lSort');
  bar.classList.toggle('hidden', !LD.rows.length);
  bar.innerHTML = `<span>${n.cut} قص · ${n.benefit} فائدة` + (n[''] ? ` · <b style="color:var(--pend)">${n['']} لم يُفرز</b>` : ' · فُرزت كلها ✓') + `</span><span class="grow"></span>` +
    (n[''] ? '<button class="sm" data-all="cut">الباقي كله قص</button><button class="sm" data-all="benefit">الباقي كله فوائد</button>' : '') +
    '<span class="hint">↑ ↓ ثم 1 قص · 2 فائدة</span>';
}
function sortRow(i, k) {
  const x = LD.rows[i]; if (!x) return;
  LD.kinds[x.id] = LD.kinds[x.id] === k ? '' : k;     // the same button again takes the choice back
  if (LD.kinds[x.id] !== '') {                         // on to the next one still to sort
    const nxt = LD.rows.findIndex((y, j) => j > i && (LD.kinds[y.id] ?? '') === '');
    LD.sel = nxt >= 0 ? nxt : Math.min(i + 1, LD.rows.length - 1);
  } else LD.sel = i;
  paintKinds();
  LD.rows[LD.sel]?._tr.scrollIntoView({ block: 'nearest' });
}
$('#lPreview').addEventListener('click', e => {
  const tr = e.target.closest('tr[data-id]'); if (!tr) return;
  const i = LD.rows.findIndex(x => x.id === tr.dataset.id); if (i < 0) return;
  const b = e.target.closest('button[data-k]');
  if (b) sortRow(i, b.dataset.k); else { LD.sel = i; paintKinds(); }
});
$('#lSort').addEventListener('click', e => {
  const k = e.target.closest('button[data-all]')?.dataset.all; if (!k) return;
  LD.rows.forEach(x => { if ((LD.kinds[x.id] ?? '') === '') LD.kinds[x.id] = k; });
  paintKinds();
});
$('#listDlg').addEventListener('keydown', e => {
  if (e.target.matches('textarea, input, select') || !LD.rows.length) return;
  const m = { ArrowDown: () => { LD.sel = Math.min(LD.sel + 1, LD.rows.length - 1); }, ArrowUp: () => { LD.sel = Math.max(LD.sel - 1, 0); },
    Digit1: () => sortRow(LD.sel, 'cut'), Numpad1: () => sortRow(LD.sel, 'cut'), Digit2: () => sortRow(LD.sel, 'benefit'), Numpad2: () => sortRow(LD.sel, 'benefit') }[e.code];
  if (!m) return;
  e.preventDefault(); e.stopPropagation(); m(); paintKinds();
  LD.rows[LD.sel]?._tr.scrollIntoView({ block: 'nearest' });
});
$('#lText').addEventListener('input', previewListSoon);
$('#lRemaining').onchange = previewList; $('#lTwo').onchange = previewList;
$('#lSave').onclick = async () => {
  const fid = LD.fid;
  try {
    if (fid === S.fid) await flushSave();
    const kinds = Object.fromEntries(LD.rows.map(x => [x.id, LD.kinds[x.id] ?? '']));
    const r = await api('/api/list/' + fid, { text: $('#lText').value, remaining: $('#lRemaining').checked, two_part: $('#lTwo').value, kinds, prepare: true });
    closeModal($('#listDlg'));
    toast(r.queued ? 'حُفظت القائمة، وأُضيف الملف إلى قائمة العمل للتجهيز والتفريغ.' : 'حُفظت القائمة.', false, 4500);
    if (r.queued) JOBS[fid] = { kind: 'prepare', done: false, queued: true, pct: 0, msg: 'في الانتظار…' };
    if (fid === S.fid) { const id = S.fid; S.fid = null; await openFile(id); }
    else if (document.body.dataset.view === 'home') loadLibrary();
    pollJobs(true);
  } catch (e) { toast('تعذّر الحفظ: ' + e.message, true); }
};

/* AI assistant: copy out, paste back */
async function openAssist() {
  if (!S.state || !S.items.length) return toast('لا بنود في هذا الملف بعد', true);
  if (!await ensureSaved()) return;
  openModal('#assistDlg');
  $('#asReport').textContent = '';
  await buildAssist();
}
const isUndecided = i => (i.status === 'proposed' || i.status === 'pending') && !i.edited;
const forAssistant = i => isUndecided(i) && !(i.source === 'auto' && i.category === 'سكتة');   // as in autoassist.py
let runIds = [];
const MODEL_NOTE = { sonnet: 'Sonnet من Claude، سريع', opus: 'Opus من Claude، ويلتقط أكثر مما فات المراجِع', astra: 'Astra من ChatGPT، سريع ويلتقط بعض ما فات المراجِع', hydrogen: 'Hydrogen من Gemini، قريب من Opus وأبطأ منه' };
function noteAssist() {
  const m = $('#asModel input:checked');
  $('#asRunNote').textContent = !m ? 'يحتاج هذا أداة Claude Code أو Codex (أداة ChatGPT) أو Antigravity CLI (أداة Gemini) مثبّتة على جهازك ومسجَّلة الدخول. وبدونها استعمل النسخ واللصق.' :
    !runIds.length ? 'لا بنود مفتوحة بهذا الاختيار: ما حسمتَه أو عدّلتَه لا يغيّره المساعد، والسكتات يقيسها البرنامج من الصوت.' :
    `${runIds.length === 1 ? 'بند واحد' : runIds.length + ' بندًا'} · ${MODEL_NOTE[m.value]}. يُحسب من حدود اشتراكك، ولا يغيّر ما حسمتَه أو عدّلتَه، ويمكنك مواصلة المراجعة أثناء عمله.`;
}
$('#asModel').onchange = e => {      // remembered for the next file too
  CFG.settings.assist_model = e.target.value;
  noteAssist();
  api('/api/settings', { assist_model: e.target.value }).catch(() => {});
};
async function buildAssist() {
  const which = $('#asWhich').value;
  runIds = (which === 'cur' ? (S.cur && !S.cur.free ? [S.cur] : []) : S.items).filter(forAssistant).map(i => i.id);
  $('#asRun').disabled = true; $('#asRunNote').textContent = '';
  const ids = which === 'all' ? null : which === 'cur' ? (S.cur && !S.cur.free ? [S.cur.id] : []) :
    S.items.filter(isUndecided).map(i => i.id);
  const box = $('#asBatches');
  if (ids && !ids.length) { $('#asRunNote').textContent = 'لا بنود بهذا الاختيار.'; box.innerHTML = '<div class="hint">لا بنود بهذا الاختيار.</div>'; $('#asSkipped').textContent = ''; return; }
  box.innerHTML = '<div class="hint">تحضير…</div>';
  const r = await api('/api/assist-export/' + S.fid, { ids });
  const models = $$('#asModel input');
  models.forEach(m => { m.disabled = !r.assistants.includes(m.value); });
  const chosen = models.find(m => !m.disabled && m.value === CFG.settings.assist_model) || models.find(m => !m.disabled);
  models.forEach(m => { m.checked = m === chosen; });
  $('#manualAssist').open = !chosen;
  $('#asRun').disabled = !runIds.length || !chosen;
  noteAssist();
  box.innerHTML = '';
  r.batches.forEach((b, k) => {
    const d = document.createElement('div'); d.className = 'batch';
    d.innerHTML = `<span>${r.batches.length > 1 ? `الدفعة ${k + 1} من ${r.batches.length}` : 'النص كاملًا'} · ${b.ids.length} بندًا · ${Math.round(b.text.length / 1000)} ألف حرف</span><button class="primary sm">نسخ</button>`;
    d.querySelector('button').onclick = async e => { if (await copyText(b.text)) { e.target.textContent = 'نُسخ ✓'; d.classList.add('copied'); } else toast('تعذّر النسخ', true); };
    box.appendChild(d);
  });
  if (r.batches.length > 1) box.insertAdjacentHTML('beforeend', '<div class="hint">أرسل كل دفعة في محادثة مستقلة (أو في المحادثة نفسها واحدة بعد الأخرى)، والصق الردود كلها في الخانة المقابلة.</div>');
  $('#asSkipped').textContent = r.skipped.length ? `${r.skipped.length} بندًا لم تُفرَّغ نوافذها بعد فلم تُضمَّن هنا. زر تحديد الحدود يفرّغها أولًا، أو جهّز الملف مرة أخرى.` : '';
}
$('#asWhich').onchange = buildAssist;
$('#asRun').onclick = () => { closeModal($('#assistDlg')); startJob('assist', { ids: runIds, who: $('#asModel input:checked').value }); };
$('#asApply').onclick = async () => {
  const text = $('#asReply').value.trim(); if (!text) return toast('الصق رد المساعد أولًا', true);
  try {
    const r = await api('/api/assist-import/' + S.fid, { text, force: $('#asForce').checked });
    const p = r.report;
    $('#asReport').innerHTML = `طُبّق على <b>${p.applied.length}</b>` + (p.not_found.length ? ` · لم يجد ${p.not_found.length}` : '') +
      (p.skipped_edited.length ? ` · تُرك ${p.skipped_edited.length} عدّلتَه بنفسك` : '') + (p.errors.length ? ` · <span class="errc" title="${escapeHtml(p.errors.join('\n'))}">${p.errors.length} أخطاء</span>` : '');
    undoStack.length = 0;
    S.state = r.state; S.state.duration = S.analysis.duration; S.items = S.state.items;
    renderList(); renderStats(); drawOverview();
    const first = S.items.find(i => p.applied.includes(i.id)) || S.items[0];
    if (first) selectItem(first);
    $('#asReply').value = '';
    toast(`طُبّقت مقترحات المساعد على ${p.applied.length} بندًا. راجعها واحدًا واحدًا.`, false, 5000);
  } catch (e) { $('#asReport').innerHTML = `<span class="errc">${escapeHtml(e.message)}</span>`; }
};

/* settings */
async function loadConfig() {
  const r = await api('/api/settings');
  CFG.settings = r.settings; CFG.models = r.models; CFG.categories = r.categories; CFG.version = r.version;
  $('#stale').classList.toggle('hidden', r.stale === false);   // a program from before this check sends nothing
  $('#aCat').innerHTML = CFG.categories.map(c => `<option>${c}</option>`).join('');
  $('#sModel').innerHTML = CFG.models.map(m => `<option>${m}</option>`).join('');
}
function openSettings() {
  const s = CFG.settings;
  $('#sLang').value = s.language ?? 'ar'; $('#sModel').value = s.whisper_model; $('#sThreads').value = s.cpu_threads;
  $('#sPad').value = s.window_pad; $('#sFormat').value = s.output_format; $('#sBitrate').value = s.output_bitrate;
  $('#sOut').value = s.output_dir || ''; $('#sBatch').value = s.assist_batch_chars; $('#sFfmpeg').value = s.ffmpeg || '';
  $('#sSil').value = s.suggest_silence; $('#sLoud').checked = !!s.suggest_loud; $('#sBenefits').checked = !!s.export_benefits;
  $('#sMarkers').checked = !!s.export_markers; $('#sUpdates').checked = !!s.check_updates; $('#sEvents').checked = !!s.detect_events;
  $('#sVer').textContent = 'الإصدار ' + (CFG.version || '');
  openModal('#settingsDlg');
}
$('#sSave').onclick = async () => {
  const r = await api('/api/settings', {
    language: $('#sLang').value, whisper_model: $('#sModel').value, cpu_threads: +$('#sThreads').value || 0,
    window_pad: +$('#sPad').value || 150, output_format: $('#sFormat').value, output_bitrate: $('#sBitrate').value,
    output_dir: $('#sOut').value.trim(), assist_batch_chars: +$('#sBatch').value || 30000, ffmpeg: $('#sFfmpeg').value.trim(),
    suggest_silence: Math.max(0, +$('#sSil').value || 0), suggest_loud: $('#sLoud').checked, export_benefits: $('#sBenefits').checked,
    export_markers: $('#sMarkers').checked, check_updates: $('#sUpdates').checked, detect_events: $('#sEvents').checked,
  });
  CFG.settings = r.settings; closeModal($('#settingsDlg')); toast('حُفظت الإعدادات');
};

/* folders */
async function addFolder(path) {
  $('#fErr').textContent = '';
  try {
    if (!path) toast('اختر المجلد من النافذة التي فُتحت (قد تكون خلف المتصفح)…', false, 5000);
    const r = await api('/api/library/add', { path });
    if (!r.ok) return;
    closeModal($('#folderDlg')); await loadLibrary(); toast('أُضيف المجلد');
  } catch (e) { $('#fErr').textContent = e.message; }
}
$('#btnAddFolder').onclick = () => { $('#fPath').value = ''; $('#fErr').textContent = ''; openModal('#folderDlg'); };
$('#fPick').onclick = () => addFolder('');
$('#fAdd').onclick = () => { const p = $('#fPath').value.trim(); if (p) addFolder(p); };
$('#fPath').addEventListener('keydown', e => { if (e.key === 'Enter') $('#fAdd').click(); });
$('#btnPrepAll').onclick = async () => {
  const ids = LIB.flatMap(f => f.files).filter(x => x.has_list && !x.prepared && !(JOBS[x.id] && !JOBS[x.id].done)).map(x => x.id);
  if (!ids.length) return;
  if (!confirm(`تجهيز ${ids.length} ملفًا بالترتيب؟ قد يستغرق ذلك وقتًا طويلًا، ويمكنك مراجعة كل ملف حين ينتهي تجهيزه.`)) return;
  await api('/api/prepare-many', { ids }); pollJobs(true);
};


/* review packages: give recordings to another reviewer, or bring the decisions back */
const SH = { files: [] };
const mb = n => n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`;
function openShare(folder, only) {
  SH.files = folder.files;
  $$('#shareDlg [name=shAudio]').forEach(r => { r.checked = r.value === (localGet('shareAudio') ?? '1'); });
  $('#shName').value = '';
  const box = $('#shFiles'); box.innerHTML = '';
  for (const f of folder.files) {
    const row = document.createElement('label');
    row.innerHTML = '<input type="checkbox"><span class="nm"></span><span class="hint"></span>';
    const c = row.querySelector('input');
    c.value = f.id; c.disabled = !f.prepared; c.checked = f.prepared && (!only || f.id === only);
    setName(row.querySelector('.nm'), f.name);
    row.querySelector('.hint').textContent = !f.prepared ? 'لم يُجهّز بعد' : (f.items ? `${f.items} بندًا` : 'لا بنود') + (f.open ? `، بقي ${f.open}` : '');
    box.appendChild(row);
  }
  sumShare(); openModal('#shareDlg');
}
const shared = () => $$('#shFiles input:checked').map(c => c.value);
const shareAudio = () => $('#shareDlg [name=shAudio]:checked').value === '1';
function sumShare() {
  const ids = shared(), can = $$('#shFiles input:not(:disabled)').length;
  const size = SH.files.filter(f => ids.includes(f.id)).reduce((a, f) => a + f.size, 0);
  $('#shSum').textContent = `المختار ${ids.length} من ${SH.files.length}` + (ids.length && shareAudio() ? ` · نحو ${mb(size)}` : '');
  $('#shAll').checked = can > 0 && ids.length === can; $('#shAll').disabled = !can;
  $('#shGo').disabled = !ids.length;
}
$('#shareDlg').addEventListener('change', e => {
  if (e.target.id === 'shAll') $$('#shFiles input:not(:disabled)').forEach(c => { c.checked = e.target.checked; });
  if (e.target.name === 'shAudio') localSet('shareAudio', e.target.value);
  sumShare();
});
$('#shGo').onclick = async () => {
  try {
    await api('/api/package/export', { ids: shared(), audio: shareAudio(), name: $('#shName').value.trim() });
    closeModal($('#shareDlg')); toast('بدأ إنشاء الحزمة…'); packageStarted('export');
  } catch (e) { toast(e.message, true, 6000); }
};
$('#btnShare').onclick = async () => {
  if (!S.state) return toast('جهّز الملف أولًا', true);
  if (!await ensureSaved()) return;
  LIB = await api('/api/library');
  const folder = LIB.find(f => f.files.some(x => x.id === S.fid));
  if (folder) openShare(folder, S.fid);
};
// known here before the first poll, so that a job which ends at once is still announced
function packageStarted(kind) {
  JOBS.package = { kind, pct: 0, msg: 'في الانتظار…', done: false, queued: true, name: '' };
  pollJobs(true);
}
async function importPackage(path) {
  $('#imErr').textContent = '';
  try {
    if (!path) toast('اختر الحزمة من النافذة التي فُتحت (قد تكون خلف المتصفح)…', false, 5000);
    const r = await api('/api/package/import', { path, dest: $('#imDest').value.trim(), prefer: $('#imPrefer').checked });
    if (!r.ok) return;
    closeModal($('#importDlg')); toast('بدأ الاستيراد…'); packageStarted('import');
  } catch (e) { $('#imErr').textContent = e.message; }
}
$('#btnImport').onclick = () => { $('#imPath').value = ''; $('#imDest').value = ''; $('#imPrefer').checked = false; $('#imErr').textContent = ''; openModal('#importDlg'); };
$('#imPick').onclick = () => importPackage('');
$('#imGo').onclick = () => { const p = $('#imPath').value.trim(); if (p) importPackage(p); };
$('#imPath').addEventListener('keydown', e => { if (e.key === 'Enter') $('#imGo').click(); });
function showImported(files) {
  const box = $('#idList'); box.innerHTML = '';
  for (const f of files) {
    const d = document.createElement('div'); d.className = 'imFile' + (f.missing ? ' bad' : '');
    d.innerHTML = '<b class="nm"></b><div class="what"></div>';
    setName(d.querySelector('.nm'), f.name);
    const what = d.querySelector('.what');
    if (f.missing) what.textContent = (f.missing === 'different' ? 'عندك ملف بهذا الاسم لكنه ليس التسجيل نفسه (ربما أُعيد ضغطه أو قُصّ)، فقد لا تقع الأوقات في مواضعها.' : 'التسجيل غير موجود في مجلداتك، والحزمة دون صوت.') +
      ' أضف المجلد الذي فيه التسجيل الأصلي ثم استورد الحزمة مرة أخرى، أو اطلب حزمة مع الصوت.';
    else if (f.fresh) what.textContent = `أُضيف وفيه ${f.new} بندًا. جاهز للمراجعة.`;
    else what.textContent = [f.taken && `حُدّث ${f.taken} بندًا`, f.new && `أُضيف ${f.new}`, f.removed && `حُذف ${f.removed}`].filter(Boolean).join(' · ') || (f.conflicts.length ? '' : 'لا جديد في هذه الحزمة.');
    if (f.warning) what.textContent += ' ' + f.warning;
    if (f.conflicts?.length) {
      const h = document.createElement('div'); h.className = 'errc';
      h.textContent = `بنود اختلف فيها القراران (${f.conflicts.length})، ${$('#imPrefer').checked ? 'وأُخذ قرار الحزمة' : 'وبقي قرارك'}:`;
      const ul = document.createElement('ul');
      for (const c of f.conflicts) {
        const li = document.createElement('li');
        li.textContent = `«${c.label}»: قرارك ${c.mine}، وفي الحزمة ${c.theirs} `;
        if (f.id) {
          const btn = document.createElement('button');
          btn.className = 'sm'; btn.textContent = 'افتح البند';
          btn.onclick = () => {
            closeModal($('#importedDlg'));
            if (f.id === S.fid) {
              const it = S.items.find(i => i.id === c.id);
              if (it) selectItem(it);
            } else {
              importedItem = { fid: f.id, item: c.id };
              location.hash = 'f=' + f.id;
            }
          };
          li.appendChild(btn);
        }
        ul.appendChild(li);
      }
      d.append(h, ul);
    }
    box.appendChild(d);
  }
  openModal('#importedDlg');
}


/* ---------- wiring ---------- */
$('#filters').onclick = e => { const b = e.target.closest('button'); if (!b) return; S.filter = b.dataset.f; renderTabs(); renderList(); syncSelection(); };

$('#bSpeed').onclick = e => { const i = SPEEDS.indexOf(speed); setSpeed(SPEEDS[(i + (e.shiftKey ? SPEEDS.length - 1 : 1)) % SPEEDS.length]); };
setSpeed(speed);
for (const id of ['skipPauses', 'skipCuts', 'autoSeam', 'follow']) {
  const input = $('#' + id);
  if (localGet(id) !== null) input.checked = localGet(id) === '1';
  input.onchange = () => localSet(id, input.checked ? '1' : '0');
}
$('#context').value = localGet('context') || '4';
$('#context').onchange = e => localSet('context', e.target.value);
$('#loop').onclick = e => {
  const on = $('#loop').getAttribute('aria-pressed') !== 'true';
  $('#loop').setAttribute('aria-pressed', String(on));
  if (on && (!audio.fixed || !audio.playing)) playSeam();
};
$('#bPlay').onclick = togglePlay; $('#bSeam').onclick = playSeam;
$('#bCut').onclick = () => playCut(); $('#bEdges').onclick = () => playCut(true);
$('#prevItem').onclick = () => step(-1); $('#nextItem').onclick = () => step(1);
$('#queueSearch').oninput = () => { renderList(); syncSelection(); };
$('#queueSearch').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
$('#reasonMore').onclick = () => { $('#iReason').classList.toggle('expanded'); renderHead(); };
$('#zIn').onclick = () => zoomAround(S.playhead, (S.view[1] - S.view[0]) / 4);
$('#zOut').onclick = () => zoomAround(S.playhead, S.view[1] - S.view[0]);
$('#edgeStart').onclick = e => { const b = e.target.closest('button'); if (b) nudge('start', +b.dataset.d * (e.shiftKey ? 10 : 1)); };
$('#edgeEnd').onclick = e => { const b = e.target.closest('button'); if (b) nudge('end', +b.dataset.d * (e.shiftKey ? 10 : 1)); };
$('#bSnap').onclick = snapEdges;
for (const [edge, id] of [['start', 'Start'], ['end', 'End']]) {
  const field = $('#t' + id);
  $('#edge' + id + ' .lbl').onclick = () => zoomAround(S.cur[edge]);
  field.onfocus = () => field.select();
  field.onkeydown = e => {
    if (e.key === 'Escape') field.value = fmt(S.cur[edge], 2);
    if (e.key === 'Enter') { e.preventDefault(); field.blur(); }
  };
  field.onchange = () => {
    const time = parseT(field.value), it = S.cur;
    if (!S.clip || !it || it.free) return;
    if (time == null || time < S.clip.from || time > S.clip.to ||
        (edge === 'start' ? time > it.end - .05 : time < it.start + .05)) {
      field.value = fmt(it[edge], 2);
      return toast('اختر وقتًا داخل النافذة مع تقديم البداية على النهاية', true);
    }
    snap(); stop(); it[edge] = +time.toFixed(2); field.value = fmt(it[edge], 2); touch(it); changed(false); refreshRange(it);
    if (time < S.view[0] || time > S.view[1]) zoomAround(time);
  };
}
$('#zAll').onclick = () => { if (S.clip) { S.view = [S.clip.from, S.clip.to]; drawWave(); } };
$('#bWiden').onclick = widen;
$('#dApprove').onclick = () => decide('approved');
$('#dSortCut').onclick = () => sortCur('cut');
$('#dSortBen').onclick = () => sortCur('benefit');
$('#iKind').onclick = e => { const b = e.target.closest('button'); if (b) sortCur(b.dataset.k); };
$('#tabs').onclick = e => { const b = e.target.closest('button'); if (b) setTab(b.dataset.k); };
$('#dKeep').onclick = () => decide('kept');
$('#dUndo').onclick = undo;
$('#dReset').onclick = () => decide(S.cur?.action === 'decide' || (S.cur && kindOf(S.cur) !== 'cut') ? 'pending' : 'proposed', false);
$('#dDelete').onclick = () => { const it = S.cur; if (!it || !confirm('حذف هذا البند المضاف؟')) return; snap(); S.items.splice(S.items.indexOf(it), 1); clearEditor(); changed(); syncSelection(); };
$('#iNote').onfocus = () => snap();
$('#iNote').oninput = e => { if (S.cur && !S.cur.free) { S.cur.note = e.target.value; S.cur.edited = true; scheduleSave(); } };
$('#bNewHere').onclick = () => openAdd(S.playhead, S.playhead + 5);
$('#btnBulk').onclick = () => {
  const xs = S.items.filter(i => i.status === 'proposed' && i.confidence === 'high' && kindOf(i) === 'cut');
  if (!xs.length) return toast('لا توجد مقترحات عالية الثقة لم تُحسم');
  if (!confirm(`قبول ${xs.length} مقترحًا عالي الثقة دون الاستماع إليها؟`)) return;
  snap();
  xs.forEach(i => { i.status = 'approved'; }); changed();
};
$('#btnPrepare').onclick = () => startJob('prepare');
$('#btnRender').onclick = () => checkReview(true);
async function checkReview(forExport) {
  if (!S.state) return toast('جهّز الملف أولًا', true);
  const fid = S.fid;
  stop();
  $('#ckExport').disabled = true;
  try {
    await flushSave();
    const version = revision;
    const result = await api('/api/check/' + fid, {});
    if (fid !== S.fid) return;
    if (version !== revision) return toast('تغيّرت القرارات أثناء الفحص. أعد المحاولة.', true);
    const cuts = S.items.filter(isCut);
    const benefits = CFG.settings.export_benefits !== false ? S.items.filter(benefitReady).length : 0;
    if (forExport && !cuts.length && !benefits) return toast('لا توجد قصّات معتمدة أو فوائد جاهزة للتصدير', true);
    $('#checkTitle').textContent = forExport ? 'مراجعة التصدير' : 'فحص الوصلات';
    const info = $('#exportInfo');
    info.replaceChildren();
    if (forExport) {
      const removed = mergedCuts(cuts).reduce((n, [a,b]) => n + b - a, 0);
      const open = S.items.filter(i => kindOf(i) !== 'benefit' && isOpen(i)).length;
      const summary = document.createElement('strong');
      summary.textContent = cuts.length ? `القصّات المعتمدة ${cuts.length} · المحذوف ${fmt(removed)} · المدة بعد القص ${fmt(S.state.duration - removed)}` : 'تصدير الفوائد فقط';
      info.append(summary);
      if (benefits) info.append(' · الفوائد ' + benefits);
      if (open) info.append(document.createElement('br'), `${open} من البنود لم تُحسم وستبقى في التسجيل.`);
      const out = document.createElement('div'); out.className = 'hint ltr';
      out.textContent = (CFG.settings.output_format === 'same' ? S.name.split('.').pop() : CFG.settings.output_format || '') + ' · ' + result.output;
      info.append(out);
    }
    openCheck(result.warnings, forExport ? { version, fid, review: result.review } : null);
  } catch (e) { toast('تعذّر إتمام الفحص. ' + e.message, true, 6000); }
}

/* seam check: before export, or from the menu */
const KINDS = { overlap: 'تداخل مع مقطع محفوظ', repeat: 'كلام مكرر', in_word: 'داخل كلمة', not_silent: 'ليست في سكتة', tiny_gap: 'قصّتان متقاربتان', untranscribed: 'غير مفرَّغ' };
function openCheck(warns, forExport) {
  const box = $('#ckList'); box.innerHTML = '';
  const w = warns.filter(x => x.level === 'warn'), info = warns.filter(x => x.level !== 'warn');
  $('#ckIntro').textContent = !warns.length ? 'لم يُعثر على مشكلات في القصّات المقبولة.'
    : `${w.length ? `${w.length} تنبيهًا يستحق السماع` : 'لا تنبيهات مهمة'}${info.length ? ` و${info.length} ملاحظة` : ''}. افتح كل بند واستمع للوصلة (P)، أو طبّق التعديل المقترح.`;
  const row = x => {
    const d = document.createElement('div'); d.className = 'ck ' + x.level;
    d.innerHTML = `<span class="ckT ltr">${fmt(x.start)}</span><span class="ckK"></span><span class="ckM"></span><span class="ckB"><button class="sm" data-a="open">افتح</button>${x.fix ? '<button class="sm primary" data-a="fix">طبّق</button>' : ''}</span>`;
    d.querySelector('.ckK').textContent = KINDS[x.kind] || x.kind;
    d.querySelector('.ckM').textContent = (x.label ? `«${x.label}»: ` : '') + x.msg;
    d.onclick = e => {
      const a = e.target.closest('button')?.dataset.a; if (!a) return;
      const it = S.items.find(i => i.id === x.id); if (!it) return;
      if (a === 'open') { closeModal($('#checkDlg')); selectItem(it); }
      if (a === 'fix') {
        snap();
        if (x.fix.start != null) it.start = +Math.min(x.fix.start, it.end - 0.05).toFixed(2);
        if (x.fix.end != null) it.end = +Math.max(x.fix.end, it.start + 0.05).toFixed(2);
        it.edited = true; changed();
        box.inert = true;
        checkReview(!!forExport).finally(() => { box.inert = false; });
      }
    };
    return d;
  };
  w.forEach(x => box.appendChild(row(x)));
  if (info.length) {
    const det = document.createElement('details'); det.className = 'ckInfo';
    det.innerHTML = `<summary>ملاحظات أقل أهمية (${info.length})</summary>`;
    info.forEach(x => det.appendChild(row(x)));
    box.appendChild(det);
  }
  const ex = $('#ckExport');
  ex.classList.toggle('hidden', !forExport);
  ex.disabled = false;
  ex.textContent = w.length ? 'تصدير رغم التنبيهات' : 'ابدأ التصدير';
  ex.onclick = () => {
    if (!forExport || forExport.fid !== S.fid) return;
    if (revision !== forExport.version) return checkReview(true);
    ex.disabled = true;
    closeModal($('#checkDlg'));
    startJob('render', { review: forExport.review });
  };
  openModal('#checkDlg');
}
$('#btnCheck').onclick = () => checkReview(false);
$('#btnMarkers').onclick = async () => {
  if (!S.state) return toast('جهّز الملف أولًا', true);
  if (!await ensureSaved()) return;
  await api('/api/markers/' + S.fid, {});
  toast('كُتبت العلامات في مجلد الإخراج'); api('/api/open', { id: S.fid, what: 'output' });
};
$('#iCat').onchange = e => {
  const it = S.cur; if (!it || it.free) return; snap();
  stop();
  const c = e.target.value;
  if (c === BENEFIT) setKind(it, 'benefit');                       // the category «فائدة» is the benefit kind
  else { if (kindOf(it) === 'benefit') setKind(it, 'cut'); it.category = c; }
  it.edited = true; changed();
  if (!visibleItems().includes(it)) setTab(kindOf(it), false);
};

/* a newer release on GitHub */
async function checkUpdate() {
  try {
    const u = await api('/api/update');
    if (!u.newer || localGet('updSeen') === u.latest) return;
    $('#updLink').textContent = `إصدار جديد ${u.latest}`; $('#updLink').href = u.url;
    $('#updLink').title = (u.notes || '') + '\n\nنزّله وضعه مكان المجلد القديم؛ عملك وإعداداتك لا تتأثر.';
    $('#upd').classList.remove('hidden');
    $('#updX').onclick = () => { localSet('updSeen', u.latest); $('#upd').classList.add('hidden'); };
  } catch { }
}
$('#btnHelp').onclick = () => openModal('#help');
$('#btnHome').onclick = () => { location.hash = ''; };
$('#btnSettings').onclick = openSettings;
$('#btnList').onclick = () => openList(S.fid, S.name, S.analysis?.duration);
$('#btnAssist').onclick = openAssist;
$('#btnFull').onclick = () => { if (confirm('تفريغ الملف كاملًا يستغرق وقتًا طويلًا (قريبًا من نصف مدة التسجيل أو أكثر). متابعة؟')) startJob('prepare', { full: true }); };
$('#btnOpenOut').onclick = () => api('/api/open', { id: S.fid, what: 'output' });
function togglePop(id) { const p = $(id), open = p.classList.contains('hidden'); $$('.pop').forEach(x => x.classList.add('hidden')); if (open) p.classList.remove('hidden'); }
$('#btnMore').onclick = e => { e.stopPropagation(); togglePop('#moreMenu'); };
$('#bOpts').onclick = e => { e.stopPropagation(); togglePop('#optsPop'); };
$('#moreMenu').addEventListener('click', () => $('#moreMenu').classList.add('hidden'));
document.addEventListener('mousedown', e => { if (!e.target.closest('.dropdown')) $$('.pop').forEach(x => x.classList.add('hidden')); });
// Inline line icons stay crisp at high DPI and work offline.
const paths = {
  cut: 'M9 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM8 8l13 12M8 16L21 4',
  benefit: 'M6 3h12v18l-6-4-6 4Z',
  list: 'M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5',
  spark: 'M10 4Q10 12 2 13Q10 14 10 22Q11 14 19 13Q11 12 10 4ZM19 2v6M16 5h6',
  export: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  check: 'M4 12l5 5L20 6',
  play: 'M7 4l13 8-13 8Z', pause: 'M8 5v14M16 5v14',
  loop: 'M17 2l4 4-4 4M3 12v-2a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 12v2a4 4 0 0 1-4 4H3',
  sliders: 'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11M8 4v4m10 2v4M6 16v4',
  side: 'M3 4h18v16H3zM15 4v16', sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1M17 12a5 5 0 1 0-10 0 5 5 0 1 0 10 0',
  moon: 'M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z',
  undo: 'M9 5l-6 6 6 6M3 11h12q6 0 6 7', reset: 'M3 10a9 9 0 1 1 2 8M3 4v6h6',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  fit: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6', widen: 'M7 7l-5 5 5 5M17 7l5 5-5 5M2 12h20',
  magnet: 'M4 4v10a8 8 0 0 0 16 0V4h-5v10a3 3 0 0 1-6 0V4ZM4 9h5m6 0h5',
  up: 'M5 15l7-7 7 7', down: 'M5 9l7 7 7-7',
  wave: 'M3 10v4m4-9v14m5-17v20m5-16v12m4-9v6',
  gear: 'M9 3l1-1h4l1 3 3 1 3 1 1 4-2 1v2l1 3-3 3-3-1-1 3h-4l-1-3-3 1-3-3 1-3v-2l-2-1 1-4 3-1 3-1ZM16 12a4 4 0 1 0-8 0 4 4 0 1 0 8 0',
};
function icon(name) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;
}
function setIcon(id, name) {
  const b = $('#' + id);
  b.innerHTML = icon(name);
  b.setAttribute('aria-label', b.title);
}
for (const [id, name] of Object.entries({
  bPlay: 'play', loop: 'loop', bOpts: 'sliders', toggleSide: 'side', dUndo: 'undo',
  dReset: 'reset', dDelete: 'trash', zAll: 'fit', bWiden: 'widen', bSnap: 'magnet',
  prevItem: 'up', nextItem: 'down', btnHome: 'wave', btnSettings: 'gear',
})) setIcon(id, name);
$('#btnHome').append('تنقيح');
for (const [id, name] of Object.entries({btnList:'list', btnAssist:'spark', btnRender:'export', dKeep:'check'})) {
  $('#' + id).insertAdjacentHTML('afterbegin', icon(name));
}

const grip = $('#grip');
function resizeSide(px) {
  const width = clamp(px, 265, 460);
  document.documentElement.style.setProperty('--side-width', width + 'px');
  grip.setAttribute('aria-valuenow', width);
}
function collapseSide(hidden) {
  $('#side').classList.toggle('hidden', hidden);
  grip.classList.toggle('hidden', hidden);
  $('#toggleSide').setAttribute('aria-expanded', String(!hidden));
  localSet('collapsed', hidden ? '1' : '0');
}
resizeSide(+localGet('width') || 302);
collapseSide(localGet('collapsed') === '1');
$('#toggleSide').onclick = () => collapseSide(!$('#side').classList.contains('hidden'));
grip.onpointerdown = e => grip.setPointerCapture(e.pointerId);
grip.onpointermove = e => { if (grip.hasPointerCapture(e.pointerId)) resizeSide(Math.round(innerWidth - e.clientX)); };
grip.onlostpointercapture = () => localSet('width', grip.getAttribute('aria-valuenow'));
grip.onkeydown = e => {
  if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
    e.preventDefault();
    resizeSide($('#side').offsetWidth + (e.key === 'ArrowLeft' ? 16 : -16));
    localSet('width', grip.getAttribute('aria-valuenow'));
  }
};
new ResizeObserver(() => { if (wave.clientWidth) drawWave(); }).observe(wave);

function currentTheme() { return document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'); }
function applyTheme(t, save) {
  document.documentElement.dataset.theme = t;
  if (save) localSet('theme', t);
  setIcon('btnTheme', t === 'light' ? 'moon' : 'sun');
  $('#btnTheme').title = t === 'light' ? 'الوضع الليلي' : 'الوضع النهاري';
  $('#btnTheme').setAttribute('aria-label', $('#btnTheme').title);
  readPalette(); drawOverview(); drawWave();
}
$('#btnTheme').onclick = () => applyTheme(currentTheme() === 'light' ? 'dark' : 'light', true);
applyTheme(currentTheme(), false);

window.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.isComposing) return;
  const modal = $('.modal:not(.hidden)');
  if (modal && e.key === 'Tab') {
    const controls = [...modal.querySelectorAll('button, input, textarea, select, summary, a[href]')]
      .filter(el => !el.disabled && el.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (!first) return;
    if (e.target === modal || !modal.contains(e.target) || e.target === (e.shiftKey ? first : last)) {
      e.preventDefault(); (e.shiftKey ? last : first).focus();
    }
    return;
  }
  if (e.repeat && ['Enter', 'NumpadEnter', 'KeyK', 'Digit1', 'Digit2', 'Numpad1', 'Numpad2', 'Space', 'KeyL'].includes(e.code) &&
      !e.target.matches('input, textarea, select')) { e.preventDefault(); return; }
  if (e.target.closest('button, a, summary') && ['Enter','NumpadEnter','Space'].includes(e.code)) return;
  if (e.key === 'Escape') {
    $$('.pop, #selection, #menu').forEach(p => p.classList.add('hidden'));
  }
  if (document.body.dataset.view === 'file' && !anyModal() && (e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !e.target.matches('input, textarea')) { e.preventDefault(); undo(); return; }
  if (e.target.matches('input, textarea, select')) { if (e.key === 'Escape') e.target.blur(); return; }
  if (modal) { if (e.key === 'Escape') closeModal(modal); return; }
  if (document.body.dataset.view !== 'file') return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (drag) return;
  const k = e.code;
  const map = {
    Space: togglePlay, KeyP: playSeam, KeyC: playCut, KeyL: () => { if (!S.cur.free && kindOf(S.cur) === 'cut') $('#loop').click(); }, KeyS: () => setEdgeAtPlayhead('start'), KeyE: () => setEdgeAtPlayhead('end'),
    KeyF: snapEdges, Enter: () => decide('approved'), NumpadEnter: () => decide('approved'), KeyK: () => decide('kept'),
    Digit1: () => sortCur('cut'), Numpad1: () => sortCur('cut'), Digit2: () => sortCur('benefit'), Numpad2: () => sortCur('benefit'),
    BracketLeft: () => stepSpeed(-1), BracketRight: () => stepSpeed(1),
    ArrowDown: () => step(1), ArrowUp: () => step(-1), KeyN: () => openAdd(S.playhead, S.playhead + 5),
    ArrowLeft: () => { S.playhead = Math.max(S.clip.from, S.playhead - (e.shiftKey ? 5 : 1)); if (audio.playing) playFrom(S.playhead); else drawWave(); },
    ArrowRight: () => { S.playhead = Math.min(S.clip.to, S.playhead + (e.shiftKey ? 5 : 1)); if (audio.playing) playFrom(S.playhead); else drawWave(); },
  };
  if (k === 'KeyN' && !S.clip) { e.preventDefault(); openAdd(); return; }
  if (map[k] && (S.clip || ['ArrowUp', 'ArrowDown'].includes(k))) { e.preventDefault(); map[k](); }
});
// keep keyboard shortcuts working after clicking a button (Space/Enter must not re-press it)
document.addEventListener('click', e => { const b = e.target.closest('button, input[type=checkbox]'); if (b && e.detail) b.blur(); }, true);
window.addEventListener('resize', () => { drawOverview(); drawWave(); });
window.addEventListener('beforeunload', e => {
  if (savedRevision !== revision) { ensureSaved(); e.preventDefault(); e.returnValue = true; }
});

loadConfig().then(route).then(() => { pollJobs(true); checkUpdate(); }).catch(e => toast('خطأ: ' + e.message, true, 8000));
