import './setup.js';
import * as THREE from 'three';
import { ll2v, slerp, fmtKm, clamp } from './geo.js';

const COLORS = {
  pin: [new THREE.Color('#ff4d5e'), new THREE.Color('#4ade80')],
  both: [new THREE.Color('#ff4d5e'), new THREE.Color('#4ade80')],
  county: [new THREE.Color('#ffb020'), new THREE.Color('#ffd27a')],
  unresolved: [new THREE.Color('#8e9aaf'), new THREE.Color('#c5ccd9')],
};
export const typeColor = (t) => '#' + (COLORS[t] || COLORS.unresolved)[0].getHexString();
export const TYPE_LABEL = { pin: 'Wrong pin', both: 'Pin and county wrong', county: 'Wrong county label', unresolved: 'Unresolved' };

const arcVert = /* glsl */ `
  varying float vT;
  varying float vAcross;
  void main() {
    vT = uv.x;
    vAcross = uv.y;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const arcFrag = /* glsl */ `
  uniform vec3 uA;
  uniform vec3 uB;
  uniform float uProgress;
  uniform float uTime;
  uniform float uOpacity;
  varying float vT;
  varying float vAcross;
  void main() {
    if (vT > uProgress) discard;
    vec3 c = mix(uA, uB, smoothstep(0.0, 1.0, vT));
    float flow = pow(fract(vT * 4.0 - uTime * 0.6), 6.0);
    float head = smoothstep(uProgress - 0.06, uProgress, vT) * step(uProgress, 0.999);
    float a = (0.55 + 0.6 * flow + head * 1.2) * uOpacity;
    gl_FragColor = vec4(c * a + vec3(head * 0.6), a);
  }
`;

const ringVert = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const ringFrag = /* glsl */ `
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uOpacity;
  uniform float uSolid;
  varying vec2 vUv;
  void main() {
    float r = length(vUv - 0.5) * 2.0;
    if (r > 1.0) discard;
    float core = smoothstep(0.32, 0.22, r) * uSolid;
    float ph = fract(uTime * 0.7);
    float wave = smoothstep(0.08, 0.0, abs(r - mix(0.3, 1.0, ph))) * (1.0 - ph);
    float ring = smoothstep(0.08, 0.0, abs(r - 0.42));
    float a = (core + ring * 0.9 + wave * 0.8) * uOpacity;
    gl_FragColor = vec4(uColor * a, a);
  }
