import './setup.js';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ll2v, northAt, slerp, easeInOut, clamp, fmtMW, fmtKm, fmtCoord } from './geo.js';
import { Plants, FUEL_META } from './plants.js';
import { Audit, typeColor, TYPE_LABEL } from './audit.js';

const $ = (s) => document.querySelector(s);
const isMobile = () => window.innerWidth <= 760;
const COBALT = 70178;

// ---------------------------------------------------------------- renderer, scene, camera
const canvas = $('#scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.setClearColor(0x04060c, 1);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 0.0005, 200);
camera.position.set(0, 1.5, 5);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.075;
controls.enablePan = false;
controls.zoomSpeed = 0.9;
controls.minDistance = 1.02;
controls.maxDistance = 9;

// ---------------------------------------------------------------- earth
const texLoader = new THREE.TextureLoader();
const loadTex = (url) => new Promise((res, rej) => texLoader.load(url, (t) => { t.anisotropy = renderer.capabilities.getMaxAnisotropy(); res(t); }, undefined, rej));

const earthUniforms = { uDay: { value: null }, uNight: { value: null }, uMode: { value: 0 } };
const earth = new THREE.Mesh(
  new THREE.SphereGeometry(1, 160, 120),
  new THREE.ShaderMaterial({
    uniforms: earthUniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying vec3 vN; varying vec3 vView;
      void main() {
        vUv = uv;
        vN = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vView = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uDay; uniform sampler2D uNight; uniform float uMode;
      varying vec2 vUv; varying vec3 vN; varying vec3 vView;
      void main() {
        vec3 day = texture2D(uDay, vUv).rgb;
        vec3 night = texture2D(uNight, vUv).rgb;
        vec3 nightC = day * vec3(0.075, 0.10, 0.16) + night * vec3(1.0, 0.8, 0.55) * 0.42;
        float lam = 0.45 + 0.55 * max(dot(vN, normalize(vec3(-0.35, 0.45, 1.0))), 0.0);
        vec3 dayC = pow(day, vec3(1.1)) * lam * 0.95;
        vec3 c = mix(nightC, dayC, uMode);
        float fres = pow(1.0 - max(dot(normalize(vN), normalize(vView)), 0.0), 3.0);
        c += vec3(0.2, 0.5, 1.0) * fres * mix(0.55, 0.35, uMode);
        gl_FragColor = vec4(c, 1.0);
      }`,
  }),
);
scene.add(earth);

// Atmosphere: back-face fresnel shell.
const atmosphere = new THREE.Mesh(
  new THREE.SphereGeometry(1.12, 96, 64),
  new THREE.ShaderMaterial({
    side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vView;
      void main() {
        vN = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vN; varying vec3 vView;
      void main() {
        float i = pow(clamp(0.68 + dot(vN, vView), 0.0, 1.0), 5.0);
        gl_FragColor = vec4(vec3(0.25, 0.6, 1.0) * i * 1.6, i);
      }`,
  }),
);
scene.add(atmosphere);

// Stars.
{
  const n = 5000, pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    v.randomDirection().multiplyScalar(60 + Math.random() * 40);
    pos.set([v.x, v.y, v.z], i * 3);
    const b = 0.25 + Math.pow(Math.random(), 3) * 0.75, w = Math.random();
    col.set([b * (0.8 + w * 0.2), b * (0.85 + w * 0.1), b], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 1.4, sizeAttenuation: false, vertexColors: true, depthWrite: false })));
}

// ---------------------------------------------------------------- camera flights
let flight = null;
const US_VIEW = () => ({ lat: 38.5, lon: -97, range: isMobile() ? 3.7 : 2.4 });

function viewPose({ lat, lon, range, tilt = 0, surface = false }) {
  if (!surface) return { pos: ll2v(lat, lon, range), target: new THREE.Vector3() };
  const target = ll2v(lat, lon, 1);
  const n = target.clone().normalize();
  const south = northAt(lat, lon).multiplyScalar(-1);
  const pos = target.clone().add(n.multiplyScalar(Math.cos(tilt) * range).add(south.multiplyScalar(Math.sin(tilt) * range)));
  return { pos, target };
}

