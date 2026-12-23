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
  if (t < 60) return T`${t.toFixed(t < 10 ? 1 : 0)}ث`;
  return fmt(t);
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const STATUS = { approved: T('سيُقص'), proposed: T('مقترح'), pending: T('يحتاج قرارك'), kept: T('لا يُقص') };
const CONF = { high: T('ثقة عالية'), medium: T('ثقة متوسطة'), low: T('ثقة منخفضة') };
function toast(msg, err = false, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error(say((await r.json().catch(() => ({}))).error) || r.statusText);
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
    ok: v('ok'), prop: v('prop'), pend: v('pend'), kept: v('kept'), ben: v('ben'), text: v('text'), cutText: v('cut-text'), now: v('now'),
  };
}
readPalette();

/* ---------- app state ---------- */
const S = {
  fid: null, name: '', state: null, analysis: null, transcript: null,
  words: [], norms: [],            // the transcript's words in time order, and their search forms
  items: [], cur: null,            // cur: the open item, or null when only a place in the recording is open
  peaks: null,                     // waveform of the whole recording: int8 (low, high) pairs, one per 5 ms
  view: [0, 60], playhead: 0,      // the part of the recording under the close view, and the cursor
  after: true,                     // what is heard: after the cuts, or the original
  sel: null,                       // a range marked on the wave, not an item yet
  filter: 'all', show: { cut: true, benefit: true, '': true }, sounds: true,
  hits: [], heard: [],
};
const total = () => S.analysis ? S.analysis.duration : 0;

/* ---------- cut or benefit ---------- */
// A benefit is never cut: its edges are set for the benefits file and «done» is status kept.
// Mirrors kind_of / set_kind / is_cut in tanqih/items.py.
const BENEFIT = 'فائدة';
const kindOf = it => it.kind != null ? it.kind : (it.category === BENEFIT ? 'benefit' : 'cut');
const isCut = it => it.status === 'approved' && (kindOf(it) === 'cut' || it.kind == null);
const benefitReady = i => kindOf(i) === 'benefit' && (i.status === 'kept' || i.kind == null) && i.end - i.start > 0.5;
// What the program itself wrote is shown in the language of the interface; what people wrote stays as it is.
const nameOf = it => (['auto', 'manual'].includes(it.source) ? say(it.label) : it.label) || say(it.category);
const reasonOf = it => ['ai', 'agent'].includes(it.proposed_by) ? it.reason || '' : say(it.reason);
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
  if (k === '') return T('لم يُفرز');
  if (k === 'benefit') return it.status === 'kept' ? T('حُددت') : T('لم تُحدد');
  return STATUS[it.status];
}
const KINDS_SHOWN = [['cut', T('قص'), 'prop'], ['benefit', T('فوائد'), 'ben'], ['', T('لم يُفرز'), 'pend']];
function renderTabs() {
  const n = { cut: 0, benefit: 0, '': 0 };
  for (const i of S.items) n[kindOf(i)]++;
  $('#tabs').innerHTML = KINDS_SHOWN.filter(([k]) => k !== '' || n[''])
    .map(([k, t, c]) => `<button class="chip" data-k="${k}" aria-pressed="${S.show[k]}" style="--c:var(--${c})">${t} <b>${n[k]}</b></button>`).join('') +
    H`<button class="chip" data-k="sounds" aria-pressed="${S.sounds}" style="--c:#ff6b9a" title="أصوات وسكتات طويلة خارج البنود">أصوات</button>`;
  $('#openOnly').setAttribute('aria-pressed', String(S.filter === 'open'));
}
// Sort the current item. When its new kind is hidden, go on to the next one that is shown.
function sortCur(kind) {
  const it = S.cur; if (!it || kindOf(it) === kind) return;
  const vis = visibleItems(), at = vis.indexOf(it);
  snap(); stop(); setKind(it, kind); changed();
  if (visibleItems().includes(it)) { if (kind === 'cut') replay(); return; }
  const rest = visibleItems(), nxt = rest[Math.min(Math.max(at, 0), rest.length - 1)];
  if (nxt) return selectItem(nxt);
  showKind(kind);
  toast(T('فُرزت البنود كلها.'));
}
function showKind(kind) {
  if (S.show[kind] && S.filter === 'all') return;
  S.show[kind] = true; S.filter = 'all';
  renderTabs(); renderList(); drawMap(); drawWave();
}
let ctx = null;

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
  if (v !== 'file') focusMode(false);
  document.body.dataset.view = v;
  $('#home').classList.toggle('hidden', v !== 'home');
  $('#fileView').classList.toggle('hidden', v !== 'file');
  $('#crumb').classList.toggle('hidden', v !== 'file');
}