`;

export class Audit {
  constructor(records, labelsEl) {
    this.records = records;
    this.group = new THREE.Group();
    this.group.visible = false;
    this.labelsEl = labelsEl;
    this.items = [];
    this.time = { value: 0 };
    const up = new THREE.Vector3();
    for (const r of records) {
      const pinDir = ll2v(r.pin[0], r.pin[1]);
      const item = { r, pinDir, progress: 0, target: 0, visible: true };
      const [ca, cb] = COLORS[r.type] || COLORS.unresolved;
      const pinIsBad = r.type === 'pin' || r.type === 'both';
      item.pinMarker = this._marker(pinDir, pinIsBad ? COLORS.pin[0] : ca, pinIsBad ? 0 : 1);
      this.group.add(item.pinMarker);
      if (r.target) {
        const tDir = ll2v(r.target[0], r.target[1]);
        item.targetDir = tDir;
        const ang = Math.acos(clamp(pinDir.dot(tDir), -1, 1));
        const lift = Math.min(0.32, 0.006 + ang * 0.4);
        const pts = [];
        const N = 96;
        for (let k = 0; k <= N; k++) {
          const t = k / N;
          slerp(pinDir, tDir, t, up).normalize();
          pts.push(up.clone().multiplyScalar(1.001 + Math.sin(Math.PI * t) * lift));
        }
        const curve = new THREE.CatmullRomCurve3(pts);
        const radius = clamp(0.00035 + ang * 0.004, 0.00035, 0.0028);
        const geo = new THREE.TubeGeometry(curve, 160, radius, 6, false);
        const mat = new THREE.ShaderMaterial({
          vertexShader: arcVert, fragmentShader: arcFrag, transparent: true, depthWrite: false,
          blending: THREE.AdditiveBlending,
          uniforms: { uA: { value: ca }, uB: { value: cb }, uProgress: { value: 0 }, uTime: this.time, uOpacity: { value: 1 } },
        });
        item.arc = new THREE.Mesh(geo, mat);
        item.arc.renderOrder = 3;
        item.apex = curve.getPoint(0.5);
        item.radius = radius;
        this.group.add(item.arc);
        item.targetMarker = this._marker(tDir, cb, 1);
        item.targetMarker.material.uniforms.uOpacity.value = 0;
        this.group.add(item.targetMarker);
        item.ang = ang;
      } else {
        item.apex = pinDir.clone().multiplyScalar(1.01);
        item.ang = 0;
      }
      const el = document.createElement('div');
      el.className = 'arc-label';
      el.textContent = r.distKm != null ? fmtKm(r.distKm) : 'county not found';
      el.style.opacity = 0;
      labelsEl.appendChild(el);
      item.label = el;
      this.items.push(item);
    }
    this.byId = new Map(this.items.map((it) => [it.r.id, it]));
    this.selected = null;
    this.pinLabels = [];
  }

  _marker(dir, color, solid) {
    const geo = new THREE.PlaneGeometry(1, 1);
    const mat = new THREE.ShaderMaterial({
      vertexShader: ringVert, fragmentShader: ringFrag, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uColor: { value: color.clone() }, uTime: this.time, uOpacity: { value: 1 }, uSolid: { value: solid } },
    });
    const m = new THREE.Mesh(geo, mat);
    m.position.copy(dir).multiplyScalar(1.0015);
    m.lookAt(dir.clone().multiplyScalar(2));
    m.renderOrder = 4;
    m.userData.base = 0.022;
    m.scale.setScalar(m.userData.base);
    return m;
  }

  setVisible(on) { this.group.visible = on; if (!on) this.items.forEach((it) => (it.label.style.opacity = 0)); }

  /** Animate arcs in. ids: null for all, or an array of plant ids to show exclusively. */
  reveal(ids = null, stagger = true) {
    let k = 0;
    for (const it of this.items) {
      const show = !ids || ids.includes(it.r.id);
      it.visible = show;
      it.target = show ? 1 : 0;
      if (show) { it.progress = 0; it.delay = stagger ? (k++ * 0.035) : 0; }
    }
  }

  showAll() { for (const it of this.items) { it.visible = true; it.target = 1; if (it.progress === 0) it.delay = 0; } }

  select(id) {
    this.selected = id == null ? null : this.byId.get(id) || null;
  }

  /** Per-frame update: animate arcs and place HTML labels. */
  update(dt, camera, width, height, scaleK) {
    if (!this.group.visible) return;
    this.time.value += dt;
    const camPos = camera.position;
    const placed = [];
    const tmp = new THREE.Vector3();
    // Larger records get label priority.
    const order = this.items;
    for (const it of order) {
      if (it.delay > 0) { it.delay -= dt; } else {
        const speed = it.speed || 0.9;
        it.progress += (it.target - it.progress) * Math.min(1, dt * (it.target > it.progress ? speed * 2.2 : 6));
        if (Math.abs(it.target - it.progress) < 0.002) it.progress = it.target;
      }
      const sel = this.selected === it;
      const vis = it.visible ? 1 : 0;
      const markerScale = (sel ? 1.8 : 1) * scaleK;
      it.pinMarker.visible = vis > 0;
      it.pinMarker.scale.setScalar(it.pinMarker.userData.base * markerScale);
      if (it.arc) {
        it.arc.visible = vis > 0 && it.progress > 0.001;
        it.arc.material.uniforms.uProgress.value = it.progress;
        it.arc.material.uniforms.uOpacity.value = this.selected && !sel ? 0.35 : 1;
        it.targetMarker.visible = vis > 0;
        it.targetMarker.material.uniforms.uOpacity.value = clamp((it.progress - 0.85) / 0.15, 0, 1);
        it.targetMarker.scale.setScalar(it.targetMarker.userData.base * markerScale);
      }
      it.pinMarker.material.uniforms.uOpacity.value = this.selected && !sel ? 0.4 : 1;

      // Label at arc apex, hidden behind the horizon or when overlapping a bigger record's label.
      let show = it.visible && it.progress > 0.95 && (it.r.distKm != null);
      if (show) {
        const a = it.apex;
        const dir = tmp.copy(a).normalize();
        if (dir.dot(camPos) <= 1.0) show = false;
        else {
          tmp.copy(a).project(camera);
          if (tmp.z > 1) show = false;
          const sx = (tmp.x * 0.5 + 0.5) * width, sy = (1 - (tmp.y * 0.5 + 0.5)) * height;
          if (sx < -50 || sx > width + 50 || sy < -20 || sy > height + 20) show = false;
          if (show && !sel) {
            for (const p of placed) if (Math.abs(p[0] - sx) < 64 && Math.abs(p[1] - sy) < 20) { show = false; break; }
          }
          if (show) {
            placed.push([sx, sy]);
            it.label.style.transform = `translate(${sx.toFixed(1)}px, ${(sy - 10).toFixed(1)}px) translate(-50%, -100%)`;
          }
        }
      }
      it.label.classList.toggle('sel', sel);
      it.label.style.opacity = show ? 1 : 0;
    }
  }

  /** Floating "EIA pin" / "Actual site" labels used in the story. */
  setPinLabels(list) {
    this.pinLabels.forEach((p) => p.el.remove());
    this.pinLabels = list.map(({ lat, lon, text, kind }) => {
      const el = document.createElement('div');
      el.className = 'pin-label ' + kind;
      el.textContent = text;
      this.labelsEl.appendChild(el);
      return { el, pos: ll2v(lat, lon, 1.002) };
    });
  }

  updatePinLabels(camera, width, height) {
    const tmp = new THREE.Vector3();
    for (const p of this.pinLabels) {
      const front = tmp.copy(p.pos).normalize().dot(camera.position) > 1.0;
      tmp.copy(p.pos).project(camera);
      const sx = (tmp.x * 0.5 + 0.5) * width, sy = (1 - (tmp.y * 0.5 + 0.5)) * height;
      p.el.style.opacity = front ? 1 : 0;
      p.el.style.transform = `translate(${sx.toFixed(1)}px, ${(sy + 16).toFixed(1)}px) translate(-50%, 0)`;
    }
  }
}