function flyTo(view, duration = 2.2) {
  const to = viewPose(view);
  const p0 = camera.position.clone(), t0 = controls.target.clone();
  const d0 = p0.clone().normalize(), d1 = to.pos.clone().normalize();
  const l0 = p0.length(), l1 = to.pos.length();
  const ang = Math.acos(clamp(d0.dot(d1), -1, 1));
  const hop = Math.max(0, ang * 0.9 - Math.abs(l1 - l0) * 0.3);
  return new Promise((resolve) => {
    if (flight) flight.resolve();
    flight = {
      t: 0, duration, resolve,
      step(dt) {
        this.t = Math.min(1, this.t + dt / this.duration);
        const e = easeInOut(this.t);
        const d = slerp(d0, d1, e, new THREE.Vector3()).normalize();
        camera.position.copy(d.multiplyScalar(l0 + (l1 - l0) * e + Math.sin(Math.PI * e) * hop));
        controls.target.lerpVectors(t0, to.target, e);
        camera.lookAt(controls.target);
        if (this.t >= 1) {
          flight = null;
          configureControls();
          resolve();
        }
      },
    };
    controls.enabled = false;
  });
}

function configureControls() {
  const surface = controls.target.length() > 0.5;
  controls.minDistance = surface ? 0.004 : 1.025;
  controls.maxDistance = surface ? 4 : 9;
  controls.enabled = true;
  controls.update();
}

// ---------------------------------------------------------------- data
const state = {
  fuels: [], op: true, pl: true, minMW: 0,
  audit: false, story: false, hover: -1, selected: -1, auditSort: 'mw',
};
let plants, audit, auditRecords = [], auditById = new Map();

async function load() {
  const [plantData, auditData, borders, day, night] = await Promise.all([
    fetch('data/plants.json').then((r) => r.json()),
    fetch('data/audit.json').then((r) => r.json()),
    fetch('data/borders.bin').then((r) => r.arrayBuffer()),
    loadTex('assets/earth-blue-marble.jpg'),
    loadTex('assets/earth-night.jpg'),
  ]);
  earthUniforms.uDay.value = day;
  earthUniforms.uNight.value = night;

  // Borders.
  const q = new Int16Array(borders);
  const pos = new Float32Array((q.length / 2) * 3);
  const v = new THREE.Vector3();
  for (let i = 0, j = 0; i < q.length; i += 2, j += 3) {
    ll2v((q[i + 1] / 32767) * 90, (q[i] / 32767) * 180, 1.0007, v);
    pos[j] = v.x; pos[j + 1] = v.y; pos[j + 2] = v.z;
  }
  const bg = new THREE.BufferGeometry();
  bg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const borderLines = new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ color: 0x7fb2ff, transparent: true, opacity: 0.2, depthWrite: false }));
  borderLines.renderOrder = 1;
  scene.add(borderLines);

  plants = new Plants(plantData);
  scene.add(plants.group);
  state.fuels = plants.fuels.map(() => true);

  auditRecords = auditData.records;
  auditById = new Map(auditRecords.map((r) => [r.id, r]));
  audit = new Audit(auditRecords, $('#labels'));
  scene.add(audit.group);
  $('#audit-mw').textContent = (auditData.meta.mw / 1000).toFixed(2) + ' GW';

  buildUI();
  applyFilters();
}

