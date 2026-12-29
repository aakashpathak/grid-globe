import './setup.js';
import * as THREE from 'three';
import { ll2v } from './geo.js';

export const FUEL_META = {
  solar:   { label: 'Solar',   color: '#ffc531' },
  wind:    { label: 'Wind',    color: '#5ce1e6' },
  gas:     { label: 'Gas',     color: '#ff7a45' },
  coal:    { label: 'Coal',    color: '#b5a48f' },
  nuclear: { label: 'Nuclear', color: '#c77dff' },
  hydro:   { label: 'Hydro',   color: '#3d8bff' },
  battery: { label: 'Battery', color: '#4ade80' },
  other:   { label: 'Other',   color: '#8e9aaf' },
};

const heightOf = (mw) => 0.0007 + Math.sqrt(mw) * 0.00105;
const widthOf = (mw) => 0.7 + Math.min(1.5, Math.sqrt(mw) / 35);

const columnVert = /* glsl */ `
  attribute vec3 aDir;
  attribute vec3 aColor;
  attribute float aH;
  attribute float aW;
  attribute float aVis;
  attribute float aIdx;
  uniform float uWidth;
  uniform float uGrow;
  uniform float uHi;
  uniform float uSel;
  varying vec3 vColor;
  varying float vY;
  varying float vHi;
  void main() {
    if (aVis < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    vec3 d = normalize(aDir);
    vec3 ref = abs(d.y) > 0.99 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 t = normalize(cross(ref, d));
    vec3 b = cross(d, t);
    float hi = (abs(aIdx - uHi) < 0.5 || abs(aIdx - uSel) < 0.5) ? 1.0 : 0.0;
    float w = uWidth * aW * (1.0 + hi * 0.8);
    float h = aH * uGrow * (1.0 + hi * 0.25);
    vec3 p = d * 1.0004 + t * position.x * w + b * position.z * w + d * position.y * h;
    vColor = aColor;
    vY = position.y;
    vHi = hi;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }
`;
const columnFrag = /* glsl */ `
  uniform float uDim;
  varying vec3 vColor;
  varying float vY;
  varying float vHi;
  void main() {
    vec3 c = vColor * (0.45 + 0.95 * pow(vY, 1.4));
    c += vec3(1.0) * smoothstep(0.92, 1.0, vY) * 0.35;
    c = mix(c, vec3(1.0), vHi * 0.55);
    float dim = mix(uDim, 1.0, vHi);
    gl_FragColor = vec4(c * dim, 1.0);
  }
`;

const haloVert = /* glsl */ `
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aVis;
  uniform float uPx;
  varying vec3 vColor;
  void main() {
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aVis < 0.5 ? 0.0 : clamp(aSize * uPx / -mv.z, 1.5, 36.0);
    gl_Position = projectionMatrix * mv;
  }
`;
const haloFrag = /* glsl */ `
  uniform float uDim;
  uniform float uAlpha;
  varying vec3 vColor;
  void main() {
    vec2 q = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(q, q);
    if (r2 > 1.0) discard;
    float a = exp(-r2 * 4.0) * uAlpha * uDim;
    gl_FragColor = vec4(vColor * a, a);
  }
`;

