'use strict';
/* Gym Tracker — offline PWA. All data lives in localStorage. */

const KEY = 'gymtracker.v1';
const DAYS = [['push', 'Push'], ['pull', 'Pull'], ['leg', 'Leg'], ['upper', 'Upper']];
const DAY_NAME = Object.fromEntries(DAYS);

/* ---------- state ---------- */
const uid = () => Math.random().toString(36).slice(2, 9);

function defaults() {
  const ex = {};
  const mk = n => { const id = uid(); ex[id] = { id, name: n, sets: 2, reps: 8 }; return id; };
  const byName = {};
  const add = n => (byName[n] = byName[n] || mk(n));
  const days = {
    push: ['Bench Press', 'Incline DB Press', 'Overhead Press', 'Lateral Raise', 'Triceps Pushdown'].map(add),
    pull: ['Pull-up', 'Barbell Row', 'Lat Pulldown', 'Face Pull', 'Biceps Curl'].map(add),
    leg: ['Squat', 'Romanian Deadlift', 'Leg Press', 'Leg Curl', 'Calf Raise'].map(add),
    upper: ['Bench Press', 'Pull-up', 'Overhead Press', 'Barbell Row', 'Lateral Raise', 'Biceps Curl', 'Triceps Pushdown'].map(add),
  };
  return { exercises: ex, days, logs: [], draft: null, settings: { step: 2.5, rest: 120 } };
}

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && s.exercises && s.days) { s.settings = Object.assign({ step: 2.5, rest: 120 }, s.settings); s.logs = s.logs || []; return s; }
  } catch (e) {}
  return defaults();
}
let S = load();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} };

let view = 'train';   // train | workout | history | exercises | settings
let restEnd = 0, restTotal = 0, restAlerted = true;
let wakeLock = null;

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtW = w => (w === '' || w == null || isNaN(w)) ? '–' : String(+(+w).toFixed(2));
const fmtDate = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const setsText = sets => sets.map(s => `${fmtW(s.w)}×${s.r}`).join(' · ');
const num = v => { const n = parseFloat(String(v).replace(',', '.')); return isNaN(n) ? '' : n; };

/* last session for an exercise, from ANY day type (shared history) */
function lastFor(exId, before = Infinity) {
  for (let i = S.logs.length - 1; i >= 0; i--) {
    const l = S.logs[i];
    if (l.date >= before) continue;
    const e = l.entries.find(e => e.exId === exId && e.sets.length);
    if (e) return { date: l.date, day: l.day, sets: e.sets };
  }
  return null;
}
function bestFor(exId) {
  let best = null;
  for (const l of S.logs) for (const e of l.entries) if (e.exId === exId) for (const s of e.sets) {
    if (!best || s.w > best.w || (s.w === best.w && s.r > best.r)) best = s;
  }
  return best;
}

/* overload rule: every set hit target reps -> bump the weight next time */
function suggest(ex) {
  const last = lastFor(ex.id);
  if (!last) return { w: '', r: ex.reps, bump: false, last: null };
  const top = Math.max(...last.sets.map(s => s.w));
  const hit = last.sets.length >= ex.sets && last.sets.every(s => s.r >= ex.reps);
  return { w: hit ? top + S.settings.step : top, r: ex.reps, bump: hit, last, top };
}

/* ---------- workout lifecycle ---------- */
function nextDay() {
  if (!S.logs.length) return 'push';
  const i = DAYS.findIndex(d => d[0] === S.logs[S.logs.length - 1].day);
  return DAYS[(i + 1) % DAYS.length][0];
}

function startWorkout(day) {
  const entries = {};
  const order = [];
  for (const id of S.days[day]) {
    const ex = S.exercises[id]; if (!ex) continue;
    const sg = suggest(ex);
    entries[id] = Array.from({ length: ex.sets }, () => ({ w: sg.w, r: sg.r, done: false }));
    order.push(id);
  }
  S.draft = { day, start: Date.now(), order, entries };
  save(); view = 'workout'; requestWake(); render();
}