// ---------------------------------------------------------------- UI
function buildUI() {
  const list = $('#fuel-list');
  plants.fuels.forEach((f, i) => {
    const b = document.createElement('button');
    b.className = 'fuel';
    b.style.color = FUEL_META[f].color;
    b.setAttribute('aria-pressed', 'true');
    b.title = 'Click to toggle, shift-click to show only ' + FUEL_META[f].label.toLowerCase();
    b.innerHTML = `<span class="sw"></span><span style="color:var(--text)">${FUEL_META[f].label}</span><span class="cnt"></span><span class="gw" style="color:var(--text)"></span><span class="bar"><i></i></span>`;
    b.addEventListener('click', (e) => {
      if (e.shiftKey) {
        const solo = state.fuels.every((on, k) => on === (k === i));
        state.fuels = state.fuels.map((_, k) => solo || k === i);
      } else state.fuels[i] = !state.fuels[i];
      applyFilters();
    });
    list.appendChild(b);
  });

  const seg = (id, key) => $(id).addEventListener('click', (e) => {
    state[key] = !state[key];
    if (!state.op && !state.pl) state[key === 'op' ? 'pl' : 'op'] = true;
    applyFilters();
  });
  seg('#f-op', 'op'); seg('#f-pl', 'pl');

  const slider = $('#f-mw');
  slider.addEventListener('input', () => {
    const v = +slider.value;
    state.minMW = v === 0 ? 0 : Math.round(Math.pow(10, (v / 100) * Math.log10(3000)));
    $('#f-mw-val').textContent = state.minMW ? '≥ ' + state.minMW.toLocaleString() + ' MW' : 'any';
    applyFilters();
  });

  document.querySelectorAll('[data-collapse]').forEach((h) => h.addEventListener('click', () => h.parentElement.classList.toggle('collapsed')));
  if (isMobile()) $('#panel-left').classList.add('collapsed');

  $('#btn-audit').addEventListener('click', () => setAudit(!state.audit));
  $('#btn-story').addEventListener('click', () => startStory());
  $('#btn-reset').addEventListener('click', () => { closeDetail(); flyTo(US_VIEW(), 1.8); });
  $('#btn-earth').addEventListener('click', () => {
    const to = earthUniforms.uMode.value > 0.5 ? 0 : 1;
    tween(earthUniforms.uMode, to, 0.9);
  });

  document.querySelectorAll('.audit-sort button').forEach((b) => b.addEventListener('click', () => {
    state.auditSort = b.dataset.sort;
    document.querySelectorAll('.audit-sort button').forEach((x) => x.classList.toggle('on', x === b));
    renderAuditList();
  }));
  renderAuditList();
  setupSearch();
}

function applyFilters() {
  const stats = plants.applyFilter(state);
  $('#stat-gw').textContent = (stats.mw / 1000).toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  $('#stat-count').textContent = stats.count.toLocaleString();
  const max = Math.max(...stats.byFuel.map((f) => f.mw), 1);
  document.querySelectorAll('.fuel').forEach((el, i) => {
    const f = stats.byFuel[i];
    el.classList.toggle('off', !state.fuels[i]);
    el.setAttribute('aria-pressed', String(state.fuels[i]));
    el.querySelector('.cnt').textContent = f.count.toLocaleString();
    el.querySelector('.gw').textContent = (f.mw / 1000).toFixed(f.mw >= 100000 ? 0 : 1) + ' GW';
    el.querySelector('.bar i').style.width = ((f.mw / max) * 100).toFixed(1) + '%';
  });
  for (const k of ['op', 'pl']) {
    const b = $('#f-' + k);
    b.classList.toggle('on', state[k]);
    b.setAttribute('aria-pressed', String(state[k]));
  }
}

function renderAuditList() {
  const ol = $('#audit-list');
  const rows = [...auditRecords].sort((a, b) => state.auditSort === 'mw' ? b.mw - a.mw : (b.distKm || 0) - (a.distKm || 0));
  ol.innerHTML = '';
  for (const r of rows) {
    const li = document.createElement('li');
    li.dataset.id = r.id;
    li.innerHTML = `<span class="tick" style="background:${typeColor(r.type)}"></span>
      <div style="min-width:0"><div class="nm">${esc(r.name)}</div><div class="sub">${fmtMW(r.mw)} · listed ${esc(r.listed)}</div></div>
      <div class="km">${r.distKm != null ? fmtKm(r.distKm) : '–'}<small>${TYPE_LABEL[r.type].replace('Wrong ', '')}</small></div>`;
    li.addEventListener('click', () => selectAudit(r.id, true));
    ol.appendChild(li);
  }
  markActiveAudit();
}
function markActiveAudit() {
  const id = audit && audit.selected ? audit.selected.r.id : null;
  document.querySelectorAll('#audit-list li').forEach((li) => li.classList.toggle('active', +li.dataset.id === id));
}

function setAudit(on, animate = true) {
  state.audit = on;
  document.body.classList.toggle('audit-on', on);
  $('#btn-audit').setAttribute('aria-pressed', String(on));
  $('#panel-audit').hidden = !on;
  audit.setVisible(on);
  tween(plants.uniforms.uDim, on ? 0.32 : 1, 0.6);
  if (on) { if (animate) audit.reveal(null); else audit.showAll(); }
  else { audit.select(null); plants.uniforms.uSel.value = -1; markActiveAudit(); if (detailKind === 'audit') closeDetail(); }
}

