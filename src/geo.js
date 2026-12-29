import * as THREE from 'three';

export const DEG = Math.PI / 180;
export const EARTH_KM = 6371.0088;

/** lat/lon (degrees) to a point on a sphere of radius r. Matches three.js SphereGeometry UVs. */
export function ll2v(lat, lon, r = 1, out = new THREE.Vector3()) {
  const p = lat * DEG, l = lon * DEG, c = Math.cos(p);
  return out.set(c * Math.cos(l) * r, Math.sin(p) * r, -c * Math.sin(l) * r);
}

export function v2ll(v) {
  const r = v.length();
  return { lat: Math.asin(v.y / r) / DEG, lon: Math.atan2(-v.z, v.x) / DEG };
}

/** Unit vector pointing north along the surface at lat/lon. */
export function northAt(lat, lon, out = new THREE.Vector3()) {
  const p = lat * DEG, l = lon * DEG;
  return out.set(-Math.sin(p) * Math.cos(l), Math.cos(p), Math.sin(p) * Math.sin(l));
}

/** Spherical interpolation between two unit vectors. */
export function slerp(a, b, t, out = new THREE.Vector3()) {
  const d = Math.min(1, Math.max(-1, a.dot(b)));
  const w = Math.acos(d);
  if (w < 1e-6) return out.copy(a).lerp(b, t).normalize();
  const s = Math.sin(w);
  const ka = Math.sin((1 - t) * w) / s, kb = Math.sin(t * w) / s;
  return out.set(a.x * ka + b.x * kb, a.y * ka + b.y * kb, a.z * ka + b.z * kb);
}

export const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function fmtMW(mw) {
  if (mw >= 1000) return (mw / 1000).toFixed(mw >= 10000 ? 1 : 2) + ' GW';
  if (mw >= 100) return mw.toFixed(0) + ' MW';
  if (mw >= 10) return mw.toFixed(1) + ' MW';
  return mw.toFixed(1) + ' MW';
}
export const fmtKm = (km) => (km >= 1000 ? km.toLocaleString('en-US', { maximumFractionDigits: 0 }) : km.toFixed(1)) + ' km';
export const fmtCoord = (lat, lon) => `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