function finishWorkout() {
  const d = S.draft; if (!d) return;
  const entries = d.order.map(id => ({
    exId: id,
    sets: d.entries[id].filter(s => s.done && s.w !== '' && s.r !== '').map(s => ({ w: +s.w, r: +s.r })),
  })).filter(e => e.sets.length);
  if (!entries.length) {
    if (!confirm('No completed sets. Discard this workout?')) return;
  } else {
    S.logs.push({ id: uid(), date: Date.now(), start: d.start, day: d.day, entries });
  }
  S.draft = null; stopRest(); releaseWake(); save(); view = 'train'; render();
}

/* ---------- rest timer ---------- */
function startRest(sec) {
  restTotal = sec; restEnd = Date.now() + sec * 1000; restAlerted = false; tickRest();
}
function stopRest() { restEnd = 0; restAlerted = true; $('#rest').classList.add('hidden'); }
function beep() {
  try {
    const c = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25, 0.5].forEach(t => {
      const o = c.createOscillator(), g = c.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(c.destination);
      g.gain.setValueAtTime(0.25, c.currentTime + t); g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + t + 0.2);
      o.start(c.currentTime + t); o.stop(c.currentTime + t + 0.2);
    });
  } catch (e) {}
  try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch (e) {}
}
function tickRest() {
  const el = $('#rest');
  if (!restEnd) { el.classList.add('hidden'); return; }
  const left = Math.round((restEnd - Date.now()) / 1000);
  if (left <= 0 && !restAlerted) { restAlerted = true; beep(); }
  const abs = Math.abs(left), m = Math.floor(abs / 60), s = String(abs % 60).padStart(2, '0');
  el.classList.remove('hidden'); el.classList.toggle('over', left <= 0);
  el.innerHTML = `<div class="t">${left < 0 ? '+' : ''}${m}:${s}</div>
    <button data-act="rest-adj" data-v="-15">−15</button><button data-act="rest-adj" data-v="15">+15</button>
    <button data-act="rest-stop">Skip</button>`;
  if (left < -600) stopRest();
}
setInterval(() => { if (restEnd) tickRest(); }, 500);

async function requestWake() { try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {} }
function releaseWake() { try { wakeLock && wakeLock.release(); } catch (e) {} wakeLock = null; }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.draft && view === 'workout') requestWake(); });

/* ---------- views ---------- */
function renderTrain() {
  const nxt = nextDay();
  let h = '<h1>Train</h1>';
  if (S.draft) {
    h += `<div class="card"><div class="muted small">Workout in progress</div>
      <div class="row between" style="margin-top:6px"><b style="font-size:20px">${DAY_NAME[S.draft.day]}</b>
      <button class="primary" data-act="resume">Resume</button></div></div>`;
  }
  h += '<div class="grid2" style="grid-template-columns:1fr">';
  for (const [k, name] of DAYS) {
    const lastLog = [...S.logs].reverse().find(l => l.day === k);
    const n = S.days[k].length;
    h += `<button class="day ${k === nxt ? 'next' : ''}" data-act="start" data-day="${k}">
      <div class="row between"><b>${name}</b>${k === nxt ? '<span class="tag next">Up next</span>' : ''}</div>
      <div class="muted small">${n} exercises · ${lastLog ? 'last ' + fmtDate(lastLog.date) : 'not done yet'}</div></button>`;
  }
  h += '</div>';
  if (S.draft) h += '<p class="muted small">Starting a new workout will replace the one in progress.</p>';
  return h;
}