function frameArc(r, duration = 2) {
  const it = audit.byId.get(r.id);
  if (!r.target) return flyTo({ lat: r.pin[0], lon: r.pin[1], range: 0.16, tilt: 0.5, surface: true }, duration);
  const mid = slerp(it.pinDir, it.targetDir, 0.5, new THREE.Vector3()).normalize();
  const lat = Math.asin(mid.y) * 180 / Math.PI, lon = Math.atan2(-mid.z, mid.x) * 180 / Math.PI;
  const k = isMobile() ? 1.5 : 1;
  if (it.ang < 0.3) return flyTo({ lat: lat - it.ang * 8, lon, range: (0.05 + it.ang * 2.8) * k, tilt: 0.55, surface: true }, duration);
  return flyTo({ lat, lon, range: (1.5 + it.ang * 1.7) * k }, duration);
}

function selectAudit(id, fly) {
  const r = auditById.get(id);
  if (!r) return;
  if (!state.audit) setAudit(true, false);
  audit.select(id);
  const i = plants.idIndex.get(id);
  plants.uniforms.uSel.value = i ?? -1;
  markActiveAudit();
  showAuditDetail(r);
  if (fly) frameArc(r);
}

// ---------------------------------------------------------------- detail card & tooltip
let detailKind = null;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function openDetail(html, kind) {
  const d = $('#detail');
  d.innerHTML = `<button class="close" aria-label="Close">×</button>` + html;
  d.hidden = false;
  detailKind = kind;
  document.body.classList.toggle('detail-on', isMobile());
  d.querySelector('.close').addEventListener('click', closeDetail);
  const link = d.querySelector('[data-audit]');
  if (link) link.addEventListener('click', () => selectAudit(+link.dataset.audit, true));
}
function closeDetail() {
  $('#detail').hidden = true;
  detailKind = null;
  document.body.classList.remove('detail-on');
  plants.uniforms.uSel.value = -1;
  if (audit) { audit.select(null); markActiveAudit(); }
}

function showAuditDetail(r) {
  const p = plants.record(plants.idIndex.get(r.id));
  openDetail(`
    <h3>${esc(r.name)}</h3>
    <div class="meta"><span class="tag tag-${r.type}">${TYPE_LABEL[r.type]}</span>Plant ${r.id} · ${fmtMW(r.mw)} ${FUEL_META[p.fuel].label.toLowerCase()} · ${r.sheet.startsWith('Operating') ? 'operating' : 'planned'}</div>
    <dl class="grid">
      <dt>Listed county</dt><dd>${esc(r.listed)}</dd>
      <dt>EIA pin falls in</dt><dd>${esc(r.pinIn)}</dd>
      <dt>EIA pin</dt><dd>${fmtCoord(r.pin[0], r.pin[1])}</dd>
      ${r.target ? `<dt>Arc end</dt><dd>${fmtCoord(r.target[0], r.target[1])}<br><span style="color:var(--muted);font-family:var(--font)">${esc(r.targetBasis)}</span></dd>
      <dt>Arc length</dt><dd>${fmtKm(r.distKm)}</dd>` : ''}
      ${r.kmOutside != null ? `<dt>Outside listed county</dt><dd>${fmtKm(r.kmOutside)}</dd>` : ''}
    </dl>
    <div class="ev">${esc(r.evidence)}</div>`, 'audit');
}