async function showHome() {
  if (S.fid) { await flushSave(); stop(); }
  $$('.modal:not(.hidden)').forEach(closeModal);
  if (new URLSearchParams(location.hash.slice(1)).has('f')) return;
  clearAudio();
  S.fid = null; S.state = null; S.cur = null; S.items = [];
  setView('home'); document.title = T('تنقيح');
  await loadLibrary();
}
async function loadLibrary() {
  LIB = await api('/api/library');
  renderHome();
}
function fileStatus(f, job) {
  if (job && !job.done) return { cls: 'run', txt: job.queued ? T('في الانتظار') : `${{ prepare: T('تجهيز'), transcribe: T('تفريغ'), render: T('تصدير'), assist: T('المساعد') }[job.kind] || ''} ${Math.round(job.pct || 0)}%` };
  if (job && job.done && job.error && job.error !== 'أُلغي' && Date.now() / 1000 - (job.finished || 0) < 3600) return { cls: 'err', txt: T('خطأ') };
  if (f.prepared && !f.open && f.benefits > f.benefits_done)
    return { cls: 'rev', txt: T`فوائد لم تُحدّد: ${f.benefits - f.benefits_done}` };
  if (f.outdated) return { cls: 'todo', txt: T('عُدّل بعد التصدير') };
  if (f.rendered && !f.open) return { cls: 'done', txt: T('صُدّر') };
  if (!f.prepared) return f.has_list ? { cls: 'todo', txt: T('جاهز للتجهيز') } : { cls: 'none', txt: T('لا قائمة') };
  if (!f.items) return { cls: 'todo', txt: T('لا بنود') };
  if (f.open) return { cls: 'rev', txt: T`يراجَع: بقي ${f.open}` };
  return { cls: 'ok', txt: T('رُوجع، لم يُصدَّر') };
}
function libraryAction(f, job) {
  if (job && !job.done) return ['review', T('متابعة العمل'), 'run'];
  if (!f.prepared) return f.has_list ? ['prep', T('جهّز'), 'todo'] : ['list', T('أضف الأوقات'), 'todo'];
  if (f.open || f.benefits > f.benefits_done || !f.items)
    return ['review', f.cuts_done + f.benefits_done ? T('متابعة المراجعة') : T('ابدأ المراجعة'), 'ready'];
  if (f.rendered && !f.outdated) return ['out', T('فتح النتيجة'), 'done'];
  if (f.approved || (f.benefits_done && CFG.settings.export_benefits !== false)) return ['export', f.outdated ? T('أعد التصدير') : T('فحص وتصدير'), 'ok'];
  return ['review', T('فتح التسجيل'), 'ready'];
}
let exportOnOpen = null, importedItem = null;   // importedItem: the item to open first, {fid, item}
try { importedItem = JSON.parse(sessionStorage.getItem('cut.item')); sessionStorage.removeItem('cut.item'); } catch { }
$('#fileSearch').oninput = $('#fileFilter').onchange = () => renderHome();
function renderHome() {
  const query = $('#fileSearch').value.trim().toLowerCase(), filter = $('#fileFilter').value;
  $('#libraryTools').classList.toggle('hidden', !LIB.length);
  const last = LIB.flatMap(f => f.files).find(x => x.id === localGet('lastFile') && (x.open || x.benefits > x.benefits_done));
  $('#resume').classList.toggle('hidden', !last);
  if (last) {
    $('#resume').textContent = T('تابع · ') + last.name;
    $('#resume').onclick = () => { location.hash = 'f=' + last.id; };
  }
  const box = $('#folders'); box.innerHTML = '';
  $('#welcome').classList.toggle('hidden', LIB.length > 0);
  const todo = LIB.flatMap(f => f.files).filter(x => x.has_list && !x.prepared && !(JOBS[x.id] && !JOBS[x.id].done));
  $('#btnPrepAll').classList.toggle('hidden', todo.length < 1);
  $('#btnPrepAll').textContent = T`جهّز كل ما له قائمة (${todo.length})`;
  for (const f of LIB) {
    const sec = document.createElement('section'); sec.className = 'folder';
    sec.innerHTML = H`<div class="fHead"><span class="fName"></span><span class="fPath ltr"></span><span class="spacer"></span>
      <button class="ghost sm" data-a="share" title="حزمة لمراجع آخر، مع الصوت أو دونه">شارك للمراجعة</button><button class="ghost sm" data-a="open" title="افتح المجلد">فتح</button><button class="ghost sm" data-a="refresh" title="تحديث">↻</button><button class="ghost sm danger" data-a="remove" title="أزِله من القائمة (لا يحذف شيئًا من الجهاز)">إزالة</button></div>`;
    sec.querySelector('.fName').textContent = f.name;
    sec.querySelector('.fPath').textContent = f.path;
    sec.querySelector('.fHead').onclick = async e => {
      const a = e.target.closest('button')?.dataset.a; if (!a) return;
      if (a === 'share') openShare(f);
      if (a === 'open') api('/api/open', { path: f.path });
      if (a === 'refresh') loadLibrary();
      if (a === 'remove' && confirm(T`إزالة «${f.name}» من القائمة؟ لن يُحذف أي ملف.`)) { await api('/api/library/remove', { path: f.path }); loadLibrary(); }
    };
    if (!f.exists) { sec.insertAdjacentHTML('beforeend', H('<div class="hint pad">المجلد غير موجود الآن (هل هو على قرص خارجي؟).</div>')); box.appendChild(sec); continue; }
    if (!f.files.length) { sec.insertAdjacentHTML('beforeend', H('<div class="hint pad">لا توجد ملفات صوتية في هذا المجلد.</div>')); box.appendChild(sec); continue; }
    const tb = document.createElement('table'); tb.className = 'files';
    tb.innerHTML = H('<thead><tr><th>الملف</th><th>المدة</th><th>القائمة</th><th>المحسوم</th><th>الحالة</th><th></th></tr></thead><tbody></tbody>');
    for (const x of f.files) {
      const [action, label, state] = libraryAction(x, JOBS[x.id]);
      if ((filter && filter !== state) || !(x.name + ' ' + f.name).toLowerCase().includes(query)) continue;
      const tr = document.createElement('tr'); tr.dataset.id = x.id;
      const job = JOBS[x.id], stt = fileStatus(x, job);
      const prog = x.items ? `<span class="mini"><i style="width:${x.cuts ? x.cuts_done / x.cuts * 100 : 100}%"></i></span> ${x.cuts_done}/${x.cuts}` +
        (x.benefits ? ` <span class="hint">· ${icon('benefit')} ${x.benefits_done}/${x.benefits}</span>` : '') + (x.unsorted ? ` <span class="hint">· ؟ ${x.unsorted}</span>` : '') : '—';
      tr.innerHTML = `<td class="nm"></td><td class="ltr">${x.duration ? fmt(x.duration) : '—'}</td>
        <td>${x.has_list ? T`${x.list_rows} وقتًا` : '<span class="hint">—</span>'}</td><td>${prog}</td>
        <td><span class="pill ${stt.cls}">${stt.txt}</span></td>
        <td class="acts">${action !== 'list' ? H('<button class="sm ghost" data-a="list">القائمة</button>') : ''}
        <button class="sm primary" data-a="${action}">${label}</button></td>`;
      setName(tr.querySelector('.nm'), x.name);
      tr.title = job && job.error ? say(job.error) : '';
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
  if (LIB.length && !box.children.length) box.textContent = T('لا تسجيلات مطابقة');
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
  setName($('#fileName'), d.name); document.title = d.name + T(' — تنقيح');
  clearAudio();
  S.analysis = d.analysis; S.events = d.events || []; setTranscript(d.transcript);
  S.state = d.state && d.analysis ? d.state : null;
  S.listState = d.state ? d.state.list : null;
  if (S.state) S.state.duration = d.analysis.duration;
  S.cur = S.sel = null; undoStack.length = 0;
  S.items = S.state ? S.state.items : [];
  S.filter = 'all'; S.show = { cut: true, benefit: true, '': true };
  try { S.heard = JSON.parse(localGet('heard.' + id)) || []; } catch { S.heard = []; }
  S.playhead = 0;
  $('#saveState').textContent = '';
  renderEmpty(); renderTabs(); renderList(); renderStats(); renderHead();
  if (!S.state) return;
  showAround(0, 40); fitSizes();
  loadPeaks(id);
  const lastId = localGet('item.' + id);
  const requested = importedItem?.fid === id && S.items.find(i => i.id === importedItem.item);
  importedItem = null;
  const first = requested || S.items.find(i => i.id === lastId && isOpen(i)) || S.items.find(isOpen) || S.items[0];
  if (first) selectItem(first);
  if (exportOnOpen === id) { exportOnOpen = null; $('#btnRender').click(); }
}
function renderEmpty() {
  const e = $('#empty');
  $('#fileView').classList.toggle('unready', !S.state);
  if (!S.state) focusMode(false);
  $('#panel').classList.toggle('hidden', !S.cur); e.classList.toggle('hidden', !!S.cur);
  if (S.cur) return;
  $('#fileView').dataset.kind = 'place';
  const hasList = !!(S.listState && S.listState.text && S.listState.text.trim());
  const job = JOBS[S.fid];
  if (job && !job.done && !S.state) { e.innerHTML = T('يجري العمل على هذا الملف الآن… تابع التقدم في الشريط العلوي.'); return; }
  if (S.state) {
    e.innerHTML = S.items.length ? T('انقر أي موضع في التسجيل لتسمعه، أو اسحب على الموجة أو على الكلام لتحدد مقطعًا، أو اختر بندًا من القائمة.')
      : H('لا بنود بعد. <button id="eList" class="primary">أضف قائمة الأوقات</button><div class="hint">أو انقر أي موضع في التسجيل، واسحب على الموجة لتضيف قصًّا بنفسك.</div>');
  } else {
    e.innerHTML = H`<div class="emptyCard"><h3>هذا الملف لم يُجهّز بعد</h3>
      <p>${hasList ? T('قائمة الأوقات موجودة.') : T('لم تُضف قائمة أوقات بعد. يمكنك التجهيز بدونها ثم إضافة القصّات يدويًا.')}</p>
      <div class="row center"><button id="eList">${hasList ? T('عدّل القائمة') : T('أضف قائمة الأوقات')}</button>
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
const norm = s => String(s || '').replace(/[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/g, '').replace(/[^\p{L}\p{N}\s:.]/gu, '')
  .replace(/[إأآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').trim().toLowerCase();
function setTranscript(tr) {
  S.transcript = tr || { windows: [], words: [] };
  S.words = [...(S.transcript.words || [])].sort((a, b) => a.s - b.s);
  S.norms = S.words.map(w => norm(w.w));
  text = null;
  findHits();
}
// The search looks in the items and in the words that were said.
function findHits() {
  const q = norm($('#queueSearch').value).split(/\s+/).filter(Boolean);
  S.hits = [];
  if (q.join('').length < 2 || /^[\d:.]+$/.test(q.join(''))) return;
  for (let i = 0; i + q.length <= S.norms.length; i++) if (q.every((x, k) => S.norms[i + k].includes(x))) S.hits.push(i);
}
function visibleItems() {
  const query = norm($('#queueSearch').value);
  return S.items.filter(i => S.show[kindOf(i)] && (S.filter === 'all' || isOpen(i)) &&
    (!query || norm([i.label, nameOf(i), i.category, say(i.category), i.note, fmt(i.start)].join(' ')).includes(query)));
}
const itemColor = it => {
  const k = kindOf(it);
  return k === 'benefit' ? P.ben : k === '' ? P.pend : { approved: P.ok, kept: P.kept }[it.status] || P.prop;
};
function renderList() {
  const ol = $('#list'), top = ol.scrollTop;
  ol.innerHTML = '';
  const row = (cls, time, text, tip, open) => {
    const li = document.createElement('li');
    li.className = cls; li.title = tip; li.tabIndex = 0;
    li.setAttribute('role', 'button');
    li.innerHTML = '<i></i><span class="t"></span><span class="l" dir="auto"></span><span class="rowStatus"></span>';
    li.querySelector('.t').textContent = fmt(time);
    li.querySelector('.l').textContent = text;
    li.onkeydown = e => {
      if (['Enter', ' '].includes(e.key)) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) { li.blur(); open(); } }
    };
    li.onclick = () => { li.blur(); open(); };
    ol.appendChild(li);
    return li;
  };
  const items = visibleItems();
  for (const it of items) {
    const li = row(S.cur === it ? 'sel' : '', it.start, nameOf(it) || T('بدون وصف'),
      `${statusText(it)} · ${fmt(it.start)} – ${fmt(it.end)} (${dur(it.end - it.start)})`, () => selectItem(it));
    li.style.setProperty('--c', itemColor(it));
    li.classList.toggle('done', !isOpen(it));
    li.querySelector('.rowStatus').textContent = !isOpen(it) || (it.status === 'pending' && kindOf(it) === 'cut') ? statusText(it) : '';
    it._li = li;
  }
  const query = $('#queueSearch').value.trim();
  if (S.hits.length) {
    ol.insertAdjacentHTML('beforeend', H`<li class="sep">في الكلام: ${S.hits.length} موضعًا</li>`);
    for (const i of S.hits.slice(0, 200)) {
      const said = S.words.slice(Math.max(0, i - 2), i + 6).map(w => w.w).join(' ');
      row('said', S.words[i].s, said, said, () => openPlace(S.words[i].s));
    }
  } else if (query && !items.length) ol.insertAdjacentHTML('beforeend', H('<li class="sep">لا نتائج. البحث في الكلام يشمل الأجزاء المفرّغة فقط.</li>'));
  else if (!items.length && S.items.length) ol.insertAdjacentHTML('beforeend', H('<li class="sep">لا بنود في هذا الفرز.</li>'));
  ol.scrollTop = top;
}
function markRow() {
  for (const li of $$('#list li.sel')) li.classList.remove('sel');
  const li = S.cur && S.cur._li; if (!li || !li.isConnected) return;
  li.classList.add('sel');
  const ol = $('#list'), y = li.offsetTop - ol.offsetTop, h = ol.clientHeight;
  if (y < ol.scrollTop + 30 || y + li.offsetHeight > ol.scrollTop + h - 30) ol.scrollTop = y - h / 2 + 18;
}
function renderStats() {
  historyButtons();
  if (!S.state) { $('#stats').innerHTML = ''; return; }
  const removed = mergedCuts(S.items.filter(isCut)).reduce((a, [x, y]) => a + y - x, 0);
  const done = S.items.filter(i => !isOpen(i)).length;
  $('#stats').innerHTML = H`<span>حُسم <b>${done}</b> من <b>${S.items.length}</b></span><span>يُحذف <bdi>${fmt(removed)}</bdi></span>`;
  $('#stats').title = T`يبقى ${fmt(total() - removed)}`;
}
const mergedCuts = items => mergedRanges(items.map(i => [i.start, i.end]));
function mergedRanges(ranges) {
  const out = [];
  for (const [a, b] of ranges.filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0])) {
    if (out.length && a <= out.at(-1)[1]) out.at(-1)[1] = Math.max(out.at(-1)[1], b); else out.push([a, b]);
  }
  return out;
}

/* ---------- saving ---------- */
let saveTimer = null;
function changed() {
  renderTabs(); renderList(); renderStats(); renderHead(); draw();
  scheduleSave();
}
function scheduleSave() {
  revision++;
  $('#saveState').textContent = T('جارٍ الحفظ…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(ensureSaved, 500);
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
        if (i === S.cur && (i.start !== item.start || i.end !== item.end)) reload = true;
        Object.keys(i).forEach(k => delete i[k]);
        Object.assign(i, item);
      }
      undoStack.length = 0;
      S.items.sort((a, b) => a.start - b.start);
      renderTabs(); renderStats(); renderList(); renderHead();
      if (reload) frameItem(S.cur);
      draw();
      if (conflict) throw new Error(T('أُخذت قرارات من حزمة استيراد. راجع التحديثات ثم أعد الحفظ.'));
    }
    savedRevision = version;
    $('#retrySave').classList.add('hidden');
    if (version === revision) $('#saveState').textContent = T('محفوظ ✓');
  } catch (e) {
    $('#saveState').textContent = T('تعذّر الحفظ');
    $('#retrySave').classList.remove('hidden');
    throw new Error(T('تعذّر الحفظ. ') + e.message);
  }
}

/* ---------- opening an item or a place ---------- */
function closeItem() {
  stop();
  S.cur = S.sel = drag = null;
  $('#menu').classList.add('hidden');
  renderEmpty(); markRow(); draw();
}
function finishQueue() {
  closeItem();
  const e = $('#empty'), found = S.items.find(isOpen);
  e.innerHTML = '<h3></h3><div class="row center"></div>';
  e.querySelector('h3').textContent = !found ? T('اكتملت المراجعة') : T('اكتملت مراجعة البنود المعروضة');
  const add = (label, fn, cls) => {
    const btn = document.createElement('button');
    btn.textContent = label; btn.onclick = fn; btn.className = cls;
    e.querySelector('.row').appendChild(btn);
  };
  if (found) add(T('تابع المراجعة · ') + S.items.filter(isOpen).length, () => selectItem(found), 'primary');
  if (S.items.some(isCut) || (CFG.settings.export_benefits !== false && S.items.some(benefitReady)))
    add(T('فحص وتصدير'), () => $('#btnRender').click(), found ? '' : 'primary');
  add(T('التسجيلات'), () => { location.hash = ''; }, '');
  add(T('تراجع'), undo, 'ghost');
}
function nextOpen(items, it) {
  const pos = items.indexOf(it);
  return [...items.slice(pos + 1), ...items.slice(0, Math.max(0, pos))].find(isOpen);
}
function selectItem(it, play = false) {
  stop();
  if (innerWidth <= 720 && !$('#queueSearch').matches(':focus')) collapseSide(true, false);
  if (document.activeElement.closest('#list')) document.activeElement.blur();
  drag = S.sel = null;
  S.cur = it;
  if (!S.show[kindOf(it)]) showKind(kindOf(it));
  if (isOpen(it)) localSet('item.' + S.fid, it.id);
  $('#menu').classList.add('hidden');
  S.playhead = Math.max(0, it.start - 3);
  frameItem(it);
  renderEmpty(); renderHead(); markRow(); draw();
  for (const t of [it.start - 4, it.start, it.end, it.end + 4]) loadTile(tileAt(clamp(t, 0, total()))).catch(() => {});
  if (!anyModal() && kindOf(it) === 'cut' && isOpen(it) && (play || $('#autoSeam').checked)) playSeam();
}
// Open a place that belongs to no item: only the cursor and the view move there.
function openPlace(t, span) {
  stop();
  S.cur = S.sel = null;
  S.playhead = clamp(t, 0, total());
  showAround(S.playhead, span || clamp(S.view[1] - S.view[0], 15, 60));
  renderEmpty(); markRow(); draw();
}
function draw() { drawMap(); drawWave(); }

function renderHead() {
  $('#fileView').dataset.kind = S.cur ? kindOf(S.cur) || 'none' : 'place';
  const it = S.cur; if (!it) { text = null; return; }
  const k = kindOf(it), name = nameOf(it);
  if (naming && naming !== it.id) endNaming(false);
  $('#iDot').style.background = itemColor(it);
  $('#iNum').textContent = (it.n ? T`بند ${it.n}` : T('بند')) + ' ·';
  $('#iLabel').textContent = name || T('(بدون وصف)');
  $('#iLabel').title = (name ? name + '\n' : '') + (k === 'benefit' ? T('انقر لتعديل الاسم. يُكتب في فهرس الفوائد عند التصدير.') : T('انقر لتعديل الاسم'));
  // A benefit is made and unmade with 1 and 2 only, so that a category never decides whether something is cut.
  const cats = (CFG.categories.includes(it.category) || !it.category ? CFG.categories : [it.category, ...CFG.categories]).filter(c => c !== BENEFIT || c === it.category);
  $('#iCat').classList.toggle('hidden', k === 'benefit');
  $('#iCat').innerHTML = cats.map(c => `<option value="${escapeHtml(c)}"${c === it.category ? ' selected' : ''}>${escapeHtml(say(c))}</option>`).join('');
  $('#iStatus').textContent = (k === 'benefit' ? T('فائدة') + ' · ' : '') + statusText(it);
  $('#iStatus').className = 'status ' + (k === '' ? 'pending' : k === 'benefit' ? (it.status === 'kept' ? 'approved' : 'pending') : it.status);
  $('#dReset').classList.toggle('hidden', isOpen(it));
  $('#dApprove').innerHTML = icon(k === 'benefit' ? 'benefit' : 'cut') + (k === 'benefit' ? T('تحديد الفائدة') : T('اعتماد القص')) + ` <kbd>${k === 'benefit' ? 2 : 1}</kbd>`;
  $('#dApprove').title = k === 'benefit' ? T('2 / Enter: حُدد مدى الفائدة. لا تُقص، وتُكتب في ملف الفوائد عند التصدير.') : '1 / Enter';
  const raw = it.raw || {};
  const listTxt = raw.start ? H`في القائمة: <span class="ltr">${escapeHtml(raw.start)}${raw.end ? ' – ' + escapeHtml(raw.end) : ''}</span>` +
    (raw.time_ref === 'remaining' ? H(' (وقت متبقٍّ، حُوّل إلى <span class="ltr">') + fmt(it.approx[0]) + (it.point ? '' : ' – ' + fmt(it.approx[1])) + '</span>)' : '') : it.source === 'ai' ? T('اقترحه المساعد') : T('أضيف يدويًا');
  $('#iMeta').innerHTML = listTxt +
    (it.events && it.events.length ? T(' · سُمع: ') + it.events.map(e => `${escapeHtml(say(e.kind))} <span class="ltr">${fmt(e.start)}</span>`).join(T('، ')) : '') +
    (it.orphan ? H(' · <b class="errc">حُذف من القائمة</b>') : '') + (it.proposed_by === 'ai' || it.proposed_by === 'agent' ? T(' · حدّده ') + escapeHtml(it.proposed_name || T('المساعد')) : it.proposed_by === 'auto' ? T(' · اقتراح آلي') : '') +
    (CONF[it.confidence] && !it.placed ? ' · ' + CONF[it.confidence] : '');      // how sure of the edges, until the user sets them
  $('#iMeta').title = $('#iMeta').textContent;
  $('#iReason').textContent = reasonOf(it);
  $('#why').textContent = reasonOf(it) ? T('لماذا هنا؟') : T('التفاصيل');
  if (document.activeElement !== $('#iNote')) { $('#iNote').value = $('#iNote').title = it.note || ''; showNote(!!it.note); }
  renderEdges(); renderJoin();
  $('#dDelete').classList.toggle('hidden', it.source !== 'manual');
}
function showNote(on) { $('#iNote').classList.toggle('hidden', !on); $('#addNote').classList.toggle('hidden', on); }
// The name is edited in its place: Enter or a click elsewhere keeps it, Esc leaves it as it was.
let naming = null;                 // the id of the item whose name is being written
function startNaming() {
  const it = S.cur; if (!it) return;
  naming = it.id;
  $('#iName').value = nameOf(it);
  $('.itemName').classList.add('editing'); $('#iName').classList.remove('hidden');
  $('#iName').focus(); $('#iName').select();
}
function endNaming(save) {
  const it = S.items.find(i => i.id === naming), name = $('#iName').value.trim();
  naming = null;
  $('.itemName').classList.remove('editing'); $('#iName').classList.add('hidden');
  if (!save || !it || !name || name === nameOf(it)) return;
  snap(); it.label = name; it.edited = true;
  // Only its own row changes: a list that is built again would lose the click that ended the writing.
  if (it._li) it._li.querySelector('.l').textContent = name;
  renderHead(); historyButtons(); scheduleSave();
}
function renderEdges() {
  const it = S.cur; if (!it) return;
  $('#iDur').textContent = dur(it.end - it.start);
  if (document.activeElement !== $('#tStart')) $('#tStart').value = fmt(it.start, 2);
  if (document.activeElement !== $('#tEnd')) $('#tEnd').value = fmt(it.end, 2);
}
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

/* ---------- the words around the join ---------- */
const wordMid = w => (w.s + w.e) / 2;
function wordAt(t) {               // the first word that ends after t
  let lo = 0, hi = S.words.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (S.words[m].e <= t) lo = m + 1; else hi = m; }
  return lo;
}
const transcribed = (a, b) => (S.transcript.windows || []).reduce((n, [x, y]) => n + Math.max(0, Math.min(y, b) - Math.max(x, a)), 0);
// The open cut together with the approved cuts that touch it: this is what disappears at the join.
function joinRange(it) {
  const cuts = mergedCuts(S.items.filter(i => i === it || isCut(i)));
  return { cuts, range: cuts.find(([a, b]) => a <= it.start && b >= it.end) || [it.start, it.end] };
}
// The same words before and after the join (as in tanqih/seamcheck.py): the reader said the sentence again.
function repeated(pre, post) {
  const bare = i => norm(S.words[i].w).replace(/^[وف](?=.{3})/, '');
  const a = pre.map(bare), b = post.map(bare);
  let best = 0, bi = 0, bk = 0;
  for (let i = Math.max(0, a.length - 15); i < a.length; i++) for (let k = 0; k <= 2; k++) {
    let n = 0; while (a[i + n] && a[i + n] === b[k + n]) n++;
    if (n > best) { best = n; bi = i; bk = k; }
  }
  if (best < 3 || a.slice(bi, bi + best).join('').length < 8) return [];
  return [...pre.slice(bi, bi + best), ...post.slice(bk, bk + best)];
}

/* ---------- the text under the wave ---------- */
// `text` is what is on the page: words by their number, a hidden middle { from, to }, or another cut { cut: [a, b] }.
// It shows the words around the open item, and turns to the words around the cursor when that is somewhere else.
let text = null, textAt = null, textNow = null;
const pen = document.createElement('canvas').getContext('2d'), inks = new Map();
function ink(i) {                  // the width of a word in the text, with the space after it
  const w = S.words[i].w; let m = inks.get(w);
  if (m == null) { pen.font = `20px ${getComputedStyle(document.body).fontFamily}`; inks.set(w, m = pen.measureText(w).width + 8.6); }
  return m;
}
const textRoom = () => ($('#about').clientWidth - 32) * .94 * textLines;
function wordsIn(a, b) {           // the numbers of the words whose middle lies in a..b: from, to (without `to`)
  let i = Math.max(0, wordAt(a) - 1), j = Math.max(0, wordAt(b) - 1);
  while (i < S.words.length && wordMid(S.words[i]) < a) i++;
  while (j < S.words.length && wordMid(S.words[j]) <= b) j++;
  return [i, Math.max(i, j)];
}
const sum = (i, j) => { let n = 0; for (; i < j; i++) n += ink(i); return n; };
const range = (i, j) => Array.from({ length: Math.max(0, j - i) }, (_, k) => i + k);
function itemText(it, open) {
  const cut = kindOf(it) === 'cut', others = cut ? mergedCuts(S.items.filter(o => o !== it && isCut(o))) : [];
  const [start, end] = cut ? joinRange(it).range : [it.start, it.end], [from, to] = wordsIn(it.start, it.end);
  const near = { pre: [], post: [] };       // the kept words next to the join, whether they fit or not
  const walk = (i, way, side, room, least = -1) => {
    const out = []; let last = null;
    for (; i >= 0 && i < S.words.length; i += way) {
      const w = S.words[i], c = wordMid(w), hole = others.find(([a, b]) => c >= a && c <= b);
      if (way < 0 ? w.e < start - 40 : w.s > end + 40) break;
      if (hole) { if (hole !== last && room > 0) { out.push({ cut: hole }); room -= 75; last = hole; } continue; }
      if (near[side].length < 22) near[side].push(i);
      if ((room -= ink(i)) < 0 && !(least >= 0 && i >= least)) { if (near[side].length >= 22) break; continue; }
      out.push(i);
    }
    return out;
  };
  walk(from - 1, -1, 'pre', 0); walk(to, 1, 'post', 0);
  const rep = cut ? repeated([...near.pre].reverse(), near.post) : [];
  let room = textRoom(), inside = range(from, to);
  const all = sum(from, to);
  if (!open && all > room * .5) {           // how a long item begins and how it ends
    let a = from, b = to, n = room * .21; while (n > 0) n -= ink(a++);
    n = room * .21; while (n > 0) n -= ink(--b);
    if (b - a > 3) { inside = [...range(from, a), { from: a, to: b }, ...range(b, to)]; room -= sum(from, a) + sum(b, to) + 130; } else room -= all;
  } else room -= open ? 0 : all;
  if (open) room *= .6;
  if (!inside.length) room -= 90;
  const before = walk(from - 1, -1, 'pre', room / 2, rep.length ? rep[0] : -1).reverse();
  const used = before.reduce((n, t) => n + (t.cut ? 75 : ink(t)), 0);
  const after = walk(to, 1, 'post', room - used);
  return { it, open, toks: [...before, ...inside, ...after], rep, first: rep[0], before: before.length, after: after.length };
}
const FAR = 20;                    // seconds without a word: that is no longer one page
const wordless = t => { const i = wordAt(t), p = S.words[i - 1], n = S.words[i]; return !(p && p.e > t - FAR) && !(n && n.s < t + FAR); };
function pageText(t, onwards) {
  if (wordless(t)) return { page: true, toks: [] };
  let i = wordAt(t); if (!S.words[i] || S.words[i].s >= t + FAR) i--;
  let a = i, room = textRoom() - 80;
  const back = onwards ? 60 : room * .35;
  for (let n = back; a > 0 && (n -= ink(a - 1)) > 0 && S.words[a - 1].e > S.words[a].s - FAR;) a--;
  let b = a;
  while (b < S.words.length && (room -= ink(b)) > 0 && (b === a || S.words[b].s < S.words[b - 1].e + FAR)) b++;
  return { page: true, toks: range(a, b) };
}
function covers(page, t) {
  if (!page) return false;
  const i = wordAt(t), has = page.has ||= new Set(page.toks.filter(x => typeof x === 'number'));
  if (has.has(i)) return true;
  if (!page.toks.length) return wordless(t);
  return !wordless(t) && has.has(i - 1) && (!S.words[i] || S.words[i].s > t + 1);      // a silence after the last word
}
function renderJoin() {
  const it = S.cur; if (!it) return;
  text = itemText(it, !!(text && text.open && text.it === it)); text.own = text;
  textAt = S.playhead;
  const missing = [[Math.max(0, it.start - 6), it.start], [it.end, Math.min(total(), it.end + 6)]].some(([a, b]) => b - a > .5 && transcribed(a, b) < (b - a) * .6);
  noteText(text.first != null ? H('<span class="warn">كلام مكرر بعد القص.</span> <button class="sm" data-a="first">ابدأ القص من القراءة الأولى</button>') : missing ? NOT_WRITTEN() : '');
  paintText(true);
}
const NOT_WRITTEN = () => H('الكلام هنا غير مفرّغ. <button class="sm" data-a="transcribe">فرّغ ما حول هذا الموضع</button>');
function noteText(html) { const note = $('#joinNote'); if (note._html !== html) note.innerHTML = note._html = html; }
$('#joinNote').onclick = e => {
  const b = e.target.closest('[data-a]'), it = S.cur, D = total(); if (!b) return;
  if (b.dataset.a === 'first') return void setEdge('start', gapBefore(text.own.first));
  const [a, z] = it && !text.page ? (it.end - it.start > 300 ? [it.start, it.start] : [it.start, it.end]) : [S.playhead, S.playhead];
  startJob('transcribe', { from: Math.max(0, a - 60), to: Math.min(D, z + 60) });
};
// The page follows the cursor: called with every drawing, it does something only when the cursor has moved.
function followText() {
  if (!S.state || drag && drag.text) return;
  const t = S.playhead, own = text && text.own;
  if (!text || (own ? own.it : null) !== S.cur) {
    if (S.cur) renderJoin(); else { text = pageText(t); showPage(t); }
  } else if (t !== textAt) {
    if (own && text !== own && covers(own, t)) renderJoin();
    else if (!covers(text, t)) {
      const last = text.page && text.toks.at(-1), i = wordAt(t);
      text = { ...pageText(t, last != null && i > last && i <= last + 3), own }; showPage(t);
    }
  }
  textAt = t; markNow();
}
function showPage(t) {
  noteText(!text.toks.length && transcribed(Math.max(0, t - 2), t + 4) < 3 ? NOT_WRITTEN() : '');
  paintText(true);
}
function markNow() {
  let i = wordAt(S.playhead); const t = S.playhead, box = $('#join');
  if (S.words[i - 1] && t < S.words[i - 1].e + 1 && !(S.words[i] && t >= S.words[i].s - .05)) i--;   // stays lit until the next one begins
  const lit = run && S.words[i] && t >= S.words[i].s - .05 && t < S.words[i].e + 1;
  if (lit && textNow && +textNow.dataset.i === i) return;
  const now = lit ? box.querySelector(`[data-i="${i}"]`) : null;
  if (now === textNow) return;
  textNow?.classList.remove('now'); textNow = now;
  if (!now) return;
  now.classList.add('now');
  if (box.scrollHeight > box.clientHeight + 2) {
    const a = now.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (a.top < b.top || a.bottom > b.bottom) box.scrollTop += a.top - b.top - 40;
  }
}
// Draw the words of `text` as they are now; `fit` drops the outermost ones that find no room on the page.
function paintText(fit) {
  const box = $('#join'), it = S.cur, { toks, page, rep = [] } = text;
  const marks = page ? S.items.filter(i => i === it || S.show[kindOf(i)]) : it ? [it] : [];
  const looks = o => kindOf(o) === 'cut' ? (o.status === 'kept' ? 'stays' : 'gone' + (S.after ? ' after' : '')) : kindOf(o) || 'unsorted';
  const owner = c => it && c >= it.start && c <= it.end ? it : marks.find(o => o !== it && c >= o.start && c <= o.end) || null;
  const [from, to] = it ? wordsIn(it.start, it.end) : [-1, -1], bar = edge => `<i class="h" data-edge="${edge}" title="${T('اسحب لتوسيع المقطع أو تضييقه')}"></i>`;
  const empty = it && from === to ? `<span class="run ${looks(it)}"><span class="none">${bar('start')}${dur(it.end - it.start)}${bar('end')}</span></span> ` : '';
  let html = '', open = null, put = !empty;
  const turn = o => { if (o === open) return; if (open) html = html.trimEnd() + '</span> '; if (o) html += `<span class="run ${looks(o)}">`; open = o; };
  for (const t of toks) {
    if (t.cut) { turn(null); html += `<span class="chip2" dir="${document.dir}" title="${T('قص معتمد')}">${icon('cut')} ${dur(t.cut[1] - t.cut[0])}</span> `; continue; }
    if (t.to) { turn(owner(wordMid(S.words[t.from]))); html += `<button data-a="open" dir="${document.dir}" title="${T('أظهر الكلام كله')}">… ${T`${t.to - t.from} كلمة`} …</button> `; continue; }
    if (!put && t >= from) { turn(null); html += empty; put = true; }
    turn(owner(wordMid(S.words[t])));
    const near = !open && (page ? !it : t < from ? from - t <= 9 : t - to < 9);
    html += `<span class="jw${rep.includes(t) ? ' rep' : ''}${near ? ' near' : ''}" data-i="${t}">${t === from && from < to ? bar('start') : ''}${escapeHtml(S.words[t].w)}${t === to - 1 && from < to ? bar('end') : ''}</span> `;
  }
  turn(null); if (!put) html += empty;
  if (text.open) html += `<button data-a="close">${T('اختصار')}</button>`;
  const words = toks.filter(t => typeof t === 'number');
  if (page && words.length) html = `<bdi class="when">${fmt(S.words[words[0]].s)}</bdi>` + html;
  box.dir = /[\u0590-\u08ff]/.test(words.slice(0, 60).map(i => S.words[i].w).join('')) || (!words.length && RTL) ? 'rtl' : 'ltr';
  box.classList.toggle('open', !!text.open);
  box.innerHTML = html; textNow = null; selShown = '';
  if (!fit || text.open || !box.clientHeight) return;
  if (box.scrollHeight > box.clientHeight + 6 && toks.length > 4) {
    if (page || text.after > 4) { toks.pop(); text.after--; }
    else if (text.before > 4 && !(toks[0] <= text.first)) { toks.shift(); text.before--; } else return;
    text.has = null; paintText(true);
  }
}
$('#join').onclick = e => {
  const b = e.target.closest('button'), w = e.target.closest('.jw');
  if (b) { text.open = b.dataset.a === 'open'; renderJoin(); draw(); return; }
  if (!w || picked || e.target.closest('.h')) return;
  const i = +w.dataset.i;
  if (e.shiftKey && S.cur) return void setEdge('start', gapBefore(i));
  if ((e.ctrlKey || e.metaKey) && S.cur) return void setEdge('end', gapAfter(i));
  playFrom(S.words[i].s - .05);
};
// The words of a range that is marked, on the wave or here, are marked in the text too.
let selShown = '';
function markSelection() {
  const key = S.sel ? S.sel.join() : ''; if (key === selShown) return;
  selShown = key; let last = null;
  for (const w of $$('#join .jw')) {
    const c = wordMid(S.words[+w.dataset.i]), on = !!S.sel && c >= S.sel[0] && c <= S.sel[1];
    w.classList.toggle('sel', on); w.classList.remove('selEnd'); if (on) last = w;
  }
  last?.classList.add('selEnd');
}
// Drag over the words to mark them, as on the wave; or pull an edge of the item over them.
// The page keeps its words until the mouse is let go.
let picked = false;                // the click that ends a marking is not a click on a word
{
  const box = $('#join');
  let press = null;                // the mouse is down on the text, and has not moved yet
  const inside = e => e.clientY - box.getBoundingClientRect().top + box.scrollTop;
  const wordNear = (e, spots) => {
    const y = inside(e); let best = null, far = Infinity;
    for (const s of spots) {
      const d = Math.abs(s.y - y) * 20 + Math.max(0, s.l - e.clientX, e.clientX - s.r);
      if (d < far) { far = d; best = s.i; }
    }
    return best;
  };
  box.onpointerdown = e => {
    picked = false; press = null;
    if (e.button || drag || !S.state || e.target.closest('button')) return;
    const h = S.cur && e.target.closest('.h');
    const top = box.getBoundingClientRect().top - box.scrollTop;
    const spots = $$('#join .jw').map(w => { const r = w.getBoundingClientRect(); return { i: +w.dataset.i, l: r.left, r: r.right, y: (r.top + r.bottom) / 2 - top }; });
    if (S.sel) { S.sel = null; draw(); }
    if (!h) { if (spots.length && !e.shiftKey && !e.ctrlKey && !e.metaKey) press = { x: e.clientX, y: e.clientY, spots, i: wordNear(e, spots) }; return; }
    e.preventDefault(); box.setPointerCapture(e.pointerId);
    drag = { text: true, edge: h.dataset.edge, x0: e.clientX, y0: e.clientY, moved: false, spots };
  };
  box.onpointermove = e => {
    if (press) {
      if (!(e.buttons & 1)) { press = null; return; }
      if (wordNear(e, press.spots) === press.i && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 12) return;
      drag = { text: true, words: press.i, spots: press.spots }; press = null; picked = true;
      box.setPointerCapture(e.pointerId);
    }
    if (!drag) { const w = e.target.closest('.jw'); if (pointAt(w ? +w.dataset.i : -1) && !run) drawWave(); return; }
    if (!drag.text) return;
    if (drag.words != null) {
      const r = box.getBoundingClientRect();
      if (e.clientY < r.top) box.scrollTop -= 12; else if (e.clientY > r.bottom) box.scrollTop += 12;     // the opened text
      const i = wordNear(e, drag.spots), a = Math.min(i, drag.words), b = Math.max(i, drag.words);
      S.sel = Object.assign([gapBefore(a), gapAfter(b)], { text: true });
      draw(); return;
    }
    if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 4) return;
    const it = S.cur, first = drag.edge === 'start', y = inside(e);
    if (!drag.moved) { snap(); drag.moved = true; if (run) stop(); box.classList.add('pulling'); }
    let best = null, far = Infinity;
    for (const s of drag.spots) {
      const x = (box.dir === 'rtl') === first ? s.r : s.l, d = Math.abs(s.y - y) * 20 + Math.abs(x - e.clientX);
      if (d < far) { far = d; best = s.i; }
    }
    if (best == null) return;
    const t = first ? gapBefore(best) : gapAfter(best);
    if (it[drag.edge] === t || (first ? t > it.end - .05 : t < it.start + .05)) return;
    it[drag.edge] = t;
    renderEdges(); paintText(false); box.querySelector(`.h[data-edge=${drag.edge}]`)?.classList.add('on');
    draw();
  };
  const done = heard => {
    const d = drag; press = null; box.classList.remove('pulling'); if (!d || !d.text) return;
    drag = null;
    if (d.words != null) {
      if (S.sel && (S.sel[0] < S.view[0] || S.sel[1] > S.view[1])) {      // the wave shows what is marked
        const [a, b] = S.sel, span = Math.max(S.view[1] - S.view[0], (b - a) * 1.3);
        setSpan((a + b - span) / 2, (a + b + span) / 2);
      }
      return draw();
    }
    if (!d.moved) return;
    const it = S.cur; touch(it);
    if (it[d.edge] < S.view[0] || it[d.edge] > S.view[1]) frameItem(it);
    changed(); if (heard) replay();
  };
  box.onpointerleave = () => { if (!drag && pointAt(-1) && !run) drawWave(); };
  box.onpointerup = () => done(true);
  box.onpointercancel = () => done(false);
}

/* ---------- audio ---------- */
function parseWav(buf) {
  const dv = new DataView(buf); let p = 12, sr = 16000, data = null;
  while (p < dv.byteLength - 8) {
    const id = String.fromCharCode(dv.getUint8(p), dv.getUint8(p + 1), dv.getUint8(p + 2), dv.getUint8(p + 3));
    const sz = dv.getUint32(p + 4, true);
    if (id === 'fmt ') sr = dv.getUint32(p + 12, true);
    if (id === 'data') { data = new Int16Array(buf, p + 8, Math.min(sz, dv.byteLength - p - 8) >> 1); break; }
    p += 8 + sz + (sz & 1);
  }
  if (!data || !data.length) throw new Error(T('لا صوت في هذا الموضع'));
  const f = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) f[i] = data[i] / 32768;
  return { sr, f };
}
// The waveform of the whole recording comes once. The sound comes in short tiles, only where it is played.
const TILE = 20, XF = 0.01;        // seconds in a tile; crossfade where one tile hands over to the next
const tiles = new Map();
const tileAt = t => Math.floor(t / TILE);
async function loadPeaks(fid) {
  const box = $('#loading');
  box.textContent = T('تحميل الصوت…'); box.classList.remove('hidden');
  try {
    const r = await fetch('/api/peaks/' + fid);
    if (!r.ok) throw new Error(say((await r.json().catch(() => ({}))).error) || r.statusText);
    const data = new Int8Array(await r.arrayBuffer());
    if (S.fid !== fid) return;
    S.peaks = data; box.classList.add('hidden'); draw();
  } catch (e) {
    if (S.fid !== fid) return;
    box.innerHTML = H('<span>تعذّر تحميل الصوت.</span> <button>أعد المحاولة</button>');
    box.title = e.message;
    box.querySelector('button').onclick = () => loadPeaks(fid);
  }
}
function clearAudio() {
  stop(); tiles.clear(); S.peaks = null;
  el.removeAttribute('src'); el.load();
}
function loadTile(k) {
  const have = tiles.get(k);
  if (have) { tiles.delete(k); tiles.set(k, have); return have; }     // keep the recently used ones
  const load = (async () => {
    const r = await fetch(`/api/clip/${S.fid}?from=${k * TILE}&to=${(k + 1) * TILE + 0.05}`);
    if (!r.ok) throw new Error(r.statusText);
    const { sr, f } = parseWav(await r.arrayBuffer());
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    const buffer = ctx.createBuffer(1, f.length, sr);
    buffer.copyToChannel(f, 0);
    return buffer;
  })();
  tiles.set(k, load);
  load.catch(() => { if (tiles.get(k) === load) tiles.delete(k); });
  if (tiles.size > 24) tiles.delete(tiles.keys().next().value);
  return load;
}

/* ---------- playback ---------- */
// rate 1  -> Web Audio (sample-accurate, fades at joins)
// rate >1 -> <audio> element with pitch preserved; joins are followed by a frame loop
const el = new Audio();
el.preload = 'auto'; el.preservesPitch = true; el.mozPreservesPitch = true; el.webkitPreservesPitch = true;
const SPEEDS = [1, 1.25, 1.5, 1.75, 2, 2.5];
let speed = SPEEDS.includes(+localGet('speed')) ? +localGet('speed') : 1;
let run = null;                    // what is playing: {segs, rate, fixed, label, line, sources, ...}
function stop() {
  if (!run) return;
  for (const s of run.sources) { try { s.onended = null; s.stop(); } catch { } }
  clearTimeout(run.timer); cancelAnimationFrame(run.frame);
  run = null;
  el.pause();
  $('#playingMode').textContent = '';
  setIcon('bPlay', 'play');
  if (S.fid) localSet('heard.' + S.fid, JSON.stringify(S.heard.map(r => r.map(t => Math.round(t)))));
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
function playSegments(segs, { rate = speed, fixed = false, label = '' } = {}) {
  stop();
  const D = total();
  segs = segs.map(([a, b]) => [clamp(a, 0, D), clamp(b, 0, D)]).filter(([a, b]) => b - a >= 0.02);
  if (!segs.length) return;
  const me = run = { segs, rate, fixed, label, line: [], sources: [], next: 0, at: null, idx: 0, frame: 0, timer: 0 };
  $('#playingMode').textContent = label;
  setIcon('bPlay', 'pause');
  const failed = e => { if (run === me) { stop(); draw(); toast(T('تعذّر التشغيل: ') + e.message, true); } };
  if (rate === 1) schedule(me).catch(failed);
  else {
    const src = '/api/audio/' + S.fid;
    if (el.getAttribute('src') !== src) el.src = src;
    el.playbackRate = rate;
    el.currentTime = segs[0][0];
    el.play().catch(failed);
  }
  me.frame = requestAnimationFrame(tick);
}
// Hand the pieces to the sound card a few seconds ahead, so that every join is exact.
async function schedule(me) {
  me.pieces = [];
  for (const [a, b] of me.segs) {
    for (let p = a; p < b - 1e-6;) {
      const q = Math.min(b, (tileAt(p + 1e-6) + 1) * TILE);
      me.pieces.push({ a: p, b: q, k: tileAt(p + 1e-6), opens: p === a, closes: q >= b });
      p = q;
    }
  }
  let soon = 0;                    // nothing starts before the first seconds are here, or the first join would wait
  const need = me.pieces.filter(p => { const take = soon < 10; soon += p.b - p.a; return take; });
  await Promise.all(need.slice(0, 20).map(p => loadTile(p.k)));
  if (run !== me) return;
  if (ctx.state === 'suspended') ctx.resume();
  const F = 0.012;
  while (me.next < me.pieces.length) {
    const p = me.pieces[me.next], buffer = await loadTile(p.k);
    if (run !== me) return;
    if (me.at == null || me.at < ctx.currentTime + 0.02) me.at = ctx.currentTime + 0.04;
    const src = ctx.createBufferSource(), g = ctx.createGain(), at = me.at, len = p.b - p.a;
    src.buffer = buffer; src.connect(g).connect(ctx.destination);
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(1, at + (p.opens ? F : XF));
    const tail = p.closes ? 0 : XF, fade = Math.min(F, len / 2);
    g.gain.setValueAtTime(1, at + len - (p.closes ? fade : 0));
    g.gain.linearRampToValueAtTime(0, at + len + tail);
    src.start(at, p.a - p.k * TILE, len + tail);
    me.line.push({ a: p.a, b: p.b, at });
    me.sources.push(src);
    me.at += len; me.next++;
    if (me.next === me.pieces.length) src.onended = () => ended(me);
    else {
      loadTile(me.pieces[me.next].k).catch(() => {});
      const ahead = me.at - ctx.currentTime;
      if (ahead > 8) await new Promise(r => { me.timer = setTimeout(r, (ahead - 6) * 1000); });
      if (run !== me) return;
      while (me.sources.length > 40) { me.sources.shift(); me.line.shift(); }
    }
  }
}
function ended(me) {
  if (run !== me) return;
  const last = me.segs.at(-1)[1];
  stop(); S.playhead = last; draw();
  if (me.fixed && $('#loop').getAttribute('aria-pressed') === 'true') playSeam();
}
function currentPlayTime() {
  if (!run) return null;
  if (run.rate !== 1) return el.currentTime;
  if (!run.line.length) return null;
  const now = ctx.currentTime;
  let piece = run.line[0];
  for (const p of run.line) if (now >= p.at) piece = p;
  return clamp(piece.a + (now - piece.at), piece.a, piece.b);
}
function tick() {
  if (!run) return;
  if (run.rate !== 1) {
    const seg = run.segs[run.idx];
    if ((!el.seeking && el.currentTime >= seg[1] - 0.01) || el.ended) {
      if (++run.idx >= run.segs.length) return ended(run);
      el.currentTime = run.segs[run.idx][0];
      if (el.paused) el.play().catch(() => { });
    }
  }
  const t = currentPlayTime();
  if (t != null && !drag) {
    const [a, b] = S.view, was = S.playhead;
    markHeard(was, t);
    S.playhead = t;
    // Follow the sound only while the cursor is on the screen, so that the reader can look elsewhere.
    if ((t > b || t < a) && was >= a && was <= b) S.view = [t - (b - a) * 0.12, t + (b - a) * 0.88];
    draw();
  }
  run.frame = requestAnimationFrame(tick);
}
function markHeard(a, b) {
  if (b <= a || b - a > 1) return;
  const r = S.heard.find(r => a >= r[0] - 1 && a <= r[1] + 1);
  if (r) r[1] = Math.max(r[1], b); else S.heard.push([a, b]);
  if (S.heard.length > 1) S.heard = mergedRanges(S.heard);
}
function setSpeed(r) {
  speed = r; localSet('speed', r);
  $('#bSpeed').textContent = r + '×';
  if (!run || run.fixed) return;
  if (run.rate !== 1 && r !== 1) { el.playbackRate = run.rate = r; return; }
  const t = currentPlayTime() ?? S.playhead, list = run.segs;      // the other engine goes on from here
  const i = Math.max(0, list.findIndex(([a, b]) => t >= a - .01 && t < b));
  playSegments([[t, list[i][1]], ...list.slice(i + 1)], { label: run.label });
}
function stepSpeed(d) {
  const i = SPEEDS.indexOf(speed);
  const r = SPEEDS[clamp((i < 0 ? 0 : i) + d, 0, SPEEDS.length - 1)];
  setSpeed(r); toast(T`السرعة ${r}×`, false, 900);
}
// Playback and export use the same set of approved intervals. The open cut counts too, before it is approved.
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
const cutsHeard = () => S.after ? mergedCuts(S.items.filter(i => isCut(i) || (i === S.cur && kindOf(i) === 'cut' && i.status !== 'kept'))) : [];
// A place chosen inside a cut is heard from there on; `skip` jumps over it instead.
function playFrom(t, skip = false) {
  if (!S.analysis) return;
  const D = total();
  t = clamp(t, 0, D); if (t > D - 0.1) t = 0;
  const cuts = cutsHeard().filter(([a, b]) => skip || !(t > a + 0.02 && t < b - 0.02));
  S.playhead = t;
  playSegments(trimPauses(keptSegments(t, D, cuts)), { label: (S.after ? T('بعد القص') : T('الأصل')) + ($('#skipPauses').checked ? T(' · سكتات مختصرة') : '') });
}
function togglePlay() { if (run) { stop(); draw(); } else playFrom(S.playhead); }
// Switch between the two versions, also while listening.
function setAfter(on) {
  if (S.after === on) return;
  const t = currentPlayTime(), playing = run;
  S.after = on;
  $$('#ab button').forEach(b => b.setAttribute('aria-pressed', String((b.dataset.v === 'after') === on)));
  if (S.cur) renderJoin(); else text = null;
  if (playing && playing.fixed && S.cur && t != null)
    playSegments(keptSegments(t, Math.min(total(), joinRange(S.cur).range[1] + +$('#context').value), cutsHeard()), { rate: 1, fixed: true, label: seamLabel() });
  else if (playing) playFrom(t ?? S.playhead, true);
  draw();
}
const seamLabel = () => S.after ? T('الوصلة بعد القص') : T('الأصل حول القص');
function playSeam() {
  const it = S.cur;
  if (!it || kindOf(it) !== 'cut') return;
  const { cuts, range: [start, end] } = joinRange(it), D = total(), context = +$('#context').value;
  let segs;
  if (!S.after) segs = [[start - context, end + context]];
  else {
    const left = keptSegments(0, start, cuts).reverse(), right = keptSegments(end, D, cuts);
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
    segs = [...(start > 0 ? take(left, true).reverse() : []), ...(end < D ? take(right, false) : [])];
  }
  if (!segs.length) return toast(T('لا يوجد صوت متبقٍّ حول الوصلة'));
  S.playhead = Math.max(0, segs[0][0]);
  playSegments(segs, { rate: 1, fixed: true, label: seamLabel() });
}
// After a decision or a moved edge: let the new join be heard at once.
function replay() {
  if ($('#replay').checked && S.after && S.cur && kindOf(S.cur) === 'cut' && S.cur.status !== 'kept' && !anyModal()) playSeam();
  else if (run && run.fixed) stop();
}
function playCut(edges = false) {
  const it = S.cur; if (!it) return;
  const n = +$('#context').value;
  const short = edges && it.end - it.start > 2 * n;
  S.playhead = it.start;
  playSegments(short ? [[it.start, it.start + n], [it.end - n, it.end]] : [[it.start, it.end]],
    { label: short ? T('طرفا المقطع') : T('المقطع نفسه') });
}

/* ---------- the whole recording, in rows like lines on a page ---------- */
const map = $('#map');
const MAP_L = 56, MAP_R = 14;      // the row's time on the left, a margin on the right
let mapH = 36, mapRoom = 200, mapBack = null;
// The strip and the close view share the height between them, so that nothing is left empty: the reader moves
// the border, or the wave takes what sounds need to be seen and the strip has the rest.
const WAVE_MIN = 130;
const LINE = 39;                   // height of a line of the text, as in style.css
let focused = false;
const sizeKey = name => (focused ? 'focus.' : '') + name;      // focus mode has sizes of its own
let mapPick = +localGet('stripHeight') || 0, textPick = +localGet('textHeight') || 0, openPick = 0;
let textLines = 3, textWide = 0;
function freeHeight(about = $('#about').offsetHeight) {
  return innerHeight - ['#top', '#stale', '#mapBar', '#mapGrip', '#textGrip', '#deck'].reduce((n, s) => n + $(s).offsetHeight, 0) -
    about;
}
// The most the text can have: the strip and the wave keep what they need to be of use.
const textMost = () => Math.max(LINE, freeHeight($('#about').offsetHeight - $('#join').offsetHeight) - WAVE_MIN - 48);
function fitSizes() {
  const about = $('#about'), usual = LINE * (parseInt(getComputedStyle(about).getPropertyValue('--lines')) || 3);
  const most = textMost(), lines = Math.floor(most / LINE) * LINE;
  const high = textPick ? Math.min(textPick, textPull ? most : lines) : usual;
  about.style.setProperty('--text-h', high + 'px');
  if (openPick) about.style.setProperty('--open-h', Math.min(openPick, most) + 'px'); else about.style.removeProperty('--open-h');
  const n = Math.max(1, Math.floor(high / LINE)), wide = about.clientWidth;
  if (n !== textLines || wide !== textWide) {      // other words fit now
    textLines = n; textWide = wide;
    if (!(drag && drag.text)) { if (S.cur) renderJoin(); else text = null; }
  }
  // More text takes from the wave first, and from the strip only when the wave has no more to give.
  const free = freeHeight(parseFloat(getComputedStyle(about).minHeight) - high + usual);
  mapRoom = Math.max(48, Math.min(mapPick || free - clamp(free * .4, WAVE_MIN, 260), freeHeight() - WAVE_MIN));
  draw();
}
function pickMap(px) { mapPick = Math.round(clamp(px, 48, Math.max(48, freeHeight() - WAVE_MIN))); fitSizes(); }
// The text follows the pointer while it is pulled, and settles on whole lines. Opened in full, it has a height of its own.
let textPull = false;
function pickText(px) {
  px = Math.round(clamp(px, LINE, textMost()));
  if ($('#join').classList.contains('open')) openPick = px; else textPick = px;
  fitSizes();
}
function settleText() { textPull = false; if (textPick) textPick = Math.max(1, Math.round(Math.min(textPick, textMost()) / LINE)) * LINE; fitSizes(); localSet(sizeKey('textHeight'), textPick); }
// A border that is pulled up and down, moved with the arrow keys, and set back by a double click.
function divider(bar, size, way, pick, keep, reset, step) {
  let from = null;
  bar.onpointerdown = e => { if (!e.button) { bar.setPointerCapture(e.pointerId); from = { y: e.clientY, h: size() }; } };
  bar.onpointermove = e => { if (from && (from.moved || e.clientY !== from.y)) { from.moved = true; pick(from.h + (e.clientY - from.y) * way); } };
  bar.onlostpointercapture = () => { if (from && from.moved) keep(); from = null; bar.blur(); };   // the arrow keys go back to the items
  bar.ondblclick = () => { reset(); fitSizes(); keep(); };
  bar.onkeydown = e => {
    if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault(); pick(size() + (e.key === 'ArrowDown' ? step : -step) * way); keep();
  };
}
divider($('#mapGrip'), () => map.clientHeight, 1, pickMap, () => localSet(sizeKey('stripHeight'), mapPick), () => { mapPick = 0; }, 16);
divider($('#textGrip'), () => $('#join').clientHeight, -1, px => { textPull = true; pickText(px); }, settleText, () => { textPick = openPick = 0; }, LINE);
function mapSize() {
  // Room for more rows first, then for taller ones.
  const W = map.clientWidth, D = total(), free = mapRoom;
  let n = clamp(Math.ceil(D / 1800), 2, 6);
  while (n < 8 && D / (n + 1) >= 300 && (n + 1) * 52 <= free) n++;
  while (n > 1 && free / n < 24) n--;
  mapH = clamp(Math.floor(free / n), 24, mapPick ? 200 : 76);
  return { W, n, w: W - MAP_L - MAP_R, per: total() / n };
}
function fitCanvas(c, W, H) {
  const dpr = window.devicePixelRatio || 1, w = Math.round(W * dpr), h = Math.round(H * dpr);
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return g;
}
function mapSound({ W, n, w, per }) {      // the still part: drawn once for a size and a theme
  const key = [S.fid, W, n, mapH, window.devicePixelRatio, P.wave].join();
  if (mapBack && mapBack.key === key) return mapBack;
  const c = document.createElement('canvas'), g = fitCanvas(c, W, n * mapH);
  const A = S.analysis, o = A.overview, step = A.overview_step, lo = A.floor_db, hi = A.speech_db + 8;
  g.font = '11px Consolas, monospace'; g.textBaseline = 'middle';
  for (let r = 0; r < n; r++) {
    const y = r * mapH;
    g.fillStyle = P.ovBg; g.fillRect(MAP_L, y + 2, w, mapH - 5);
    g.fillStyle = P.rulerText; g.fillText(fmt(r * per), 8, y + mapH / 2);
    g.fillStyle = P.ovBar;
    for (let x = 0; x < w; x += 2) {
      const i0 = Math.floor((r + x / w) * per / step), i1 = Math.max(i0 + 1, Math.floor((r + (x + 2) / w) * per / step));
      let sum = 0, m = -120, k = 0;
      for (let i = i0; i < i1 && i < o.length; i++) { sum += o[i]; k++; if (o[i] > m) m = o[i]; }
      if (!k) continue;
      const v = clamp(((sum / k + m) / 2 - lo) / (hi - lo), 0, 1), h = Math.max(1, v * (mapH - 12));
      g.fillRect(MAP_L + x, y + mapH / 2 - .5 - h / 2, 1.4, h);
    }
  }
  return mapBack = Object.assign(c, { key });
}
function drawMap() {
  if (!S.analysis || !map.clientWidth) return;
  const m = mapSize(), { W, n, w, per } = m, H = n * mapH;
  if (map.style.height !== H + 'px') map.style.height = H + 'px';
  const g = fitCanvas(map, W, H);
  g.clearRect(0, 0, W, H);
  g.drawImage(mapSound(m), 0, 0, W, H);
  // a range of time may run over several rows
  const each = (a, b, fn) => {
    for (let r = Math.floor(a / per); r <= Math.min(n - 1, Math.floor(b / per)); r++) {
      if (r < 0) continue;
      const x0 = MAP_L + Math.max(0, a / per - r) * w, x1 = MAP_L + Math.min(1, b / per - r) * w;
      fn(x0, r * mapH, Math.max(1, x1 - x0));
    }
  };
  g.fillStyle = P.wave; g.globalAlpha = .5;
  for (const [a, b] of S.heard) each(a, b, (x, y, l) => g.fillRect(x, y + mapH - 3, l, 2));
  g.globalAlpha = 1;
  for (const it of S.items) {
    if (!S.show[kindOf(it)]) continue;
    const col = itemColor(it);
    each(it.start, it.end, (x, y, l) => {
      l = Math.max(4, l); g.fillStyle = col;
      g.globalAlpha = .4; g.fillRect(x, y + 2, l, mapH - 5); g.globalAlpha = 1; g.fillRect(x, y + 2, l, 4);
      if (it === S.cur) { g.strokeStyle = P.ovFrame; g.lineWidth = 1.5; g.strokeRect(x - 2, y + 1.5, l + 4, mapH - 4); }
    });
  }
  if (S.sounds) {                  // only what no item covers: the rest is known already
    const listed = t => S.items.some(i => t >= i.start - 1 && t <= i.end + 1);
    for (const [a, b] of longPauses()) if (!listed((a + b) / 2)) each(a, b, (x, y, l) => { g.fillStyle = P.rulerText; g.globalAlpha = .55; g.fillRect(x, y + mapH - 9, Math.max(3, l), 3); g.globalAlpha = 1; });
    for (const ev of S.events || []) if (!listed((ev.start + ev.end) / 2)) each((ev.start + ev.end) / 2, (ev.start + ev.end) / 2, (x, y) => {
      g.fillStyle = EVCOL[ev.kind] || P.pend; g.beginPath(); g.arc(x, y + mapH - 9, 3, 0, 7); g.fill();
    });
  }
  g.fillStyle = P.ovFrame;
  for (const i of S.hits) each(S.words[i].s, S.words[i].s, (x, y) => g.fillRect(x, y + 2, 1.5, mapH - 5));
  each(Math.max(0, S.view[0]), Math.min(total() - .01, S.view[1]), (x, y, l) => {
    l = Math.max(6, l); g.strokeStyle = P.ovFrame; g.globalAlpha = .1; g.fillRect(x, y + 2, l, mapH - 5);
    g.globalAlpha = .75; g.lineWidth = 1; g.strokeRect(x + .5, y + 2.5, l - 1, mapH - 6); g.globalAlpha = 1;
  });
  each(S.playhead, S.playhead, (x, y) => { g.fillStyle = P.playhead; g.fillRect(x - 1, y, 2.5, mapH - 1); });
}
let pausesOf = null, pausesLong = [];
function longPauses() {            // three seconds of silence or more: a hint of something that was not listed
  if (pausesOf !== S.analysis) { pausesOf = S.analysis; pausesLong = S.analysis.pauses.filter(([a, b]) => b - a >= 3); }
  return pausesLong;
}
function mapPlace(e) {
  const { n, w, per } = mapSize(), r = map.getBoundingClientRect();
  const row = clamp(Math.floor((e.clientY - r.top) / mapH), 0, n - 1);
  const t = (row + clamp((e.clientX - r.left - MAP_L) / w, 0, .99999)) * per, px = per / w;
  const dist = i => Math.max(i.start - t, t - i.end, 0);
  const it = S.items.filter(i => S.show[kindOf(i)] && dist(i) <= 5 * px).sort((a, b) => dist(a) - dist(b))[0];
  const ev = S.sounds && (S.events || []).find(v => Math.abs((v.start + v.end) / 2 - t) <= 4 * px);
  return { t, it, ev, x: e.clientX - r.left, y: e.clientY - r.top, row };
}
let scrub = null;
map.addEventListener('pointerdown', e => {
  if (!S.state || e.button) return;
  map.setPointerCapture(e.pointerId);
  const { t, it, ev } = mapPlace(e), playing = !!run && !run.fixed;
  if (it) selectItem(it); else openPlace(ev ? Math.max(0, ev.start - 2) : t);
  scrub = { x: e.clientX, y: e.clientY, playing, moved: false, item: !!it };
});
map.addEventListener('pointermove', e => {
  if (!S.state) return;
  const { t, it, ev, x, y, row } = mapPlace(e);
  if (scrub && (scrub.moved || Math.hypot(e.clientX - scrub.x, e.clientY - scrub.y) > 5)) { scrub.moved = true; scrub.item = false; openPlace(t); }
  const tip = $('#mapTip'), i = wordAt(t), near = S.words[i] && S.words[i].s < t + 8;
  tip.innerHTML = `<b class="ltr">${fmt(t)}</b>` + (it ? ` · ${escapeHtml(nameOf(it) || '')}` : ev ? ` · ${escapeHtml(say(ev.kind))}` : '') +
    (near ? `<div dir="auto">${S.words.slice(Math.max(0, i - 3), i + 6).map(w => escapeHtml(w.w)).join(' ')}</div>` : '');
  tip.classList.remove('hidden');
  tip.style.left = clamp(x - tip.offsetWidth / 2, 4, map.clientWidth - tip.offsetWidth - 4) + 'px';
  tip.style.top = (row > 1 ? row * mapH - tip.offsetHeight - 2 : (row + 1) * mapH + 4) + 'px';
});
map.addEventListener('pointerup', () => { const s = scrub; scrub = null; if (s && s.playing && !s.item) playFrom(S.playhead); });
map.addEventListener('pointercancel', () => { scrub = null; });
map.addEventListener('pointerleave', () => $('#mapTip').classList.add('hidden'));

/* ---------- the close view ---------- */
const wave = $('#wave');
let drag = null, hoverT = null;
const RULER = 26, GRIP = 11;       // height of the time scale; width of an edge grip
let WORDS = 0;                     // height of the words: they show once each has room under its sound
function x2t(x) { const [a, b] = S.view; return a + x / wave.clientWidth * (b - a); }
function t2x(t) { const [a, b] = S.view; return (t - a) / (b - a) * wave.clientWidth; }
function setSpan(a, b) {
  const D = total(), span = clamp(b - a, Math.min(2, D), D), edge = span * .06;   // room for a grip at both ends
  a = clamp(a, -edge, Math.max(-edge, D + edge - span));
  S.view = [a, a + span];
}
function showAround(t, span) { setSpan(t - span * .35, t + span * .65); }
function frameItem(it) {
  const len = it.end - it.start, span = Math.max(len + Math.max(8, len * .5), Math.min(22, wave.clientWidth / 38));
  setSpan((it.start + it.end - span) / 2, (it.start + it.end + span) / 2);
}
function zoom(k, t = S.playhead) {
  const [a, b] = S.view; if (t < a || t > b) t = (a + b) / 2;
  const span = clamp((b - a) * k, Math.min(2, total()), total()), f = (t - a) / (b - a);
  setSpan(t - f * span, t + (1 - f) * span); draw();
}
function niceStep(span, px) {
  for (const s of [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800]) if (s / span * px >= 78) return s;
  return 3600;
}
const widths = new Map();
function drawWave() {
  if (!S.analysis) return;
  $('#clock').textContent = fmt(S.playhead, 1);
  followText(); markSelection();
  const W = wave.clientWidth, H = wave.clientHeight; if (!W || !H) return;
  const g = fitCanvas(wave, W, H), D = total();
  const [v0, v1] = S.view, span = v1 - v0, pps = W / span, it = S.cur;
  WORDS = pps < 95 ? 0 : 32;
  placeSelection();
  const top = RULER, h = H - RULER - WORDS, mid = top + h / 2, foot = H - WORDS;
  g.fillStyle = P.ovBg; g.fillRect(0, 0, W, H);
  g.fillStyle = P.pause;
  if (span < 900) for (const [a, b] of S.analysis.pauses) { if (b < v0) continue; if (a > v1) break; g.fillRect(t2x(a), top, Math.max(1, (b - a) * pps), h); }
  // items
  const seen = S.items.filter(i => S.show[kindOf(i)] && i.end >= v0 && i.start <= v1);
  for (const i of seen) {
    const x = t2x(i.start), l = Math.max(2, (i.end - i.start) * pps);
    g.fillStyle = kindOf(i) === 'cut' ? (i.status === 'kept' ? P.kept : P.handle) : itemColor(i);
    g.globalAlpha = i === it ? .17 : .1; g.fillRect(x, top, l, h); g.globalAlpha = 1;
    if (i !== it) { g.fillStyle = itemColor(i); g.fillRect(x, top, Math.max(4, l), 3); }
  }
  // sound
  const N = S.peaks ? S.peaks.length / 2 : 0, per = 200, wide = 1;
  for (let x = 0; x < W; x += wide) {
    const t = v0 + x / pps; if (t < 0 || t > D) continue;
    let lo = 0, hi = 0;
    if (N) {
      const i0 = Math.floor(t * per), i1 = Math.min(N, Math.max(i0 + 1, Math.floor((t + wide / pps) * per)));
      const by = Math.max(1, Math.floor((i1 - i0) / 60));
      for (let i = i0; i < i1; i += by) { const l = S.peaks[2 * i], u = S.peaks[2 * i + 1]; if (l < lo) lo = l; if (u > hi) hi = u; }
    }
    const i = it && t >= it.start && t <= it.end ? it : seen.find(o => t >= o.start && t <= o.end);
    g.fillStyle = !i ? P.wave : kindOf(i) === 'cut' ? (i.status === 'kept' ? P.waveKept : P.waveCut) : itemColor(i);
    const y0 = mid - hi / 127 * h * .47, y1 = mid - lo / 127 * h * .47;
    g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
  }
  // time scale and words
  g.fillStyle = P.rulerBg; g.fillRect(0, 0, W, top); g.fillRect(0, foot, W, WORDS);
  g.textAlign = 'center'; g.font = '11px Consolas, monospace'; g.fillStyle = P.rulerText;
  const step = niceStep(span, W);
  for (let t = Math.ceil(Math.max(0, v0) / step) * step; t <= Math.min(v1, D); t += step) {
    g.fillRect(t2x(t), top - 4, 1, 4); g.fillText(fmt(t, step < 1 ? 1 : 0), t2x(t), 15);
  }
  drawWords(g, W, foot, pps, seen);
  // the time the reviewer wrote
  if (it && it.raw && it.raw.start) {
    const x0 = t2x(it.approx[0]), x1 = t2x(it.approx[1]);
    g.strokeStyle = P.approx; g.setLineDash([5, 4]); g.lineWidth = 1;
    g.strokeRect(x0, top + 4, Math.max(2, x1 - x0), h - 8); g.setLineDash([]);
    if (x0 > -60 && x0 < W - 60 && Math.abs(it.start - it.approx[0]) > .3) { g.textAlign = 'left'; g.font = '11px "Segoe UI", sans-serif'; g.fillStyle = P.approxText; g.fillText(T('وقت القائمة'), x0 + 4, foot - 8); }
  }
  if (S.sounds) for (const ev of S.events || []) {
    if (ev.end < v0 || ev.start > v1) continue;
    const x = t2x(ev.start), col = EVCOL[ev.kind] || P.pend;
    g.fillStyle = col; g.fillRect(x, top, Math.max(2, (ev.end - ev.start) * pps), 3);
    g.textAlign = 'left'; g.font = '12px "Segoe UI", sans-serif'; g.fillText(say(ev.kind), Math.max(2, x + 3), top + 17);
  }
  if (it) {
    const x0 = t2x(it.start), x1 = t2x(it.end), a = Math.max(-2, x0), b = Math.min(W + 2, x1);
    const col = kindOf(it) !== 'cut' ? itemColor(it) : it.status === 'kept' ? P.kept : P.handle;
    g.fillStyle = col;
    if (b > a) { g.fillRect(a, top, b - a, 2); g.fillRect(a, foot - 2, b - a, 2); }
    for (const [x, left] of [[x0, true], [x1, false]]) {
      if (x < -GRIP || x > W + GRIP) continue;
      const gx = left ? x - GRIP : x;
      g.fillStyle = col; g.beginPath(); g.roundRect(gx, top, GRIP, h, left ? [4, 0, 0, 4] : [0, 4, 4, 0]); g.fill();
      g.fillStyle = '#fff'; g.fillRect(gx + GRIP / 2 - 1, mid - 11, 2, 22);
    }
    if (S.after && kindOf(it) === 'cut' && it.status !== 'kept' && b > a) {   // what is heard: the sound jumps over the cut
      g.strokeStyle = P.playhead; g.setLineDash([5, 4]); g.lineWidth = 2;
      g.beginPath(); g.moveTo(x0, top + h * .2); g.quadraticCurveTo((x0 + x1) / 2, top - h * .1, x1, top + h * .2); g.stroke(); g.setLineDash([]);
    }
  }
  if (S.sel) {
    const x0 = t2x(S.sel[0]), x1 = t2x(S.sel[1]);
    g.fillStyle = P.selFill; g.fillRect(x0, top, x1 - x0, h);
    g.fillStyle = P.sel; g.fillRect(x0, top, 1.5, h); g.fillRect(x1 - 1.5, top, 1.5, h);
  }
  if (pointed >= 0 && !drag && S.words[pointed]) {
    const w = S.words[pointed], x = t2x(w.s), l = Math.max(3, (w.e - w.s) * pps);
    g.fillStyle = P.now; g.globalAlpha = .22; g.fillRect(x, top, l, h); g.globalAlpha = 1;
    g.fillRect(x, foot - 3, l, 3);
  }
  if (hoverT != null && !drag) { g.fillStyle = P.hover; g.fillRect(t2x(hoverT), top, 1, h); }
  const px = t2x(S.playhead);
  if (px >= -6 && px <= W + 6) {
    g.fillStyle = P.playhead; g.fillRect(px - 1, 0, 2, foot);
    g.beginPath(); g.moveTo(px - 6, 0); g.lineTo(px + 6, 0); g.lineTo(px + 6, 7); g.lineTo(px, 13); g.lineTo(px - 6, 7); g.fill();
  }
  const a = Math.max(0, v0), b = Math.min(D, v1);
  $('#bTr').classList.toggle('hidden', b - a > 900 || transcribed(a, b) > (b - a) * .9 || !!(JOBS[S.fid] && !JOBS[S.fid].done));
}
// Near enough, each word is a box as long as its sound: the gaps between the boxes are silence.
let wordBoxes = [];
function drawWords(g, W, foot, pps, seen) {
  const [v0, v1] = S.view, it = S.cur;
  wordBoxes = []; if (!WORDS) return;
  g.textAlign = 'center'; g.font = '12px "Segoe UI", Tahoma, sans-serif';
  let at = Math.max(0, v0);        // the stretches that have no transcript yet
  for (const [a, b] of [...(S.transcript.windows || []), [total(), Infinity]].sort((p, q) => p[0] - q[0])) {
    if (a > at + .5 && at < v1) {
      const x0 = t2x(at), x1 = Math.min(W, t2x(Math.min(a, v1)));
      g.fillStyle = P.pause; g.fillRect(x0, foot, x1 - x0, WORDS);
      if (x1 - x0 > 70) { g.fillStyle = P.rulerText; g.fillText(T('غير مفرّغ'), (Math.max(0, x0) + x1) / 2, foot + WORDS / 2 + 4); }
    }
    at = Math.max(at, b); if (at > v1) break;
  }
  const font = n => `${n}px "Segoe UI", "Geeza Pro", Tahoma, sans-serif`;
  const width = w => { let m = widths.get(w.w); if (m == null) { g.font = font(15); m = g.measureText(w.w).width; widths.set(w.w, m); } return m; };
  for (let i = wordAt(v0); i < S.words.length && S.words[i].s < v1; i++) {
    const w = S.words[i], p = S.words[i - 1], n = S.words[i + 1], c = wordMid(w), a = t2x(w.s) + 1, b = Math.max(a + 3, t2x(w.e) - 1);
    const o = it && c >= it.start && c <= it.end ? it : seen.find(o => c >= o.start && c <= o.end), cut = o && kindOf(o) === 'cut' && o.status !== 'kept';
    const lit = i === pointed || S.playhead >= w.s && S.playhead <= w.e;
    g.fillStyle = lit ? P.now : cut ? P.cutText : o ? itemColor(o) : P.wave; g.globalAlpha = lit ? 1 : .17;
    g.beginPath(); g.roundRect(a, foot + 4, b - a, WORDS - 8, 5); g.fill(); g.globalAlpha = 1;
    wordBoxes.push({ i, a, b });
    // The writing may use half of the silence on each side. What still finds no room is read by pointing at it.
    const left = p ? Math.min(w.s, (p.e + w.s) / 2) : w.s - .2, right = n ? Math.max(w.e, (w.e + n.s) / 2) : w.e + .2;
    const room = 2 * Math.min(c - left, right - c) * pps, m = width(w), size = Math.min(15, 15 * room / m);
    if (size < 10.5) continue;
    g.font = font(size); g.fillStyle = lit ? '#fff' : cut ? P.cutText : P.text;
    g.fillText(w.w, (a + b) / 2, foot + WORDS / 2 + 5);
  }
}
function wordHit(x, y) {
  if (!WORDS || y < wave.clientHeight - WORDS) return -1;
  const box = wordBoxes.find(b => x >= b.a - 1 && x <= b.b + 1);
  return box ? box.i : -1;
}
function wordNearTime(t) {         // the word said at t, or the nearest one
  const i = wordAt(t), a = S.words[i - 1], b = S.words[i];
  return !b || a && t - a.e < b.s - t ? i - 1 : i;
}
// Pointing at the sound lights its word in the text, and pointing at a word lights its place on the wave.
let pointed = -1, pointedAt = null;
function pointAt(i) {
  if (i === pointed && (!pointedAt || pointedAt.isConnected)) return false;
  pointedAt?.classList.toggle('point', false);
  pointed = i; pointedAt = i < 0 ? null : $(`#join .jw[data-i="${i}"]`);
  pointedAt?.classList.add('point');
  return true;
}
// While an edge is pulled it holds on to the nearest place between two words; with Shift it moves freely.
function holdToWord(t) {
  let best = t, far = 7 / wave.clientWidth * (S.view[1] - S.view[0]);
  const k = wordAt(t);
  for (let i = Math.max(0, k - 2); i < Math.min(S.words.length, k + 3); i++) for (const x of [gapBefore(i), gapAfter(i)])
    if (Math.abs(x - t) < far) { best = x; far = Math.abs(x - t); }
  return best;
}
function hitHandle(x, y) {
  const it = S.cur; if (!it || y < RULER || y > wave.clientHeight - WORDS) return null;
  const a = x - t2x(it.start), b = x - t2x(it.end);
  if (b >= -4 && b <= GRIP + 4) return 'end';
  if (a >= -GRIP - 4 && a <= 4) return 'start';
  return null;
}
const wavePoint = e => { const r = wave.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
wave.addEventListener('pointerdown', e => {
  if (!S.state || e.button) return;
  wave.setPointerCapture(e.pointerId);
  const [x, y] = wavePoint(e), edge = hitHandle(x, y);
  if (edge) drag = { edge, off: x - t2x(S.cur[edge]), x0: x, x, moved: false };
  else if (y <= RULER) drag = { pan: true, x0: x, v: [...S.view] };
  else drag = { t: clamp(x2t(x), 0, total()), x0: x, x, y, moved: false, word: WORDS && S.words.length && y >= wave.clientHeight - WORDS ? wordNearTime(x2t(x)) : -1 };
  S.sel = null; placeSelection();
  if (!drag.pan) requestAnimationFrame(edgeScroll);
});
function dragTo(x) {
  drag.x = x;
  if (!drag.moved && Math.abs(x - drag.x0) <= 3) return;
  if (drag.pan) { const d = (x - drag.x0) / wave.clientWidth * (drag.v[1] - drag.v[0]); drag.moved = true; setSpan(drag.v[0] - d, drag.v[1] - d); }
  else if (drag.edge) {
    const it = S.cur;
    if (!drag.moved) { snap(); drag.moved = true; if (run) stop(); }
    const to = x2t(x - drag.off), t = clamp(+(drag.free ? to : holdToWord(to)).toFixed(2), 0, total());
    if (drag.edge === 'start') it.start = Math.min(t, +(it.end - .05).toFixed(2)); else it.end = Math.max(t, +(it.start + .05).toFixed(2));
    renderEdges(); renderJoin(); showTip(t2x(it[drag.edge]), it[drag.edge]);
  } else if (drag.word >= 0) {      // over the boxes: whole words, as in the text
    const i = wordNearTime(clamp(x2t(x), 0, total()));
    drag.moved = true; S.sel = [gapBefore(Math.min(i, drag.word)), gapAfter(Math.max(i, drag.word))];
  } else { drag.moved = true; const t = clamp(x2t(x), 0, total()); S.sel = [Math.min(t, drag.t), Math.max(t, drag.t)]; }
  draw();
}
// Dragging against the side of the view moves the recording along.
function edgeScroll() {
  if (!drag || drag.pan) return;
  const W = wave.clientWidth, over = drag.x < 14 ? drag.x - 14 : drag.x > W - 14 ? drag.x - W + 14 : 0;
  if (drag.moved && over) {
    const d = clamp(over / 60, -1, 1) * (S.view[1] - S.view[0]) * .02;
    setSpan(S.view[0] + d, S.view[1] + d); dragTo(drag.x);
  }
  requestAnimationFrame(edgeScroll);
}
function showTip(x, t, word = '') {
  const tip = $('#waveTip'); tip.innerHTML = `<bdi>${fmt(t, 2)}</bdi>${word ? ` <bdi class="said">${escapeHtml(word)}</bdi>` : ''}`; tip.classList.remove('hidden');
  tip.style.left = clamp(x + 12, 2, wave.clientWidth - tip.offsetWidth - 4) + 'px';
}
wave.addEventListener('pointermove', e => {
  if (!S.analysis) return;
  const [x, y] = wavePoint(e);
  if (drag) { drag.free = e.shiftKey; return dragTo(x); }
  hoverT = x2t(x);
  wave.style.cursor = y <= RULER ? 'grab' : hitHandle(x, y) ? 'ew-resize' : wordHit(x, y) >= 0 ? 'pointer' : 'text';
  const i = wordAt(hoverT), w = S.words[i], said = w && hoverT >= w.s && y > RULER;
  pointAt(said ? i : -1);
  showTip(x, clamp(hoverT, 0, total()), said ? w.w : '');
  if (!run) drawWave();
});
wave.addEventListener('pointerup', e => {
  const d = drag; drag = null; if (!d) return;
  if (d.edge) { if (d.moved) { touch(S.cur); changed(); replay(); } return; }
  if (d.pan) return;
  if (d.moved) { if (S.sel && S.sel[1] - S.sel[0] < .1) S.sel = null; draw(); return; }
  const i = wordHit(d.x0, d.y);
  if (i >= 0 && e.shiftKey) return void setEdge('start', gapBefore(i));
  if (i >= 0 && (e.ctrlKey || e.metaKey)) return void setEdge('end', gapAfter(i));
  if (i >= 0) return playFrom(S.words[i].s - .05);
  const over = S.items.filter(o => S.show[kindOf(o)] && d.t >= o.start && d.t <= o.end);
  if (over.length && !over.includes(S.cur)) { const v = S.view; selectItem(over[0]); S.view = v; }
  const playing = run && !run.fixed;
  S.playhead = d.t;
  if (playing) playFrom(d.t); else { stop(); draw(); }
});
wave.addEventListener('pointercancel', () => { const d = drag; drag = null; if (d && d.edge && d.moved) { touch(S.cur); changed(); } draw(); });
wave.addEventListener('dblclick', e => { const [x, y] = wavePoint(e); if (y > RULER && wordHit(x, y) < 0) playFrom(x2t(x)); });
wave.addEventListener('pointerleave', () => { if (drag) return; hoverT = null; pointAt(-1); $('#waveTip').classList.add('hidden'); drawWave(); });
wave.addEventListener('wheel', e => {
  e.preventDefault(); if (!S.analysis) return;
  const [a, b] = S.view, sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY);
  if (e.shiftKey || sideways) { const d = (sideways ? e.deltaX : e.deltaY) / 700 * (b - a); setSpan(a + d, b + d); draw(); }
  else zoom(Math.exp(e.deltaY / 420), x2t(wavePoint(e)[0]));
}, { passive: false });
wave.addEventListener('contextmenu', e => {
  if (!S.state) return;
  e.preventDefault();
  const [x, y] = wavePoint(e), m = $('#menu');
  m.dataset.t = clamp(x2t(x), 0, total()); m.dataset.i = wordHit(x, y);
  m.classList.remove('hidden');
  for (const b of m.querySelectorAll('[data-a=start], [data-a=end]')) b.classList.toggle('hidden', !S.cur);
  m.style.left = Math.min(e.clientX, innerWidth - 240) + 'px'; m.style.top = Math.min(e.clientY, innerHeight - 160) + 'px';
});
$('#menu').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const m = $('#menu'), t = +m.dataset.t, i = +m.dataset.i, before = i >= 0 ? gapBefore(i) : t, after = i >= 0 ? gapAfter(i) : t;
  m.classList.add('hidden');
  if (b.dataset.a === 'play') playFrom(before);
  if (b.dataset.a === 'start') setEdge('start', before);
  if (b.dataset.a === 'end') setEdge('end', after);
  if (b.dataset.a === 'new') openAdd(before, before + 5);
});
window.addEventListener('click', e => { if (!e.target.closest('#menu')) $('#menu').classList.add('hidden'); });
// What can be done with a marked range: over the wave, or right above the words when they were marked in the text.
function placeSelection() {
  listenButtons();
  const bar = $('#selection'), show = !!S.sel && !drag;
  bar.classList.toggle('hidden', !show); if (!show) return;
  const [a, b] = S.sel, it = S.cur, box = $('.waveBox'), high = bar.offsetHeight;
  $('#selTime').textContent = dur(b - a);
  $('#selFit').classList.toggle('hidden', !it || it.end <= a || it.start >= b);
  let x = t2x((a + b) / 2), y = box.offsetTop + box.offsetHeight - high - WORDS - 8;
  const words = S.sel.text ? $$('#join .jw.sel') : [];
  if (words.length) {
    const from = $('#editor').getBoundingClientRect(), p = words[0].getBoundingClientRect(), q = words.at(-1).getBoundingClientRect();
    x = (Math.abs(p.top - q.top) < 5 ? (Math.min(p.left, q.left) + Math.max(p.right, q.right)) / 2 : (p.left + p.right) / 2) - from.left;
    y = Math.max($('#about').offsetTop, p.top - from.top) - high - 5;
  }
  const half = bar.offsetWidth / 2 + 6;
  bar.style.left = clamp(x, half, Math.max(half, $('#editor').clientWidth - half)) + 'px';
  bar.style.top = y + 'px';
}
// The listening buttons keep their places; the one with nothing to play is faint and says why.
let listenKey = '';
function listenButtons() {
  const kind = S.cur ? kindOf(S.cur) : null, part = !!(S.cur || S.sel), key = kind + '|' + part;
  if (key === listenKey) return;
  listenKey = key;
  const set = (id, on, tip, why) => { const b = $(id); b.setAttribute('aria-disabled', String(!on)); b.title = on ? tip : why; };
  set('#bSeam', kind === 'cut', T('اسمع ما قبل القص وما بعده موصولين (F)'), kind === null ? T('لا وصلة هنا: لم تفتح بندًا') : kind ? T('لا وصلة هنا: الفائدة تبقى في التسجيل') : T('لا وصلة هنا: اجعل البند قصًّا أولًا (1)'));
  set('#bCut', part, T('اسمع ما بين الحدّين فقط (G)'), T('افتح بندًا أو حدّد كلامًا لتسمعه وحده'));
}
const hearJoin = () => $('#bSeam').getAttribute('aria-disabled') === 'true' ? toast($('#bSeam').title) : playSeam();
const hearPart = () => S.sel ? $('#selPlay').click() : S.cur ? playCut() : toast($('#bCut').title);
// The open item takes the marked range as its own.
$('#selFit').onclick = () => {
  const it = S.cur; if (!S.sel || !it) return;
  snap(); [it.start, it.end] = S.sel.map(t => +clamp(t, 0, total()).toFixed(2)); S.sel = null;
  touch(it); changed(); replay();
};
async function copySelection() {
  const [i, j] = wordsIn(...S.sel); if (i === j) return;
  toast(await copyText(range(i, j).map(k => S.words[k].w).join(' ')) ? T('نُسخ ✓') : T('تعذّر النسخ'));
}
$('#selCut').onclick = () => S.sel && newCut(...S.sel);
$('#selBen').onclick = () => S.sel && newCut(...S.sel, BENEFIT, BENEFIT);
$('#selEdit').onclick = () => S.sel && openAdd(...S.sel);
$('#selPlay').onclick = () => { if (S.sel) { S.playhead = S.sel[0]; playSegments([S.sel], { label: T('المقطع المحدد') }); } };
$('#selCancel').onclick = () => { S.sel = null; draw(); };

/* ---------- edits ---------- */
function gapBefore(i) { const w = S.words[i], p = S.words[i - 1]; return +(p ? Math.max(p.e, w.s - Math.min(.4, Math.max(0, w.s - p.e) / 2)) : Math.max(0, w.s - .15)).toFixed(2); }
function gapAfter(i) { const w = S.words[i], n = S.words[i + 1]; return +(n ? Math.min(Math.max(w.e, n.s), w.e + Math.min(.4, Math.max(0, n.s - w.e) / 2)) : Math.min(total(), w.e + .15)).toFixed(2); }
// The next place between two words, before or after t. Without words: the next pause.
function nextGap(t, dir) {
  const c = [], at = wordAt(t);
  for (let i = Math.max(0, at - 5); i < Math.min(S.words.length, at + 6); i++) c.push(gapBefore(i), gapAfter(i));
  if (!c.some(x => (x - t) * dir > .03 && Math.abs(x - t) < 3)) for (const [a, b] of S.analysis.pauses) { if (b < t - 4) continue; if (a > t + 4) break; c.push((a + b) / 2); }
  const next = c.filter(x => (x - t) * dir > .03).sort((a, b) => (a - b) * dir)[0];
  return next != null && Math.abs(next - t) < 4 ? next : t + dir * .5;
}
function setEdge(edge, t) {
  const it = S.cur; if (!it) return false;
  t = +clamp(t, 0, total()).toFixed(2);
  if (edge === 'start' ? t > it.end - .05 : t < it.start + .05) {
    toast(edge === 'start' ? T('البداية لا تكون بعد النهاية. حرّك النهاية أولًا.') : T('النهاية لا تكون قبل البداية. حرّك البداية أولًا.'), true);
    return false;
  }
  if (it[edge] === t) return false;
  snap(); it[edge] = t; touch(it);
  if (t < S.view[0] || t > S.view[1]) frameItem(it);
  changed(); replay();
  return true;
}
const nudge = (edge, dir, fine) => { if (S.cur) setEdge(edge, fine ? S.cur[edge] + dir * .1 : nextGap(S.cur[edge], dir)); };

/* ---------- undo (Ctrl+Z) and redo (Ctrl+Shift+Z, Ctrl+Y) ---------- */
const undoStack = [], redoStack = [];
let redoFrom = null;               // the items as the last undo or redo left them: after any other change there is nothing to redo
const itemsNow = () => JSON.stringify(S.items, (k, v) => k.startsWith('_') ? undefined : v);
const canRedo = () => redoStack.length > 0 && itemsNow() === redoFrom;
function snap() {
  if (!S.state) return;
  const j = itemsNow();
  if (undoStack.at(-1)?.json !== j) undoStack.push({ json: j, id: S.cur?.id });
  if (undoStack.length > 200) undoStack.shift();
}
function undo() {
  const now = S.state ? itemsNow() : '';
  while (undoStack.at(-1)?.json === now) undoStack.pop();      // a note that was opened and not changed is no step
  if (!undoStack.length) { historyButtons(); return toast(T('لا يوجد ما يُتراجع عنه')); }
  if (now !== redoFrom) redoStack.length = 0;
  const { json, id } = undoStack.pop();
  redoStack.push({ json: now, id });
  putBack(json, id);
  toast(T('تم التراجع'));
}
function redo() {
  if (!S.state || !canRedo()) return toast(T('لا يوجد ما يُعاد'));
  const { json, id } = redoStack.pop(), was = new Map(JSON.parse(itemsNow()).map(i => [i.id, JSON.stringify(i)]));
  undoStack.push({ json: itemsNow(), id });
  // Show what has changed: the item that was decided or moved, or the one that is added again.
  const changedNow = JSON.parse(json).filter(i => was.get(i.id) !== JSON.stringify(i));
  putBack(json, changedNow.some(i => i.id === id) || !changedNow.length ? id : changedNow[0].id);
  toast(T('أُعيد التعديل'));
}
function putBack(json, id) {
  S.items = S.state.items = JSON.parse(json); redoFrom = json;
  const it = S.items.find(i => i.id === id) || null;
  stop(); S.cur = S.sel = null;
  if (it) { S.cur = it; S.playhead = Math.max(0, it.start - 3); frameItem(it); showKind(kindOf(it)); }
  renderEmpty(); changed(); markRow();
}
function historyButtons() {
  $('#dUndo').setAttribute('aria-disabled', String(!undoStack.length));
  $('#dRedo').setAttribute('aria-disabled', String(!S.state || !canRedo()));
}
function touch(it) {
  if (!it) return;
  if (it.status === 'pending' && it.action !== 'decide' && kindOf(it) === 'cut') it.status = 'proposed';
  it.edited = it.placed = true;
  // the range that is transcribed and shown to an assistant grows with the item
  const [a, b] = it.window || [it.start, it.end];
  it.window = [Math.max(0, Math.min(a, it.start - 20)), Math.min(total(), Math.max(b, it.end + 20))];
}
function setEdgeAtPlayhead(edge) { setEdge(edge, S.playhead); }
function snapEdges() {
  const it = S.cur; if (!it) return;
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
  const start = it.start > .5 ? Math.max(0, near(it.start, 'start')) : it.start;
  const end = it.end < S.state.duration - .5 ? Math.min(total(), near(it.end, 'end')) : it.end;
  if (end - start < .05 || (it.start === start && it.end === end)) return toast(T('لا توجد سكتة مناسبة أقرب'));
  snap(); it.start = start; it.end = end;
  touch(it); changed(); replay(); toast(T('أُلصق الحدّان بأقرب سكتة'));
}
function decide(status, next = true) {
  const it = S.cur; if (!it || drag) return;
  const k = kindOf(it);
  if (k === '' && status !== 'pending') return toast(T('افرز البند أولًا: قص (1) أو فائدة (2)'));
  if (k === 'benefit') { if (status === 'kept') return; if (status === 'approved') status = 'kept'; }
  const vis = visibleItems();
  snap();
  stop();
  it.status = status; it.edited = true;
  changed();
  if (!next) return;
  const nxt = nextOpen(vis, it);
  if (nxt) selectItem(nxt, $('#replay').checked && S.after); else finishQueue();
}
// 1 and 2 say what something is. When that is already so, they approve it: 1 1 sorts an item and cuts it.
function choose(kind) {
  if (S.sel) return kind === 'cut' ? newCut(...S.sel) : newCut(...S.sel, BENEFIT, BENEFIT);
  if (!S.cur) return;
  if (kindOf(S.cur) === kind) decide('approved'); else sortCur(kind);
}
function step(d) {
  const vis = visibleItems(); if (!vis.length) return;
  const i = vis.indexOf(S.cur), t = S.cur ? S.cur.start : S.playhead;
  const n = i >= 0 ? vis[clamp(i + d, 0, vis.length - 1)] : d > 0 ? vis.find(x => x.start > t) : [...vis].reverse().find(x => x.start < t);
  if (n && n !== S.cur) selectItem(n);
}
function newCut(a, b, label = 'قص مضاف', category = 'أخرى', approved = false) {
  if (!S.state) return;
  snap();
  const D = total();
  a = clamp(a, 0, D); b = clamp(b, a + 0.05, D);
  const it = {
    id: `m${Date.now().toString(36)}`, n: '', label, category, action: 'cut', note_list: '',
    raw: {}, approx: [a, b], point: false, start: +a.toFixed(2), end: +Math.min(b, S.state.duration).toFixed(2),
    status: approved ? 'approved' : 'proposed', confidence: 'none', reason: 'أضيف يدويًا من الواجهة.', source: 'manual', note: '',
    window: [Math.max(0, a - 60), Math.min(D, b + 60)], edited: true,
  };
  it.kind = 'cut';
  if (category === BENEFIT) setKind(it, 'benefit');
  S.items.push(it); S.items.sort((p, q) => p.start - q.start);
  S.show[kindOf(it)] = true; $('#queueSearch').value = ''; findHits();
  const view = S.view, near = a >= view[0] && b <= view[1];
  S.cur = it; changed(); selectItem(it, !approved && $('#replay').checked && S.after);
  if (near) { S.view = view; draw(); }      // it was marked on the wave: nothing should jump
  toast(kindOf(it) === 'benefit' ? T('أُضيفت فائدة. حدّد مداها.') : approved ? T('اعتُمد القص') : T('أُضيف مقترح. استمع للوصلة قبل اعتماده.'));
}
function parseT(s) {
  s = String(s || '').trim().replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[٫,]/g, '.');
  if (!/^\d+(:\d+){0,2}(\.\d+)?$/.test(s)) return null;
  return s.split(':').reduce((t, x) => t * 60 + parseFloat(x), 0);
}
function openAdd(a, b) {
  if (!S.state || !S.analysis) return toast(T('جهّز الملف أولًا'), true);
  stop();
  const has = a != null;
  $('#aStart').value = has ? fmt(a, 2) : ''; $('#aEnd').value = has ? fmt(b, 2) : '';
  $('#aLabel').value = ''; $('#aErr').textContent = '';
  $('#aCat').value = CFG.categories.includes('أخرى') ? 'أخرى' : CFG.categories.find(c => c !== BENEFIT);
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
  if (a == null) return err(T('وقت البداية غير مفهوم. مثال: 1:23:45 أو 23:45.5'));
  if (b == null) return err(T('وقت النهاية غير مفهوم.'));
  if (b <= a) return err(T('النهاية يجب أن تكون بعد البداية.'));
  if (a >= D) return err(T`البداية بعد نهاية التسجيل (${fmt(D)}).`);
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
$('#btnAdd').onclick = () => S.sel ? openAdd(...S.sel) : openAdd(S.playhead, S.playhead + 5);
/* ---------- background jobs ---------- */
let JOBS = {};
const KIND = { render: T('التصدير'), prepare: T('التجهيز'), transcribe: T('التفريغ'), assist: T('عمل المساعد'), export: T('إنشاء الحزمة'), import: T('استيراد الحزمة') };
const EVCOL = { 'ضحك': '#f2b544', 'عطاس': '#ff6b9a', 'سعال': '#c58cff', 'تصفيق': '#3ccf8e' };
async function startJob(kind, body, fid = S.fid) {
  if (!fid) return;
  try {
    if (fid === S.fid) await flushSave();
    await api(`/api/${kind}/${fid}`, body || {});
    JOBS[fid] = { kind, pct: 0, msg: T('في الانتظار…'), done: false, queued: true };
    toast(kind === 'render' ? T('بدأ التصدير…') : T('أُضيف إلى قائمة العمل. يمكنك متابعة العمل على ملفات أخرى.'));
    pollJobs(true);
  } catch (e) {
    if (/conflict/i.test(e.message)) {
      const j = JOBS[fid] || {};
      toast(T`${KIND[j.kind] || T('عمل آخر')} جارٍ الآن لهذا الملف. انتظر حتى ينتهي.`, false, 5000);
      pollJobs(true);
    } else toast(T('تعذّر البدء: ') + e.message, true);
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
          catch (e) { toast(T('تعذّر تحديث عرض النتائج. ') + e.message, true); }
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
    if (j.error !== 'أُلغي') toast(T`فشل ${KIND[j.kind] || T('العمل')} في «${j.name}»: ${say(j.error).split('\n').pop()}`, true, 9000);
    if (j.kind === 'assist' && fid === S.fid) await reloadData();   // the replies that came before it stopped
    return;
  }
  if (j.kind === 'export') {
    const file = JSON.parse(j.result).file;
    toast(T`الحزمة جاهزة للإرسال: ${file.split(/[\\/]/).pop()}`, false, 8000);
    api('/api/open', { path: file.replace(/[\\/][^\\/]*$/, '') });
    return;
  }
  if (j.kind === 'import') {
    if (S.fid) await reloadData();
    showImported(JSON.parse(j.result).files);
    return;
  }
  if (j.kind === 'render') {
    toast(T`تم التصدير: ${(j.result || '').split(/[\\/]/).pop()}`, false, 7000);
    api('/api/open', { id: fid, what: 'output' });
    return;
  }
  if (j.kind === 'assist') {
    if (fid === S.fid) await reloadData();
    const r = JSON.parse(j.result || '{}');
    toast(T`${fid === S.fid ? '' : T`«${j.name}»: `}حدّد ${r.who || T('المساعد')} ${r.applied || 0} بندًا` + (r.not_found ? T` · لم يجد ${r.not_found}` : '') +
      (r.decided ? T` · تُرك ${r.decided} حسمتَها أثناء عمله` : '') + (r.failed ? T` · تعذّر ${r.failed}` : '') + T('. راجعها واحدًا واحدًا.'), false, 9000);
    return;
  }
  if (fid === S.fid) { toast(T('اكتمل ') + (KIND[j.kind] || T('العمل'))); await reloadData(); }
  else toast(T`اكتمل ${KIND[j.kind] || T('العمل')}: ${j.name}`);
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
  const who = fid === S.fid ? '' : T`«${j.name}»: `;
  box.querySelector('span').textContent = (j.error ? T('خطأ: ') + say(j.error).split('\n').pop() : who + say(j.msg)) + (waiting ? T` · ${waiting} في الانتظار` : '');
  box.title = (j.log || []).map(say).join('\n');
  $('#jobCancel').classList.toggle('hidden', !!j.done);
}
$('#jobCancel').onclick = async () => {
  const fid = $('#job').dataset.fid; if (!fid) return;
  const j = JOBS[fid];
  if (!confirm(T`إلغاء ${KIND[j.kind] || T('العمل')} في «${j.name}»؟ ${{ assist: T('ما حدّده حتى الآن يبقى محفوظًا.'), export: '', import: T('ما استُورد حتى الآن يبقى.') }[j.kind] ?? T('ما فُرّغ حتى الآن يبقى محفوظًا.')}`)) return;
  await api('/api/cancel/' + fid, {}); pollJobs(true);
};
async function reloadData() {
  const fid = S.fid;
  await flushSave();
  const version = revision;
  const d = await api('/api/file/' + fid);
  if (fid !== S.fid) return;
  if (revision !== version) return reloadData();
  S.analysis = d.analysis; setTranscript(d.transcript); S.events = d.events || []; S.listState = d.state ? d.state.list : null;
  if (!S.state || !d.state) { const id = S.fid; S.fid = null; await openFile(id); return; }
  const curId = S.cur && S.cur.id;
  undoStack.length = 0;
  S.state = d.state; S.state.duration = d.analysis.duration; S.items = S.state.items;
  S.cur = S.items.find(i => i.id === curId) || null;
  if (!S.cur && curId) stop();
  renderEmpty(); renderTabs(); renderList(); renderStats(); renderHead(); markRow(); draw();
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
  $('#lNote').textContent = d.list.source ? T`قُرئت من ${d.list.source}` : '';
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
  tb.innerHTML = H`<thead><tr><th>#</th><th>الوقت</th>${conv ? H('<th>بعد التحويل</th>') : ''}<th>الوصف</th><th>النوع</th></tr></thead><tbody></tbody>`;
  LD.rows = r.rows.filter(x => x.id);
  for (const x of LD.rows) if (!(x.id in LD.kinds)) LD.kinds[x.id] = x.kind;   // not sorted by anyone yet: the guess
  LD.sel = clamp(LD.sel, 0, Math.max(0, LD.rows.length - 1));
  for (const x of r.rows) {
    const tr = document.createElement('tr');
    if (x.problem) tr.className = 'bad';
    const t = x.start_txt + (x.end_txt ? ' – ' + x.end_txt : '') + (x.time_ref === 'remaining' ? ' ⟲' : '');
    tr.innerHTML = `<td>${x.n}</td><td class="ltr"></td>${conv ? `<td class="ltr">${x.resolved ? fmt(x.resolved[0]) + (x.end != null ? ' – ' + fmt(x.resolved[1]) : '') : ''}</td>` : ''}<td class="lb"></td>` +
      `<td class="kind">${x.id ? H('<button data-k="cut" title="1">قص</button><button data-k="benefit" title="2">فائدة</button>') : ''}</td>`;
    tr.children[1].textContent = t;
    tr.querySelector('.lb').textContent = x.label + (x.problem ? ` ⚠ ${say(x.problem)}` : '');
    if (x.id) { tr.dataset.id = x.id; x._tr = tr; }
    tb.tBodies[0].appendChild(tr);
  }
  paintKinds();
  const bad = r.rows.filter(x => x.problem).length;
  $('#lSummary').innerHTML = H`<b>${r.rows.length}</b> بندًا` + (bad ? H` · <span class="errc">${bad} فيها مشكلة ولن تُضاف</span>` : '') +
    (r.ignored.length ? H` · ${r.ignored.length} سطرًا بلا وقت تُجوهل <details class="ign"><summary>عرضها</summary>${r.ignored.map(x => `<div>${escapeHtml(x.line)}</div>`).join('')}</details>` : '') +
    (!LD.duration ? H('<div>المدة غير معروفة قبل التجهيز، فلا يمكن فحص الأوقات أو تحويل الوقت المتبقي بعد.</div>') : '') +
    (r.rows.length ? H('<div>⟲ = من الوقت المتبقي</div>') : '');
}
// Sorting in the list dialog: a click, or W/S (↑/↓) and 1/2 when the cursor is not in the text.
function paintKinds() {
  const n = { cut: 0, benefit: 0, '': 0 };
  LD.rows.forEach((x, i) => {
    const k = LD.kinds[x.id] ?? ''; n[k]++;
    x._tr.classList.toggle('unsorted', k === ''); x._tr.classList.toggle('cur', i === LD.sel);
    x._tr.querySelectorAll('.kind button').forEach(b => b.classList.toggle('on', b.dataset.k === k));
  });
  const bar = $('#lSort');
  bar.classList.toggle('hidden', !LD.rows.length);
  bar.innerHTML = H`<span>${n.cut} قص · ${n.benefit} فائدة` + (n[''] ? H` · <b style="color:var(--pend)">${n['']} لم يُفرز</b>` : T(' · فُرزت كلها ✓')) + `</span><span class="grow"></span>` +
    (n[''] ? H('<button class="sm" data-all="cut">الباقي كله قص</button><button class="sm" data-all="benefit">الباقي كله فوائد</button>') : '') +
    H('<span class="hint">W / S ثم 1 قص · 2 فائدة</span>');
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
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.matches('textarea, input, select') || !LD.rows.length) return;
  const down = () => { LD.sel = Math.min(LD.sel + 1, LD.rows.length - 1); }, up = () => { LD.sel = Math.max(LD.sel - 1, 0); };
  const m = { ArrowDown: down, KeyS: down, ArrowUp: up, KeyW: up,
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
    toast(r.queued ? T('حُفظت القائمة، وأُضيف الملف إلى قائمة العمل للتجهيز والتفريغ.') : T('حُفظت القائمة.'), false, 4500);
    if (r.queued) JOBS[fid] = { kind: 'prepare', done: false, queued: true, pct: 0, msg: T('في الانتظار…') };
    if (fid === S.fid) { const id = S.fid; S.fid = null; await openFile(id); }
    else if (document.body.dataset.view === 'home') loadLibrary();
    pollJobs(true);
  } catch (e) { toast(T('تعذّر الحفظ: ') + e.message, true); }
};

