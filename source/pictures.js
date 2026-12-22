// Models drawn in a picked color. One that names no color is Thingport's own gray render, tinted; one with several
// filaments is drawn here from its 3MF with only the close one changed. Each is made as its card scrolls into view.

import { distance } from "./match.js";
import { drawnColor, readPaint } from "./paint.js";
import { readThreeMf, recolor } from "./threemf.js";

/** A 3MF up to this is drawn as its card comes into view; a larger one when asked. */
export const DRAW_BY_ITSELF = 20 * 1024 * 1024;
/** What Thingport makes a render of. */
const DRAWABLE = /\.(stl|3mf|obj|step|stp|glb|gltf)$/i;
export const drawable = (files) => files.find((file) => DRAWABLE.test(file.name)) ?? null;

const SIZE = 480;
/** Waits between looks at a render Thingport is still making. */
const WAITS = [2000, 4000, 8000, 15_000, 15_000, 15_000, 15_000];
const KEPT = 400;

/** How solid something see-through is drawn: enough to make out its shape. */
const drawnOpacity = (opacity) => Math.max(0.3, opacity);

/** What fills a model's outline: its color, or a gradient up it as it prints, or its colors across it. */
function fillCss({ kind, colors, gradient }) {
  const drawn = colors.map(drawnColor);
  return kind === "multi" ? `linear-gradient(${gradient ? "to top" : "to right"}, ${drawn.join(", ")})` : drawn[0];
}

/** So many at a time, first come first served. */
function lanes(count) {
  let free = count;
  const queue = [];
  const next = () => {
    if (!free || !queue.length) return;
    free -= 1;
    const { work, resolve, reject } = queue.shift();
    work()
      .then(resolve, reject)
      .finally(() => {
        free += 1;
        next();
      });
  };
  return (work) =>
    new Promise((resolve, reject) => {
      queue.push({ work, resolve, reject });
      next();
    });
}