function showPlantDetail(i) {
  const p = plants.record(i);
  const a = auditById.get(p.id);
  openDetail(`
    <h3>${esc(p.name)}</h3>
    <div class="meta">Plant ${p.id} · ${esc(p.county)}${p.county ? ' County, ' : ''}${esc(p.state)}</div>
    <dl class="grid">
      <dt>Fuel</dt><dd>${FUEL_META[p.fuel].label} · ${esc(p.tech)}</dd>
      ${p.op ? `<dt>Operating</dt><dd>${fmtMW(p.op)}</dd>` : ''}
      ${p.pl ? `<dt>Planned</dt><dd>${fmtMW(p.pl)}</dd>` : ''}
      <dt>EIA coordinates</dt><dd>${fmtCoord(p.lat, p.lon)}</dd>
    </dl>
    ${a ? `<div class="ev" style="color:#ff8e9a">This record's pin sits ${a.kmOutside != null ? fmtKm(a.kmOutside) : 'well'} outside its listed county. <button class="link" data-audit="${a.id}" style="padding:0;color:var(--accent)">Show in audit →</button></div>` : ''}`, 'plant');
  plants.uniforms.uSel.value = i;
}

function showTooltip(i, x, y) {
  const t = $('#tooltip');
  if (i < 0) { t.hidden = true; return; }
  const p = plants.record(i);
  const flagged = auditById.has(p.id);
  t.innerHTML = `<div class="t-name">${esc(p.name)}</div>
    <div class="t-row"><span class="t-fuel"><i style="background:${FUEL_META[p.fuel].color}"></i>${FUEL_META[p.fuel].label}</span><b>${fmtMW(p.op + p.pl)}</b></div>
    <div class="t-row"><span>${p.pl && !p.op ? 'Planned' : p.pl ? 'Operating + planned' : 'Operating'}</span><b>${esc(p.state)}</b></div>
    ${flagged ? '<div class="t-warn">● Location flagged in audit</div>' : ''}`;
  t.hidden = false;
  const w = t.offsetWidth, h = t.offsetHeight;
  let tx = x + 16, ty = y + 16;
  if (tx + w > window.innerWidth - 8) tx = x - w - 16;
  if (ty + h > window.innerHeight - 8) ty = y - h - 16;
  t.style.left = tx + 'px'; t.style.top = ty + 'px';
}

// ---------------------------------------------------------------- pointer
let pointer = null, downAt = null, pickPending = false;
canvas.addEventListener('pointermove', (e) => {
  pointer = { x: e.clientX, y: e.clientY, type: e.pointerType };
  if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4) downAt.moved = true;
  if (e.pointerType === 'mouse') pickPending = true;
});
canvas.addEventListener('pointerleave', () => { pointer = null; state.hover = -1; plants && (plants.uniforms.uHi.value = -1); showTooltip(-1); });
canvas.addEventListener('pointerdown', (e) => { downAt = { x: e.clientX, y: e.clientY, moved: false }; });
canvas.addEventListener('pointerup', (e) => {
  if (!plants || !downAt || downAt.moved) { downAt = null; return; }
  downAt = null;
  const radius = e.pointerType === 'mouse' ? 14 : 24;
  const i = plants.pick(e.clientX, e.clientY, camera, window.innerWidth, window.innerHeight, radius);
  if (i < 0) { closeDetail(); showTooltip(-1); return; }
  const id = plants.data.id[i];
  if (state.audit && auditById.has(id)) selectAudit(id, false);
  else showPlantDetail(i);
  if (e.pointerType !== 'mouse') showTooltip(-1);
});

// ---------------------------------------------------------------- search
function setupSearch() {
  const input = $('#search'), ul = $('#search-results');
  let results = [], active = 0;
  const names = plants.data.name.map((n) => n.toLowerCase());
  const render = () => {
    ul.innerHTML = results.map((i, k) => `<li data-i="${i}" class="${k === active ? 'active' : ''}"><span>${esc(plants.data.name[i])}</span><small>${plants.data.state[i]} · ${fmtMW(plants.data.op[i] + plants.data.pl[i])}</small></li>`).join('');
    ul.hidden = results.length === 0;
  };
  const go = (i) => {
    ul.hidden = true; input.value = plants.data.name[i]; input.blur();
    const id = plants.data.id[i];
    if (auditById.has(id) && state.audit) return selectAudit(id, true);
    showPlantDetail(i);
    flyTo({ lat: plants.data.lat[i] - 0.4, lon: plants.data.lon[i], range: 0.11, tilt: 0.55, surface: true }, 2);
  };
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    results = [];
    if (q.length >= 2) {
      for (let i = 0; i < names.length && results.length < 9; i++) if (names[i].includes(q)) results.push(i); // already sorted by size
    }
    active = 0; render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { active = Math.min(results.length - 1, active + 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); render(); e.preventDefault(); }
    else if (e.key === 'Enter' && results.length) go(results[active]);
    else if (e.key === 'Escape') { ul.hidden = true; input.blur(); }
  });
  ul.addEventListener('pointerdown', (e) => { const li = e.target.closest('li'); if (li) { e.preventDefault(); go(+li.dataset.i); } });
  input.addEventListener('blur', () => setTimeout(() => (ul.hidden = true), 150));
}