function renderWorkout() {
  const d = S.draft;
  if (!d) { view = 'train'; return renderTrain(); }
  let h = `<div class="topbar"><button class="ghost" data-act="back">‹ Back</button>
    <b style="font-size:18px">${DAY_NAME[d.day]}</b>
    <button class="primary" data-act="finish">Finish</button></div>`;
  for (const id of d.order) {
    const ex = S.exercises[id]; if (!ex) continue;
    const sg = suggest(ex), best = bestFor(id);
    h += `<div class="card"><div class="exhead"><div class="exname">${esc(ex.name)}</div>
      <span class="tag muted">${ex.sets}×${ex.reps}</span></div>`;
    if (sg.last) {
      h += `<div class="last"><span class="muted">Last · ${fmtDate(sg.last.date)} (${DAY_NAME[sg.last.day] || ''})</span><br><b>${setsText(sg.last.sets)}</b>
        ${sg.bump ? `<br><span class="tag up">Increase! → ${fmtW(sg.w)} kg</span>` : ''}</div>`;
    } else {
      h += '<div class="last muted">No history yet — first time!</div>';
    }
    d.entries[id].forEach((s, i) => {
      h += `<div class="set ${s.done ? 'done' : ''}">
        <div class="n">${i + 1}</div>
        <div class="wbox"><button data-act="w" data-ex="${id}" data-i="${i}" data-v="-1">−</button>
          <input type="number" inputmode="decimal" step="any" data-f="w" data-ex="${id}" data-i="${i}" value="${s.w}" placeholder="kg">
          <button data-act="w" data-ex="${id}" data-i="${i}" data-v="1">+</button></div>
        <div class="x">×</div>
        <input type="number" inputmode="numeric" data-f="r" data-ex="${id}" data-i="${i}" value="${s.r}" placeholder="reps">
        <button class="chk" data-act="done" data-ex="${id}" data-i="${i}">${s.done ? '✓' : '○'}</button></div>`;
    });
    h += `<div class="row between" style="margin-top:10px"><button class="ghost small" data-act="addset" data-ex="${id}">+ set</button>
      <span class="muted small">${best ? 'PR ' + fmtW(best.w) + '×' + best.r : ''}</span></div></div>`;
  }
  h += `<button class="ghost danger" style="width:100%" data-act="discard">Discard workout</button>`;
  return h;
}

function renderHistory() {
  let h = '<h1>History</h1>';
  if (!S.logs.length) return h + '<div class="empty">No workouts yet.</div>';
  for (const l of [...S.logs].reverse()) {
    const vol = l.entries.reduce((a, e) => a + e.sets.reduce((b, s) => b + s.w * s.r, 0), 0);
    h += `<details class="log"><summary><div class="row between"><b>${DAY_NAME[l.day]}</b>
      <span class="muted small">${new Date(l.date).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</span></div>
      <div class="muted small">${l.entries.length} exercises · ${Math.round(vol)} kg volume</div></summary><div style="margin-top:8px">`;
    for (const e of l.entries) {
      const ex = S.exercises[e.exId];
      h += `<div class="li"><span>${esc(ex ? ex.name : '(deleted)')}</span><span class="muted">${setsText(e.sets)}</span></div>`;
    }
    h += `<div style="margin-top:8px"><button class="danger small" data-act="dellog" data-id="${l.id}">Delete</button></div></div></details>`;
  }
  return h;
}

function renderExercises() {
  let h = '<h1>Exercises</h1><h2>Library</h2><p class="muted small">Sets × target reps. Hit the target on every set and the weight goes up next time.</p><div class="card">';
  const all = Object.values(S.exercises).sort((a, b) => a.name.localeCompare(b.name));
  if (!all.length) h += '<div class="empty">No exercises.</div>';
  for (const ex of all) {
    h += `<div class="erow"><input data-f="exname" data-ex="${ex.id}" value="${esc(ex.name)}">
      <input type="number" inputmode="numeric" data-f="exsets" data-ex="${ex.id}" value="${ex.sets}" aria-label="sets">
      <input type="number" inputmode="numeric" data-f="exreps" data-ex="${ex.id}" value="${ex.reps}" aria-label="reps">
      <button class="danger" data-act="delex" data-ex="${ex.id}">✕</button></div>`;
  }
  h += '<div class="muted small">columns: name · sets · reps</div></div>';
  for (const [k, name] of DAYS) {
    h += `<h2>${name} day</h2><div class="card">`;
    S.days[k].forEach((id, i) => {
      const ex = S.exercises[id]; if (!ex) return;
      h += `<div class="drow"><span class="grow">${esc(ex.name)}</span>
        <button data-act="up" data-day="${k}" data-i="${i}">▲</button>
        <button data-act="down" data-day="${k}" data-i="${i}">▼</button>
        <button class="danger" data-act="rmday" data-day="${k}" data-i="${i}">✕</button></div>`;
    });
    const avail = all.filter(e => !S.days[k].includes(e.id));
    h += `<div class="row" style="margin-top:10px"><select data-f="addsel" data-day="${k}"><option value="">Add existing…</option>
      ${avail.map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join('')}</select>
      <button data-act="addday" data-day="${k}">Add</button></div>
      <div class="row" style="margin-top:8px"><input data-f="newname" data-day="${k}" placeholder="New exercise name">
      <button data-act="newday" data-day="${k}">Create</button></div></div>`;
  }
  return h;
}