/* AI assistant: copy out, paste back */
async function openAssist() {
  if (!S.state || !S.items.length) return toast(T('لا بنود في هذا الملف بعد'), true);
  if (!await ensureSaved()) return;
  openModal('#assistDlg');
  $('#asReport').textContent = '';
  await buildAssist();
}
const isUndecided = i => (i.status === 'proposed' || i.status === 'pending') && !i.edited;
const forAssistant = i => isUndecided(i) && !(i.source === 'auto' && i.category === 'سكتة');   // as in autoassist.py
let runIds = [];
const MODEL_NOTE = { sonnet: T('Sonnet من Claude، سريع'), opus: T('Opus من Claude، ويلتقط أكثر مما فات المراجِع'), astra: T('Astra من ChatGPT، سريع ويلتقط بعض ما فات المراجِع'), helium: T('Helium من Gemini، قريب من Opus وأبطأ منه') };
function noteAssist() {
  const m = $('#asModel input:checked');
  $('#asRunNote').textContent = !m ? T('يحتاج هذا أداة Claude Code أو Codex (أداة ChatGPT) أو Antigravity CLI (أداة Gemini) مثبّتة على جهازك ومسجَّلة الدخول. وبدونها استعمل النسخ واللصق.') :
    !runIds.length ? T('لا بنود مفتوحة بهذا الاختيار: ما حسمتَه أو عدّلتَه لا يغيّره المساعد، والسكتات يقيسها البرنامج من الصوت.') :
    T`${runIds.length === 1 ? T('بند واحد') : runIds.length + T(' بندًا')} · ${MODEL_NOTE[m.value]}. يُحسب من حدود اشتراكك، ولا يغيّر ما حسمتَه أو عدّلتَه، ويمكنك مواصلة المراجعة أثناء عمله.`;
}
$('#asModel').onchange = e => {      // remembered for the next file too
  CFG.settings.assist_model = e.target.value;
  noteAssist();
  api('/api/settings', { assist_model: e.target.value }).catch(() => {});
};
async function buildAssist() {
  const which = $('#asWhich').value;
  runIds = (which === 'cur' ? (S.cur ? [S.cur] : []) : S.items).filter(forAssistant).map(i => i.id);
  $('#asRun').disabled = true; $('#asRunNote').textContent = '';
  const ids = which === 'all' ? null : which === 'cur' ? (S.cur ? [S.cur.id] : []) :
    S.items.filter(isUndecided).map(i => i.id);
  const box = $('#asBatches');
  if (ids && !ids.length) { $('#asRunNote').textContent = T('لا بنود بهذا الاختيار.'); box.innerHTML = H('<div class="hint">لا بنود بهذا الاختيار.</div>'); $('#asSkipped').textContent = ''; return; }
  box.innerHTML = H('<div class="hint">تحضير…</div>');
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
    d.innerHTML = H`<span>${r.batches.length > 1 ? T`الدفعة ${k + 1} من ${r.batches.length}` : T('النص كاملًا')} · ${b.ids.length} بندًا · ${Math.round(b.text.length / 1000)} ألف حرف</span><button class="primary sm">نسخ</button>`;
    d.querySelector('button').onclick = async e => { if (await copyText(b.text)) { e.target.textContent = T('نُسخ ✓'); d.classList.add('copied'); } else toast(T('تعذّر النسخ'), true); };
    box.appendChild(d);
  });
  if (r.batches.length > 1) box.insertAdjacentHTML('beforeend', H('<div class="hint">أرسل كل دفعة في محادثة مستقلة (أو في المحادثة نفسها واحدة بعد الأخرى)، والصق الردود كلها في الخانة المقابلة.</div>'));
  $('#asSkipped').textContent = r.skipped.length ? T`${r.skipped.length} بندًا لم تُفرَّغ نوافذها بعد فلم تُضمَّن هنا. زر تحديد الحدود يفرّغها أولًا، أو جهّز الملف مرة أخرى.` : '';
}
$('#asWhich').onchange = buildAssist;
$('#asRun').onclick = () => { closeModal($('#assistDlg')); startJob('assist', { ids: runIds, who: $('#asModel input:checked').value }); };
$('#asApply').onclick = async () => {
  const text = $('#asReply').value.trim(); if (!text) return toast(T('الصق رد المساعد أولًا'), true);
  try {
    const r = await api('/api/assist-import/' + S.fid, { text, force: $('#asForce').checked });
    const p = r.report;
    $('#asReport').innerHTML = H`طُبّق على <b>${p.applied.length}</b>` + (p.not_found.length ? T` · لم يجد ${p.not_found.length}` : '') +
      (p.skipped_edited.length ? T` · تُرك ${p.skipped_edited.length} عدّلتَه بنفسك` : '') + (p.errors.length ? H` · <span class="errc" title="${escapeHtml(p.errors.join('\n'))}">${p.errors.length} أخطاء</span>` : '');
    undoStack.length = 0;
    S.state = r.state; S.state.duration = S.analysis.duration; S.items = S.state.items;
    S.cur = null; renderTabs(); renderList(); renderStats(); renderEmpty(); draw();
    const first = S.items.find(i => p.applied.includes(i.id)) || S.items[0];
    if (first) selectItem(first);
    $('#asReply').value = '';
    toast(T`طُبّقت مقترحات المساعد على ${p.applied.length} بندًا. راجعها واحدًا واحدًا.`, false, 5000);
  } catch (e) { $('#asReport').innerHTML = `<span class="errc">${escapeHtml(e.message)}</span>`; }
};