export class Plants {
  constructor(data) {
    this.data = data;
    const n = (this.n = data.id.length);
    this.fuels = data.meta.fuels;
    this.dirs = new Float32Array(n * 3);
    this.heights = new Float32Array(n);
    this.vis = new Float32Array(n);
    this.visMW = new Float32Array(n);
    this.idIndex = new Map();
    const colors = new Float32Array(n * 3);
    const widths = new Float32Array(n);
    const idx = new Float32Array(n);
    const sizes = new Float32Array(n);
    const halo = new Float32Array(n * 3);
    const v = new THREE.Vector3(), col = new THREE.Color();
    const fuelColors = this.fuels.map((f) => new THREE.Color(FUEL_META[f].color));
    for (let i = 0; i < n; i++) {
      ll2v(data.lat[i], data.lon[i], 1, v);
      this.dirs.set([v.x, v.y, v.z], i * 3);
      halo.set([v.x * 1.0006, v.y * 1.0006, v.z * 1.0006], i * 3);
      col.copy(fuelColors[data.fuel[i]]);
      colors.set([col.r, col.g, col.b], i * 3);
      const mw = data.op[i] + data.pl[i];
      this.heights[i] = heightOf(mw);
      widths[i] = widthOf(mw);
      sizes[i] = 0.004 + Math.sqrt(mw) * 0.0011;
      idx[i] = i;
      this.vis[i] = 1;
      this.idIndex.set(data.id[i], i);
    }

    // Columns: one instanced box, extruded along the surface normal in the vertex shader.
    const box = new THREE.BoxGeometry(1, 1, 1);
    box.translate(0, 0.5, 0);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = box.index;
    geo.setAttribute('position', box.getAttribute('position'));
    geo.setAttribute('aDir', new THREE.InstancedBufferAttribute(this.dirs, 3));
    geo.setAttribute('aColor', new THREE.InstancedBufferAttribute(colors, 3));
    this.aH = new THREE.InstancedBufferAttribute(this.heights, 1);
    this.aVis = new THREE.InstancedBufferAttribute(this.vis, 1);
    geo.setAttribute('aH', this.aH);
    geo.setAttribute('aW', new THREE.InstancedBufferAttribute(widths, 1));
    geo.setAttribute('aVis', this.aVis);
    geo.setAttribute('aIdx', new THREE.InstancedBufferAttribute(idx, 1));
    geo.instanceCount = n;
    this.uniforms = {
      uWidth: { value: 0.0024 }, uGrow: { value: 0 }, uHi: { value: -1 }, uSel: { value: -1 }, uDim: { value: 1 },
    };
    this.columns = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      vertexShader: columnVert, fragmentShader: columnFrag, uniforms: this.uniforms,
    }));
    this.columns.frustumCulled = false;

    // Halos: additive point sprites at each base, sized by capacity.
    const hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.BufferAttribute(halo, 3));
    hg.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    hg.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    this.hVis = new THREE.BufferAttribute(this.vis, 1);
    hg.setAttribute('aVis', this.hVis);
    this.haloUniforms = { uPx: { value: 800 }, uDim: this.uniforms.uDim, uAlpha: { value: 0.45 } };
    this.halos = new THREE.Points(hg, new THREE.ShaderMaterial({
      vertexShader: haloVert, fragmentShader: haloFrag, uniforms: this.haloUniforms,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.halos.frustumCulled = false;
    this.halos.renderOrder = 2;

    this.group = new THREE.Group();
    this.group.add(this.columns, this.halos);
  }

  /** Apply filters; returns stats for the HUD. */
  applyFilter({ fuels, op, pl, minMW }) {
    const d = this.data, n = this.n;
    const stats = { mw: 0, count: 0, byFuel: this.fuels.map(() => ({ mw: 0, count: 0 })) };
    for (let i = 0; i < n; i++) {
      const mw = (op ? d.op[i] : 0) + (pl ? d.pl[i] : 0);
      const f = d.fuel[i];
      const on = mw > 0 && mw >= minMW;
      if (on) { stats.byFuel[f].mw += mw; stats.byFuel[f].count++; }
      const show = on && fuels[f];
      this.vis[i] = show ? 1 : 0;
      this.visMW[i] = show ? mw : 0;
      this.heights[i] = heightOf(mw);
      if (show) { stats.mw += mw; stats.count++; }
    }
    this.aVis.needsUpdate = true;
    this.hVis.needsUpdate = true;
    this.aH.needsUpdate = true;
    return stats;
  }

  /** Nearest visible plant to a screen point, or -1. */
  pick(px, py, camera, width, height, radius = 14) {
    const m = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
    const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
    const g = this.uniforms.uGrow.value;
    let best = -1, bestD = radius * radius;
    const D = this.dirs, H = this.heights, V = this.vis;
    for (let i = 0; i < this.n; i++) {
      if (V[i] < 0.5) continue;
      const x = D[i * 3], y = D[i * 3 + 1], z = D[i * 3 + 2];
      if (x * cx + y * cy + z * cz <= 1.0) continue; // behind the horizon
      const r = 1 + H[i] * g * 0.6;
      const X = x * r, Y = y * r, Z = z * r;
      const w = m[3] * X + m[7] * Y + m[11] * Z + m[15];
      if (w <= 0) continue;
      const sx = ((m[0] * X + m[4] * Y + m[8] * Z + m[12]) / w * 0.5 + 0.5) * width;
      const sy = (1 - ((m[1] * X + m[5] * Y + m[9] * Z + m[13]) / w * 0.5 + 0.5)) * height;
      const dx = sx - px, dy = sy - py, dd = dx * dx + dy * dy;
      if (dd < bestD) { bestD = dd; best = i; }
    }
    return best;
  }

  record(i) {
    const d = this.data;
    return {
      i, id: d.id[i], name: d.name[i], state: d.state[i], county: d.county[i],
      lat: d.lat[i], lon: d.lon[i], op: d.op[i], pl: d.pl[i],
      fuel: this.fuels[d.fuel[i]], tech: d.meta.techs[d.tech[i]],
    };
  }
}