export function createPictures(thingport, root) {
  const jobs = new WeakMap();
  const made = new Map(); // key → promise of a blob: address, or null where there's no picture
  const reading = lanes(4);
  const drawing = lanes(1);
  let closed = false;
  let stage = null;

  function keep(key, make) {
    if (!made.has(key)) {
      made.set(
        key,
        make().catch(() => null),
      );
      if (made.size > KEPT) {
        const [oldest, picture] = made.entries().next().value;
        made.delete(oldest);
        void picture.then((url) => url && URL.revokeObjectURL(url));
      }
    }
    return made.get(key);
  }

  /** Thingport's gray render of a file, asked for again while it's being made. */
  const grayRender = (fileId) =>
    keep(`gray:${fileId}`, async () => {
      for (let tries = 0; !closed; tries += 1) {
        const res = await reading(() => thingport.api(`/plate/${encodeURIComponent(fileId)}/render.png${tries ? `?attempt=${tries}` : ""}`));
        if (res.ok) return URL.createObjectURL(await res.blob());
        const { code } = await res.json().catch(() => ({}));
        if (code !== "PREVIEW_GENERATING" || tries >= WAITS.length) return null;
        await new Promise((resolve) => setTimeout(resolve, WAITS[tries]));
      }
      return null;
    });

  async function openStage() {
    if (stage) return stage;
    const THREE = await thingport.library("three");
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(SIZE, SIZE, false);
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x9a9a9a, 1.9));
    const sun = new THREE.DirectionalLight(0xffffff, 1.7);
    sun.position.set(-0.6, -1, 1.6);
    scene.add(sun);
    stage = { THREE, renderer, scene, camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100) };
    stage.camera.up.set(0, 0, 1);
    return stage;
  }

  /** A gradient runs up a print; colors side by side in the strand, across it. */
  function blend(THREE, geometry, material, { colors, gradient }) {
    const at = geometry.getAttribute("position");
    const axis = gradient ? 2 : 0;
    geometry.computeBoundingBox();
    const [low, high] = [geometry.boundingBox.min.getComponent(axis), geometry.boundingBox.max.getComponent(axis)];
    const stops = colors.map((hex) => new THREE.Color(drawnColor(hex)));
    const shades = new Float32Array(at.count * 3);
    const shade = new THREE.Color();
    for (let i = 0; i < at.count; i += 1) {
      const place = ((at.array[i * 3 + axis] - low) / (high - low || 1)) * (stops.length - 1);
      const stop = Math.min(Math.floor(place), stops.length - 2);
      shade.lerpColors(stops[stop], stops[stop + 1], place - stop).toArray(shades, i * 3);
    }
    geometry.setAttribute("color", new THREE.BufferAttribute(shades, 3));
    material.color.set("#FFFFFF");
    material.vertexColors = true;
  }

  async function draw({ modelId, fileId, plate, changes, named, color: to }) {
    const { palette, parts: all } = await readThreeMf(await thingport.models.file(modelId, fileId));
    const colors = recolor(palette, changes, distance, named, [...new Set(all.map(({ slot }) => slot))]);
    // Changed, but nothing on this plate is in it: that would be a picture of something else.
    const changed = colors ? all.filter(({ slot }) => colors[slot] === to) : [];
    if (!changed.length) return null;
    // Plates lie far apart: only the first with the color is drawn, or each would be a speck.
    const first = changed.some((part) => part.plate === plate)
      ? (plate ?? Infinity)
      : changed.reduce((least, part) => Math.min(least, part.plate ?? Infinity), Infinity);
    const parts = Number.isFinite(first) ? all.filter((part) => part.plate === first) : all;
    const { THREE, renderer, scene, camera } = await openStage();
    const group = new THREE.Group();
    for (const { slot, positions } of parts) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geometry.computeVertexNormals();
      const paint = readPaint(colors[slot]) ?? { kind: "solid", colors: ["#BDBDBD"] };
      const material = new THREE.MeshLambertMaterial({ color: drawnColor(paint.colors[0]), side: THREE.DoubleSide });
      if (paint.kind === "see") Object.assign(material, { transparent: true, opacity: drawnOpacity(paint.opacity), depthWrite: false });
      if (paint.kind === "multi") blend(THREE, geometry, material, paint);
      group.add(new THREE.Mesh(geometry, material));
    }
    try {
      const box = new THREE.Box3().setFromObject(group);
      const middle = box.getCenter(new THREE.Vector3());
      const reach = box.getSize(new THREE.Vector3()).length() || 1;
      const away = new THREE.Vector3(0.55, -1, 0.75).normalize();
      camera.position.copy(middle).addScaledVector(away, reach);
      camera.lookAt(middle);
      camera.near = 0.01;
      camera.far = reach * 2;
      camera.updateMatrixWorld();
      // As close as its box allows, seen from there.
      let half = 0;
      for (let i = 0; i < 8; i += 1) {
        const corner = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
        corner.applyMatrix4(camera.matrixWorldInverse);
        half = Math.max(half, Math.abs(corner.x), Math.abs(corner.y));
      }
      half *= 1.04;
      Object.assign(camera, { left: -half, right: half, top: half, bottom: -half });
      camera.updateProjectionMatrix();
      scene.add(group);
      renderer.render(scene, camera);
      const blob = await new Promise((resolve) => renderer.domElement.toBlob(resolve));
      return blob && URL.createObjectURL(blob);
    } finally {
      scene.remove(group);
      for (const mesh of group.children) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
    }
  }

  async function show(el, job) {
    const { kind, color } = job;
    let url;
    if (kind === "tint") url = await grayRender(job.fileId);
    else {
      const key = `drawn:${job.fileId}:${job.plate}:${job.changes.join()}:${color}`;
      // Scrolled past, or drawn again, before its turn: not worth reading a file for.
      if (!made.has(key) && !(await drawing(async () => el.isConnected))) return;
      url = await keep(key, () => drawing(() => draw(job)));
    }
    if (closed || !el.isConnected || jobs.get(el) !== job) return;
    el.classList.remove("rp-wait");
    // The model's own picture stays, and what's under it says so.
    if (!url) return void job.failed?.();
    const picture = document.createElement("div");
    picture.className = kind === "tint" ? "rp-tint" : "rp-drawn";
    const paint = readPaint(color);
    if (paint?.kind === "see") picture.classList.add("rp-glass");
    if (kind === "tint") {
      const fill = document.createElement("div");
      if (paint.kind === "see") picture.style.opacity = String(drawnOpacity(paint.opacity) + 0.15);
      fill.style.background = fillCss(paint);
      fill.style.maskImage = `url("${url}")`;
      fill.style.webkitMaskImage = `url("${url}")`;
      picture.append(fill);
    }
    const img = document.createElement("img");
    img.src = url;
    img.alt = "";
    picture.append(img);
    el.classList.toggle("rp-behind", paint?.kind === "see");
    el.replaceChildren(picture);
    job.done?.();
  }

  const start = (el) => {
    const job = jobs.get(el);
    if (!job) return;
    el.classList.add("rp-wait");
    void show(el, job);
  };
  const watcher = new IntersectionObserver(
    (seen) => {
      for (const { target, isIntersecting } of seen) {
        if (!isIntersecting) continue;
        watcher.unobserve(target);
        start(target);
      }
    },
    { root, rootMargin: "200px" },
  );

  return {
    /** Fills an element with a picture once it's in view: `{ kind: "tint" | "draw", color, … }`. */
    watch(el, job) {
      jobs.set(el, job);
      watcher.observe(el);
    },
    /** One that waits to be asked: a large file. */
    now(el, job) {
      jobs.set(el, job);
      start(el);
    },
    /** Before the cards are drawn again. */
    clear: () => watcher.disconnect(),
    close() {
      closed = true;
      watcher.disconnect();
      for (const picture of made.values()) void picture.then((url) => url && URL.revokeObjectURL(url));
      stage?.renderer.dispose();
      stage?.renderer.forceContextLoss?.();
    },
  };
}
