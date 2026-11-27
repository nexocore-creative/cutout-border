(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const { Border } = window;
  const MAX_PIXELS = 25e6;
  const SLIDERS = ['thickness', 'uneven', 'cut', 'grain'];
  const FIRST_SEED = 11;

  let source = null; // { bitmap, name, scene, ratio, pad, unit }
  let seed = FIRST_SEED;
  let queued = false;
  let loadId = 0;
  const output = document.createElement('canvas'); // full-size result

  function canvasOf(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  /* ---------- loading ---------- */

  async function load(file) {
    if (!file) return;
    const id = ++loadId;
    $('notice').textContent = 'Reading image…';
    let bitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch (e) {
      if (id === loadId) $('notice').textContent = 'That file could not be opened as an image.';
      return;
    }
    if (id !== loadId) return;
    const { width, height } = bitmap;
    if (width * height > MAX_PIXELS) { $('notice').textContent = 'This image is too large. Use one under 25 megapixels.'; return; }

    // Analyse a copy no bigger than 1500 px, with empty space around it for the border.
    const ratio = Math.min(1, Border.WORK / Math.max(width, height));
    const w = Math.max(1, Math.round(width * ratio)), h = Math.max(1, Math.round(height * ratio));
    const unit = Math.max(w, h) / Border.WORK; // slider values are relative to image size
    const pad = Math.ceil(260 * unit) + 8;
    const work = canvasOf(w + pad * 2, h + pad * 2);
    const ctx = work.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, pad, pad, w, h);
    const data = ctx.getImageData(0, 0, work.width, work.height).data;
    const alpha = new Uint8Array(work.width * work.height);
    for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
    let seeThrough = 0;
    for (let y = pad; y < pad + h; y++) {
      for (let x = pad; x < pad + w; x++) if (alpha[y * work.width + x] < 40) seeThrough++;
    }
    const scene = Border.analyse(alpha, work.width, work.height);
    if (!scene) { $('notice').textContent = 'This image is completely transparent.'; return; }

    if (source) source.bitmap.close();
    source = { bitmap, scene, ratio, pad, unit, name: (file.name || 'image').replace(/\.[^.]+$/, '') };
    seed = FIRST_SEED;
    $('drop').hidden = true;
    $('editor').hidden = false;
    $('notice').textContent = seeThrough < w * h * 0.005
      ? 'This image has no transparent background, so the border follows its rectangle.'
      : '';
    render();
  }

  /* ---------- drawing ---------- */

  const settings = () => Object.fromEntries(SLIDERS.map((id) => [id, Number($(id).value)]));

  // Smooth noise from a grid of random values.
  function noise(cell, rnd, w, h) {
    const cols = Math.ceil(w / cell) + 2, rows = Math.ceil(h / cell) + 2;
    const values = Float32Array.from({ length: cols * rows }, rnd);
    return (x, y) => {
      const gx = x / cell, gy = y / cell, ix = gx | 0, iy = gy | 0, fx = gx - ix, fy = gy - iy;
      const i = iy * cols + ix;
      const top = values[i] + (values[i + 1] - values[i]) * fx;
      const bottom = values[i + cols] + (values[i + cols + 1] - values[i + cols]) * fx;
      return top + (bottom - top) * fy;
    };
  }

  // Knocks speckles out of the outer part of the border, like worn print.
  function addGrain(ctx, polygons, view, amount, thickness) {
    const { scene, ratio, unit } = source;
    const { w, h } = scene;
    // Distance from the outer edge, measured at working size.
    const mask = canvasOf(w, h);
    const m = mask.getContext('2d', { willReadFrequently: true });
    fill(m, polygons, 1, 0, 0, '#000');
    const alpha = m.getImageData(0, 0, w, h).data;
    const outside = new Uint8Array(w * h);
    for (let i = 0; i < outside.length; i++) outside[i] = alpha[i * 4 + 3] < 128 ? 1 : 0;
    const depth = Border.distanceTo(outside, w, h);

    const { width, height } = ctx.canvas;
    const image = ctx.getImageData(0, 0, width, height);
    const rnd = Border.random(seed + 1);
    const cell = Math.max(1.5, (3 * unit) / ratio);
    const fine = noise(cell, rnd, width, height), patch = noise(cell * 11, rnd, width, height);
    const limit = 1.34 - (amount / 100) * 0.55;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4 + 3;
        if (!image.data[i]) continue;
        const wx = Math.min(w - 1, Math.max(0, ((x + view.x) * ratio) | 0));
        const wy = Math.min(h - 1, Math.max(0, ((y + view.y) * ratio) | 0));
        const at = wy * w + wx;
        if (depth[at] > thickness * 0.45 || scene.dist[at] <= 3) continue;
        if (fine(x, y) + 0.55 * patch(x, y) > limit) image.data[i] *= 0.08;
      }
    }
    ctx.putImageData(image, 0, 0);
  }

  function fill(ctx, polygons, scale, dx, dy, color) {
    ctx.fillStyle = color;
    for (const poly of polygons) {
      ctx.beginPath();
      poly.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](p[0] * scale - dx, p[1] * scale - dy));
      ctx.closePath();
      ctx.fill();
    }
  }

  function render() {
    if (!source) return;
    const { bitmap, scene, ratio, pad, unit } = source;
    const s = settings();
    for (const id of SLIDERS) $(`${id}Out`).textContent = s[id];
    $('unevenOut').textContent = s.uneven;
    const thickness = Math.max(3, s.thickness * unit);
    const polygons = Border.outlines(scene, {
      thickness, uneven: s.uneven * unit, cut: Math.max(8, s.cut * unit), seed,
    });

    // The result keeps the original size, growing only where the border sticks out.
    const scale = 1 / ratio, offset = pad * scale; // working pixel -> full-size pixel
    let x0 = offset, y0 = offset, x1 = offset + bitmap.width, y1 = offset + bitmap.height;
    for (const poly of polygons) {
      for (const [x, y] of poly) {
        x0 = Math.min(x0, x * scale - 2); y0 = Math.min(y0, y * scale - 2);
        x1 = Math.max(x1, x * scale + 2); y1 = Math.max(y1, y * scale + 2);
      }
    }
    x0 = Math.floor(x0); y0 = Math.floor(y0);
    output.width = Math.ceil(x1) - x0;
    output.height = Math.ceil(y1) - y0;
    const ctx = output.getContext('2d', { willReadFrequently: s.grain > 0 });
    fill(ctx, polygons, scale, x0, y0, $('color').value);
    if (s.grain > 0) addGrain(ctx, polygons, { x: x0, y: y0 }, s.grain, thickness);
    ctx.drawImage(bitmap, offset - x0, offset - y0);

    // On screen, trim the empty space so the sticker fills the preview.
    let left = output.width, top = output.height, right = 0, bottom = 0;
    for (const poly of polygons) {
      for (const [x, y] of poly) {
        left = Math.min(left, x * scale - x0); right = Math.max(right, x * scale - x0);
        top = Math.min(top, y * scale - y0); bottom = Math.max(bottom, y * scale - y0);
      }
    }
    const margin = Math.max(output.width, output.height) * 0.03;
    left = Math.max(0, left - margin); top = Math.max(0, top - margin);
    right = Math.min(output.width, right + margin); bottom = Math.min(output.height, bottom + margin);
    const preview = $('preview');
    const shrink = Math.min(1, 1800 / Math.max(right - left, bottom - top));
    preview.width = Math.max(1, Math.round((right - left) * shrink));
    preview.height = Math.max(1, Math.round((bottom - top) * shrink));
    const view = preview.getContext('2d');
    view.imageSmoothingQuality = 'high';
    view.drawImage(output, left, top, right - left, bottom - top, 0, 0, preview.width, preview.height);
    $('info').textContent = `Download size: ${output.width} × ${output.height} px`;
  }

  // At most one redraw per frame while a slider is moving.
  function schedule() {
    if (queued) return;
    queued = true;
    setTimeout(() => { queued = false; render(); }, 30);
  }

  /* ---------- controls ---------- */

  [...SLIDERS, 'color'].forEach((id) => $(id).addEventListener('input', schedule));
  $('shuffle').onclick = () => { seed = (seed + 1 + Math.floor(Math.random() * 100000)) >>> 0; render(); };
  $('reset').onclick = () => {
    [...SLIDERS, 'color'].forEach((id) => { $(id).value = $(id).defaultValue; });
    seed = FIRST_SEED;
    render();
  };

  $('editor').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!source) return;
    if (queued) render();
    const name = `${source.name}-border.png`;
    output.toBlob((blob) => {
      if (!blob) { $('notice').textContent = 'The PNG could not be created. Try a smaller image.'; return; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }, 'image/png');
  });

  $('file').addEventListener('change', (e) => { load(e.target.files[0]); e.target.value = ''; });
  $('another').onclick = () => $('file').click();
  addEventListener('paste', (e) => {
    const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
    if (file) { e.preventDefault(); load(file); }
  });
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    document.body.classList.add('dragging');
  });
  addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
  addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    document.body.classList.remove('dragging');
    load(e.dataTransfer.files[0]);
  });
})();