function renderSettings() {
  const st = S.settings;
  return `<h1>Settings</h1>
  <div class="card"><b>Weight step (kg)</b><div class="seg" style="margin-top:8px">
    ${[1.25, 2.5, 5].map(v => `<button class="${st.step === v ? 'on' : ''}" data-act="step" data-v="${v}">${v}</button>`).join('')}</div></div>
  <div class="card"><b>Rest timer (seconds)</b><div class="seg" style="margin-top:8px">
    ${[60, 90, 120, 150, 180].map(v => `<button class="${st.rest === v ? 'on' : ''}" data-act="restset" data-v="${v}">${v}</button>`).join('')}</div></div>
  <div class="card"><b>Backup</b><p class="muted small">Data is stored only on this device. Export a backup now and then.</p>
    <div class="row"><button class="grow" data-act="export">Export JSON</button>
    <button class="grow" data-act="import">Import JSON</button></div>
    <input type="file" id="file" accept="application/json,.json" class="hidden" style="display:none"></div>
  <div class="card"><button class="danger" data-act="reset">Erase all data</button></div>
  <p class="muted small">${S.logs.length} workouts saved.</p>`;
}

function render() {
  const app = $('#app');
  app.innerHTML = { train: renderTrain, workout: renderWorkout, history: renderHistory, exercises: renderExercises, settings: renderSettings }[view]();
  const tabs = $('#tabs');
  tabs.classList.toggle('hidden', view === 'workout');
  $('#rest').style.bottom = view === 'workout' ? '' : 'calc(66px + env(safe-area-inset-bottom))';
  const T = [['train', '🏋️', 'Train'], ['history', '📅', 'History'], ['exercises', '📝', 'Exercises'], ['settings', '⚙️', 'Settings']];
  tabs.innerHTML = T.map(([k, i, n]) => `<button class="${view === k ? 'on' : ''}" data-act="tab" data-v="${k}"><span>${i}</span>${n}</button>`).join('');
  const file = $('#file');
  if (file) file.onchange = importFile;
}

/* ---------- events ---------- */
function setField(el) {
  const f = el.dataset.f, id = el.dataset.ex;
  if (f === 'w' || f === 'r') {
    const s = S.draft && S.draft.entries[id] && S.draft.entries[id][el.dataset.i];
    if (s) s[f] = num(el.value);
  } else if (f === 'exname') { const n = el.value.trim(); if (n && S.exercises[id]) S.exercises[id].name = n; }
  else if (f === 'exsets') { const n = Math.max(1, Math.min(10, parseInt(el.value) || 0)); if (n && S.exercises[id]) S.exercises[id].sets = n; }
  else if (f === 'exreps') { const n = Math.max(1, Math.min(100, parseInt(el.value) || 0)); if (n && S.exercises[id]) S.exercises[id].reps = n; }
  save();
}
document.addEventListener('input', e => { if (e.target.dataset && e.target.dataset.f) setField(e.target); });
document.addEventListener('change', e => { if (e.target.dataset && /^ex(name|sets|reps)$/.test(e.target.dataset.f || '')) { setField(e.target); } });

