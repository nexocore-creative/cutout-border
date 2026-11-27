/* Geometry for uneven cut-out borders. All lengths are in "working pixels":
   the image is analysed at no more than 1500 px on its longest side. */
(function (root) {
  'use strict';
  const WORK = 1500;

  // Small seeded random generator, so a cut shape stays put while sliders move.
  function random(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Exact Euclidean distance to the nearest set pixel (Felzenszwalb and Huttenlocher).
  function distanceTo(mask, w, h) {
    const FAR = 1e12;
    const grid = new Float64Array(w * h);
    for (let i = 0; i < grid.length; i++) grid[i] = mask[i] ? 0 : FAR;
    const n = Math.max(w, h);
    const f = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
    const line = (start, stride, length) => {
      for (let q = 0; q < length; q++) f[q] = grid[start + q * stride];
      let k = 0;
      v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
      for (let q = 1; q < length; q++) {
        let s;
        for (;;) {
          const p = v[k];
          s = (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p);
          if (s > z[k]) break;
          k--;
        }
        v[++k] = q; z[k] = s; z[k + 1] = Infinity;
      }
      k = 0;
      for (let q = 0; q < length; q++) {
        while (z[k + 1] < q) k++;
        grid[start + q * stride] = (q - v[k]) * (q - v[k]) + f[v[k]];
      }
    };
    for (let x = 0; x < w; x++) line(x, w, h);
    for (let y = 0; y < h; y++) line(y * w, 1, w);
    const out = new Float32Array(w * h);
    for (let i = 0; i < out.length; i++) out[i] = Math.sqrt(grid[i]);
    return out;
  }

  // Connected regions of a mask (8-way). Returns the first pixel and size of each.
  function regions(mask, w, h) {
    const label = new Int32Array(w * h), stack = new Int32Array(w * h), list = [];
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i] || label[i]) continue;
      const id = list.length + 1;
      let top = 0, size = 0;
      stack[top++] = i;
      label[i] = id;
      while (top) {
        const p = stack[--top], x = p % w, y = (p / w) | 0;
        size++;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const q = ny * w + nx;
            if (mask[q] && !label[q]) { label[q] = id; stack[top++] = q; }
          }
        }
      }
      list.push({ id, start: i, size });
    }
    return { label, list };
  }

  // Marks everything the outside cannot reach as part of the shape.
  function fillHoles(mask, w, h) {
    const outside = new Uint8Array(w * h), stack = new Int32Array(w * h);
    let top = 0;
    const visit = (p) => { if (!mask[p] && !outside[p]) { outside[p] = 1; stack[top++] = p; } };
    for (let x = 0; x < w; x++) { visit(x); visit((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { visit(y * w); visit(y * w + w - 1); }
    while (top) {
      const p = stack[--top], x = p % w;
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (p >= w) visit(p - w);
      if (p < w * (h - 1)) visit(p + w);
    }
    for (let i = 0; i < mask.length; i++) mask[i] = outside[i] ? 0 : 1;
  }

  // alpha: the working image's alpha channel, already surrounded by `pad` empty pixels.
  function analyse(alpha, w, h) {
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < mask.length; i++) mask[i] = alpha[i] > 40 ? 1 : 0;
    fillHoles(mask, w, h);
    // Ignore stray specks.
    const { label, list } = regions(mask, w, h);
    const total = list.reduce((n, r) => n + r.size, 0);
    const keep = new Set(list.filter((r) => r.size > 0.002 * total).map((r) => r.id));
    let sx = 0, sy = 0, count = 0;
    for (let i = 0; i < mask.length; i++) {
      mask[i] = keep.has(label[i]) ? 1 : 0;
      if (mask[i]) { sx += i % w; sy += (i / w) | 0; count++; }
    }
    if (!count) return null;
    return { w, h, dist: distanceTo(mask, w, h), centre: [sx / count, sy / count] };
  }

  // Walks the outer outline of one region (Moore neighbourhood).
  function trace(label, id, start, w, h) {
    const ring = [[-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1]];
    const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && label[y * w + x] === id;
    const sx = start % w, sy = (start / w) | 0;
    const path = [[sx, sy]];
    let x = sx, y = sy, back = 0;
    for (let guard = 0; guard < w * h; guard++) {
      let found = false;
      for (let k = 1; k <= 8 && !found; k++) {
        const d = (back + k) % 8;
        const nx = x + ring[d][0], ny = y + ring[d][1];
        if (!on(nx, ny)) continue;
        const prev = ring[(d + 7) % 8];
        const px = x + prev[0] - nx, py = y + prev[1] - ny;
        back = ring.findIndex((r) => r[0] === px && r[1] === py);
        x = nx; y = ny; found = true;
      }
      if (!found || (x === sx && y === sy)) break;
      path.push([x, y]);
    }
    return path;
  }

  function sampler(scene) {
    const { w, h, dist } = scene;
    return (x, y) => dist[Math.min(h - 1, Math.max(0, y | 0)) * w + Math.min(w - 1, Math.max(0, x | 0))];
  }

  // Adds corners wherever a straight cut would come too close to the image.
  function straighten(poly, clearance, scene) {
    const at = sampler(scene);
    for (let pass = 0; pass < 12; pass++) {
      const out = [];
      let changed = false;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        out.push(a);
        const steps = Math.floor(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3) + 2;
        let low = Infinity, k = 0, lx = 0, ly = 0;
        for (let s = 0; s < steps; s++) {
          const x = a[0] + ((b[0] - a[0]) * s) / (steps - 1), y = a[1] + ((b[1] - a[1]) * s) / (steps - 1);
          const d = at(x, y);
          if (d < low) { low = d; k = s; lx = x; ly = y; }
        }
        if (low >= clearance - 1 || k === 0 || k === steps - 1) continue;
        let gx = at(lx + 3, ly) - at(lx - 3, ly), gy = at(lx, ly + 3) - at(lx, ly - 3);
        if (Math.hypot(gx, gy) < 1) { gx = lx - scene.centre[0]; gy = ly - scene.centre[1]; }
        const length = Math.hypot(gx, gy) || 1, push = clearance - low + 5;
        out.push([lx + (gx / length) * push, ly + (gy / length) * push]);
        changed = true;
      }
      poly = out;
      if (!changed) break;
    }
    return poly;
  }

  // Returns one polygon per separate shape: straight, irregular scissor cuts around it.
  function outlines(scene, { thickness, uneven, cut, seed }) {
    const { w, h, dist } = scene;
    const grown = new Uint8Array(w * h);
    for (let i = 0; i < grown.length; i++) grown[i] = dist[i] <= thickness ? 1 : 0;
    const { label, list } = regions(grown, w, h);
    const rnd = random(seed);
    const at = sampler(scene);
    return list.map((region) => {
      const path = trace(label, region.id, region.start, w, h);
      const along = [0];
      for (let i = 1; i <= path.length; i++) {
        const a = path[i - 1], b = path[i % path.length];
        along.push(along[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
      }
      const total = along[path.length];
      if (total < 8) return null;
      const point = (s) => {
        s = ((s % total) + total) % total;
        let lo = 0, hi = path.length;
        while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (along[mid] <= s) lo = mid; else hi = mid; }
        const a = path[lo], b = path[(lo + 1) % path.length];
        const t = (s - along[lo]) / (along[lo + 1] - along[lo] || 1);
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      };
      const spacing = Math.max(6, Math.min(cut, total / 8));
      const poly = [];
      let sign = 1;
      for (let s = 0; s < total - spacing * 0.4; s += spacing * (0.45 + 1.2 * rnd())) {
        const p = point(s), a = point(s - 12), b = point(s + 12);
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        let nx = (b[1] - a[1]) / length, ny = -(b[0] - a[0]) / length;
        if (at(p[0] + nx * 4, p[1] + ny * 4) < thickness) { nx = -nx; ny = -ny; } // point outward
        if (rnd() < 0.8) sign = -sign;
        const offset = sign * uneven * (0.25 + 0.75 * rnd());
        poly.push([p[0] + nx * offset, p[1] + ny * offset]);
      }
      return straighten(poly, thickness * 0.55, scene);
    }).filter((p) => p && p.length > 2);
  }

  root.Border = { WORK, analyse, outlines, distanceTo, random };
})(this);