// ---------------------------------------------------------------- tweens
const tweens = new Set();
function tween(uniform, to, duration) {
  for (const t of tweens) if (t.u === uniform) tweens.delete(t);
  tweens.add({ u: uniform, from: uniform.value, to, t: 0, duration });
}

// ---------------------------------------------------------------- story
const STORY = [
  {
    title: '16,547 power plants',
    text: 'Every operating and planned generating site in <b>EIA-860M</b>, the U.S. Energy Information Administration\'s monthly plant inventory. Columns are sized by capacity. Maps, analytics products and researchers republish these coordinates as-is.',
    async enter() {
      setAudit(false); audit.setPinLabels([]);
      await flyTo(US_VIEW(), 2.4);
    },
  },
  {
    title: 'Plant 70178: “Cobalt”',
    text: 'A <b>250 MW</b> solar project, listed in <b>Riverside County, CA</b>. Its EIA pin is <b>33.571, −118.179</b>: open water, about <b>17 km off the LA County coast</b>.',
    async enter() {
      cobaltOnly(0);
      audit.setPinLabels([{ lat: 33.571, lon: -118.1789, text: 'EIA pin · in the Pacific', kind: 'bad' }]);
      await flyTo({ lat: 33.4, lon: -118.1789, range: 0.06, tilt: 0.55, surface: true }, 3);
    },
  },
  {
    title: 'The longitude is off by 3.34°',
    text: 'The latitude is right; the longitude is not. Moving the pin to where the plant is actually being built means sliding it <b>310.5 km</b> due east, past the Salton Sea into the Colorado Desert.',
    async enter() {
      cobaltOnly(0);
      audit.setPinLabels([{ lat: 33.571, lon: -118.1789, text: 'EIA pin', kind: 'bad' }]);
      const it = audit.byId.get(COBALT);
      it.target = 1; it.progress = 0; it.delay = 0.9; it.speed = 0.35;
      await flyTo({ lat: 32.75, lon: -116.5, range: 0.15, tilt: 0.5, surface: true }, 3.2);
    },
  },
  {
    title: 'The real site',
    text: 'Chuckwalla Valley, Riverside County, at <b>33.567, −114.835</b>. Sentinel-2 imagery shows arrays appearing from September 2026, about 268 ha built by early December; a Regional Water Board permit puts the site 1.6 km away. The ocean pin has been in every monthly release since the plant first appeared in June 2026.',
    async enter() {
      cobaltOnly(1);
      audit.setPinLabels([{ lat: 33.56734, lon: -114.83461, text: 'Actual site · under construction', kind: 'good' }]);
      await flyTo({ lat: 33.38, lon: -114.83461, range: 0.075, tilt: 0.5, surface: true }, 2.8);
    },
  },
  {
    title: 'Cobalt is not alone',
    text: '<b>46 records, 6.34 GW</b>, sit more than 20 km outside the county EIA lists. Some are digit typos, four land in the ocean or a lake, and one Arkansas solar project is plotted in California. Open any of them from the list.',
    next: 'Explore',
    async enter() {
      audit.setPinLabels([]);
      audit.select(null); plants.uniforms.uSel.value = -1;
      setAudit(true);
      await flyTo(US_VIEW(), 2.6);
    },
  },
];
let storyIdx = 0;

function cobaltOnly(progress) {
  if (!state.audit) setAudit(true, false);
  for (const it of audit.items) {
    const me = it.r.id === COBALT;
    it.visible = me; it.target = me ? progress : 0; it.progress = me ? progress : 0; it.delay = 0; it.speed = 0.9;
  }
  audit.select(COBALT);
  plants.uniforms.uSel.value = plants.idIndex.get(COBALT);
  closeDetailSoft();
}
function closeDetailSoft() { $('#detail').hidden = true; detailKind = null; document.body.classList.remove('detail-on'); }