document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const a = b.dataset.act, d = b.dataset, id = d.ex, i = +d.i;
  switch (a) {
    case 'tab': view = d.v; render(); window.scrollTo(0, 0); break;
    case 'start':
      if (S.draft && !confirm('Replace the workout in progress?')) break;
      startWorkout(d.day); window.scrollTo(0, 0); break;
    case 'resume': view = 'workout'; requestWake(); render(); break;
    case 'back': view = 'train'; render(); break;
    case 'finish': finishWorkout(); break;
    case 'discard': if (confirm('Discard this workout?')) { S.draft = null; stopRest(); releaseWake(); save(); view = 'train'; render(); } break;
    case 'w': {
      const s = S.draft.entries[id][i];
      const next = Math.max(0, (+s.w || 0) + (+d.v) * S.settings.step);
      s.w = +next.toFixed(2); save();
      const inp = document.querySelector(`input[data-f="w"][data-ex="${id}"][data-i="${i}"]`); if (inp) inp.value = s.w;
      break;
    }
    case 'done': {
      const s = S.draft.entries[id][i];
      if (!s.done && (s.w === '' || s.r === '')) { alert('Enter weight and reps first.'); break; }
      s.done = !s.done; save();
      if (s.done) startRest(S.settings.rest);
      render(); break;
    }
    case 'addset': { const arr = S.draft.entries[id]; const l = arr[arr.length - 1] || { w: '', r: S.exercises[id].reps }; arr.push({ w: l.w, r: l.r, done: false }); save(); render(); break; }
    case 'rest-adj': restEnd += (+d.v) * 1000; restAlerted = restEnd < Date.now(); tickRest(); break;
    case 'rest-stop': stopRest(); break;
    case 'dellog': if (confirm('Delete this workout?')) { S.logs = S.logs.filter(l => l.id !== d.id); save(); render(); } break;
    case 'delex': if (confirm(`Delete "${S.exercises[id].name}"? Past history is kept in the log.`)) {
      delete S.exercises[id]; for (const k in S.days) S.days[k] = S.days[k].filter(x => x !== id); save(); render(); } break;
    case 'up': { const l = S.days[d.day]; if (i > 0) { [l[i - 1], l[i]] = [l[i], l[i - 1]]; save(); render(); } break; }
    case 'down': { const l = S.days[d.day]; if (i < l.length - 1) { [l[i + 1], l[i]] = [l[i], l[i + 1]]; save(); render(); } break; }
    case 'rmday': S.days[d.day].splice(i, 1); save(); render(); break;
    case 'addday': { const sel = document.querySelector(`select[data-day="${d.day}"]`); if (sel && sel.value) { S.days[d.day].push(sel.value); save(); render(); } break; }
    case 'newday': {
      const inp = document.querySelector(`input[data-f="newname"][data-day="${d.day}"]`); const n = inp && inp.value.trim(); if (!n) break;
      const found = Object.values(S.exercises).find(x => x.name.toLowerCase() === n.toLowerCase());
      let eid;
      if (found) eid = found.id; else { eid = uid(); S.exercises[eid] = { id: eid, name: n, sets: 2, reps: 8 }; }
      if (!S.days[d.day].includes(eid)) S.days[d.day].push(eid);
      save(); render(); break;
    }
    case 'step': S.settings.step = +d.v; save(); render(); break;
    case 'restset': S.settings.rest = +d.v; save(); render(); break;
    case 'export': exportData(); break;
    case 'import': $('#file').click(); break;
    case 'reset': if (confirm('Erase ALL data on this device?') && confirm('Really? This cannot be undone.')) { S = defaults(); save(); stopRest(); view = 'train'; render(); } break;
  }
});

function exportData() {
  const blob = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = `gym-backup-${new Date().toISOString().slice(0, 10)}.json`; document.body.appendChild(a); a.click(); a.remove();
}
function importFile(e) {
  const f = e.target.files[0]; if (!f) return;
  const r = new FileReader();
  r.onload = () => {
    try {
      const s = JSON.parse(r.result);
      if (!s.exercises || !s.days || !Array.isArray(s.logs)) throw 0;
      if (!confirm(`Replace current data with this backup (${s.logs.length} workouts)?`)) return;
      S = s; S.settings = Object.assign({ step: 2.5, rest: 120 }, S.settings); save(); view = 'train'; render();
    } catch (err) { alert('That file is not a valid backup.'); }
  };
  r.readAsText(f);
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
if (S.draft) view = 'workout';
render();