/* settings */
async function loadConfig() {
  const r = await api('/api/settings');
  CFG.settings = r.settings; CFG.models = r.models; CFG.categories = r.categories; CFG.version = r.version;
  $('#stale').classList.toggle('hidden', r.stale === false);   // a program from before this check sends nothing
  $('#aCat').innerHTML = CFG.categories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(say(c))}</option>`).join('');
  $('#sModel').innerHTML = CFG.models.map(m => `<option>${m}</option>`).join('');
}
function openSettings() {
  const s = CFG.settings;
  $('#sLang').value = s.language ?? 'ar'; $('#sModel').value = s.whisper_model; $('#sThreads').value = s.cpu_threads;
  $('#sPad').value = s.window_pad; $('#sFormat').value = s.output_format; $('#sBitrate').value = s.output_bitrate;
  $('#sOut').value = s.output_dir || ''; $('#sBatch').value = s.assist_batch_chars; $('#sFfmpeg').value = s.ffmpeg || '';
  $('#sSil').value = s.suggest_silence; $('#sLoud').checked = !!s.suggest_loud; $('#sBenefits').checked = !!s.export_benefits;
  $('#sMarkers').checked = !!s.export_markers; $('#sUpdates').checked = !!s.check_updates; $('#sEvents').checked = !!s.detect_events;
  $('#sVer').textContent = T('الإصدار ') + (CFG.version || '');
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
  CFG.settings = r.settings; closeModal($('#settingsDlg')); toast(T('حُفظت الإعدادات'));
};

/* folders */
async function addFolder(path) {
  $('#fErr').textContent = '';
  try {
    if (!path) toast(T('اختر المجلد من النافذة التي فُتحت (قد تكون خلف المتصفح)…'), false, 5000);
    const r = await api('/api/library/add', { path });
    if (!r.ok) return;
    closeModal($('#folderDlg')); await loadLibrary(); toast(T('أُضيف المجلد'));
  } catch (e) { $('#fErr').textContent = e.message; }
}
$('#btnAddFolder').onclick = () => { $('#fPath').value = ''; $('#fErr').textContent = ''; openModal('#folderDlg'); };
$('#fPick').onclick = () => addFolder('');
$('#fAdd').onclick = () => { const p = $('#fPath').value.trim(); if (p) addFolder(p); };
$('#fPath').addEventListener('keydown', e => { if (e.key === 'Enter') $('#fAdd').click(); });
$('#btnPrepAll').onclick = async () => {
  const ids = LIB.flatMap(f => f.files).filter(x => x.has_list && !x.prepared && !(JOBS[x.id] && !JOBS[x.id].done)).map(x => x.id);
  if (!ids.length) return;
  if (!confirm(T`تجهيز ${ids.length} ملفًا بالترتيب؟ قد يستغرق ذلك وقتًا طويلًا، ويمكنك مراجعة كل ملف حين ينتهي تجهيزه.`)) return;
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
    row.querySelector('.hint').textContent = !f.prepared ? T('لم يُجهّز بعد') : (f.items ? T`${f.items} بندًا` : T('لا بنود')) + (f.open ? T`، بقي ${f.open}` : '');
    box.appendChild(row);
  }
  sumShare(); openModal('#shareDlg');
}
const shared = () => $$('#shFiles input:checked').map(c => c.value);
const shareAudio = () => $('#shareDlg [name=shAudio]:checked').value === '1';
function sumShare() {
  const ids = shared(), can = $$('#shFiles input:not(:disabled)').length;
  const size = SH.files.filter(f => ids.includes(f.id)).reduce((a, f) => a + f.size, 0);
  $('#shSum').textContent = T`المختار ${ids.length} من ${SH.files.length}` + (ids.length && shareAudio() ? T` · نحو ${mb(size)}` : '');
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
    closeModal($('#shareDlg')); toast(T('بدأ إنشاء الحزمة…')); packageStarted('export');
  } catch (e) { toast(e.message, true, 6000); }
};
$('#btnShare').onclick = async () => {
  if (!S.state) return toast(T('جهّز الملف أولًا'), true);
  if (!await ensureSaved()) return;
  LIB = await api('/api/library');
  const folder = LIB.find(f => f.files.some(x => x.id === S.fid));
  if (folder) openShare(folder, S.fid);
};
// known here before the first poll, so that a job which ends at once is still announced
function packageStarted(kind) {
  JOBS.package = { kind, pct: 0, msg: T('في الانتظار…'), done: false, queued: true, name: '' };
  pollJobs(true);
}
async function importPackage(path) {
  $('#imErr').textContent = '';
  try {
    if (!path) toast(T('اختر الحزمة من النافذة التي فُتحت (قد تكون خلف المتصفح)…'), false, 5000);
    const r = await api('/api/package/import', { path, dest: $('#imDest').value.trim(), prefer: $('#imPrefer').checked });
    if (!r.ok) return;
    closeModal($('#importDlg')); toast(T('بدأ الاستيراد…')); packageStarted('import');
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
    if (f.missing) what.textContent = (f.missing === 'different' ? T('عندك ملف بهذا الاسم لكنه ليس التسجيل نفسه (ربما أُعيد ضغطه أو قُصّ)، فقد لا تقع الأوقات في مواضعها.') : T('التسجيل غير موجود في مجلداتك، والحزمة دون صوت.')) +
      T(' أضف المجلد الذي فيه التسجيل الأصلي ثم استورد الحزمة مرة أخرى، أو اطلب حزمة مع الصوت.');
    else if (f.fresh) what.textContent = T`أُضيف وفيه ${f.new} بندًا. جاهز للمراجعة.`;
    else what.textContent = [f.taken && T`حُدّث ${f.taken} بندًا`, f.new && T`أُضيف ${f.new}`, f.removed && T`حُذف ${f.removed}`].filter(Boolean).join(' · ') || (f.conflicts.length ? '' : T('لا جديد في هذه الحزمة.'));
    if (f.warning) what.textContent += ' ' + say(f.warning);
    if (f.conflicts?.length) {
      const h = document.createElement('div'); h.className = 'errc';
      h.textContent = T`بنود اختلف فيها القراران (${f.conflicts.length})، ${$('#imPrefer').checked ? T('وأُخذ قرار الحزمة') : T('وبقي قرارك')}:`;
      const ul = document.createElement('ul');
      for (const c of f.conflicts) {
        const li = document.createElement('li');
        li.textContent = T`«${c.label}»: قرارك ${say(c.mine)}، وفي الحزمة ${say(c.theirs)} `;
        if (f.id) {
          const btn = document.createElement('button');
          btn.className = 'sm'; btn.textContent = T('افتح البند');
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
$('#tabs').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  const k = b.dataset.k;
  if (k === 'sounds') S.sounds = !S.sounds; else S.show[k] = !S.show[k];
  renderTabs(); renderList(); draw();
};
$('#openOnly').onclick = () => { S.filter = S.filter === 'open' ? 'all' : 'open'; renderTabs(); renderList(); };
$('#ab').onclick = e => { const b = e.target.closest('button'); if (b) setAfter(b.dataset.v === 'after'); };
$('#bSpeed').onclick = e => { const i = SPEEDS.indexOf(speed); setSpeed(SPEEDS[(i + (e.shiftKey ? SPEEDS.length - 1 : 1)) % SPEEDS.length]); };
setSpeed(speed);
for (const id of ['skipPauses', 'autoSeam', 'replay']) {
  const input = $('#' + id);
  if (localGet(id) !== null) input.checked = localGet(id) === '1';
  input.onchange = () => localSet(id, input.checked ? '1' : '0');
}
$('#context').value = localGet('context') || '4';
$('#context').onchange = e => localSet('context', e.target.value);
$('#loop').onclick = e => {
  const on = $('#loop').getAttribute('aria-pressed') !== 'true';
  for (const id of ['#loop', '#bOpts']) $(id).setAttribute('aria-pressed', String(on));
  if (on && (!run || !run.fixed)) playSeam();
};
$('#bPlay').onclick = togglePlay; $('#bSeam').onclick = hearJoin;
$('#bCut').onclick = hearPart; $('#bEdges').onclick = () => { $('#optsPop').classList.add('hidden'); playCut(true); };
$('#prevItem').onclick = () => step(-1); $('#nextItem').onclick = () => step(1);
$('#queueSearch').oninput = () => { findHits(); renderList(); drawMap(); };
$('#queueSearch').onkeydown = e => {          // Enter goes through the places where it was said
  if (e.key === 'Escape') { e.target.value = ''; e.target.oninput(); }
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const items = visibleItems();
  if (S.hits.length) openPlace(S.words[S.hits.find(i => S.words[i].s > S.playhead + .2) ?? S.hits[0]].s, 24);
  else if (items.length) selectItem(items[(items.indexOf(S.cur) + 1) % items.length]);
};
// The reason stays open from item to item for those who always read it.
function showWhy(on) { $('#whyRow').classList.toggle('hidden', !on); $('#why').setAttribute('aria-expanded', String(on)); }
$('#why').onclick = () => { const on = $('#whyRow').classList.contains('hidden'); showWhy(on); localSet('why', on ? 1 : ''); };
showWhy(!!localGet('why'));
$('#zIn').onclick = () => zoom(.5);
$('#zOut').onclick = () => zoom(2);
$('#zAll').onclick = () => { if (S.cur) frameItem(S.cur); else showAround(S.playhead, 24); draw(); };
$('#bTr').onclick = () => startJob('transcribe', { from: +Math.max(0, S.view[0] - 5).toFixed(2), to: +Math.min(total(), S.view[1] + 5).toFixed(2) });
for (const [edge, id] of [['start', '#edgeStart'], ['end', '#edgeEnd']])
  $(id).onclick = e => { const b = e.target.closest('[data-d]'); if (b) nudge(edge, +b.dataset.d, e.shiftKey); };
$('#bSnap').onclick = snapEdges;
for (const [edge, id] of [['start', 'Start'], ['end', 'End']]) {
  const field = $('#t' + id);
  $('#edge' + id + ' .lbl').onclick = () => { if (S.cur) { setSpan(S.cur[edge] - 3, S.cur[edge] + 3); draw(); } };
  field.onfocus = () => field.select();
  field.onkeydown = e => {
    if (e.key === 'Escape') field.value = fmt(S.cur[edge], 2);
    if (e.key === 'Enter') { e.preventDefault(); field.blur(); }
  };
  field.onchange = () => {
    const time = parseT(field.value), it = S.cur; if (!it) return;
    if (time == null || time > total()) toast(T('وقت غير مفهوم. مثال: 1:23:45.5'), true); else setEdge(edge, time);
    field.value = fmt(it[edge], 2);
  };
}
$('#dApprove').onclick = () => decide('approved');
$('#dSortCut').onclick = () => sortCur('cut');
$('#dSortBen').onclick = () => sortCur('benefit');
$('#dKeep').onclick = () => decide('kept');
$('#dUndo').onclick = undo; $('#dRedo').onclick = redo;
$('#dReset').onclick = () => decide(S.cur?.action === 'decide' || (S.cur && kindOf(S.cur) !== 'cut') ? 'pending' : 'proposed', false);
$('#dDelete').onclick = () => { const it = S.cur; if (!it || !confirm(T('حذف هذا البند المضاف؟'))) return; snap(); S.items.splice(S.items.indexOf(it), 1); closeItem(); changed(); };
$('#bName').onclick = startNaming;
$('#iName').onblur = () => { if (naming) endNaming(true); };
$('#iName').onkeydown = e => {
  if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); endNaming(true); }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endNaming(false); }
};
$('#addNote').onclick = () => { showNote(true); $('#iNote').focus(); };
$('#iNote').onblur = () => { $('#iNote').title = $('#iNote').value; showNote(!!$('#iNote').value.trim()); };
$('#iNote').onfocus = () => snap();
$('#iNote').oninput = e => { if (S.cur) { S.cur.note = e.target.value; S.cur.edited = true; scheduleSave(); historyButtons(); } };
$('#btnBulk').onclick = () => {
  const xs = S.items.filter(i => i.status === 'proposed' && i.confidence === 'high' && kindOf(i) === 'cut');
  if (!xs.length) return toast(T('لا توجد مقترحات عالية الثقة لم تُحسم'));
  if (!confirm(T`قبول ${xs.length} مقترحًا عالي الثقة دون الاستماع إليها؟`)) return;
  snap();
  xs.forEach(i => { i.status = 'approved'; }); changed();
};
$('#btnPrepare').onclick = () => startJob('prepare');
$('#btnRender').onclick = () => checkReview(true);
async function checkReview(forExport) {
  if (!S.state) return toast(T('جهّز الملف أولًا'), true);
  const fid = S.fid;
  stop();
  $('#ckExport').disabled = true;
  try {
    await flushSave();
    const version = revision;
    const result = await api('/api/check/' + fid, {});
    if (fid !== S.fid) return;
    if (version !== revision) return toast(T('تغيّرت القرارات أثناء الفحص. أعد المحاولة.'), true);
    const cuts = S.items.filter(isCut);
    const benefits = CFG.settings.export_benefits !== false ? S.items.filter(benefitReady).length : 0;
    if (forExport && !cuts.length && !benefits) return toast(T('لا توجد قصّات معتمدة أو فوائد جاهزة للتصدير'), true);
    $('#checkTitle').textContent = forExport ? T('مراجعة التصدير') : T('فحص الوصلات');
    const info = $('#exportInfo');
    info.replaceChildren();
    if (forExport) {
      const removed = mergedCuts(cuts).reduce((n, [a,b]) => n + b - a, 0);
      const open = S.items.filter(i => kindOf(i) !== 'benefit' && isOpen(i)).length;
      const summary = document.createElement('strong');
      summary.textContent = cuts.length ? T`القصّات المعتمدة ${cuts.length} · المحذوف ${fmt(removed)} · المدة بعد القص ${fmt(S.state.duration - removed)}` : T('تصدير الفوائد فقط');
      info.append(summary);
      if (benefits) info.append(T(' · الفوائد ') + benefits);
      if (open) info.append(document.createElement('br'), T`${open} من البنود لم تُحسم وستبقى في التسجيل.`);
      const out = document.createElement('div'); out.className = 'hint ltr';
      out.textContent = (CFG.settings.output_format === 'same' ? S.name.split('.').pop() : CFG.settings.output_format || '') + ' · ' + result.output;
      info.append(out);
    }
    openCheck(result.warnings, forExport ? { version, fid, review: result.review } : null);
  } catch (e) { toast(T('تعذّر إتمام الفحص. ') + e.message, true, 6000); }
}

/* seam check: before export, or from the menu */
const KINDS = { overlap: T('تداخل مع مقطع محفوظ'), repeat: T('كلام مكرر'), in_word: T('داخل كلمة'), not_silent: T('ليست في سكتة'), tiny_gap: T('قصّتان متقاربتان'), untranscribed: T('غير مفرَّغ') };
function openCheck(warns, forExport) {
  const box = $('#ckList'); box.innerHTML = '';
  const w = warns.filter(x => x.level === 'warn'), info = warns.filter(x => x.level !== 'warn');
  $('#ckIntro').textContent = !warns.length ? T('لم يُعثر على مشكلات في القصّات المقبولة.')
    : T`${w.length ? T`${w.length} تنبيهًا يستحق السماع` : T('لا تنبيهات مهمة')}${info.length ? T` و${info.length} ملاحظة` : ''}. افتح كل بند واستمع للوصلة (F)، أو طبّق التعديل المقترح.`;
  const row = x => {
    const it = S.items.find(i => i.id === x.id);
    const d = document.createElement('div'); d.className = 'ck ' + x.level;
    d.innerHTML = H`<span class="ckT ltr">${fmt(x.start)}</span><span class="ckK"></span><span class="ckM"></span><span class="ckB"><button class="sm" data-a="open">افتح</button>${x.fix ? H('<button class="sm primary" data-a="fix">طبّق</button>') : ''}</span>`;
    d.querySelector('.ckK').textContent = KINDS[x.kind] || x.kind;
    d.querySelector('.ckM').textContent = (x.label ? T`«${it ? nameOf(it) : x.label}»: ` : '') + say(x.msg);
    d.onclick = e => {
      const a = e.target.closest('button')?.dataset.a; if (!a) return;
      if (!it) return;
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
    det.innerHTML = H`<summary>ملاحظات أقل أهمية (${info.length})</summary>`;
    info.forEach(x => det.appendChild(row(x)));
    box.appendChild(det);
  }
  const ex = $('#ckExport');
  ex.classList.toggle('hidden', !forExport);
  ex.disabled = false;
  ex.textContent = w.length ? T('تصدير رغم التنبيهات') : T('ابدأ التصدير');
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
  if (!S.state) return toast(T('جهّز الملف أولًا'), true);
  if (!await ensureSaved()) return;
  await api('/api/markers/' + S.fid, {});
  toast(T('كُتبت العلامات في مجلد الإخراج')); api('/api/open', { id: S.fid, what: 'output' });
};
$('#iCat').onchange = e => {
  const it = S.cur; if (!it) return; snap();
  stop();
  it.category = e.target.value; it.edited = true; changed();
};

/* a newer release on GitHub */
async function checkUpdate() {
  try {
    const u = await api('/api/update');
    if (u.failed) toast(T`لم يعمل الإصدار ${u.failed} على جهازك فعاد البرنامج إلى ما كان عليه. عملك لم يتأثر.`, true, 12000);
    else if (localGet('updTo') === CFG.version) toast(T`حُدّث البرنامج إلى الإصدار ${CFG.version}`, false, 5000);
    localSet('updTo', '');
    if (!u.newer || localGet('updSeen') === u.latest) return;
    $('#updLink').textContent = T`إصدار جديد ${u.latest}`; $('#updLink').href = u.url;
    $('#updLink').title = (u.notes || '') + (u.can ? T('\n\nعملك وإعداداتك لا تتأثر بالتحديث.') : T('\n\nنزّله وضعه مكان المجلد القديم؛ عملك وإعداداتك لا تتأثر.'));
    $('#updGo').classList.toggle('hidden', !u.can); $('#updGo').onclick = selfUpdate;
    $('#upd').classList.remove('hidden');
    $('#updX').onclick = () => { localSet('updSeen', u.latest); $('#upd').classList.add('hidden'); };
  } catch { }
}
/* download it, then wait for the program to come back: with new libraries this can take minutes */
async function selfUpdate() {
  if (S.fid && !await ensureSaved()) return;
  stop();
  const cover = $('#updating'), msg = $('#updatingMsg');
  msg.textContent = T('ينزّل الإصدار الجديد…'); cover.classList.remove('hidden');
  try {
    const { boot } = await api('/api/ping');
    localSet('updTo', (await api('/api/update', {})).version);
    msg.textContent = T('يعيد التشغيل… قد يستغرق دقائق إذا احتاج مكتبات جديدة.');
    for (;;) {
      await new Promise(r => setTimeout(r, 1000));
      const now = await api('/api/ping').catch(() => null);
      if (now && now.boot !== boot) return location.reload();
    }
  } catch (e) { cover.classList.add('hidden'); toast(e.message, true, 8000); }
}
$('#btnHelp').onclick = () => openModal('#help');
$('#btnHome').onclick = () => { location.hash = ''; };
$('#btnSettings').onclick = $('#mSettings').onclick = openSettings;
$('#btnList').onclick = () => openList(S.fid, S.name, S.analysis?.duration);
$('#btnAssist').onclick = openAssist;
$('#btnFull').onclick = () => { if (confirm(T('تفريغ الملف كاملًا يستغرق وقتًا طويلًا (قريبًا من نصف مدة التسجيل أو أكثر). متابعة؟'))) startJob('prepare', { full: true }); };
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
  focus: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  sliders: 'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11M8 4v4m10 2v4M6 16v4',
  side: 'M3 4h18v16H3zM15 4v16', sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1M17 12a5 5 0 1 0-10 0 5 5 0 1 0 10 0',
  moon: 'M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z',
  undo: 'M9 5l-6 6 6 6M3 11h12q6 0 6 7', redo: 'M15 5l6 6-6 6M21 11H9q-6 0-6 7',
  back: 'M15 5l-7 7 7 7', forth: 'M9 5l7 7-7 7', zoom: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M15.5 15.5L20 20M10.5 8v5M8 10.5h5',
  pencil: 'M4 20l1-4L16 5l3 3L8 19l-4 1M14 7l3 3', reset: 'M3 10a9 9 0 1 1 2 8M3 4v6h6',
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
for (const b of $$('.nudge')) { b.insertAdjacentHTML('afterbegin', icon(b.dataset.d < 0 ? 'back' : 'forth')); b.setAttribute('aria-label', b.title); }
for (const b of $$('.edge .lbl')) b.insertAdjacentHTML('beforeend', icon('zoom'));
$('#bName').insertAdjacentHTML('beforeend', icon('pencil'));
function setIcon(id, name) {
  const b = $('#' + id);
  b.innerHTML = icon(name);
  b.setAttribute('aria-label', b.title);
}
for (const [id, name] of Object.entries({
  bPlay: 'play', bOpts: 'sliders', dUndo: 'undo', dRedo: 'redo',
  dReset: 'reset', dDelete: 'trash', zAll: 'fit', bSnap: 'magnet',
  prevItem: 'up', nextItem: 'down', btnHome: 'wave', btnSettings: 'gear',
})) setIcon(id, name);
$('#btnHome').append(T('تنقيح'));
for (const [id, name] of Object.entries({btnAssist:'spark', btnRender:'export', toggleSide:'side', bFocus:'focus'})) {
  $('#' + id).insertAdjacentHTML('afterbegin', icon(name));
}

const grip = $('#grip');
function resizeSide(px) {
  const width = clamp(px, 220, 460);
  document.documentElement.style.setProperty('--side-width', width + 'px');
  grip.setAttribute('aria-valuenow', width);
}
function collapseSide(hidden, save = true) {
  $('#side').classList.toggle('hidden', hidden);
  grip.classList.toggle('hidden', hidden);
  $('#toggleSide').setAttribute('aria-pressed', String(!hidden));
  if (save) localSet('listHidden', hidden ? '1' : '0');
}
resizeSide(+localGet('width') || 280);
collapseSide(innerWidth <= 720 || localGet('listHidden') === '1', false);
$('#toggleSide').onclick = () => collapseSide(!$('#side').classList.contains('hidden'), !focused);

/* ---------- focus mode ---------- */
// The bars and the list go away and the page fills the screen. What still matters (how many are decided, a running
// job, a save that failed) moves to the row of buttons. The list and the sizes are put back on leaving.
let listWasHidden = false;
function focusMode(on) {
  if (on === focused || (on && !S.state)) return;
  if (on) listWasHidden = $('#side').classList.contains('hidden');
  focused = on;
  document.body.classList.toggle('focus', on);
  if (on) $('#focusInfo').append($('#stats'), $('#job'), $('#saveState'), $('#retrySave'));
  else { $('#crumb').after($('#stats')); $('#btnLang').before($('#job'), $('#saveState'), $('#retrySave')); }
  collapseSide(on || listWasHidden, false);
  mapPick = +localGet(sizeKey('stripHeight')) || 0; textPick = +localGet(sizeKey('textHeight')) || 0; openPick = 0;
  const b = $('#bFocus');
  b.setAttribute('aria-pressed', String(on));
  b.title = on ? T('اخرج من وضع التركيز (Shift+F أو Esc)') : T('وضع التركيز: التسجيل والنص والأزرار وحدها، بملء الشاشة (Shift+F)');
  if (S.state) fitSizes();
  if (!on) { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); return; }
  // Where the full screen is refused, the mode still works inside the window.
  document.documentElement.requestFullscreen?.().then(() => {
    if (!focused) return document.exitFullscreen();
    return navigator.keyboard?.lock?.(['Escape']);     // so that Esc first closes a dialog or a selection, where the browser allows it
  }).catch(() => {});
}
$('#bFocus').onclick = () => focusMode(!focused);
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) focusMode(false); });
grip.onpointerdown = e => grip.setPointerCapture(e.pointerId);
grip.onpointermove = e => { if (grip.hasPointerCapture(e.pointerId)) resizeSide(Math.round(RTL ? innerWidth - e.clientX : e.clientX)); };
grip.ondblclick = () => { resizeSide(280); localSet('width', 280); };
grip.onlostpointercapture = () => { localSet('width', grip.getAttribute('aria-valuenow')); grip.blur(); };
grip.onkeydown = e => {
  if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
    e.preventDefault();
    resizeSide($('#side').offsetWidth + ((e.key === 'ArrowLeft') === RTL ? 16 : -16));
    localSet('width', grip.getAttribute('aria-valuenow'));
  }
};
new ResizeObserver(() => draw()).observe($('.waveBox'));
new ResizeObserver(() => drawMap()).observe($('#mapBox'));
new ResizeObserver(() => { if (S.state) fitSizes(); }).observe($('#about'));
window.addEventListener('resize', () => { if (S.state) fitSizes(); });

function currentTheme() { return document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'); }
function applyTheme(t, save) {
  document.documentElement.dataset.theme = t;
  if (save) localSet('theme', t);
  setIcon('btnTheme', t === 'light' ? 'moon' : 'sun');
  $('#btnTheme').title = t === 'light' ? T('الوضع الليلي') : T('الوضع النهاري');
  $('#btnTheme').setAttribute('aria-label', $('#btnTheme').title);
  $('#mTheme').textContent = $('#btnTheme').title;
  readPalette(); if (S.state) { renderList(); draw(); }
}
// The other language: everything is drawn again, and the open recording opens where the reader was.
$('#btnLang').onclick = $('#mLang').onclick = async () => {
  stop();
  if (S.fid && !await ensureSaved()) return;
  try { if (S.cur) sessionStorage.setItem('cut.item', JSON.stringify({ fid: S.fid, item: S.cur.id })); } catch { }
  localSet('lang', RTL ? 'en' : 'ar');
  location.reload();
};
$('#btnTheme').onclick = $('#mTheme').onclick = () => applyTheme(currentTheme() === 'light' ? 'dark' : 'light', true);
applyTheme(currentTheme(), false);

function seek(d) {
  const playing = !!run, t = clamp(S.playhead + d, 0, total());
  if (playing) playFrom(t); else { S.playhead = t; if (t < S.view[0] || t > S.view[1]) showAround(t, S.view[1] - S.view[0]); draw(); }
}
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
  if (e.repeat && ['Enter', 'NumpadEnter', 'KeyK', 'Digit1', 'Digit2', 'Digit3', 'Numpad1', 'Numpad2', 'Numpad3', 'Space', 'KeyL', 'Backquote', 'KeyR', 'KeyT', 'KeyF', 'KeyP', 'KeyG'].includes(e.code) &&
      !e.target.matches('input, textarea, select')) { e.preventDefault(); return; }
  if (e.target.closest('button, a, summary') && ['Enter','NumpadEnter','Space'].includes(e.code)) return;
  if (e.key === 'Escape') {
    const busy = modal || S.sel || drag || $('.pop:not(.hidden), #menu:not(.hidden)') || e.target.matches('input, textarea, select');
    $$('.pop, #menu').forEach(p => p.classList.add('hidden'));
    if (S.sel && !modal) { S.sel = null; draw(); }
    if (!busy) focusMode(false);
  }
  if (document.body.dataset.view === 'file' && !anyModal() && (e.ctrlKey || e.metaKey) && ['KeyZ', 'KeyY'].includes(e.code) && !e.target.matches('input, textarea')) {
    e.preventDefault(); if (drag) return;
    if (e.shiftKey || e.code === 'KeyY') redo(); else undo();
    return;
  }
  if (e.target.matches('input, textarea, select')) { if (e.key === 'Escape') e.target.blur(); return; }
  if (modal) { if (e.key === 'Escape') closeModal(modal); return; }
  if (document.body.dataset.view !== 'file') return;
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyC' && S.sel && !String(getSelection())) { e.preventDefault(); copySelection(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (drag) return;
  // By place on the keyboard (e.code), so they work whatever language is being typed.
  // The left hand has everything, and the right hand stays on the mouse; the keys on the right do the same.
  const k = e.code, fine = e.shiftKey;
  const list = () => $('#toggleSide').click(), keep = () => { if (S.cur && kindOf(S.cur) === 'cut') decide('kept'); };
  const back = () => seek(fine ? -5 : -1), on = () => seek(fine ? 5 : 1);
  const map = {
    Space: togglePlay, KeyF: () => fine ? focusMode(!focused) : hearJoin(), KeyG: hearPart, KeyT: () => setAfter(!S.after),
    KeyR: () => { if (S.cur && kindOf(S.cur) === 'cut') $('#loop').click(); },
    KeyW: () => step(-1), KeyS: () => step(1), KeyA: back, KeyD: on,
    KeyQ: () => setEdgeAtPlayhead('start'), KeyE: () => setEdgeAtPlayhead('end'),
    KeyZ: () => nudge('start', -1, fine), KeyX: () => nudge('start', 1, fine),
    KeyC: () => nudge('end', -1, fine), KeyV: () => nudge('end', 1, fine), KeyB: snapEdges,
    Digit1: () => choose('cut'), Digit2: () => choose('benefit'), Digit3: keep, Digit4: () => stepSpeed(-1), Digit5: () => stepSpeed(1),
    Backquote: list,
    Numpad1: () => choose('cut'), Numpad2: () => choose('benefit'), Numpad3: keep,
    Enter: () => decide('approved'), NumpadEnter: () => decide('approved'), KeyK: keep, KeyP: hearJoin, KeyL: list, KeyN: () => $('#btnAdd').click(),
    ArrowUp: () => step(-1), ArrowDown: () => step(1), ArrowLeft: back, ArrowRight: on,
    BracketLeft: () => stepSpeed(-1), BracketRight: () => stepSpeed(1),
  };
  if (e.repeat && 'KeyZ KeyX KeyC KeyV'.includes(k) && !fine) { e.preventDefault(); return; }   // a held key would run over many words
  if (map[k] && S.state) { e.preventDefault(); map[k](); }
});
// keep keyboard shortcuts working after clicking a button (Space/Enter must not re-press it)
document.addEventListener('click', e => { const b = e.target.closest('button, input[type=checkbox]'); if (b && e.detail) b.blur(); }, true);
window.addEventListener('beforeunload', e => {
  if (savedRevision !== revision) { ensureSaved(); e.preventDefault(); e.returnValue = true; }
});

loadConfig().then(route).then(() => { pollJobs(true); checkUpdate(); }).catch(e => toast(T('خطأ: ') + e.message, true, 8000));
