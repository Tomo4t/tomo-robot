// Only you: Tomo remembers the colours of your top and trousers, for this session, in this page's memory only.
const HUES = 8, GREYS = [0.08, 0.35, 0.62, 0.9], BINS = HUES + GREYS.length;
const ramp = (v, a, b) => Math.max(0, Math.min(1, (v - a) / (b - a)));

export function addColour(h, r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b), c = hi - lo, sat = hi ? c / hi : 0;
  const colour = ramp(sat, 0.18, 0.4) * ramp(hi, 0.12, 0.25); // dark or pale pixels have no reliable colour
  if (colour > 0) {
    let hue = hi === r ? ((g - b) / c + 6) % 6 : hi === g ? (b - r) / c + 2 : (r - g) / c + 4;
    hue = hue / 6 * HUES;
    const i = Math.floor(hue), f = hue - i;
    h[i % HUES] += colour * (1 - f); h[(i + 1) % HUES] += colour * f;
  }
  const light = (hi + lo) / 2, rest = 1 - colour;
  let i = 0;
  while (i < GREYS.length - 2 && light > GREYS[i + 1]) i++;
  const f = ramp(light, GREYS[i], GREYS[i + 1]);
  h[HUES + i] += rest * (1 - f); h[HUES + i + 1] += rest * f;
}
const done = (h) => { const n = h.reduce((a, b) => a + b, 0); return n ? h.map((v) => v / n) : null; };
const mix = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });

// img: a small RGBA picture {data, width, height}. points: one body from MediaPipe.
export function clothes(img, points) {
  const ok = (i) => (points[i].visibility ?? 1) > 0.5;
  const read = (h, p) => {
    const x = Math.round(p.x * img.width), y = Math.round(p.y * img.height);
    if (x < 0 || y < 0 || x >= img.width || y >= img.height) return 0;
    const at = (y * img.width + x) * 4;
    addColour(h, img.data[at], img.data[at + 1], img.data[at + 2]);
    return 1;
  };
  const [ls, rs, lh, rh, lk, rk] = [11, 12, 23, 24, 25, 26].map((i) => points[i]);
  let top = null, legs = null;
  if (ok(11) && ok(12)) {
    const h = Array(BINS).fill(0);
    let n = 0;
    for (let v = 0.18; v < 0.86; v += 0.085) for (let u = 0.2; u < 0.81; u += 0.1) n += read(h, mix(mix(ls, rs, u), mix(lh, rh, u), v));
    if (n >= 20) top = done(h);
  }
  const h = Array(BINS).fill(0);
  let n = 0;
  for (const [a, b, i, j] of [[lh, lk, 23, 25], [rh, rk, 24, 26]]) {
    if (!ok(i) || !ok(j)) continue;
    const wide = Math.abs(lh.x - rh.x) * 0.18;
    for (let v = 0.25; v < 0.96; v += 0.07) for (const s of [-1, 0, 1]) { const p = mix(a, b, v); n += read(h, { x: p.x + s * wide, y: p.y }); }
  }
  if (n >= 12) legs = done(h);
  return top ? { top, legs } : null;
}

const same = (a, b) => a.reduce((s, v, i) => s + Math.sqrt(v * b[i]), 0); // 1 = same colours, 0 = nothing in common
export function likeness(a, b) {
  if (!a || !b) return 0;
  const top = same(a.top, b.top);
  return a.legs && b.legs ? Math.min(top, 0.6 * top + 0.4 * same(a.legs, b.legs) + 0.05) : top;
}
const average = (list) => list.length ? list[0].map((_, i) => list.reduce((s, h) => s + h[i], 0) / list.length) : null;
export const remember = (samples) => ({
  top: average(samples.map((s) => s.top)),
  legs: average(samples.map((s) => s.legs).filter(Boolean).length >= samples.length / 2 ? samples.map((s) => s.legs).filter(Boolean) : []),
});

// Picks the saved person out of everybody in the picture, or nobody.
export class OnlyYou {
  constructor() { this.strict = 0.85; this.forget(); }
  forget() { this.me = null; this.last = null; this.maybe = null; }
  learn(samples) { this.me = remember(samples); this.last = null; this.maybe = null; }
  // people: [{at: measure(), wears: clothes()}]. Returns {index, scores}; index -1 = you aren't there.
  pick(people, t) {
    const scores = people.map((p) => (p.at ? likeness(this.me, p.wears) : 0));
    if (!this.me) return { index: -1, scores };
    const close = (p, q) => q && t - q.t < 500 && Math.abs(p.x - q.x) < 0.15 && Math.max(p.size / q.size, q.size / p.size) < 1.4;
    let index = -1, best = 0;
    people.forEach((p, i) => {
      if (!p.at) return;
      const held = close(p.at, this.last);            // standing where you just were
      if (scores[i] < (held ? this.strict - 0.12 : this.strict)) return;
      const v = scores[i] + (held ? 0.1 : 0);
      if (v > best) { best = v; index = i; }
    });
    if (index < 0) { if (this.maybe && t - this.maybe.t > 300) this.maybe = null; return { index, scores }; }
    const at = { ...people[index].at, t };
    if (!close(at, this.last)) {                      // somebody new in this place: look a few times before trusting it
      this.maybe = close(at, this.maybe) ? { ...at, n: this.maybe.n + 1 } : { ...at, n: 1 };
      if (this.maybe.n < 4) return { index: -1, scores };
    }
    this.last = at; this.maybe = null;
    return { index, scores };
  }
}