function startStory() {
  state.story = true;
  document.body.classList.add('story-on');
  $('#story').hidden = false;
  $('#story-total').textContent = STORY.length;
  closeDetailSoft();
  showStep(0);
}
function showStep(i) {
  storyIdx = i;
  const s = STORY[i];
  $('#story-n').textContent = i + 1;
  $('#story-title').textContent = s.title;
  $('#story-text').innerHTML = s.text;
  $('#story-prev').style.visibility = i === 0 ? 'hidden' : 'visible';
  $('#story-next').textContent = s.next || 'Next';
  s.enter();
}
function endStory() {
  state.story = false;
  document.body.classList.remove('story-on');
  $('#story').hidden = true;
  audit.setPinLabels([]);
  for (const it of audit.items) it.speed = 0.9;
  if (state.audit) { audit.select(null); plants.uniforms.uSel.value = -1; audit.showAll(); markActiveAudit(); }
}
$('#story-next').addEventListener('click', () => (storyIdx < STORY.length - 1 ? showStep(storyIdx + 1) : endStory()));
$('#story-prev').addEventListener('click', () => storyIdx > 0 && showStep(storyIdx - 1));
$('#story-exit').addEventListener('click', endStory);
window.addEventListener('keydown', (e) => {
  if (!state.story || e.target.tagName === 'INPUT') return;
  if (e.key === 'ArrowRight') $('#story-next').click();
  if (e.key === 'ArrowLeft') $('#story-prev').click();
  if (e.key === 'Escape') endStory();
});

// ---------------------------------------------------------------- resize & loop
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  if (plants) plants.haloUniforms.uPx.value = (h * renderer.getPixelRatio()) / (2 * Math.tan((camera.fov * Math.PI) / 360));
}
window.addEventListener('resize', resize);

const clock = new THREE.Clock();
function frame() {
  const dt = Math.min(clock.getDelta(), 0.05);
  if (flight) flight.step(dt);
  else {
    const surface = controls.target.length() > 0.5;
    const dist = camera.position.distanceTo(controls.target);
    controls.rotateSpeed = surface ? 0.45 : clamp((camera.position.length() - 1) * 0.42, 0.03, 0.75);
    controls.zoomSpeed = surface ? 0.8 : clamp(0.4 + dist * 0.15, 0.4, 1.2);
    controls.update();
    if (camera.position.length() < 1.0025) camera.position.setLength(1.0025);
  }
  for (const t of tweens) {
    t.t = Math.min(1, t.t + dt / t.duration);
    t.u.value = t.from + (t.to - t.from) * easeInOut(t.t);
    if (t.t >= 1) tweens.delete(t);
  }
  const w = window.innerWidth, h = window.innerHeight;
  if (plants) {
    if (pickPending && pointer && !downAt) {
      pickPending = false;
      const i = plants.pick(pointer.x, pointer.y, camera, w, h);
      state.hover = i;
      plants.uniforms.uHi.value = i;
      showTooltip(i, pointer.x, pointer.y);
      canvas.style.cursor = i >= 0 ? 'pointer' : 'grab';
    }
    // Keep columns slim when zoomed in close to the surface.
    const alt = camera.position.length() - 1;
    plants.uniforms.uWidth.value = clamp(0.0005 + alt * 0.0009, 0.0005, 0.0019);
    const scaleK = clamp(camera.position.distanceTo(controls.target.length() > 0.5 ? controls.target : camera.position.clone().setLength(1)) / 1.1, 0.06, 1.4);
    audit.update(dt, camera, w, h, scaleK);
    audit.updatePinLabels(camera, w, h);
  }
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- boot
resize();
camera.position.copy(ll2v(18, -40, 6));
camera.lookAt(0, 0, 0);
requestAnimationFrame(frame);
load().then(() => {
  resize();
  $('#loader').classList.add('done');
  tween(plants.uniforms.uGrow, 1, 2.6);
  flyTo(US_VIEW(), 3.2).then(() => {
    if (location.hash === '#story') startStory();
    else if (location.hash === '#audit') setAudit(true);
  });
}).catch((err) => {
  console.error(err);
  const l = $('#loader');
  l.classList.add('error');
  l.querySelector('span').textContent = 'Could not load the globe. WebGL and a modern browser are required.';
});

// Small console hook for exploring and for automated screenshots.
window.gridGlobe = { flyTo, setAudit, selectAudit, startStory, showStep, endStory, camera, controls, get audit() { return audit; }, get plants() { return plants; } };
