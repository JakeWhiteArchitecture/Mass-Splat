// MassSplat. This file is loaded as an ordinary script, not as type="module", so that the page still works when
// index.html is opened straight from disk: browsers refuse to load a module file from a file:// page. The libraries
// are therefore brought in with import() here; the versions are pinned in the import map in index.html.
(async () => {
"use strict";
const [THREE, { OrbitControls }, { GLTFExporter }, { RoomEnvironment }, { SparkShadow },
  { SparkRenderer, SplatMesh, PackedSplats, SplatEdit, SplatEditSdf, SplatEditSdfType, SplatEditRgbaBlendMode, writeSpz, transcodeSpz }] = await Promise.all([
  import("three"),
  import("three/addons/controls/OrbitControls.js"),
  import("three/addons/exporters/GLTFExporter.js"),
  import("three/addons/environments/RoomEnvironment.js"),
  import("spark-shadow"),
  import("@sparkjsdev/spark"),
]);

const $ = (id) => document.getElementById(id);
const view = $("view"), hud = $("hud");
const UP = new THREE.Vector3(0, 1, 0);

// ---------- Scene ----------
// WebGL's own anti-aliasing is off unless asked for in Settings: Spark's advice is that it does nothing for splats and
// slows them a good deal. Saved pictures have their edges smoothed another way (see shot).
let smooth = false; try { smooth = localStorage.getItem("masssplat.smooth") === "1"; } catch (e) { /* no storage */ }
const renderer = new THREE.WebGLRenderer({ antialias: smooth });
const gpuName = (() => { try { const gl = renderer.getContext(), x = gl.getExtension("WEBGL_debug_renderer_info"); return String(x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)); } catch (e) { return "unknown"; } })();
if (/swiftshader|llvmpipe|software|basic render/i.test(gpuName)) $("gpuWarn").classList.remove("hidden");
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
view.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x202329);
// Two cameras share one viewpoint: the ordinary perspective one, and a parallel one (no perspective: things do not
// get smaller with distance). "camera" is whichever is in use - see "Perspective / parallel" below.
const persp = new THREE.PerspectiveCamera(55, 1, 0.02, 3000);
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.02, 3000);
let camera = persp;
camera.position.set(12, 8, 14);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
const spark = new SparkRenderer({ renderer });
scene.add(spark);

// sky fill kept low and the sun strong, so faces turned from the sun, and faces in another mass's shadow, read dark
scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8a80, 0.55));
const sun = new THREE.DirectionalLight(0xffffff, 2.8);
sun.position.set(30, 50, 20);
// Sun shadows. Masses on masses: three.js's own shadow map (it knows which way each face points, so faces turned from
// the sun aren't darkened twice). Masses onto the scan: spark-shadow (MIT, by hh-hang), which shades the real ground
// splat by splat. The scan can also throw shadows itself (Settings), off by default: it shades its own splats too,
// which speckles a scan that already has its daylight baked in.
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
sun.shadow.intensity = 0.6; sun.shadow.radius = 3; sun.shadow.bias = -0.002;   // a larger bias: splats are fuzzy, and a small one speckles
let sshadow = null, shadowsLive = false, shadowsStale = true;
const shadowRegs = new Set();
// Re-light the scan for shadows, but only while something casts one (a mass, or the scan itself if that is ticked).
// Each time spark-shadow redraws its shadows Spark has to go through every splat of the scan again, so with nothing
// to cast a shadow the scan is switched to "no shadows" once and then left alone.
function updateShadows() {
  if (!sshadow) return;
  const casts = sun.castShadow && (masses.some((m) => m.kind !== "remove") || models.length > 0 || $("scanShadows").checked);
  if (splat) splat.receiveShadow = casts;
  if (casts || shadowsLive || shadowsStale) sshadow.update();
  shadowsLive = casts; shadowsStale = false;
}
// keep spark-shadow's list in step with what's in the scene: every mass face casts and receives; the heal and clone
// patches only receive (they lie flat on the ground)
function syncShadows() {
  if (!sshadow) return;
  const want = new Set();
  massGroup.traverse((o) => {
    if (!o.isMesh || !o.geometry || o.userData.noShadow) return;
    // a mirror's look is its reflection, which doesn't dim in shade: a shadow layer over it would only grey it out
    want.add(o);
  });
  // imported models: each part that is showing (a very large model is left out - it still shades itself)
  for (const m of models) if (m.parts.length <= 1500) for (const o of m.parts) if (o.visible && o.castShadow && !o.isSkinnedMesh && !o.isInstancedMesh && !o.userData.noShadow) want.add(o);
  for (const pm of [...healMeshes.values(), paintMesh]) if (pm && pm.parent) { pm.castShadow = false; pm.receiveShadow = true; want.add(pm); }
  for (const o of shadowRegs) if (!want.has(o)) { sshadow.remove(o); shadowRegs.delete(o); shadowsStale = true; }
  for (const o of want) if (!shadowRegs.has(o)) {
    if (o.isMesh && !o.isSplatMesh && o.castShadow === undefined) o.castShadow = true;
    try { sshadow.add(o); shadowRegs.add(o); shadowsStale = true; } catch (e) { o.userData.noShadow = true; }
  }
  // spark-shadow also lays a shadow film over each mass; three.js already shades the masses properly, so the film
  // is kept but drawn invisibly
  for (const o of shadowRegs) if (o.isMesh) for (const c of o.children) if (c.name === "SparkShadowReceiver" && c.material.colorWrite) c.material.colorWrite = false;
}
scene.add(sun.target);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;   // neutral reflections until you capture the site
scene.environmentIntensity = 0.3;
scene.add(sun);

let level = 0;   // the horizontal plane new masses are drawn on (m)
let groundY = 0; // the ground, set by the import wizard
const grid = new THREE.GridHelper(60, 60, 0x5a6070, 0x3a3f48);
grid.material.transparent = true; grid.material.opacity = 0.5;
scene.add(grid);
const massGroup = new THREE.Group(); scene.add(massGroup);
const modelGroup = new THREE.Group(); scene.add(modelGroup);   // imported OBJ / FBX models
let models = [], curModel = null, pendingModels = [], modelSeq = 0;
// The four-elevation mode's settings (see "Four elevations").
// c: the spot all four look at · mpp: metres per screen pixel · twist: degrees, anticlockwise seen from above ·
// cut: how far in front of the centre each view is cut (m) · far: how deep beyond the cut is drawn (0: all) ·
// top, bot, l, r: the crop, in metres from the centre (top and bottom shared, left and right per view)
const elev = { on: false, set: false, c: new THREE.Vector3(), mpp: 0.02, twist: 0, cut: [10, 10, 10, 10], far: 0, top: 3, bot: -3, l: [-5, -5, -5, -5], r: [5, 5, 5, 5],
  mass: true, bg: "white", scale: 100, dpi: 150, as: "png", move: false, gen: 0, hover: 0,
  sx: [1, 1, 1, 1], sy: [1, 1, 1, 1],                        // pieces each elevation's crop is split into, across and down
  tidy: 0,                                                   // floaters hidden while the elevations are open: 0 none, 1 a few, 2 more, 3 most
  planCut: 0,                                                // the plan is cut this far above the bottom of the crop (0: seen from above)
  map: { open: true, big: false, x: null, y: null, c: new THREE.Vector3(), mpp: 0, shot: null, align: null } };   // the little plan

const removeGroup = new THREE.Group(); scene.add(removeGroup);
// Remove boxes that are waiting to be processed show the splats inside them at half strength (dimEdit), so you can
// see what will go. Once processed, the splats are made transparent in the scan's data (see applyDataCuts); cutEdit
// hides them on screen straight away, and is dropped again once the data change has reached the screen.
const cutEdit = new SplatEdit({ rgbaBlendMode: SplatEditRgbaBlendMode.MULTIPLY, softEdge: 0.02 });
const dimEdit = new SplatEdit({ rgbaBlendMode: SplatEditRgbaBlendMode.MULTIPLY, softEdge: 0.02 });
scene.add(cutEdit); scene.add(dimEdit);
const markers = new THREE.Group(); scene.add(markers);

function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  renderer.setSize(w, h); fitCamera();
}
function fitCamera() {
  const a = view.clientWidth / Math.max(1, view.clientHeight);
  persp.aspect = a; persp.updateProjectionMatrix();
  ortho.left = -ortho.top * a; ortho.right = ortho.top * a; ortho.bottom = -ortho.top; ortho.updateProjectionMatrix();
}

// ---------- Perspective / parallel ----------
// The parallel camera always stands exactly where the perspective one would to show the same amount of the scene at
// the orbit centre, so switching between the two changes nothing but the perspective. Zooming a parallel view really
// changes its size, not its position, so each frame the size is folded back into "how far away" and the camera is
// stepped to match; if something else moved the camera, the size follows the distance instead.
const halfTan = () => Math.tan(persp.fov * Math.PI / 360);
function orthoKeep() {
  const off = ortho.position.clone().sub(controls.target), d = Math.max(1e-6, off.length());
  if (ortho.zoom !== 1) {                                    // zoomed: the view got bigger or smaller
    ortho.top /= ortho.zoom; ortho.zoom = 1;
    ortho.position.copy(controls.target).addScaledVector(off, ortho.top / halfTan() / d);
  } else if (Math.abs(d * halfTan() - ortho.top) > 1e-7 * d) ortho.top = d * halfTan();   // moved: size follows
  else return;
  fitCamera();
}
function setParallel(on) {
  on = !!on;
  if ((camera === ortho) !== on) {
    const from = camera, to = on ? ortho : persp;
    to.position.copy(from.position); to.quaternion.copy(from.quaternion); to.up.copy(from.up);
    if (on) { ortho.zoom = 1; ortho.top = Math.max(1e-6, from.position.distanceTo(controls.target)) * halfTan(); }
    camera = to; controls.object = to; fitCamera(); controls.update();
    spark.sortRadial = !on;                                  // parallel: order splats by depth, not by distance
    spark.sortedCenter.set(1e9, 1e9, 1e9);                   // (and do that again now)
  }
  $("bView").classList.toggle("on", on); $("bViewText").textContent = on ? "Parallel" : "Perspective";
}
// How far away the camera is, for things that scale with it (in parallel view: how far a perspective one would be).
const camDist = (p) => Math.max(1e-3, camera.position.distanceTo(p));
addEventListener("resize", () => { if (elev.on) evTouch(); else if (plan.on) plTouch(); else resize(); }); resize();
renderer.setAnimationLoop(frame);   // see "Speed" below

// ---------- Working note ----------
// A long job (healing a hole, mostly) is done in short bursts with a pause between them, so the page never stops
// answering and the browser never offers to stop the script. busy("text") shows a small note with a spinner;
// busy("text", true) also keeps clicks and keys out until the job is done; busy() takes it away.
// View-dependent colour, seen straight on. Spark works out each splat's view-dependent colour from the direction
// between the camera and that splat. That is right for an ordinary view, but an elevation has no perspective: its
// camera stands on the cut plane, often in the middle of the scene, so a tree well off to one side, or foliage high
// above, would be coloured as if seen steeply from the side or from below - angles the capture rarely saw, where the
// colour is guesswork (often far too pale). While shStraight.on, the colour is worked out from a point ten kilometres
// back along the view instead, so every splat is coloured as seen straight on, the way the drawing shows it. Only the
// colour changes: where and how the splats are drawn is left to the real camera.
const shStraight = { on: false };
{
  const was = SplatMesh.prototype.update, m = new THREE.Matrix4(), back = new THREE.Vector3();
  SplatMesh.prototype.update = function (o) {
    if (shStraight.on && o?.viewToWorld) {
      m.copy(o.viewToWorld); back.setFromMatrixColumn(m, 2).normalize().multiplyScalar(1e4);   // (the camera looks along its -z)
      m.elements[12] += back.x; m.elements[13] += back.y; m.elements[14] += back.z; o = { ...o, viewToWorld: m };
    }
    return was.call(this, o);
  };
}
const erase = { strokes: [], stroke: null, hit: null, cache: null, moved: 0, raf: 0, dirty: false, lodStale: false, pending: null };   // (see "Erase")
const job = { on: false, block: false, hold: false, last: 0, longest: 0 };   // longest: the longest burst of the last heal, in ms
function busy(text, block) {
  job.on = !!text; job.block = !!text && !!block;
  $("busy").classList.toggle("hidden", !text); $("busy").classList.toggle("block", job.block);
  if (text) $("busyText").textContent = text;
}
// Called often from inside a long job: if about a twentieth of a second has gone by, hand back to the browser for a
// moment (which also lets it redraw the note, with the new text if one is given).
async function breathe(text) {
  const run = performance.now() - job.last; if (run > job.longest) job.longest = run;
  if (run < 40) return;
  if (text) $("busyText").textContent = text;
  await new Promise((r) => setTimeout(r, 0));
  job.last = performance.now();
}

// ---------- Splat ----------
let splat = null, splatName = "";
async function loadSplat(file) {
  if (splat) { sshadow?.remove(splat); scene.remove(splat); splat.dispose?.(); splat = null; cutSaved.clear(); dropHeals(); showingOriginal = false; peekOriginal = false; showOriginalUI(); erase.strokes = []; erase.stroke = erase.hit = erase.cache = null; erase.lodStale = false; eraseRing(null); }
  clearTimeout(lod.timer); lod.job++; lod.state = "none"; lod.wanted = false; speed.q = 1; speed.rest = speed.moveMs = 0;
  $("splatInfo").textContent = "Loading " + file.name + "…"; busy("Opening " + file.name + "…");
  const bytes = new Uint8Array(await file.arrayBuffer());
  splatName = file.name;
  splat = new SplatMesh({ fileBytes: bytes, fileName: file.name, raycastable: true });
  // The file type's usual way up: trained PLY/SPLAT files mostly come y-down (upside down here), Niantic/Scaniverse
  // SPZ files y-up. It is only a first guess: plenty of files are z-up or sit at whatever angle the capture gave
  // them, so once the scan is read standUp() looks for its ground and stands it on that.
  fileQuat.set(0, 0, 0, 1); if (!/\.spz$/i.test(file.name)) fileQuat.set(1, 0, 0, 0);
  splat.quaternion.copy(fileQuat);
  scene.add(splat);
  try { await splat.initialized; } catch (e) { $("splatInfo").textContent = "Could not read that file: " + e.message; busy(); return; }
  // (a .ply saved from here is already level and in place: it is left exactly as it is)
  const own = /\.ply$/i.test(file.name) && new TextDecoder("latin1").decode(bytes.subarray(0, 120)).includes("comment MassSplat");
  wiz.flipped = false; wiz.auto = !pendingSplatState && !own && standUp();
  try {
    if (!sshadow) sshadow = new SparkShadow({ renderer, light: sun, alphaThreshold: 0.35 });
    splat.castShadow = $("scanShadows").checked; splat.receiveShadow = true; sshadow.add(splat);
  } catch (e) { console.warn("spark-shadow unavailable", e); sshadow = null; }
  $("drop").classList.add("hidden");
  $("splatInfo").textContent = `${file.name} · ${splat.packedSplats?.numSplats?.toLocaleString?.() ?? ""} splats`;
  if (speed.on && (splat.packedSplats?.numSplats ?? 0) > 200000) buildLod();   // get the thinned-out copy ready now (see "Speed")
  resetSliders();
  if (pendingSplatState) { applySplatState(pendingSplatState); pendingSplatState = null; wizGo(5); }
  else { frameSplat(); wizGo(1); }
  busy();
  syncVoids(true);   // anything already removed in an opened project is removed from this scan too
  eraseApplyPending();   // and anything erased by hand
}
// Stand the scan on its own ground (see findUp). Turns it the least it can from the file type's usual way up, so a
// scan that was already right barely moves. False, and nothing changed, when no ground could be made out.
const fileQuat = new THREE.Quaternion();
function standUp() {
  const n = splat.packedSplats?.numSplats ?? 0, step = Math.max(1, Math.floor(n / 30000)), P = [];
  try { splat.packedSplats.forEachSplat((i, c, sc, q, op) => { if (i % step === 0 && op > 0.2) P.push(c.x, c.y, c.z); }); } catch (e) { return false; }
  const hint = UP.clone().applyQuaternion(fileQuat.clone().invert());
  const found = findUp(P, [hint.x, hint.y, hint.z]); if (!found) return false;
  const up = new THREE.Vector3().fromArray(found.up).applyQuaternion(fileQuat);
  splat.quaternion.copy(new THREE.Quaternion().setFromUnitVectors(up, UP).multiply(fileQuat));
  return true;
}
function frameSplat() {
  // Frame the dense middle of the capture, not its far-off splats: Niantic and similar captures wrap the scene
  // in a background sphere a couple of hundred metres out, and a bounding box would put the camera outside it.
  splat.updateMatrixWorld(true);
  const xs = [], ys = [], zs = [], n = splat.packedSplats?.numSplats ?? 0, step = Math.max(1, Math.floor(n / 20000));
  try {
    splat.packedSplats.forEachSplat((i, c) => { if (i % step === 0) { xs.push(c.x); ys.push(c.y); zs.push(c.z); } });
  } catch (e) { /* fall back to the box below */ }
  let c, r;
  if (xs.length > 10) {
    const med = (a) => a.slice().sort((p, q) => p - q)[a.length >> 1];
    const m = new THREE.Vector3(med(xs), med(ys), med(zs));
    const d = xs.map((x, i) => Math.hypot(x - m.x, ys[i] - m.y, zs[i] - m.z)).sort((p, q) => p - q);
    r = d[Math.floor(d.length * 0.4)] * splat.scale.x || 5;
    c = m.applyMatrix4(splat.matrixWorld);
  } else {
    const box = splat.getBoundingBox(true).clone().applyMatrix4(splat.matrixWorld);
    c = box.getCenter(new THREE.Vector3()); r = box.getSize(new THREE.Vector3()).length() / 2 || 5;
  }
  controls.target.copy(c);
  camera.position.copy(c).add(new THREE.Vector3(0.6, 0.45, 0.7).normalize().multiplyScalar(r * 3));
}
$("bLoad").onclick = () => $("file").click();
$("file").onchange = (e) => e.target.files[0] && loadSplat(e.target.files[0]);
addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => {
  e.preventDefault();
  const f = e.dataTransfer.files[0]; if (!f) return;
  if (elev.on) evClose();
  if (plan.on) plClose();
  if ([...e.dataTransfer.files].some((x) => /\.(obj|fbx)$/i.test(x.name))) return importModel([...e.dataTransfer.files]);
  if (f.name.endsWith(".json")) openProject(f); else loadSplat(f);
});

function rotateAbout(obj, axis, angle, pivot) {
  obj.position.sub(pivot).applyAxisAngle(axis, angle).add(pivot);
  obj.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(axis, angle));
}
$("wFlip").onclick = () => { if (splat) { rotateAbout(splat, new THREE.Vector3(1, 0, 0), Math.PI, controls.target.clone()); wiz.flipped = !wiz.flipped; } };
$("wTipX").onclick = () => splat && rotateAbout(splat, new THREE.Vector3(1, 0, 0), Math.PI / 2, controls.target.clone());
$("wTipZ").onclick = () => splat && rotateAbout(splat, new THREE.Vector3(0, 0, 1), Math.PI / 2, controls.target.clone());
$("wAsFile").onclick = () => {   // undo standUp(): back to the file type's usual way up
  if (!splat) return;
  splat.position.set(0, 0, 0); splat.quaternion.copy(fileQuat); wiz.auto = wiz.flipped = false; resetSliders(); frameSplat(); wizGo(1);
};
const sliders = { rotY: [UP], tiltX: [new THREE.Vector3(1, 0, 0)], tiltZ: [new THREE.Vector3(0, 0, 1)] };
for (const id in sliders) {
  sliders[id].last = 0;
  $(id).oninput = (e) => {
    const v = +e.target.value, d = THREE.MathUtils.degToRad(v - sliders[id].last);
    sliders[id].last = v;
    if (splat) rotateAbout(splat, sliders[id][0], d, controls.target.clone());
  };
}
function resetSliders() { for (const id in sliders) { sliders[id].last = 0; $(id).value = 0; } }

// The working plane new masses are drawn on: the horizontal drawing level, or an upright surface picked in the scan.
let work = { kind: "h" };
const guides = new THREE.Group(); scene.add(guides);
const surfGrid = new THREE.GridHelper(4, 40, 0xf08a24, 0xc07a3a);
surfGrid.material.transparent = true; surfGrid.material.opacity = 0.55; surfGrid.visible = false; guides.add(surfGrid);
const surfPatch = new THREE.Mesh(new THREE.CircleGeometry(1, 48),
  new THREE.MeshBasicMaterial({ color: 0xf08a24, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false }));
surfPatch.visible = false; guides.add(surfPatch);
function setLevel(y) {
  level = y; grid.position.y = y; work = { kind: "h" }; surfGrid.visible = false;
  $("surfInfo").textContent = `Plane: level ${y.toFixed(2)} m`;
}
function showSurface(f) {
  const col = { h: 0x3d9cf0, v: 0xf08a24, s: 0xe0453a }[f.kind];
  surfPatch.material.color.setHex(col);
  surfPatch.position.copy(f.o); surfPatch.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), f.n);
  surfPatch.scale.setScalar(f.radius); surfPatch.visible = true;
  if (f.kind === "v") {
    // grid lines level and plumb on the wall: grid x along the wall, grid normal out of the wall
    const u = new THREE.Vector3().crossVectors(UP, f.n).normalize();
    const w = new THREE.Vector3().crossVectors(u, f.n).normalize();
    surfGrid.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, f.n, w));
    surfGrid.position.copy(f.o).addScaledVector(f.n, 0.004);
    surfGrid.scale.setScalar(THREE.MathUtils.clamp(f.radius * 10, 0.5, 4) / 4);
    surfGrid.visible = true;
  } else surfGrid.visible = false;
}
// Eigenvalues and eigenvectors (columns of V) of a symmetric 3x3 matrix, by Jacobi rotations.
function eigSym3(a) {
  const A = a.map((r) => r.slice()), V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 40; sweep++) {
    if (A[0][1] ** 2 + A[0][2] ** 2 + A[1][2] ** 2 < 1e-24) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(A[p][q]) < 1e-30) continue;
      const th = (A[q][q] - A[p][p]) / (2 * A[p][q]);
      const t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { const x = A[k][p], y = A[k][q]; A[k][p] = c * x - s * y; A[k][q] = s * x + c * y; }
      for (let k = 0; k < 3; k++) { const x = A[p][k], y = A[q][k]; A[p][k] = c * x - s * y; A[q][k] = s * x + c * y; }
      for (let k = 0; k < 3; k++) { const x = V[k][p], y = V[k][q]; V[k][p] = c * x - s * y; V[k][q] = s * x + c * y; }
    }
  }
  return { vals: [A[0][0], A[1][1], A[2][2]], V };
}
// Which way is up in a scan, from the scan alone. P is a flat list of splat centres (x, y, z, ...) in the scan's own
// frame; hint is the way up its file type suggests. It finds the big flat surfaces in the dense middle of the scan,
// then picks the ground from them: the one that holds a lot of splats, has the rest of the scan standing on one side
// of it, and across which the scan is thin (a site is wider than it is tall, so it is thin measured up from the
// ground and deep measured out from a wall), and with the far-off background (sky, distant trees) all on the same
// side of it as the scan (nothing far away shows from under the ground, but plenty shows past a wall). A surface
// that agrees with the file type counts for more. Walls are then used as plumb lines, so a sloping lawn does not tip
// the building. Returns { up, share, ... } or null when nothing flat enough is found. The same file always gives
// the same answer.
function findUp(P, hint = [0, 1, 0]) {
  const N = Math.floor(P.length / 3); if (N < 600) return null;
  const med = (k) => { const a = new Float64Array(N); for (let i = 0; i < N; i++) a[i] = P[i * 3 + k]; a.sort(); return a[N >> 1]; };
  const m = [med(0), med(1), med(2)], d = new Float64Array(N);
  for (let i = 0; i < N; i++) d[i] = Math.hypot(P[i * 3] - m[0], P[i * 3 + 1] - m[1], P[i * 3 + 2] - m[2]);
  const R = d.slice().sort()[Math.floor(N * 0.75)]; if (!(R > 0)) return null;     // drop the far-off background
  const keep = []; for (let i = 0; i < N; i++) if (d[i] <= R) keep.push(i);
  const skip = Math.max(1, Math.floor(keep.length / 8000)), C = [];
  for (let k = 0; k < keep.length; k += skip) { const i = keep[k] * 3; C.push(P[i] - m[0], P[i + 1] - m[1], P[i + 2] - m[2]); }
  const M = C.length / 3, tol = R * 0.012, used = new Uint8Array(M);
  const far = [], fskip = Math.max(1, Math.floor((N - keep.length) / 3000));       // a sample of the background
  for (let i = 0, k = 0; i < N; i++) if (d[i] > R && k++ % fskip === 0) far.push(P[i * 3] - m[0], P[i * 3 + 1] - m[1], P[i * 3 + 2] - m[2]);
  let seed = 20240607; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const height = (n, o, i) => n[0] * C[i * 3] + n[1] * C[i * 3 + 1] + n[2] * C[i * 3 + 2] - o;
  const planes = [];
  for (let round = 0; round < 7; round++) {
    const free = []; for (let i = 0; i < M; i++) if (!used[i]) free.push(i);
    if (free.length < 300) break;
    // try planes through a splat and two of its neighbours (neighbours are far likelier to share a surface)
    let best = null;
    for (let it = 0; it < 900; it++) {
      const a = free[Math.floor(rnd() * free.length)] * 3; let b = -1, c = -1, db = Infinity, dc = Infinity;
      for (let k = 0; k < 24; k++) {
        const j = free[Math.floor(rnd() * free.length)] * 3, dj = Math.hypot(C[j] - C[a], C[j + 1] - C[a + 1], C[j + 2] - C[a + 2]);
        if (dj < tol * 6) continue;
        if (dj < db) { c = b; dc = db; b = j; db = dj; } else if (dj < dc) { c = j; dc = dj; }
      }
      if (c < 0) continue;
      const ux = C[b] - C[a], uy = C[b + 1] - C[a + 1], uz = C[b + 2] - C[a + 2], vx = C[c] - C[a], vy = C[c + 1] - C[a + 1], vz = C[c + 2] - C[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const L = Math.hypot(nx, ny, nz);
      if (L < db * dc * 0.3) continue;                                  // the three are too close to one line
      nx /= L; ny /= L; nz /= L; const o = nx * C[a] + ny * C[a + 1] + nz * C[a + 2];
      let cnt = 0; for (const i of free) if (Math.abs(nx * C[i * 3] + ny * C[i * 3 + 1] + nz * C[i * 3 + 2] - o) < tol) cnt++;
      if (!best || cnt > best.cnt) best = { cnt, n: [nx, ny, nz], o };
    }
    if (!best || best.cnt < M * 0.015) break;
    // tidy the fit: least squares through the splats on it, twice
    let { n, o } = best, on = [];
    for (let pass = 0; pass < 2; pass++) {
      on = free.filter((i) => Math.abs(height(n, o, i)) < tol);
      if (on.length < 20) break;
      const c = [0, 0, 0]; for (const i of on) for (let k = 0; k < 3; k++) c[k] += C[i * 3 + k] / on.length;
      const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      for (const i of on) for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) A[p][q] += (C[i * 3 + p] - c[p]) * (C[i * 3 + q] - c[q]);
      const e = eigSym3(A), k = e.vals.indexOf(Math.min(...e.vals));
      n = [e.V[0][k], e.V[1][k], e.V[2][k]]; o = dot(n, c);
    }
    for (const i of on) used[i] = 1;
    // how deep the middle of the scan is across this surface, and which side of it the rest stands on
    let mean = 0, sq = 0, above = 0, below = 0;
    for (let i = 0; i < M; i++) { const h = height(n, o, i); mean += h / M; sq += h * h / M; if (h > 3 * tol) above++; else if (h < -3 * tol) below++; }
    const depth = Math.sqrt(Math.max(1e-12, sq - mean * mean)) / R, off = (above + below) / M, sided = Math.max(above, below) / Math.max(1, above + below);
    // the background: counted only where it is clearly off the surface (more than about 6 degrees above or below it)
    let fa = 0, fb = 0;
    for (let i = 0; i < far.length; i += 3) { const h = n[0] * far[i] + n[1] * far[i + 1] + n[2] * far[i + 2] - o, r = Math.hypot(far[i], far[i + 1], far[i + 2]) * 0.1; if (h > r) fa++; else if (h < -r) fb++; }
    const farSeen = fa + fb >= far.length / 3 * 0.2 && fa + fb >= 40;
    const sign = off > 0.1 && sided > 0.6 ? (above >= below ? 1 : -1) : farSeen && Math.max(fa, fb) > 0.65 * (fa + fb) ? (fa >= fb ? 1 : -1) : (dot(n, hint) >= 0 ? 1 : -1);
    planes.push({ n, up: n.map((v) => v * sign), share: on.length / M, depth, sided, off, farUp: farSeen ? (sign > 0 ? fa : fb) / (fa + fb) : null });
  }
  if (!planes.length) return null;
  for (const p of planes) {
    // floor and ceiling, or the two sides of a slab: the file type says which is the top
    const twin = planes.find((q) => q !== p && Math.abs(dot(q.n, p.n)) > 0.96 && dot(q.up, p.up) < 0 && q.share > p.share * 0.4);
    if (twin && Math.abs(dot(p.n, hint)) > 0.5 && dot(p.up, hint) < 0) { p.up = p.up.map((v) => -v); if (p.farUp !== null) p.farUp = 1 - p.farUp; }
    const agree = Math.max(0, dot(p.up, hint)), oneSide = p.off > 0.1 ? Math.max(0.1, 2 * p.sided - 1) : 1;
    const sky = p.farUp === null ? 1 : ((0.2 + p.farUp) / 0.7) ** 2;
    p.score = Math.sqrt(p.share) * oneSide * sky / Math.max(0.02, p.depth) * (1 + agree ** 6);   // root of the share: a busy brick wall holds more splats than a plain lawn of the same size
  }
  const ground = planes.filter((p) => p.share >= 0.04).sort((p, q) => q.score - p.score)[0]; if (!ground) return null;
  // plumb lines: surfaces standing within 15 degrees of upright on the ground are taken as walls, and up is square to them
  let up = ground.up; const walls = planes.filter((p) => p !== ground && Math.abs(dot(p.n, ground.up)) < 0.26).sort((p, q) => q.share - p.share);
  if (walls.length) {
    // the direction most nearly square to all of them, bigger walls counting for more
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const w of walls) for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) A[p][q] += w.share * w.n[p] * w.n[q];
    const e = eigSym3(A), order = [0, 1, 2].sort((p, q) => e.vals[p] - e.vals[q]), w1 = walls[0].n;
    let v = e.vals[order[1]] > 0.2 * e.vals[order[2]] ? [e.V[0][order[0]], e.V[1][order[0]], e.V[2][order[0]]]   // walls facing two ways or more
      : up.map((x, k) => x - dot(up, w1) * w1[k]);                                                               // walls all facing one way
    v = unit(v); if (dot(v, up) < 0) v = v.map((x) => -x);
    if (dot(v, up) > 0.966) up = v;
  }
  return { up, share: ground.share, ground, walls: walls.length, planes };
}
// Fit a plane through the scan around a picked point and say whether it is horizontal, vertical or sloped.
// Grow the sample area from small and stop at the first size that gives a clean, flat fit. That keeps the fit on the
// surface you clicked: a wall's few large splats fit well in a small area, and a bigger area at the foot of the wall
// soon fills with the paving's many small splats, which would swamp it.
function fitSurface(p, opts = {}) {
  const maxFlat = opts.maxFlat ?? 0.08, minPts = opts.minPts ?? 15, agree = opts.agree ?? 0;
  if (!splat) return { error: "Load a splat first." };
  splat.updateMatrixWorld(true);
  const toLocal = splat.matrixWorld.clone().invert(), lp = p.clone().applyMatrix4(toLocal), k = splat.scale.x;
  const Rmax = 0.6 / k, near = [];
  splat.packedSplats.forEachSplat((i, c, sc, q, op) => {
    if (op > 0.25) { const d2 = c.distanceToSquared(lp); if (d2 < Rmax * Rmax) near.push({ c: c.clone(), d2 }); }
  });
  near.sort((a, b) => a.d2 - b.d2);
  const pca = (P) => {
    const o = P.reduce((a, b) => a.add(b), new THREE.Vector3()).divideScalar(P.length);
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const v of P) {
      const d = [v.x - o.x, v.y - o.y, v.z - o.z];
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += d[i] * d[j];
    }
    const { vals, V } = eigSym3(C);
    const order = [0, 1, 2].sort((i, j) => vals[i] - vals[j]);
    const n = new THREE.Vector3(V[0][order[0]], V[1][order[0]], V[2][order[0]]).normalize();
    return { o, n, l: order.map((i) => vals[i]) };
  };
  let fit = null, used = 0, Rw = 0, prev = null, first = null;
  for (let R = 0.03 / k; R <= Rmax; R *= 1.25) {
    let m = 0; while (m < near.length && near[m].d2 < R * R) m++;
    if (m < minPts) continue;
    let P = near.slice(0, Math.min(m, 3000)).map((e) => e.c.clone().applyMatrix4(splat.matrixWorld));
    let f = pca(P);
    // drop strays (floaters, the edge of the next surface) and fit again
    const dist = P.map((v) => Math.abs(v.clone().sub(f.o).dot(f.n)));
    const sd = Math.sqrt(dist.reduce((a, d) => a + d * d, 0) / dist.length) || 1e-9;
    const kept = P.filter((_, i) => dist[i] < 2.5 * sd);
    if (kept.length >= minPts) { P = kept; f = pca(P); }
    if (f.l[0] / Math.max(1e-12, f.l[1]) <= maxFlat) {
      const cand = { f, used: P.length, Rw: R * k };
      if (!first) first = cand;
      // accept once two successive sample sizes agree on the direction: one small sample alone can land on noise
      if (!agree || (prev && THREE.MathUtils.radToDeg(Math.acos(Math.min(1, Math.abs(prev.f.n.dot(f.n))))) < agree)) {
        fit = f; used = P.length; Rw = R * k; break;
      }
      prev = cand;
    } else prev = null;
  }
  if (!fit && first) { fit = first.f; used = first.used; Rw = first.Rw; }
  if (!fit) return { error: "That spot isn't flat enough to draw on (planting, glass or an edge?). Try the middle of a wall or the ground." };
  const n = fit.n;
  if (n.dot(camera.position.clone().sub(fit.o)) < 0) n.negate();   // face the viewer
  const tilt = THREE.MathUtils.radToDeg(Math.acos(Math.min(1, Math.abs(n.y))));
  const tolH = +$("tolH").value || 15, tolV = +$("tolV").value || 2;
  const kind = tilt <= tolH ? "h" : 90 - tilt <= tolV ? "v" : "s";
  const raw = n.clone();
  if (kind === "h") n.set(0, 1, 0);
  if (kind === "v") n.setY(0).normalize();
  return { kind, n, raw, o: fit.o, tilt, count: used, radius: Math.max(0.06, Rw) };
}
// A tilted working plane ("follow the slope / the lean"): drawing happens in an untilted frame and the result is
// tilted back by work.tilt (a rotation about a pivot point). Without a tilt these do nothing.
function untilt(v) { const t = work.tilt; return t ? v.clone().sub(t.pv).applyQuaternion(t.qi).add(t.pv) : v; }
function retilt(v) { const t = work.tilt; return t ? v.clone().sub(t.pv).applyQuaternion(t.q).add(t.pv) : v; }
function retiltDir(d) { const t = work.tilt; return t ? d.clone().applyQuaternion(t.q) : d; }
function pickDraw() {
  const n = work.kind === "v" ? retiltDir(work.n) : work.tilt ? retiltDir(UP) : UP;
  const o = work.kind === "v" ? work.o : work.tilt ? work.tilt.pv : new THREE.Vector3(0, level, 0);
  const p = new THREE.Vector3();
  if (!ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, o), p)) return null;
  return untilt(p);
}
const tiltOf = () => (work.tilt ? { q: work.tilt.q.toArray(), p: work.tilt.pv.toArray() } : undefined);
function pickWork() {
  if (work.kind !== "v") return pickPlane(level);
  const p = new THREE.Vector3();
  return ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(work.n, work.o), p) ? p : null;
}
// A mass drawn on an upright surface: A and P are opposite corners on the wall, depth is how far it comes out.
function wallRect(A, P, depth) {
  const u = work.u, n = work.n;
  const s = P.clone().sub(A).dot(u);
  let y0 = Math.min(A.y, P.y); const y1 = Math.max(A.y, P.y);
  if (Math.abs(y0 - groundY) < 0.15) y0 = groundY;           // run down to the ground if the corner is close to it
  const w = Math.max(0.1, snapV(Math.abs(s))), h = Math.max(0.1, snapV(y1 - y0));
  const mid = A.clone().addScaledVector(u, (s < 0 ? -1 : 1) * w / 2);
  mid.addScaledVector(n, -mid.clone().sub(work.o).dot(n));   // onto the wall plane
  const dd = Math.max(0.02, Math.abs(depth));
  mid.addScaledVector(n, (depth < 0 ? -1 : 1) * dd / 2);
  return { id: -1, cx: mid.x, cz: mid.z, rot: Math.atan2(-u.z, u.x), w, d: dd, h, base: y0,
    roof: "flat", pitch: 40, ridge: "w" };
}

// ---------- Speed: lighter drawing while the view moves ----------
// A big scan can take far longer than a sixtieth of a second to draw. So the frame time is watched while the view is
// moving (orbit, pan, zoom, or a drag in the view), and when frames run slow the picture is made lighter until the
// movement stops: fewer pixels, and a thinned-out copy of the scan (Spark's level of detail), which is built in the
// background the first time it is needed. speed.q is how much is kept (1 = everything): it is turned down when frames
// take over 45 ms and back up when they take under 20 ms. When the view comes to rest the scan is drawn in full
// again, and after a second and a half with nothing happening it is only redrawn four times a second, which leaves
// the computer free for the palettes. The tools always read and write the full scan, never the thinned copy, and
// pictures are always saved in full. Settings has a tick-box to turn all of this off.
// On a scan so heavy that even the still view takes over 80 ms to draw (speed.rest), anything done with the mouse or
// keys counts as movement too, so drawing and hovering stay usable; the full scan comes back when you pause.
// Level of detail is always on: even the still view is drawn from the thinned copy, which merges splats too small
// to see from where the camera is and holds the scan to speed.cap splats (a million unless changed in Settings).
// Only two things bring the whole scan back: saving a picture, and an edit to the scan, until the thinned copy has
// been rebuilt to match. (Scans under 200,000 splats are left alone: there is nothing to gain.)
const fullPR = Math.min(devicePixelRatio, 2);
const speed = { on: true, q: 1, moving: false, lastMove: 0, lastActive: performance.now(), lastDraw: 0, lastFrame: 0,
  ema: 0, since: 0, pr: fullPR, drag: null, pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fullFrames: 0,
  lastInput: 0, rest: 0, moveMs: 0, restFrames: 0, exporting: false, perfAt: 0, cap: 1e6 };
const lod = { state: "none", job: 0, timer: 0, wanted: false };   // none → building → ready (or failed)
// Spark forgets a scan's level-of-detail tree after 3 s out of use and then takes a moment to set it up again, which
// would be every time the view starts moving. Five minutes keeps it to hand (and still clears superseded copies).
spark.lodCleanupTimeoutMs = 300000;
for (const ev of ["pointerdown", "pointermove", "pointerup", "wheel", "keydown", "keyup", "input", "change", "dragover", "drop"])
  addEventListener(ev, () => { speed.lastActive = speed.lastInput = performance.now(); }, { capture: true, passive: true });
// a drag in the view counts as movement once it has gone a few pixels, so plain clicks never soften the picture
renderer.domElement.addEventListener("pointerdown", (e) => { speed.drag = { x: e.clientX, y: e.clientY, far: false }; }, true);
addEventListener("pointermove", (e) => { const d = speed.drag; if (d && !d.far && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) d.far = true; }, true);
for (const ev of ["pointerup", "pointercancel"]) addEventListener(ev, () => { speed.drag = null; }, true);
$("fastMove").onchange = (e) => { speed.on = e.target.checked; };
$("lodCap").onchange = (e) => { speed.cap = Math.max(0.2, +e.target.value || 1) * 1e6; };
$("smoothEdges").checked = smooth;
$("smoothEdges").onchange = (e) => {
  try { localStorage.setItem("masssplat.smooth", e.target.checked ? "1" : "0"); } catch (err) { /* no storage */ }
  $("perf").textContent = "Smooth edges: takes effect the next time the page is opened (save the project first).";
};

function frame() {
  if (job.hold || elev.on || plan.on) { speed.lastFrame = performance.now(); return; }   // mid-job: leave the picture as it is, all the time goes to the job (and the elevations and plan draw themselves)
  const now = performance.now(), dt = now - speed.lastFrame; speed.lastFrame = now;
  controls.update();
  // "moving" means a drag in the view, or the camera turning or shifting by more than about a tenth of a degree this
  // frame. The long, slowing glide the orbit control adds after you let go soon drops below that, so the picture
  // sharpens while the view is still drifting to a stop instead of a couple of seconds later.
  const dPos = speed.pos.distanceTo(camera.position), dAng = speed.quat.angleTo(camera.quaternion);
  if (dPos > 0 || dAng > 0) { speed.lastActive = now; speed.pos.copy(camera.position); speed.quat.copy(camera.quaternion); }
  if (dPos > 2e-3 * Math.max(0.5, camera.position.distanceTo(controls.target)) || dAng > 2e-3 || speed.drag?.far) speed.lastMove = now;
  // how long the still view takes to draw: the time from one settled, still frame to the next
  if (speed.restFrames >= 3 && dt < 10000) speed.rest = speed.rest ? speed.rest * 0.7 + dt * 0.3 : dt;
  const heavy = speed.rest > 80 && now - speed.lastInput < 400;
  const moving = speed.on && !speed.exporting && (now - speed.lastMove < 250 || heavy);
  if (moving) {
    if (!speed.moving) { speed.ema = 0; speed.since = now; }   // just started: the slow full frame before doesn't count
    else if (dt < 10000) { speed.ema = speed.ema ? speed.ema * 0.7 + dt * 0.3 : dt; speed.moveMs = speed.moveMs ? speed.moveMs * 0.8 + dt * 0.2 : dt; }   // (longer than that: the tab was hidden)
    if (speed.ema && now - speed.since > 400) {
      if (speed.ema > 45 && speed.q > 0.1) { speed.q = Math.max(0.1, speed.q * Math.min(0.9, Math.max(0.5, 33 / speed.ema))); speed.since = now; speed.ema = 0; }
      else if (speed.ema < 20 && speed.q < 1) { speed.q = Math.min(1, speed.q * 1.15); speed.since = now; speed.ema = 0; }
    }
  }
  speed.moving = moving;
  // fewer pixels: down to half the size each way, in steps of an eighth so the drawing surface isn't resized all the time
  const pr = moving ? Math.max(0.5 * fullPR, Math.round(fullPR * Math.sqrt(speed.q) * 8) / 8) : fullPR;
  if (pr !== speed.pr) { speed.pr = pr; renderer.setPixelRatio(pr); }
  // fewer splats: Spark's level of detail, always on once the thinned copy is ready. At rest it holds to the limit;
  // while the view is moving and slow, to fewer still.
  if (splat) {
    const n = splat.packedSplats?.numSplats ?? 0, light = moving && speed.q < 0.9, use = speed.on && n > 200000;
    if (use && lod.state === "none" && !lod.wanted) buildLod();   // (after an edit, scanEdited rebuilds it)
    const thin = use && lod.state === "ready" && !speed.exporting;
    if (thin) spark.lodSplatCount = light ? Math.max(150000, Math.min(speed.cap, Math.round(n * speed.q))) : speed.cap;
    // In the parallel view Spark gives the thinning the size of a pixel in metres where it wants it as an angle, and
    // so thins far too hard. Dividing by the distance to what is being looked at makes it thin as the matching
    // perspective view would.
    spark.lodRenderScale = camera === ortho ? 1 / Math.max(0.01, camDist(controls.target)) : 1;
    if ((splat.enableLod === true) !== thin) { splat.enableLod = thin; if (!thin) splat.raycastIndices = undefined; }
  }
  if (now - speed.perfAt > 1000) { speed.perfAt = now; if (!$("popSettings").classList.contains("hidden")) $("perf").textContent = perfText(); }
  if (speed.on && now - speed.lastActive > 1500 && now - speed.lastDraw < 250) { speed.restFrames = 0; return; }   // at rest: four frames a second
  speed.lastDraw = now;
  if (camera === ortho) orthoKeep();
  placeSun(); syncShadows(); updateShadows(); renderer.render(scene, camera);
  // how many frames in a row have been drawn in full (full size, the whole scan): saving a picture waits for this
  speed.fullFrames = !moving && pr === fullPR && !splat?.enableLod && fullOnScreen() ? speed.fullFrames + 1 : 0;
  speed.restFrames = !moving && pr === fullPR ? speed.restFrames + 1 : 0;
}
const thinOn = () => !!splat?.enableLod;
// What the drawing is doing, in words: shown at the foot of Settings, for when a scan is slow.
function perfText() {
  const n = splat?.packedSplats?.numSplats ?? 0, fps = (ms) => (ms ? `${(1000 / ms).toFixed(ms > 100 ? 1 : 0)} frames a second` : "not measured yet");
  return [
    `Still view: ${fps(speed.rest)}`,
    `Moving: ${fps(speed.moveMs)}, keeping ${Math.round(speed.q * 100)}%`,
    `Scan: ${n.toLocaleString()} splats, ${(spark.display?.numSplats ?? 0).toLocaleString()} on screen${thinOn() ? ` (level of detail, limit ${speed.cap.toLocaleString()})` : " (whole scan)"}`,
    `Picture: ${renderer.domElement.width} × ${renderer.domElement.height}${smooth ? ", smoothed" : ""}; thinned copy: ${lod.state}`,
    `Graphics: ${gpuName}`,
  ].join("\n");
}
// Is the whole scan what Spark has on screen? After the thinned copy is switched off Spark goes on showing it until it
// has sorted the full scan again, so this counts the splats on screen against the splats the scene holds in full.
function fullOnScreen() {
  let want = 0;
  scene.traverse((o) => { if (o instanceof SplatMesh && o.visible) want += o === splat ? splat.packedSplats?.numSplats ?? 0 : o.numSplats ?? 0; });
  return (spark.display?.numSplats ?? 0) >= want;
}
// Build the thinned-out copy of the scan (in a background worker; the full scan stays as it is).
async function buildLod() {
  if (!splat?.createLodSplats || lod.state === "building" || lod.state === "failed") return;
  const mesh = splat, job = ++lod.job;
  lod.state = "building"; lod.wanted = true;
  mesh.enableLod = false;   // (Spark would otherwise switch to the copy the moment it exists)
  try { await mesh.createLodSplats(); }
  catch (e) { console.warn("level of detail unavailable", e); if (mesh === splat) lod.state = "failed"; return; }
  if (mesh !== splat) return;                              // another scan was opened meanwhile
  lod.state = job === lod.job ? "ready" : "none";          // edited while it was being built: that copy is out of date
  if (lod.state === "none") scanEdited();
}
// Call after writing to the scan's splats (remove, bulge, flatten, undo): the thinned copy no longer matches, so the
// full scan is drawn until a new copy has been built.
function scanEdited() {
  lod.job++;
  if (lod.state === "ready") lod.state = "none";
  clearTimeout(lod.timer);
  if (lod.wanted) lod.timer = setTimeout(buildLod, 1000);
}
// Saved pictures are always full detail: full size and every splat. This is true while the view is still being drawn
// light, or has only just gone back to full. It switches the view back to full, and the caller tries again shortly.
function settling() {
  setOriginal(false);   // saved pictures always show the scan as it stands, never the original view
  if (!speed.exporting) { speed.exporting = true; syncCuts(); speed.fullFrames = 0; }   // (no faint zones in a saved picture)
  speed.lastActive = performance.now();   // (exporting: draw in full whatever the mouse is doing)
  return speed.fullFrames < 2;
}

// ---------- Picking ----------
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function setRay(e) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
}
function pickSplat() {
  if (!splat) return null;
  // always pick against the full scan. If the thinned-out copy is on screen (see "Speed"), Spark would pick against
  // a coarse 25,000-splat sample of it, so its raycast is pointed back at the full data for this call.
  if (splat.context?.enableLod?.value && splat.packedSplats?.numSplats) { splat.raycastIndices = { numSplats: splat.packedSplats.numSplats }; splat.context.enableLod.value = false; }
  const h = ray.intersectObject(splat, false); return h[0]?.point.clone() ?? null;
}
function pickPlane(y) {
  const p = new THREE.Vector3();
  return ray.ray.intersectPlane(new THREE.Plane(UP, -y), p) ? p : null;
}
function pickMass() {
  const h = ray.intersectObjects([...massGroup.children, ...removeGroup.children], true).find((i) => i.object.userData.massId != null);
  return h || null;
}
function pickAny() { const m = pickMass(); return m?.point.clone() ?? pickSplat() ?? pickPlane(level); }
function marker(p, color = 0xf08a24) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(0.06 * Math.max(1, camera.position.distanceTo(p) / 15)),
    new THREE.MeshBasicMaterial({ color, depthTest: false }));
  m.renderOrder = 999; m.position.copy(p); markers.add(m); return m;
}
function clearMarkers() { markers.clear(); }
// closest point on line (o, dir) to the mouse ray: the parameter along dir
function lineParam(o, dir) {
  const r0 = ray.ray.origin, rd = ray.ray.direction, w = o.clone().sub(r0);
  const a = dir.dot(dir), b = dir.dot(rd), c = rd.dot(rd), d = dir.dot(w), e = rd.dot(w);
  const den = a * c - b * b;
  return Math.abs(den) < 1e-9 ? 0 : (b * e - c * d) / den;
}
const mm = (v) => `${Math.round(v * 1000)} mm`;
const snapV = (v) => { const s = +$("snap").value / 1000; return s > 0 && !keys.ctrl ? Math.round(v / s) * s : v; };

// ---------- Masses ----------
let masses = [], nextId = 1, selected = null;
const history = [];
const pushHistory = () => { history.push(JSON.stringify({ masses, voids })); if (history.length > 100) history.shift(); };
function undo() { if (!history.length) return; ({ masses, voids } = JSON.parse(history.pop())); select(null); updatePrompt(); }

function roofGeometry(m) {
  // profile across the span, extruded along the ridge; built along local x then turned if the ridge runs along the width
  const alongW = m.ridge === "w";
  const L = alongW ? m.w : m.d, S = alongW ? m.d : m.w;
  if (m.roof === "flat") return null;
  const t = Math.tan(THREE.MathUtils.degToRad(m.pitch));
  const h = m.h, pos = [];
  const tri = (a, b, c) => pos.push(...a, ...b, ...c);
  const x0 = -L / 2, x1 = L / 2, z0 = -S / 2, z1 = S / 2;
  if (m.roof === "mono") {
    const r = S * t;
    const A = [x0, h, z0], B = [x1, h, z0], C = [x1, h, z1], D = [x0, h, z1], E = [x0, h + r, z0], F = [x1, h + r, z0];
    tri(D, C, F); tri(D, F, E);            // slope
    tri(A, E, F); tri(A, F, B);            // high wall
    tri(A, D, E); tri(B, F, C);            // ends
  } else {
    const r = (S / 2) * t;
    const hip = m.roof === "hip" ? Math.min(S / 2, L / 2) : 0;
    const R0 = [x0 + hip, h + r, 0], R1 = [x1 - hip, h + r, 0];
    const A = [x0, h, z0], B = [x1, h, z0], C = [x1, h, z1], D = [x0, h, z1];
    tri(A, R0, R1); tri(A, R1, B);         // slope towards -z
    tri(C, R1, R0); tri(C, R0, D);         // slope towards +z
    tri(D, R0, A); tri(B, R1, C);          // gable ends or hips
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  if (!alongW) g.rotateY(Math.PI / 2);
  return g;
}
const matMass = new THREE.MeshStandardMaterial({ color: 0xf4f4f0, roughness: 0.9, side: THREE.DoubleSide,
  transparent: false, opacity: 1, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
const matEdge = new THREE.LineBasicMaterial({ color: 0x222222 });
const matEdgeSel = new THREE.LineBasicMaterial({ color: 0xf08a24 });
const matRemove = new THREE.MeshBasicMaterial({ color: 0xe0453a, transparent: true, opacity: 0.05, depthWrite: false, side: THREE.DoubleSide });   // barely there: the faint splats inside are the thing to look at
const matRemoveEdge = new THREE.LineDashedMaterial({ color: 0xe0453a, dashSize: 0.08, gapSize: 0.05 });
// ---------- Materials ----------
// Textured materials are ambientCG CC0 sets, loaded from the zuujis-cc0 GitHub mirror. "size" is how many metres one
// tile of the texture covers in the real world; surfaces are mapped in metres, so materials come out at true scale.
const TEX_ROOT = "https://raw.githubusercontent.com/zuujis-cc0/";
const MATS = {
  white:     { name: "White massing" },
  corten:    { name: "Corten steel", repo: "ambientcg-materials-rust", id: "Rust008", size: 2.0, metalness: 0.35 },
  polished:  { name: "Mirror-polished steel", color: 0xf2f3f5, metalness: 1, roughness: 0.04 },
  stainless: { name: "Brushed stainless steel", repo: "ambientcg-materials-metal", id: "Metal009", size: 1.0, metalMap: true },
  zinc:      { name: "Zinc", repo: "ambientcg-materials-metal", id: "Metal032", size: 1.0, metalMap: true },
  powder:    { name: "Powder-coated metal", color: 0x383e42, metalness: 0.25, roughness: 0.45, pickColour: true },
  glass:     { name: "Glass", glass: true },
  timber:    { name: "Timber cladding", repo: "ambientcg-materials-wood-siding", id: "WoodSiding007", size: 2.0 },
  slate:     { name: "Slate", repo: "ambientcg-materials-roofing-tiles", id: "RoofingTiles013A", size: 2.5 },
  tiles:     { name: "Plain clay roof tiles", repo: "ambientcg-materials-roofing-tiles", id: "RoofingTiles012A", size: 1.6 },
  stone:     { name: "Stone (limestone)", repo: "ambientcg-materials-rock", id: "Rock004", size: 2.0 },
};
for (const sel of ["mMat", "mRoofMat"]) $(sel).innerHTML = (sel === "mRoofMat" ? '<option value="">Same as walls</option>' : "") +
  Object.entries(MATS).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join("");
$("creditList").innerHTML = Object.values(MATS).filter((v) => v.id).map((v) =>
  `${v.name}: <a href="https://ambientcg.com/view?id=${v.id}" target="_blank" style="color:var(--acc)">ambientCG ${v.id}</a> · CC0`).join("<br>");
$("bCredits").onclick = () => $("credits").classList.toggle("hidden");
$("bCreditsClose").onclick = () => $("credits").classList.add("hidden");

const texLoader = new THREE.TextureLoader(); texLoader.setCrossOrigin("anonymous");
const texCache = new Map(), matCache = new Map(), liveMats = new Set([matMass]);
function tex(def, map, srgb) {
  const url = `${TEX_ROOT}${def.repo}/main/${def.id}/1K-JPG/${def.id}_1K-JPG_${map}.jpg`;
  if (!texCache.has(url)) {
    const t = texLoader.load(url, () => { for (const m of liveMats) m.needsUpdate = true; });
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    texCache.set(url, t);
  }
  return texCache.get(url);
}
// one material per finish, texture size and colour; UVs are in metres, so the texture repeat is 1 / size
function finish(key, size, colour) {
  const def = MATS[key] || MATS.white;
  if (key === "white" || !MATS[key]) return matMass;
  const ck = key + "|" + (size || def.size || 1) + "|" + (colour || "");
  if (matCache.has(ck)) return matCache.get(ck);
  let mt;
  if (def.glass) mt = new THREE.MeshPhysicalMaterial({ color: 0xcfe3ea, metalness: 0, roughness: 0.04, transparent: true, opacity: 0.28,
    side: THREE.DoubleSide, depthWrite: false });
  else if (!def.repo) mt = new THREE.MeshStandardMaterial({ color: colour ? new THREE.Color(colour) : def.color, metalness: def.metalness, roughness: def.roughness });
  else {
    const rep = 1 / (size || def.size);
    const maps = { map: tex(def, "Color", true), normalMap: tex(def, "NormalGL"), roughnessMap: tex(def, "Roughness") };
    if (def.metalMap) maps.metalnessMap = tex(def, "Metalness");
    for (const k in maps) { maps[k] = maps[k].clone(); maps[k].repeat.set(rep, rep); maps[k].needsUpdate = true; }
    mt = new THREE.MeshStandardMaterial({ ...maps, metalness: def.metalMap ? 1 : def.metalness ?? 0, roughness: 1 });
  }
  // metals and glass are mostly reflection: keep their reflections bright even though the general fill is low
  if (def.glass || def.metalMap || (def.metalness ?? 0) >= 0.9) mt.envMapIntensity = def.glass ? 3.5 : key === "polished" ? 3 : 2.5;
  mt.userData.reflective = !!(def.glass || (def.metalness ?? 0) >= 0.9);
  mt.side = THREE.DoubleSide; mt.userData.key = key;
  matCache.set(ck, mt); liveMats.add(mt); applyOpacity(mt, matMass.opacity);
  return mt;
}
// UVs in metres. Box faces: three's BoxGeometry order is +x, -x, +y, -y, +z, -z, four vertices each.
function boxUVs(geo, w, h, d) {
  const uv = geo.attributes.uv, dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let i = 0; i < 4; i++) { const k = f * 4 + i; uv.setXY(k, uv.getX(k) * dims[f][0], uv.getY(k) * dims[f][1]); }
  uv.needsUpdate = true; return geo;
}
// roof triangles: along the eaves and up the slope, so tiles and slates run in courses parallel to the eaves
function roofUVs(geo) {
  const pos = geo.attributes.position, uv = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, i + 1); c.fromBufferAttribute(pos, i + 2);
    n.subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
    let ax, sl;
    if (Math.abs(n.y) < 0.1) { ax = Math.abs(n.x) > Math.abs(n.z) ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0); sl = UP.clone(); }
    else { ax = new THREE.Vector3().crossVectors(UP, n).normalize(); sl = new THREE.Vector3().crossVectors(n, ax).normalize(); }
    for (const v of [a, b, c]) uv.push(v.dot(ax), v.dot(sl));
  }
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); return geo;
}

function buildMass(m) {
  const g = buildMassUntilted(m);
  if (!m.tilt) return g;
  const t = new THREE.Group(), inner = new THREE.Group();
  t.position.fromArray(m.tilt.p); t.quaternion.fromArray(m.tilt.q);
  inner.position.fromArray(m.tilt.p).negate(); inner.add(g); t.add(inner);
  return t;
}
// ---------- Footprints of any shape ----------
// m.poly: corner points [x, z] in the mass's own frame (round its centre cx, cz, turned by rot); walls go straight up
// m.h from m.base, with a flat top.
function polyArea(P) { let a = 0; for (let i = 0; i < P.length; i++) { const [x1, z1] = P[i], [x2, z2] = P[(i + 1) % P.length]; a += x1 * z2 - x2 * z1; } return Math.abs(a) / 2; }
function polySign(P) { let a = 0; for (let i = 0; i < P.length; i++) { const [x1, z1] = P[i], [x2, z2] = P[(i + 1) % P.length]; a += x1 * z2 - x2 * z1; } return a >= 0 ? 1 : -1; }
// outward direction of edge i (from corner i to i + 1), on plan
function polyEdgeN(P, i) {
  const [x1, z1] = P[i], [x2, z2] = P[(i + 1) % P.length], L = Math.hypot(x2 - x1, z2 - z1) || 1, s = polySign(P);
  return [-s * (z2 - z1) / L, s * (x2 - x1) / L];
}
function polyGeometry(m) {
  const P = m.poly, n = P.length, h = m.h, pos = [], uv = [];
  let run = 0;
  for (let i = 0; i < n; i++) {                       // walls: two triangles per edge, mapped in metres
    const [x1, z1] = P[i], [x2, z2] = P[(i + 1) % n], L = Math.hypot(x2 - x1, z2 - z1);
    const a = [x1, 0, z1], b = [x2, 0, z2], c = [x2, h, z2], d = [x1, h, z1];
    const quad = polySign(P) > 0 ? [a, c, b, a, d, c] : [a, b, c, a, c, d];
    const uvs = { a: [run, 0], b: [run + L, 0], c: [run + L, h], d: [run, h] };
    const nm = polySign(P) > 0 ? ["a", "c", "b", "a", "d", "c"] : ["a", "b", "c", "a", "c", "d"];
    quad.forEach((v, k) => { pos.push(...v); uv.push(...uvs[nm[k]]); });
    run += L;
  }
  const tris = THREE.ShapeUtils.triangulateShape(P.map(([x, z]) => new THREE.Vector2(x, z)), []);
  for (const top of [true, false]) for (const t of tris) {   // flat top and bottom
    const idx = (polySign(P) > 0) === top ? [t[0], t[2], t[1]] : [t[0], t[1], t[2]];
    for (const k of idx) { const [x, z] = P[k]; pos.push(x, top ? h : 0, z); uv.push(x, z); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  g.userData.wallTris = 2 * n;
  return g;
}
// push edge i of a footprint out by t along its own direction; the neighbouring edges keep their lines, so the
// corners slide along them (mitred)
function polyOffsetEdge(P, i, t) {
  const n = P.length, [nx, nz] = polyEdgeN(P, i), Q = P.map((q) => q.slice());
  const line = (k) => ({ p: P[k], d: [P[(k + 1) % n][0] - P[k][0], P[(k + 1) % n][1] - P[k][1]] });
  const meet = (A, B) => {
    const den = A.d[0] * B.d[1] - A.d[1] * B.d[0];
    if (Math.abs(den) < 1e-9) return null;
    const u = ((B.p[0] - A.p[0]) * B.d[1] - (B.p[1] - A.p[1]) * B.d[0]) / den;
    return [A.p[0] + A.d[0] * u, A.p[1] + A.d[1] * u];
  };
  const L = line(i), Ls = { p: [L.p[0] + nx * t, L.p[1] + nz * t], d: L.d };
  const a = meet(line((i - 1 + n) % n), Ls), b = meet(Ls, line((i + 1) % n));
  Q[i] = a || [P[i][0] + nx * t, P[i][1] + nz * t];
  Q[(i + 1) % n] = b || [P[(i + 1) % n][0] + nx * t, P[(i + 1) % n][1] + nz * t];
  return Q;
}
function polyBounds(m) {
  const xs = m.poly.map((q) => q[0]), zs = m.poly.map((q) => q[1]);
  m.w = Math.max(...xs) - Math.min(...xs); m.d = Math.max(...zs) - Math.min(...zs);
}
function buildMassUntilted(m) {
  const g = new THREE.Group();
  g.position.set(m.cx, m.base, m.cz); g.rotation.y = m.rot;
  if (m.poly) {
    const geo = polyGeometry(m);
    const walls = new THREE.Mesh(geo, finish(m.mat || "white", m.texSize, m.colour));
    walls.userData = { massId: m.id, kind: "walls", poly: true }; walls.castShadow = walls.receiveShadow = !MATS[m.mat]?.glass;
    g.add(walls);
    const textured = m.mat && m.mat !== "white";
    const edgeMat = selected === m.id ? matEdgeSel : textured ? null : matEdge;
    if (edgeMat) g.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 20), edgeMat));
    return g;
  }
  if (m.kind === "remove") {
    const box = new THREE.Mesh(new THREE.BoxGeometry(m.w, m.h, m.d).translate(0, m.h / 2, 0), matRemove);
    box.userData = { massId: m.id, kind: "walls" }; g.add(box);
    const ed = new THREE.LineSegments(new THREE.EdgesGeometry(box.geometry), selected === m.id ? matEdgeSel : matRemoveEdge);
    ed.computeLineDistances(); g.add(ed);
    return g;
  }
  const wm = finish(m.mat || "white", m.texSize, m.colour);
  const walls = new THREE.Mesh(boxUVs(new THREE.BoxGeometry(m.w, m.h, m.d), m.w, m.h, m.d).translate(0, m.h / 2, 0), wm);
  walls.userData = { massId: m.id, kind: "walls" }; walls.castShadow = walls.receiveShadow = !MATS[m.mat]?.glass;
  g.add(walls);
  // white massing keeps its drawn edges; real finishes only show an edge when selected
  const textured = (m.mat && m.mat !== "white") || (m.roofMat && m.roofMat !== "white");
  const edgeMat = selected === m.id ? matEdgeSel : textured ? null : matEdge;
  if (edgeMat) g.add(new THREE.LineSegments(new THREE.EdgesGeometry(walls.geometry), edgeMat));
  const rg = roofGeometry(m);
  if (rg) {
    const roof = new THREE.Mesh(roofUVs(rg), finish(m.roofMat || m.mat || "white", m.roofMat ? undefined : m.texSize, m.colour));
    roof.userData = { massId: m.id, kind: "roof" }; roof.castShadow = roof.receiveShadow = true; g.add(roof);
    if (edgeMat) g.add(new THREE.LineSegments(new THREE.EdgesGeometry(rg, 20), edgeMat));
  }
  return g;
}
function rebuild() {
  massGroup.clear(); removeGroup.clear();
  for (const m of masses) (m.kind === "remove" ? removeGroup : massGroup).add(buildMass(m));
  if (preview) (preview.kind === "remove" ? removeGroup : massGroup).add(buildMass(preview));
  syncCuts();
  syncVoids();
  showSelected();
  showRemove();
  refreshFaceHi();
}
// World matrix of a box's centre (turn on plan, then any tilt about its pivot).
function boxMatrix(m) {
  const M = new THREE.Matrix4().compose(new THREE.Vector3(m.cx, m.base + m.h / 2, m.cz),
    new THREE.Quaternion().setFromAxisAngle(UP, m.rot), new THREE.Vector3(1, 1, 1));
  if (m.tilt) {
    const P = new THREE.Vector3().fromArray(m.tilt.p);
    M.premultiply(new THREE.Matrix4().makeTranslation(-P.x, -P.y, -P.z))
     .premultiply(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().fromArray(m.tilt.q)))
     .premultiply(new THREE.Matrix4().makeTranslation(P.x, P.y, P.z));
  }
  return M;
}

// ---------- Remove and heal ----------
// Remove boxes wait (kind "remove" in masses, shown as dashed red boxes with the scan inside them faint) until Process
// is pressed. Then all of them together become one void: the splats inside any of them are made transparent, the hole
// is healed once, as a single shape, and the boxes go. Voids are kept in the project and in the undo history, so Undo
// brings the boxes back and the scan with them; nothing else changes a void once it is made.
// Heal: whatever stood in the void also hid the ground or wall behind it from the camera, so there is nothing to
// show there. For each near-flat surface running through the void (found in a ring of scan just outside it), fill the
// part inside with new splats coloured from that same surface nearby. It reads as matching material, not a true
// continuation; the image model repaints it anyway. Each void is healed once, from the view at the time, and the
// result kept: healing again from another view would give a different patch.
let voids = [];                       // { id, boxes: [box, ...], heal, unshadow }
let showingOriginal = false, peekOriginal = false;   // (see "Original view" below: the scan as it was before removal)
const healMeshes = new Map();         // void id -> its patch
const healDone = new Set(), hideNow = new Set();   // voids already healed; voids still hidden by cutEdit
let healTimer = null, voidSig = "[]";
const healNotes = {};
function dropHeals() { for (const hm of healMeshes.values()) { scene.remove(hm); hm.dispose?.(); } healMeshes.clear(); healDone.clear(); hideNow.clear(); voidSig = ""; }
// Bring the scan into line with the list of voids: called on every rebuild, does nothing unless the list has changed.
function syncVoids(force) {
  const sig = JSON.stringify(voids.map((v) => v.id));
  if (sig === voidSig && !force) return;
  voidSig = sig;
  const ids = new Set(voids.map((v) => v.id));
  for (const [id, hm] of healMeshes) if (!ids.has(id)) { scene.remove(hm); hm.dispose?.(); healMeshes.delete(id); }
  for (const id of [...healDone]) if (!ids.has(id)) healDone.delete(id);
  for (const id of [...hideNow]) if (!ids.has(id)) hideNow.delete(id);
  if (!splat) return;
  for (const v of voids) if (!healDone.has(v.id)) hideNow.add(v.id);
  applyDataCuts(); syncCuts();
  clearTimeout(healTimer);
  if (hideNow.size) healTimer = setTimeout(healPending, 300);   // a few frames on, so the view the colours are read from shows the hole
}
async function healPending() {
  if (job.hold) return;                                     // already at it: that run picks up anything new
  let note = "";
  try { for (;;) {
    const v = voids.find((x) => !healDone.has(x.id)); if (!v) break;
    healDone.add(v.id);
    let mesh = null;
    if (v.heal !== false) {
      busy("Healing the hole…", true); job.hold = true;
      try { mesh = await healVoid(v); } catch (e) { console.warn("heal failed", e); }
      job.hold = false;
    }
    if (!voids.some((x) => x.id === v.id)) { mesh?.dispose?.(); continue; }   // undone meanwhile
    if (mesh) { healMeshes.set(v.id, mesh); scene.add(mesh); mesh.visible = !showingOriginal; }
    note = "Removed" + (v.heal === false ? "" : mesh ? " and healed" : " (nothing found to heal it with)") + (healNotes[v.id] ? ". " + healNotes[v.id] : ".") + " Ctrl+Z brings it back.";
  }
  } finally { job.hold = false; busy(); }                   // whatever happens, hand the page back
  if (note) updateHud(note);
  clearTimeout(healPending.t); healPending.t = setTimeout(unhide, 2500);
}
// Stop hiding the new voids on screen once the scan's own data shows them empty (the thinned copy used for level of
// detail has to be rebuilt first on a big scan).
function unhide() {
  if (!hideNow.size) return;
  if (lod.state === "building" || (lod.wanted && lod.state === "none")) { healPending.t = setTimeout(unhide, 1000); return; }
  hideNow.clear(); syncCuts();
}

// 2D helpers for the shadow zone
function hull2(P) {
  const p = P.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]); if (p.length < 3) return p;
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.slice().reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
function inHull(H, x, y) {
  for (let i = 0; i < H.length; i++) { const a = H[i], b = H[(i + 1) % H.length]; if ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) < 0) return false; }
  return H.length >= 3;
}
function edgeDist(H, x, y) {
  let d = Infinity;
  for (let i = 0; i < H.length; i++) {
    const a = H[i], b = H[(i + 1) % H.length], ex = b[0] - a[0], ey = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (y - a[1]) * ey) / (ex * ex + ey * ey || 1)));
    d = Math.min(d, Math.hypot(a[0] + t * ex - x, a[1] + t * ey - y));
  }
  return d;
}
// Render this view without the massing and guides, and return a function giving the on-screen colour at a world point
// (null if it's off screen or nothing is drawn there).
function screenSampler() {
  const hideList = [massGroup, modelGroup, removeGroup, grid, guides, markers, shadowCatcher], was = hideList.map((o) => o.visible);
  hideList.forEach((o) => (o.visible = false));
  // the scan's own colours: no added sun shadows (they'd be copied into the patch)
  // (by strength, not by switching the sun's shadows off: that would make three.js rebuild every material)
  const shWas = sun.shadow.intensity; sun.shadow.intensity = 0; sshadow?.update();
  renderer.setRenderTarget(null);
  renderer.render(scene, camera);
  sun.shadow.intensity = shWas;
  // copy what is on screen into an ordinary image and read colours from that (the splat renderer uses its own
  // buffers, so reading the graphics context directly can return the wrong one)
  const src = renderer.domElement, bw = src.width, bh = src.height;
  const c2 = document.createElement("canvas"); c2.width = bw; c2.height = bh;
  const g2 = c2.getContext("2d", { willReadFrequently: true }); g2.drawImage(src, 0, 0);
  const px = g2.getImageData(0, 0, bw, bh).data;
  hideList.forEach((o, i) => (o.visible = was[i]));
  // (the view is kept with the picture, so the answers stay right if the camera has moved on since)
  camera.updateMatrixWorld(); const pv = new THREE.Vector3(), VP = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  return (w) => {
    pv.copy(w).applyMatrix4(VP);
    if (pv.z > 1 || Math.abs(pv.x) > 0.98 || Math.abs(pv.y) > 0.98) return null;
    const x = Math.round((pv.x + 1) / 2 * (bw - 1)), y = Math.round((1 - pv.y) / 2 * (bh - 1)), i = (y * bw + x) * 4;
    if (px[i + 3] < 200 || px[i] + px[i + 1] + px[i + 2] < 6) return null;
    return new THREE.Color(px[i] / 255, px[i + 1] / 255, px[i + 2] / 255);
  };
}
async function healVoid(vd) {
  delete healNotes[vd.id];
  if (!splat || vd.heal === false || !vd.boxes.length) return null;
  splat.updateMatrixWorld(true);
  const W = splat.matrixWorld, pk = new PackedSplats();
  let made = 0;
  // Colours: a splat's stored base colour is often darker than it looks (scans add view-dependent colour on top),
  // so read what the surface actually looks like from a render of this view.
  const seen = screenSampler();
  job.last = performance.now(); job.longest = 0;
  const lum = (c) => 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;
  heal: {
    // Work in one frame for the whole void: the first box's directions, centred on the box that just holds them all
    // (for a single box that is the box itself). hw, hh, hd and m.w, m.h, m.d below are that holding box; what is
    // inside or outside is always judged against the real boxes, through outside().
    const M0 = boxMatrix(vd.boxes[0]), Mi0 = M0.clone().invert(), lo = new THREE.Vector3(Infinity, Infinity, Infinity), hi = lo.clone().negate();
    const B = vd.boxes.map((b) => ({ Mb: boxMatrix(b), hw: b.w / 2, hh: b.h / 2, hd: b.d / 2 }));
    for (const b of B) for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) { const c = new THREE.Vector3(sx * b.hw, sy * b.hh, sz * b.hd).applyMatrix4(b.Mb).applyMatrix4(Mi0); lo.min(c); hi.max(c); }
    const M = M0.clone().multiply(new THREE.Matrix4().makeTranslation((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, (lo.z + hi.z) / 2)), Mi = M.clone().invert();
    const hw = (hi.x - lo.x) / 2, hh = (hi.y - lo.y) / 2, hd = (hi.z - lo.z) / 2;
    const m = { id: vd.id, w: hw * 2, h: hh * 2, d: hd * 2, unshadow: !!vd.unshadow };
    for (const b of B) b.e = b.Mb.clone().invert().multiply(M).elements;
    // How far a point (in the void's frame) is outside the boxes taken together; 0 or less is inside one of them.
    // With under, a layer that deep below each box counts as inside too.
    const outside = (q, under = 0) => {
      let best = Infinity;
      for (const b of B) {
        const e = b.e, x = e[0] * q.x + e[4] * q.y + e[8] * q.z + e[12], y = e[1] * q.x + e[5] * q.y + e[9] * q.z + e[13], z = e[2] * q.x + e[6] * q.y + e[10] * q.z + e[14];
        const dd = Math.max(Math.abs(x) - b.hw, y - b.hh, -b.hh - under - y, Math.abs(z) - b.hd);
        if (dd < best) best = dd;
      }
      return best;
    };
    const one = B.length === 1 ? 1 : 0.5;   // several boxes: a side is "beyond the middle half", as the shape may be notched
    const baseMargin = Math.max(0.25, 0.35 * Math.min(Math.max(m.w, m.d), 3));
    const margin = Math.max(baseMargin, m.unshadow ? m.h * 1.6 : 0);   // wider when hunting its shadow
    const below = 0.25;   // also fill unscanned ground just under the box (what the removed thing stood on)
    // ring of scan just outside the void (in the void's frame), with colours; earlier patches count as scan, so a
    // second removal next to a healed one continues from the healed ground
    const ring = [], grain = [];
    const v = new THREE.Vector3(), vw = new THREE.Vector3();
    let gainS = 0, gainN = 0;
    const take = (Wm, k) => (i, c, sc, q, op, col) => {
      if (op < 0.3) return;
      vw.copy(c).applyMatrix4(Wm); v.copy(vw).applyMatrix4(Mi);
      if (Math.abs(v.x) > hw + margin || Math.abs(v.y) > hh + margin || Math.abs(v.z) > hd + margin) return;
      const dd = outside(v); if (dd > margin || dd < 0) return;         // too far out, or inside: hidden, no use
      const shown = seen(vw);
      if (shown && lum(col) > 0.05) { gainS += lum(shown) / lum(col); gainN++; }
      ring.push({ p: v.clone(), c: shown || col.clone(), raw: !shown });
      if (grain.length < 4000) { const a = [sc.x, sc.y, sc.z].sort((p, q) => p - q); grain.push(a[1] * k); }
    };
    splat.packedSplats.forEachSplat(take(W, splat.scale.x));
    for (const hm of healMeshes.values()) { hm.updateMatrixWorld(true); hm.packedSplats?.forEachSplat(take(hm.matrixWorld, 1)); }
    // points off screen keep their base colour, brightened by how much brighter the on-screen ones look
    const gain = gainN > 20 ? THREE.MathUtils.clamp(gainS / gainN, 0.7, 2.2) : 1;
    for (const e of ring) if (e.raw) e.c.multiplyScalar(gain);
    await breathe("Healing: looking for the surfaces round the hole…");
    if (ring.length < 30) break heal;
    // find up to four flat surfaces in the ring (in the void's frame), biggest first
    let pts = ring.slice();
    const tol = Math.max(0.015, Math.min(0.05, baseMargin * 0.08));
    for (let k = 0; k < 4 && pts.length > 30; k++) {
      let best = null, bestN = 0;
      for (let it = 0; it < 220; it++) {
        await breathe();
        const a = pts[(Math.random() * pts.length) | 0].p, b = pts[(Math.random() * pts.length) | 0].p, c = pts[(Math.random() * pts.length) | 0].p;
        const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
        if (n.lengthSq() < 1e-10) continue; n.normalize();
        const d = n.dot(a);
        // the plane has to pass through the box (or just under it) to leave a hole
        const reach = hw * Math.abs(n.x) + (hh + below) * Math.abs(n.y) + hd * Math.abs(n.z);
        if (Math.abs(d + n.y * below / 2) > reach) continue;
        let cnt = 0; for (const e of pts) if (Math.abs(n.dot(e.p) - d) < tol) cnt++;
        if (cnt > bestN) { bestN = cnt; best = { n, d }; }
      }
      if (!best || bestN < Math.max(40, ring.length * 0.08)) break;
      const on = pts.filter((e) => Math.abs(best.n.dot(e.p) - best.d) < tol);
      pts = pts.filter((e) => Math.abs(best.n.dot(e.p) - best.d) >= tol);
      // only heal a surface the scan shows on two opposite sides of the box (ground all round, a wall behind seen
      // left and right). A wall that just stops at the box is part of what you are removing: leave it.
      const side = { xp: 0, xn: 0, yp: 0, yn: 0, zp: 0, zn: 0 };
      for (const e of on) {
        if (e.p.x > hw * one) side.xp++; if (e.p.x < -hw * one) side.xn++;
        if (e.p.y > hh * one) side.yp++; if (e.p.y < -hh * one) side.yn++;
        if (e.p.z > hd * one) side.zp++; if (e.p.z < -hd * one) side.zn++;
      }
      const min2 = Math.max(8, on.length * 0.05);
      if (!((side.xp > min2 && side.xn > min2) || (side.zp > min2 && side.zn > min2) || (side.yp > min2 && side.yn > min2))) continue;
      // a 2D grid over the plane inside the box
      const n = best.n, o = n.clone().multiplyScalar(best.d);
      const u = new THREE.Vector3(Math.abs(n.y) < 0.9 ? 0 : 1, Math.abs(n.y) < 0.9 ? 1 : 0, 0).cross(n).normalize();
      const w2 = new THREE.Vector3().crossVectors(n, u);
      const R = Math.hypot(hw, hh, hd);
      const step = THREE.MathUtils.clamp(Math.sqrt((m.w * m.d + m.w * m.h + m.d * m.h) / 3) / 70, 0.015, 0.08);
      // ---- Remove its shadow: find where this box would have cast one on this (ground) surface and lift it.
      let shadowHull = null, shadowGain = null;
      if (m.unshadow && Math.abs(n.y) > 0.9) {
        const to2 = (P) => { const a = P.clone().sub(o); return [a.dot(u), a.dot(w2)]; };
        const samp = on.filter((e) => !e.raw).map((e) => { const [x, y] = to2(e.p); return { x, y, c: e.c, l: lum(e.c) }; });
        const corners = [], low = [];   // every box's corners, in the void's frame
        for (const b of B) { const toF = Mi.clone().multiply(b.Mb); for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) { const c = new THREE.Vector3(sx * b.hw, sy * b.hh, sz * b.hd).applyMatrix4(toF); corners.push(c); if (sy < 0) low.push(c); } }
        const foot = hull2(low.map((c) => to2(c.clone().addScaledVector(n, best.d - n.dot(c)))));
        const outside = samp.filter((e) => !inHull(foot, e.x, e.y));
        const ls = outside.map((e) => e.l).sort((a, b) => a - b);
        const lit = ls.length ? ls[Math.floor(ls.length * 0.6)] : 0;
        let bestSun = null, bestMean = Infinity, bestHull = null;
        const toBox = Mi.clone().setPosition(0, 0, 0);
        if (outside.length > 60) for (let el = 20; el <= 85; el += 5) for (let az = 0; az < 360; az += 10) {
          await breathe("Healing: looking for its shadow…");
          const e = THREE.MathUtils.degToRad(el), a = THREE.MathUtils.degToRad(az);
          const sb = new THREE.Vector3(Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)).applyMatrix4(toBox).normalize();
          const ns = n.dot(sb); if (ns < 0.1) continue;
          const pts2 = foot.slice();
          for (const c of corners) { const t = (n.dot(c) - best.d) / ns; if (t >= 0) pts2.push(to2(c.clone().addScaledVector(sb, -t))); }
          const H = hull2(pts2);
          let sum = 0, cnt = 0; for (const q of outside) if (inHull(H, q.x, q.y)) { sum += q.l; cnt++; }
          if (cnt < 25) continue;
          if (sum / cnt < bestMean) { bestMean = sum / cnt; bestSun = [el, az]; bestHull = H; }
        }
        if (!bestSun || bestMean > lit * 0.88) { healNotes[m.id] = "No clear shadow found."; }
        else {
          const shade = outside.filter((q) => inHull(bestHull, q.x, q.y)), med = (arr) => arr.sort((a, b) => a - b)[arr.length >> 1];
          const litC = outside.filter((q) => !inHull(bestHull, q.x, q.y) && q.l >= lit * 0.9);
          const gain = shadowGain = ["r", "g", "b"].map((k) => THREE.MathUtils.clamp(med(litC.map((q) => q.c[k])) / Math.max(0.02, med(shade.map((q) => q.c[k]))), 1, 2.5));
          shadowHull = bestHull;
          const feather = Math.max(step * 3, 0.12 * m.h);
          const scS = new THREE.Vector3(step * 0.75, step * 0.75, step * 0.08);
          const xs = bestHull.map((q) => q[0]), ys = bestHull.map((q) => q[1]);
          const qs = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n.clone().transformDirection(M));
          let lifted = 0;
          for (let x = Math.min(...xs); x <= Math.max(...xs); x += step) { await breathe("Healing: lifting its shadow…"); for (let y = Math.min(...ys); y <= Math.max(...ys); y += step) {
            const jx = x + (Math.random() - 0.5) * step * 0.5, jy = y + (Math.random() - 0.5) * step * 0.5;
            if (!inHull(bestHull, jx, jy) || inHull(foot, jx, jy)) continue;
            const wp = o.clone().addScaledVector(u, jx).addScaledVector(w2, jy).addScaledVector(n, 0.004).applyMatrix4(M);
            const pix = seen(wp); if (!pix) continue;
            const f = THREE.MathUtils.smoothstep(edgeDist(bestHull, jx, jy), 0, feather);
            const col = new THREE.Color(Math.min(1, pix.r * gain[0]), Math.min(1, pix.g * gain[1]), Math.min(1, pix.b * gain[2]));
            pk.pushSplat(wp, scS, qs, 0.9 * f, col); made++; lifted++;
          } }
          healNotes[m.id] = `Shadow lifted: sun about ${bestSun[0]}° high, ${Math.round((1 - bestMean / lit) * 100)}% darker than the ground round it.`;
        }
      }
      // the ring samples in plane coordinates, bucketed for a quick nearest search
      const cell = step * 4, buckets = new Map();
      // skip samples in the band right against the removed object: that is where its contact shadow is darkest
      const band = 0.12 * Math.max(m.w, m.d);
      const far = on.filter((e) => outside(e.p) > band);
      // Only lit surface goes into the patch: anything in shade (often the side of the removed thing away from the light)
      // would carry its shade across and leave the patch in two tones. "Lit" is judged against this surface's own
      // brighter samples; darker ones are brightened up to that level, keeping their colour and texture.
      let pool = far.length > 60 ? far : on;
      // colours read off the screen are what you see; off-screen points only have the scan's stored colour, which is
      // usually darker, so use the on-screen ones where there are enough
      const shown = pool.filter((e) => !e.raw);
      // keep the surface's main material: drop samples whose hue is off (an adjoining material at the same level, such
      // as cobbles or soil), then lift any that are in shade up to the lit level
      const chroma = (c) => { const t = c.r + c.g + c.b || 1; return [c.r / t, c.g / t]; };
      const ch = pool.map((e) => chroma(e.c)), mr = ch.map((q) => q[0]).sort((a, b) => a - b)[ch.length >> 1], mg = ch.map((q) => q[1]).sort((a, b) => a - b)[ch.length >> 1];
      const same = pool.filter((e, i) => Math.hypot(ch[i][0] - mr, ch[i][1] - mg) < 0.025);
      // (the dominant hue mr, mg and lit level are used below to choose clone sources; the colour pool stays broad)
      const lums = pool.map((e) => lum(e.c)).sort((a, b) => a - b);
      const litLum = lums[Math.floor(lums.length * 0.7)] || 0.5, minLum = litLum * 0.96;
      const good = pool.filter((e) => { const [r, g] = chroma(e.c), l = lum(e.c); return Math.hypot(r - mr, g - mg) < 0.03 && l > litLum * 0.85 && l < litLum * 1.3; });
      for (const e of pool) {
        const a = e.p.clone().sub(o), x = a.dot(u), y = a.dot(w2);
        let c = e.c;
        if (shadowHull && inHull(shadowHull, x, y)) c = new THREE.Color(Math.min(1, c.r * shadowGain[0]), Math.min(1, c.g * shadowGain[1]), Math.min(1, c.b * shadowGain[2]));
        const l = lum(c);
        if (l < minLum && l > 0.02) { const g = Math.min(2.5, minLum / l); c = new THREE.Color(Math.min(1, c.r * g), Math.min(1, c.g * g), Math.min(1, c.b * g)); }
        const key = Math.floor(x / cell) + "," + Math.floor(y / cell);
        (buckets.get(key) || buckets.set(key, []).get(key)).push({ x, y, c });
      }
      // Heights: every scanned splat on this surface, the band against the box included, so a patch splat sits on the
      // real surface it covers (in the band) or on a blend of the heights round the hole (inside it), never on an
      // idealised flat plane that would float over dips or sink into bumps.
      const hb = new Map();
      for (const e of on) {
        const a = e.p.clone().sub(o), x = a.dot(u), y = a.dot(w2), key = Math.floor(x / cell) + "," + Math.floor(y / cell);
        (hb.get(key) || hb.set(key, []).get(key)).push({ x, y, h: n.dot(e.p) - best.d });
      }
      const hMemo = new Map();
      // cached on a grid and blended smoothly between grid points (stepped heights show as bands at a low angle)
      const hq = cell * 0.35;
      const hGrid = (i, j) => { const key = i + "," + j; if (!hMemo.has(key)) hMemo.set(key, heightRaw(i * hq, j * hq)); return hMemo.get(key); };
      const heightAt = (x, y) => {
        const fx = x / hq, fy = y / hq, i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j;
        return (hGrid(i, j) * (1 - tx) + hGrid(i + 1, j) * tx) * (1 - ty) + (hGrid(i, j + 1) * (1 - tx) + hGrid(i + 1, j + 1) * tx) * ty;
      };
      const heightRaw = (x, y) => {
        const bx = Math.floor(x / cell), by = Math.floor(y / cell); let got = [];
        for (let r = 0; r < 14 && got.length < 10; r++) {
          for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
            if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
            const l = hb.get(bx + i + "," + (by + j)); if (l) got = got.concat(l);
          }
        }
        if (!got.length) return 0;
        got.sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y));
        let sw = 0, sh = 0;
        for (const g of got.slice(0, 16)) { const w = 1 / (Math.hypot(g.x - x, g.y - y) + step); sw += w; sh += w * g.h; }
        return sh / sw;
      };
      // The patch runs past the edge of the box and fades out across a band, overlapping the real scan, so there's no
      // hard line where it stops.
      const feather = Math.max(step * 4, 0.08 * Math.max(m.w, m.d));
      // Automatic clone stamp: the hole is split into patches, and each patch copies the real on-screen texture of a
      // nearby piece of the same surface, chosen from a couple of dozen candidates for matching the surface's main
      // material (hue) and lit brightness, so cobbles, soil and shade are passed over. Patch borders wander a little so
      // the result reads as soft blotches, not a grid.
      const toWorld = (x, y) => o.clone().addScaledVector(u, x).addScaledVector(w2, y).addScaledVector(n, heightAt(x, y)).applyMatrix4(M);
      const nearBox = (x, y) => outside(o.clone().addScaledVector(u, x).addScaledVector(w2, y), below) < feather + band;
      const T = THREE.MathUtils.clamp(0.45 * Math.min(Math.max(m.w, m.d), 3), 0.2, 1.2);
      const reach = Math.hypot(hw, hd) + feather + band + T * 0.75;
      // Anything standing up off this surface (plants, a planter edge, a bollard) is mapped, so no clone source is taken
      // from a spot where something sits on top of the ground: from the camera, its colour would be copied as "ground".
      const rq = T / 8, raised = new Set(), Rr = reach * 2.2 + T * 1.5;
      {
        const vv = new THREE.Vector3();
        splat.packedSplats.forEachSplat((i, c, sc, q, op) => {
          if (op < 0.3) return;
          vv.copy(c).applyMatrix4(W).applyMatrix4(Mi);
          const a = vv.sub(o), x = a.dot(u), y = a.dot(w2);
          if (Math.abs(x) > Rr || Math.abs(y) > Rr) return;
          const h = n.dot(vv.add(o)) - best.d;
          if (h < 0.035 || h > 2.5) return;
          const bi = Math.floor(x / rq), bj = Math.floor(y / rq);
          for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) raised.add((bi + di) + "," + (bj + dj));
        });
      }
      await breathe();
      const isRaised = (x, y) => raised.has(Math.floor(x / rq) + "," + Math.floor(y / rq));
      const tileOff = new Map();
      const offsetFor = (tx, ty) => {
        const key = tx + "," + ty; if (tileOff.has(key)) return tileOff.get(key);
        const cx = (tx + 0.5) * T, cy = (ty + 0.5) * T, cands = [];
        for (let it = 0; it < 26; it++) {
          const a = Math.random() * Math.PI * 2, d = reach * (0.8 + Math.random() * 1.2), ox = Math.cos(a) * d - cx * 0, oy = Math.sin(a) * d;
          let sc2 = 0, cnt = 0, bad = false;
          for (let i = 0; i < 6 && !bad; i++) for (let j = 0; j < 6 && !bad; j++) {
            const sx = cx + ox + (i / 5 - 0.5) * T, sy = cy + oy + (j / 5 - 0.5) * T;
            if (nearBox(sx, sy) || isRaised(sx, sy)) { bad = true; break; }
            const c = seen(toWorld(sx, sy)); if (!c) { bad = true; break; }
            const [r, g] = chroma(c);
            sc2 += Math.hypot(r - mr, g - mg) * 20 + Math.max(0, litLum * 0.92 - lum(c)) * 4 + Math.max(0, lum(c) - litLum * 1.25) * 2; cnt++;
          }
          if (bad || !cnt) continue;
          cands.push({ off: [ox, oy], score: sc2 / cnt });
        }
        const best = cands.sort((a, b) => a.score - b.score).slice(0, 5).map((c) => c.off);   // best five sources
        tileOff.set(key, best); return best;
      };
      const cloneColour = (x, y) => {
        // wander the patch borders so they read as soft blotches
        const wx = x + (Math.sin(y * 7.3 / T) + Math.sin(y * 3.1 / T + 1.7)) * T * 0.12, wy = y + (Math.sin(x * 6.7 / T + 0.4) + Math.sin(x * 2.9 / T)) * T * 0.12;
        // every copied pixel must still look like the main material (a plant in front of the source, a kerb, a stone):
        // otherwise try the patch's next-best source, and in the end let the nearest-sample fallback fill it
        const fromTile = (tx, ty) => {
          for (const off of offsetFor(tx, ty)) {
            if (isRaised(x + off[0], y + off[1])) continue;
            const c = seen(toWorld(x + off[0], y + off[1])); if (!c) continue;
            const [r, g] = chroma(c), l = lum(c);
            if (Math.hypot(r - mr, g - mg) > 0.035 || l < litLum * 0.6 || l > litLum * 1.4) continue;
            if (l < minLum) { const k = Math.min(2, minLum / l); c.setRGB(Math.min(1, c.r * k), Math.min(1, c.g * k), Math.min(1, c.b * k)); }
            return c;
          }
          return null;
        };
        // cross-fade near a patch border: blend with the neighbouring patch's copy, so the grain stays crisp but the
        // seam between two sources dissolves instead of showing as a stepped edge
        const fx = wx / T, fy = wy / T, tx = Math.floor(fx), ty = Math.floor(fy), px = fx - tx, py = fy - ty, edge = 0.25;
        const c0 = fromTile(tx, ty); if (!c0) return null;
        const nx = px < edge ? -1 : px > 1 - edge ? 1 : 0, ny = py < edge ? -1 : py > 1 - edge ? 1 : 0;
        if (!nx && !ny) return c0;
        const dEdge = Math.min(nx ? (nx < 0 ? px : 1 - px) : 1, ny ? (ny < 0 ? py : 1 - py) : 1);
        const c1 = fromTile(tx + (Math.abs(nx) >= Math.abs(ny) && nx ? nx : 0), ty + (Math.abs(nx) >= Math.abs(ny) && nx ? 0 : ny)); if (!c1) return c0;
        const t = 0.5 * (1 - dEdge / edge);   // 0.5 right on the border, 0 a quarter-patch in
        return c0.lerp(c1, t);
      };
      const qn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n.clone().transformDirection(M));
      // Pointillism, not oil paint: small, tight points at the scan's own grain (its typical splat size), so the cloned
      // texture stays crisp instead of smearing into broad soft strokes.
      const gs = grain.slice().sort((a, b) => a - b), med = gs[gs.length >> 1] || step / 3;
      const dot = THREE.MathUtils.clamp(med * 1.6, 0.006, step);
      const sc = new THREE.Vector3(dot * 0.5, dot * 0.5, dot * 0.06);
      for (let x = -R - feather; x <= R + feather; x += dot) { await breathe(`Healing: filling surface ${k + 1}… ${Math.round((x + R + feather) / (2 * (R + feather)) * 100)}%`); for (let y = -R - feather; y <= R + feather; y += dot) {
        const jx = x + (Math.random() - 0.5) * dot * 0.7, jy = y + (Math.random() - 0.5) * dot * 0.7;
        const pb = o.clone().addScaledVector(u, jx).addScaledVector(w2, jy);
        // how far outside the box this point is (0 or less: inside, or in the unscanned layer just under it)
        const dOut = outside(pb, below);
        if (dOut > feather) continue;
        const t = dOut <= 0 ? 1 : 1 - dOut / feather, fade = t * t * (3 - 2 * t);
        // colour: cloned from the surface's main material nearby (see cloneColour), else the nearest lit sample
        let col = cloneColour(jx, jy);
        if (!col && good.length > 20) col = good[(Math.random() * good.length) | 0].c;
        if (!col) {
          let near = null;
          for (let r = 1; r < 40 && !near; r++) {
            const bx = Math.floor(jx / cell), by = Math.floor(jy / cell), cand = [];
            for (let i = -r; i <= r; i++) for (const j of [-r, r]) { cand.push(buckets.get(bx + i + "," + (by + j))); cand.push(buckets.get(bx + j + "," + (by + i))); }
            const list = cand.filter(Boolean).flat();
            const okList = list.filter((q) => { const [r, g] = chroma(q.c); return Math.hypot(r - mr, g - mg) < 0.035; });
            const L = okList.length ? okList : list;
            if (L.length) { const pick = []; for (let tt = 0; tt < 7; tt++) pick.push(L[(Math.random() * L.length) | 0]); pick.sort((a, b) => lum(a.c) - lum(b.c)); near = pick[3]; }
          }
          if (!near) continue;
          col = near.c;
        }
        pb.addScaledVector(n, heightAt(jx, jy) + 0.004);
        pk.pushSplat(pb.applyMatrix4(M), sc, qn, 0.95 * fade, col);
        made++;
      } }

    }
  }
  if (!made) return null;
  return new SplatMesh({ packedSplats: pk, editable: false, raycastable: false });
}

// One box-shaped region per box: faint for boxes waiting (and the one being drawn), hidden for voids just made.
// Nothing is faint in saved pictures or with the interface hidden: those show the scan as it stands.
function syncCuts() {
  const plain = speed.exporting || document.body.classList.contains("clean");
  const dim = plain ? [] : masses.filter((m) => m.kind === "remove");
  if (!plain && preview && preview.kind === "remove") dim.push(preview);
  const cut = showingOriginal ? [] : voids.filter((v) => hideNow.has(v.id)).flatMap((v) => v.boxes);
  const sig = JSON.stringify([dim, cut]); if (sig === syncCuts.sig) return; syncCuts.sig = sig;
  for (const [edit, boxes, opacity] of [[dimEdit, dim, 0.5], [cutEdit, cut, 0]]) {
    for (const c of [...edit.children]) edit.remove(c);
    for (const m of boxes) {
      const s = new SplatEditSdf({ type: SplatEditSdfType.BOX, opacity, color: new THREE.Color(1, 1, 1) });
      boxMatrix(m).decompose(s.position, s.quaternion, new THREE.Vector3());
      s.scale.set(m.w / 2, m.h / 2, m.d / 2);
      edit.add(s);
    }
    edit.visible = boxes.length > 0;
  }
}
// The splats inside the voids are made fully transparent in the scan's own data, so they cast no shadow, are left out
// of the thinned copy and are gone from anything saved; their original values are kept so Undo can bring them back.
const cutSaved = new Map();
function applyDataCuts() {
  if (!splat?.packedSplats?.packedArray) return;
  if (showingOriginal) { showingOriginal = false; peekOriginal = false; showOriginalUI(); }   // the scan is being re-cut under the original view: back to as it stands
  const ps = splat.packedSplats, arr = ps.packedArray, had = cutSaved.size > 0;
  for (const [i, w] of cutSaved) arr[i * 4] = w;
  cutSaved.clear();
  const boxes = voids.flatMap((v) => v.boxes).map((m) => ({ Mi: boxMatrix(m).invert(), hw: m.w / 2, hh: m.h / 2, hd: m.d / 2 }));
  if (!boxes.length && !had) return;                       // nothing removed before or now: leave the scan alone
  if (boxes.length) {
    splat.updateMatrixWorld(true);
    const W = splat.matrixWorld, v = new THREE.Vector3(), q = new THREE.Vector3();
    ps.forEachSplat((i, c) => {
      v.copy(c).applyMatrix4(W);
      for (const b of boxes) {
        q.copy(v).applyMatrix4(b.Mi);
        if (Math.abs(q.x) < b.hw && Math.abs(q.y) < b.hh && Math.abs(q.z) < b.hd) { cutSaved.set(i, arr[i * 4]); arr[i * 4] &= 0x00ffffff; break; }
      }
    });
  }
  ps.needsUpdate = true; splat.updateVersion?.(); sshadow?.invalidate(); scanEdited();
  showOriginalUI();
}
// ---------- Original view ----------
// Switch between the scan as it stands and as it was before anything was removed. The removed splats' own numbers are
// kept in cutSaved, so showing the original is writing them back (and hiding the healed patches), and going back is
// applyDataCuts again: nothing is re-processed or re-healed, so the switch is instant. Only the Remove boxes take part;
// erase, bulge, flatten and the clone brush are left as they are. Saved pictures, saved splats and the elevations
// always show the scan as it stands (they call setOriginal(false) first).
function setOriginal(on) {
  const ps = splat?.packedSplats, arr = ps?.packedArray;
  on = !!on && !!arr && cutSaved.size > 0;
  if (on === showingOriginal) { showOriginalUI(); return; }
  showingOriginal = on;
  if (!on) peekOriginal = false;
  if (on) {
    for (const [i, w] of cutSaved) arr[i * 4] = w;       // the originals back; cutSaved is kept for the way back
    for (const hm of healMeshes.values()) hm.visible = false;
    ps.needsUpdate = true; splat.updateVersion?.(); sshadow?.invalidate(); scanEdited();
    updateHud("· showing the scan as it was before removal · O or the Original button goes back");
  } else {
    applyDataCuts();                                      // makes the removed splats transparent again
    for (const hm of healMeshes.values()) hm.visible = true;
    updateHud();
  }
  syncCuts();
  showOriginalUI();
}
function showOriginalUI() {
  const b = $("bOriginal"); if (!b) return;
  b.classList.toggle("hidden", !(splat && cutSaved.size));
  b.classList.toggle("on", showingOriginal);
  $("bOriginalText").textContent = showingOriginal ? "Showing original" : "Original";
}
$("bOriginal").onclick = () => { peekOriginal = false; setOriginal(!showingOriginal); };
const byId = (id) => masses.find((m) => m.id === id);
function select(id) { selected = id; rebuild(); }
function showSelected() {
  const m = byId(selected);
  $("selBox").classList.toggle("hidden", !m);
  if (!m) return;
  const rm = m.kind === "remove";
  $("selTitle").textContent = rm ? "Remove box" : "Mass";
  $("roofRows").classList.toggle("hidden", rm);
  const f = (v) => +v.toFixed(3);
  const mmv = (v) => Math.round(v * 1000);   // shown in millimetres
  $("mW").value = mmv(m.w); $("mD").value = mmv(m.d); $("mH").value = mmv(m.h); $("mB").value = mmv(m.base);
  $("mMat").value = m.mat || "white"; $("mRoofMat").value = m.roofMat || "";
  $("colorRow").classList.toggle("hidden", !MATS[m.mat]?.pickColour); if (m.colour) $("mColor").value = m.colour;
  $("mTex").value = m.texSize || MATS[m.mat]?.size || ""; $("mTex").disabled = !MATS[m.mat]?.size;
  $("mMat").closest(".f").classList.toggle("hidden", rm); $("mTex").closest(".f").classList.toggle("hidden", rm);
  $("mR").value = f(THREE.MathUtils.radToDeg(m.rot)); $("mRoof").value = m.roof; $("mP").value = m.pitch; $("mRidge").value = m.ridge;
  $("roofRows").classList.toggle("hidden", rm || !!m.poly);
  const area = m.poly ? polyArea(m.poly) : m.w * m.d;
  const ridgeH = m.roof === "flat" ? m.h : m.h + (m.roof === "mono" ? (m.ridge === "w" ? m.d : m.w) : (m.ridge === "w" ? m.d : m.w) / 2) * Math.tan(THREE.MathUtils.degToRad(m.pitch));
  $("mInfo").textContent = rm ? "Waiting: nothing is removed until you press Process." + (m.tilt ? " Tilted." : "") : `Footprint ${area.toFixed(1)} m² · ridge ${ridgeH.toFixed(2)} m`;
}
const fields = { mW: "w", mD: "d", mH: "h", mB: "base", mP: "pitch" };
for (const id in fields) $(id).onchange = (e) => {
  const m = byId(selected); if (!m) return; pushHistory();
  const v = +e.target.value / (id === "mP" ? 1 : 1000), key = fields[id];
  const nv = id === "mB" ? v : Math.max(0.02, v);
  // a drawn footprint stretches to the new length / width
  if (m.poly && (key === "w" || key === "d") && m[key] > 0) { const k = nv / m[key], ax = key === "w" ? 0 : 1; m.poly = m.poly.map((q) => { const r = q.slice(); r[ax] *= k; return r; }); }
  m[key] = nv; rebuild();
};
$("mR").onchange = (e) => { const m = byId(selected); if (!m) return; pushHistory(); m.rot = THREE.MathUtils.degToRad(+e.target.value); rebuild(); };
// ---- The Remove panel (top right): the boxes waiting, and the one button that processes them all
const waiting = () => masses.filter((m) => m.kind === "remove");
function showRemove() {
  const n = waiting().length, drawing = mode === "remove", open = n > 0 || drawing;
  $("rmBox").classList.toggle("hidden", !open);
  if (open) {
    $("rmCount").textContent = n === 0 ? "No boxes yet" : n === 1 ? "1 box" : `${n} boxes, removed as one shape`;
    $("rmHelp").textContent = drawing ? (n ? "Draw the next box. " : "Draw a box round what should go. ") + "Splats inside show faint; nothing is removed until you press Process."
      : "Splats inside the boxes show faint. Drag a box's faces to adjust it, add more boxes until the whole thing is covered, then press Process.";
    $("rmAdd").textContent = drawing ? "Drawing a box…" : n ? "Add another box" : "Draw a box";
    $("rmAdd").classList.toggle("on", drawing);
    $("rmGo").disabled = !n; $("rmCancel").textContent = n ? "Cancel" : "Close";
  }
  // stack the cards down the right-hand side
  let top = 50;
  for (const id of ["rmBox", "selBox", "popBulge"]) { const c = $(id); if (c.classList.contains("hidden")) continue; c.style.top = top + "px"; top += c.offsetHeight + 8; }
}
function processRemove() {
  const boxes = waiting(); if (!boxes.length) return;
  pushHistory();
  masses = masses.filter((m) => m.kind !== "remove");
  voids.push({ id: nextId++, boxes, heal: $("rmHeal").checked, unshadow: $("rmHeal").checked && $("rmShadow").checked });
  if (splat) busy("Removing…", true);                       // (taken down again by healPending)
  selected = null;
  try { setMode("select", true); } catch (e) { busy(); throw e; }
  if (!splat) updateHud("Removed. Load a scan to see it."); updatePrompt();
}
$("rmAdd").onclick = () => setMode("remove");
$("rmGo").onclick = processRemove;
$("rmCancel").onclick = () => { if (waiting().length) { pushHistory(); masses = masses.filter((m) => m.kind !== "remove"); selected = null; } setMode("select", true); };
$("rmShadow").onchange = (e) => { if (e.target.checked) $("rmHeal").checked = true; };
$("rmHeal").onchange = (e) => { if (!e.target.checked) $("rmShadow").checked = false; };
$("mMat").onchange = (e) => { const m = byId(selected); if (!m) return; pushHistory(); m.mat = e.target.value; delete m.texSize; rebuild(); updatePrompt(); };
$("mRoofMat").onchange = (e) => { const m = byId(selected); if (!m) return; pushHistory(); m.roofMat = e.target.value || undefined; rebuild(); updatePrompt(); };
$("mColor").oninput = (e) => { const m = byId(selected); if (!m) return; m.colour = e.target.value; rebuild(); };
$("mTex").onchange = (e) => { const m = byId(selected); if (!m) return; pushHistory(); m.texSize = Math.max(0.1, +e.target.value); rebuild(); };
$("mRoof").onchange = (e) => { const m = byId(selected); if (!m) return; pushHistory(); m.roof = e.target.value; rebuild(); };
$("mRidge").onchange = (e) => { const m = byId(selected); if (!m) return; pushHistory(); m.ridge = e.target.value; rebuild(); };
$("bDel").onclick = () => deleteSelected();
$("bDup").onclick = () => {
  const m = byId(selected); if (!m) return; pushHistory();
  const n = { ...m, id: nextId++, cx: m.cx + 1, cz: m.cz + 1, poly: m.poly?.map((q) => q.slice()) }; delete n.group; if (!n.poly) delete n.poly; masses.push(n); select(n.id);
};
function deleteSelected() { if (!byId(selected)) return; pushHistory(); masses = masses.filter((m) => m.id !== selected); select(null); }
function applyOpacity(mt, op) {
  if (MATS[mt.userData.key]?.glass) return;
  mt.opacity = op; mt.transparent = op < 0.99; mt.depthWrite = op >= 0.99; mt.needsUpdate = true;
}
function setOpacity(op) {
  for (const mt of liveMats) applyOpacity(mt, op);
  $("opacity").value = op; $("bGhost").classList.toggle("on", op < 0.99);
}
$("opacity").oninput = (e) => setOpacity(+e.target.value);
$("bGhost").onclick = () => setOpacity(matMass.opacity < 0.99 ? 1 : 0.4);
$("bUndo").onclick = () => (mode === "erase" ? eraseUndo() : undo());

// ---------- Modes and pointer ----------
let mode = "select", drawPts = [], preview = null, drag = null, measurePts = [], levelPts = [];
const keys = { ctrl: false, shift: false };
function setMode(m, keepDock) {
  mode = m; drawPts = []; preview = null; measurePts = []; levelPts = []; clearMarkers(); faceSel = []; lineA = null; poly = null; vcb = ""; lockDir = null; hideRubber(); polyGuideClear();
  const sculpting = m === "bulge" || m === "flatten";
  $("popBulge").classList.toggle("hidden", !sculpting);
  if (sculpting) {
    $("bgTitle").textContent = m === "bulge" ? "Bulge" : "Flatten";
    $("bgHRow").classList.toggle("hidden", m !== "bulge"); $("bgKRow").classList.toggle("hidden", m !== "flatten");
    $("bgHelp").textContent = m === "bulge" ? "Click to bulge · Shift+click to dent · [ ] radius · Ctrl+Z undoes"
      : "Click to level the surface inside the circle to the ground round it · [ ] radius · Ctrl+Z undoes";
  } if (bulgeRing) bulgeRing.visible = false;
  $("calMeasured").textContent = "–";
  brushRing.visible = false; srcMark.visible = m === "clone" && !!paint.src; partGlow.visible = false;
  document.body.classList.toggle("erasing", m === "erase"); if (m !== "erase") { eraseRing(null); if (eraseEnd()) controls.enabled = true; if (!elev.on) eraseSettle(); }
  document.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("on", b.dataset.mode === m));
  const mb = document.querySelector(`.tool[data-mode="${m}"]`);
  if (!keepDock && mb?.dataset.dock && mb.dataset.dock !== document.body.dataset.dock) setDock(mb.dataset.dock, true);
  rebuild(); updateHud();
  if (!$("mdBox").classList.contains("hidden")) showModel();
}
// The bottom dock shows either the scan tools (import, remove, clone) or the modelling tools (select and push/pull,
// draw, line, duplicate); picking a surface, measuring, undo, views and settings are on both.
function setDock(d, keepMode) {
  document.body.dataset.dock = d;
  document.querySelectorAll("[data-setdock]").forEach((b) => b.classList.toggle("on", b.dataset.setdock === d));
  if (keepMode) return;
  const mb = document.querySelector(`.tool[data-mode="${mode}"]`);
  if (mb?.dataset.dock && mb.dataset.dock !== d) setMode(d === "scan" ? "surface" : "select");
}
document.querySelectorAll("[data-setdock]").forEach((b) => (b.onclick = () => setDock(b.dataset.setdock)));
document.querySelectorAll("[data-mode]").forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
const isDraw = () => mode === "draw" || mode === "remove";
const hints = {
  select: "Drag a face to push / pull · Ctrl+click faces to push several together · Shift+drag to move · Q / E to turn",
  line: "",
  draw: ["First corner", "Along the first edge, or type length,width in mm (e.g. 6000,4500) and Enter", "Depth, or type it (mm) and Enter", "Height, or type it (mm) and Enter"],
  drawV: ["Bottom corner on the face", "Opposite top corner", "Depth out from the face"],
  surface: "Click a wall, the ground, a terrace, or a face of a mass",
  parts: "Click a part of the imported model to hide it · Show all meshes (Model panel) brings them back · Esc when done",
  placeModel: "Click where the model should stand",
  ground: "Click a point on the ground in the splat: it becomes level 0.",
  level: "Click a point in the splat: new masses are drawn from its height.",
  level3: ["Ground point 1 of 3", "Ground point 2 of 3, well apart", "Ground point 3 of 3"],
  measure: ["First point", "Second point"],
  clone: "",
  remove: ["First corner of the box to remove", "Along the first edge, or type length,width (mm) and Enter", "Depth, or type it (mm)", "Height, or type it (mm)"],
};
function updateHud(extra = "") {
  let h = hints[mode];
  if (isDraw() && work.kind === "v") h = hints.drawV;
  if (mode === "clone") h = (paint.src ? "Paint to clone · Alt+click sets a new source" : "Click the area to copy from (Alt+click later to change it)") + ` · brush ${paint.r.toFixed(2)} m, [ ] to resize · Ctrl+Z undoes a stroke`;
  if (mode === "bulge" || mode === "flatten") h = "";
  if (mode === "erase") { const n = eraseCount(); h = "Click a Gaussian to delete it · drag to rub out one after another" + (n ? ` · ${n.toLocaleString()} deleted, Ctrl+Z puts the last lot back` : ""); }
  if (mode === "line" && poly) h = poly.phase === "height" ? "Height: move up, or type it (mm) and press Enter; click to finish" : `Click the next corner, or type a length (mm) and Enter · Shift locks the direction · ${poly.pts.length >= 3 ? "click the first corner or press Enter to close" : ""}`;
  else if (mode === "line") h = lineA ? "Click a second point on the same face: the line runs parallel to an edge and splits the mass there" : "Line: click on the ground to start a footprint, or on a face of a mass to split it";
  if (Array.isArray(h)) h = h[isDraw() ? drawPts.length : mode === "level3" ? levelPts.length : measurePts.length] ?? "";
  hud.textContent = (h || "") + (extra ? "  " + extra : "") + (vcb ? `   ⌨ ${vcb} mm` : "");
}

const el = renderer.domElement;
el.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  setRay(e);
  if (mode === "erase") return eraseDown(e);
  if (mode === "clone") return cloneDown(e);
  if (mode === "select") {
    const hit = pickMass();
    if (!hit) { if (selected != null) select(null); return; }
    const m = byId(hit.object.userData.massId);
    const fi = faceOfHit(hit);
    // Ctrl+click: add or take away a face from the set to push together
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey) {
      if (hit.object.userData.kind !== "walls") return;
      const key = { ...fi.n, edge: fi.edge };
      const i = faceSel.findIndex((f) => f.id === m.id && sameN(f.n, key));
      if (i >= 0) faceSel.splice(i, 1); else faceSel.push({ id: m.id, n: key });
      if (selected !== m.id) select(m.id); else refreshFaceHi();
      updateHud(faceSel.length ? `· ${faceSel.length} face${faceSel.length > 1 ? "s" : ""} selected: drag any of them` : "");
      return;
    }
    const inSel = faceSel.some((f) => f.id === m.id && sameN(f.n, { ...fi.n, edge: fi.edge }));
    if (!inSel) faceSel = [];
    if (selected !== m.id) select(m.id);
    pushHistory();
    controls.enabled = false;
    el.setPointerCapture(e.pointerId);
    if (e.shiftKey) {
      const p0 = pickPlane(m.base);
      // pieces split from one mass move together
      const list = (m.group != null ? masses.filter((x) => x.group === m.group) : [m]).map((x) => ({ x, cx: x.cx, cz: x.cz }));
      drag = { type: "move", m, p0, cx: m.cx, cz: m.cz, list };
    } else if (inSel && faceSel.length > 1) {
      // joint push / pull: every chosen face moves out along its own direction by the same amount; faces of one mass
      // grow that mass, so the corners between them stay closed (mitred)
      const ids = [...new Set(faceSel.map((f) => f.id))];
      drag = { type: "joint", m, world: fi.world, o: hit.point.clone(), faces: faceSel.map((f) => ({ ...f })),
        snaps: new Map(ids.map((id) => [id, { ...byId(id), poly: byId(id).poly?.map((q) => q.slice()) }])) };
      drag.t0 = lineParam(drag.o, drag.world);
    } else {
      const { nv: n, world, flat } = fi;
      drag = { type: "push", m, n, world, flat, edge: fi.edge, o: hit.point.clone(), t0: 0, s: { ...m, poly: m.poly?.map((q) => q.slice()) } };
      drag.t0 = lineParam(drag.o, drag.world);
    }
  }
});
el.addEventListener("pointermove", (e) => {
  setRay(e);
  if (mode === "parts") return partsHover();
  if (mode === "erase") return eraseMove(e);
  if (mode === "clone") return cloneMove();
  if (drag) {
    const m = drag.m;
    if (drag.type === "move") {
      const p = pickPlane(m.base); if (!p || !drag.p0) return;
      const dx = snapV(drag.cx + p.x - drag.p0.x) - drag.cx, dz = snapV(drag.cz + p.z - drag.p0.z) - drag.cz;
      for (const it of drag.list) { it.x.cx = it.cx + dx; it.x.cz = it.cz + dz; }
    } else if (drag.type === "joint") {
      jointPush(drag, snapV(lineParam(drag.o, drag.world) - drag.t0));
    } else {
      const s = drag.s, n = drag.n;
      const delta = lineParam(drag.o, drag.world) - drag.t0;
      if (drag.edge != null) { m.poly = polyOffsetEdge(s.poly, drag.edge, snapV(delta)); polyBounds(m); }
      else if (n.y > 0) m.h = Math.max(0.1, snapV(s.h + delta));
      else if (n.y < 0) { const nb = snapV(s.base - delta); m.h = Math.max(0.1, s.h + (s.base - nb)); m.base = nb; }
      else {
        const along = n.x !== 0 ? "w" : "d";
        const nv = Math.max(0.1, snapV(s[along] + delta)), grow = nv - s[along];
        m[along] = nv;
        m.cx = s.cx + drag.flat.x * grow / 2; m.cz = s.cz + drag.flat.z * grow / 2;
      }
    }
    rebuild(); updateHud(m.poly ? `${polyArea(m.poly).toFixed(1)} m², height ${mm(m.h)}` : `${mm(m.w)} × ${mm(m.d)}, height ${mm(m.h)}`);
    return;
  }
  if (mode === "line" && poly) { polyMove(); return; }
  if (mode === "line" && lineA) { linePreview(); return; }
  if (mode === "bulge" || mode === "flatten") { bulgeHover(); return; }
  if (isDraw() && drawPts.length && work.kind === "v") {
    if (drawPts.length === 1) {
      const p = pickDraw(); if (!p) return;
      preview = { ...wallRect(drawPts[0], p, 0.02), kind: drawKind(), tilt: tiltOf() }; rebuild();
      updateHud(`${preview.w.toFixed(2)} wide × ${preview.h.toFixed(2)} m high`);
    } else {
      preview = { ...wallRect(drawPts[0], drawPts[1], snapV(lineParam(retilt(wallC), retiltDir(work.n))) || 0.1), kind: drawKind(), tilt: tiltOf() }; rebuild();
      updateHud(`${preview.w.toFixed(2)} × ${preview.h.toFixed(2)} m, ${preview.d.toFixed(2)} m out from the wall`);
    }
    return;
  }
  if (isDraw() && drawPts.length) {
    const [A, B, C] = drawPts;
    if (drawPts.length === 1) {
      const p = pickDraw(); if (!p) return;
      rectInf = inferDir(A, p, null);
      const B = A.clone().addScaledVector(rectInf.dir, snapV(rectInf.len));
      clearMarkers(); marker(retilt(A)); showRubber(A, B, AXIS_COL[rectInf.kind]);
      updateHud(`edge ${mm(B.distanceTo(A))}`);
    } else if (drawPts.length === 2) {
      const p = pickDraw(); if (!p) return;
      preview = { ...rectFrom(A, B, p, 0.05), kind: drawKind(), tilt: tiltOf() }; rebuild();
      updateHud(`${mm(preview.w)} × ${mm(preview.d)}`);
    } else if (drawPts.length === 3) {
      const c = new THREE.Vector3(preview.cx, level, preview.cz);
      preview.h = Math.max(0.1, snapV(lineParam(retilt(c), retiltDir(UP)))); rebuild();
      updateHud(`${mm(preview.w)} × ${mm(preview.d)}, height ${mm(preview.h)}`);
    }
  }
});
el.addEventListener("pointerup", (e) => {
  if (mode === "clone" && cloneUp(e)) return;
  if (mode === "erase" && eraseUp(e)) return;
  if (drag) { drag = null; controls.enabled = true; el.releasePointerCapture(e.pointerId); updateHud(); }
});
// clicks (not drags) for the click-driven modes
let downAt = null;
el.addEventListener("pointerdown", (e) => { downAt = [e.clientX, e.clientY]; });
el.addEventListener("click", (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  setRay(e);
  if (mode === "parts") return partsClick();
  if (mode === "placeModel") return placeModelClick();
  if (isDraw()) return drawClick();
  if (mode === "line") { if (poly) return polyClick(); if (!lineA) { const mh = pickMass(); if (!mh || mh.object.userData.kind !== "walls") return polyClick(); } return lineClick(); }
  if (mode === "bulge") return bulgeClick(e.shiftKey);
  if (mode === "flatten") return flattenClick();
  if (mode === "surface") {
    // a face of one of your masses: exactly flat, no fitting needed
    const mh = pickMass();
    if (mh && mh.object.userData.kind === "walls") {
      const m = byId(mh.object.userData.massId), ln = mh.face.normal;
      if (ln.y > 0.5) { setLevel(m.base + m.h); surfPatch.visible = false; surfGrid.visible = false; setMode("draw"); updateHud("· top of the mass"); return; }
      if (Math.abs(ln.y) < 0.5) {
        const n = ln.clone().setY(0).normalize().applyAxisAngle(UP, m.rot);
        const f = { kind: "v", n, o: mh.point.clone(), tilt: 90, radius: 0.3 };
        showSurface(f);
        work = { kind: "v", o: f.o.clone(), n: n.clone(), u: new THREE.Vector3().crossVectors(UP, n).normalize() };
        $("surfInfo").textContent = "Plane: face of a mass";
        setMode("draw"); updateHud("· side of the mass"); return;
      }
    }
    if (mh && mh.object.userData.kind === "roof") { updateHud("That's a roof slope: drawing on slopes isn't supported yet."); return; }
    const p = pickSplat(); if (!p) { updateHud("Click on the scan itself."); return; }
    const f = fitSurface(p);
    if (f.error) { updateHud(f.error); return; }
    showSurface(f);
    if (f.kind !== "s") return askSquareOrFollow(f);
    if (f.kind === "s") { updateHud(`Sloped (${f.tilt.toFixed(0)}°): slopes aren't supported yet. Pick a level or upright surface.`); return; }
    if (f.kind === "h") {
      setLevel(f.o.y); setMode("draw");
      updateHud(`· level surface at ${f.o.y.toFixed(2)} m`);
    } else {
      work = { kind: "v", o: f.o.clone(), n: f.n.clone(), u: new THREE.Vector3().crossVectors(UP, f.n).normalize() };
      $("surfInfo").textContent = `Plane: wall (${f.tilt.toFixed(1)}° → 90°)`;
      setMode("draw");
      updateHud("· upright surface, squared to 90°");
    }
    return;
  }
  if (mode === "ground") {
    const p = pickSplat(); if (!p || !splat) return;
    splat.position.y -= p.y; controls.target.y -= p.y; camera.position.y -= p.y; groundY = 0; setLevel(0);
    setMode("select"); wizAfter("ground");
  } else if (mode === "level") {
    const p = pickAny(); if (!p) return; setLevel(p.y); setMode("draw");
  } else if (mode === "level3") {
    const p = pickSplat(); if (!p || !splat) return;
    levelPts.push(p); marker(p); $("wLevelCount").textContent = `${levelPts.length} / 3`;
    if (levelPts.length === 3) {
      const [a, b, c] = levelPts;
      const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
      if (n.y < 0) n.negate();
      const q = new THREE.Quaternion().setFromUnitVectors(n, UP);
      const axis = new THREE.Vector3(), ang = 2 * Math.acos(Math.min(1, q.w));
      if (ang > 1e-6) { axis.set(q.x, q.y, q.z).normalize(); rotateAbout(splat, axis, ang, a); }
      splat.position.y -= a.y; groundY = 0; setLevel(0);
      controls.target.copy(a).setY(0);
      setMode("select"); wizAfter("level");
    } else updateHud();
  } else if (mode === "measure") {
    const p = pickAny(); if (!p) return;
    if (measurePts.length === 2) { measurePts = []; clearMarkers(); }
    measurePts.push(p); marker(p);
    if (measurePts.length === 2) {
      const d = measurePts[0].distanceTo(measurePts[1]);
      $("calMeasured").textContent = d.toFixed(3); $("calTrue").value = d.toFixed(2);
      updateHud(`· ${d.toFixed(3)} (click again to measure afresh)`);
    } else updateHud();
  }
});
el.addEventListener("dblclick", (e) => { setRay(e); const p = pickAny(); if (p) controls.target.copy(p); });

// ---------- Faces: several at once, and splitting with a line ----------
var faceSel = [], lineA = null, faceHi = null;   // (var: rebuild can run before this point in the file)
const sameN = (a, b) => (a.edge ?? -1) === (b.edge ?? -1) && a.x === b.x && a.y === b.y && a.z === b.z;
// a picked face as its outward direction in the mass's own frame (one of ±x, ±y, ±z), in the world, and on plan
function faceOfHit(hit) {
  const m = byId(hit.object.userData.massId);
  if (m.poly && hit.object.userData.poly) {
    const wt = hit.object.geometry.userData.wallTris;
    if (hit.faceIndex < wt) {
      const e = Math.floor(hit.faceIndex / 2), [nx, nz] = polyEdgeN(m.poly, e);
      const nv = new THREE.Vector3(nx, 0, nz);
      return { n: { x: 0, y: 0, z: 0 }, edge: e, nv, world: nv.clone().transformDirection(hit.object.matrixWorld), flat: nv.clone().applyAxisAngle(UP, m.rot) };
    }
    const up = hit.face.normal.y > 0 ? 1 : -1, nv = new THREE.Vector3(0, up, 0);
    return { n: { x: 0, y: up, z: 0 }, nv, world: nv.clone().transformDirection(hit.object.matrixWorld), flat: nv.clone() };
  }
  let kind = hit.object.userData.kind, n = hit.face.normal.clone();
  if (kind === "roof" || Math.abs(n.y) > 0.5) n = new THREE.Vector3(0, n.y < -0.5 && kind === "walls" ? -1 : 1, 0);
  else n.set(Math.round(n.x), 0, Math.round(n.z));
  const world = n.clone().transformDirection(hit.object.matrixWorld);   // includes any tilt
  const flat = n.clone().applyAxisAngle(UP, m.rot);                     // in the mass's own (untilted) frame
  return { n: { x: n.x, y: n.y, z: n.z }, nv: n, world, flat };
}
function jointPush(dr, delta) {
  for (const [id, s] of dr.snaps) {
    const m = byId(id); if (!m) continue;
    Object.assign(m, { w: s.w, d: s.d, h: s.h, base: s.base, cx: s.cx, cz: s.cz });
    if (s.poly) m.poly = s.poly.map((q) => q.slice());
    for (const f of dr.faces) {
      if (f.id !== id) continue;
      if (f.n.edge != null) { m.poly = polyOffsetEdge(m.poly, f.n.edge, delta); polyBounds(m); continue; }
      if (f.n.y > 0) m.h = Math.max(0.05, m.h + delta);
      else if (f.n.y < 0) { const g = Math.min(delta, m.h - 0.05); m.base -= g; m.h += g; }
      else {
        const along = f.n.x !== 0 ? "w" : "d", g = Math.max(0.05, m[along] + delta) - m[along];
        m[along] += g;
        const fl = new THREE.Vector3(f.n.x, 0, f.n.z).applyAxisAngle(UP, s.rot);
        m.cx += fl.x * g / 2; m.cz += fl.z * g / 2;
      }
    }
  }
  rebuild(); updateHud(`· ${dr.faces.length} faces pushed ${delta >= 0 ? "out" : "in"} ${Math.abs(delta).toFixed(2)} m`);
}
// Highlight the chosen faces
function refreshFaceHi() {
  if (!faceHi) { faceHi = new THREE.Group(); scene.add(faceHi); }
  faceHi.clear();
  const mat = new THREE.MeshBasicMaterial({ color: 0xf08a24, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  for (const f of faceSel || []) {
    const m = byId(f.id); if (!m || m.tilt) continue;
    const g = new THREE.Group(); g.position.set(m.cx, m.base, m.cz); g.rotation.y = m.rot;
    let q;
    if (m.poly && f.n.edge != null) {
      const P = m.poly, i = f.n.edge, [x1, z1] = P[i], [x2, z2] = P[(i + 1) % P.length], [nx, nz] = polyEdgeN(P, i), o = 0.004;
      const gq = new THREE.BufferGeometry().setFromPoints([[x1, 0, z1], [x2, 0, z2], [x2, m.h, z2], [x1, 0, z1], [x2, m.h, z2], [x1, m.h, z1]].map(([x, y, z]) => new THREE.Vector3(x + nx * o, y, z + nz * o)));
      q = new THREE.Mesh(gq, mat);
    } else if (m.poly && f.n.y) {
      q = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(m.poly.map(([x, z]) => new THREE.Vector2(x, -z)))), mat);
      q.rotation.x = -Math.PI / 2; q.position.y = f.n.y > 0 ? m.h + 0.004 : -0.004;
    } else if (f.n.x) { q = new THREE.Mesh(new THREE.PlaneGeometry(m.d, m.h), mat); q.rotation.y = f.n.x * Math.PI / 2; q.position.set(f.n.x * m.w / 2, m.h / 2, 0); }
    else if (f.n.z) { q = new THREE.Mesh(new THREE.PlaneGeometry(m.w, m.h), mat); q.rotation.y = f.n.z > 0 ? 0 : Math.PI; q.position.set(0, m.h / 2, f.n.z * m.d / 2); }
    else { q = new THREE.Mesh(new THREE.PlaneGeometry(m.w, m.d), mat); q.rotation.x = -f.n.y * Math.PI / 2; q.position.set(0, f.n.y > 0 ? m.h : 0, 0); }
    g.add(q); faceHi.add(g);
  }
}
// A point in a mass's own frame: x across its width, y up from its base, z across its depth
const toLocal = (m, p) => p.clone().sub(new THREE.Vector3(m.cx, m.base, m.cz)).applyAxisAngle(UP, -m.rot);
// Where a line from A to B (both on one face) would split the mass: along which axis, and where
function lineSplit(m, n, A, B) {
  const axes = n.y ? ["x", "z"] : n.x ? ["z", "y"] : ["x", "y"];
  const d = B.clone().sub(A), u = Math.abs(d[axes[0]]), v = Math.abs(d[axes[1]]);
  if (Math.max(u, v) < 0.02) return null;
  const runs = u >= v ? 0 : 1, cut = axes[1 - runs];
  if (Math.atan2(Math.min(u, v), Math.max(u, v)) > THREE.MathUtils.degToRad(15)) return { err: "Lines need to run parallel to an edge of the face (sloping lines aren't supported yet)." };
  const c = (A[cut] + B[cut]) / 2;
  const len = cut === "y" ? m.h : cut === "x" ? m.w : m.d, from = cut === "y" ? 0 : -len / 2;
  const at = THREE.MathUtils.clamp(snapV(c - from), 0.02, len - 0.02);   // distance from the low side
  if (!(at > 0.019 && at < len - 0.019)) return null;
  return { axis: cut, at, len };
}
function lineClick() {
  const hit = pickMass();
  if (!hit || hit.object.userData.kind !== "walls") { updateHud("· click on a face of a mass"); return; }
  const m = byId(hit.object.userData.massId);
  if (m.tilt) { updateHud("· lines on tilted masses aren't supported yet"); return; }
  if (m.poly) { updateHud("· splitting works on rectangular masses for now"); return; }
  const fi = faceOfHit(hit), P = toLocal(m, hit.point);
  if (!lineA) { lineA = { id: m.id, n: fi.n, p: P }; clearMarkers(); marker(hit.point); updateHud(); return; }
  if (lineA.id !== m.id || !sameN(lineA.n, fi.n)) { updateHud("· the second point has to be on the same face"); return; }
  const sp = lineSplit(m, lineA.n, lineA.p, P);
  if (!sp) { updateHud("· too short: click a second point further along"); return; }
  if (sp.err) { updateHud("· " + sp.err); return; }
  const r = splitMass(m, sp.axis, sp.at);
  lineA = null; clearMarkers(); faceHi && refreshFaceHi();
  updateHud(r ? "· " + r : "· split: push / pull either part (V)");
}
function linePreview() {
  const hit = pickMass(); clearMarkers();
  const m = byId(lineA.id); if (!m) return;
  marker(new THREE.Vector3(lineA.p.x, lineA.p.y, lineA.p.z).applyAxisAngle(UP, m.rot).add(new THREE.Vector3(m.cx, m.base, m.cz)));
  if (!hit || hit.object.userData.massId !== m.id) return;
  const sp = lineSplit(m, lineA.n, lineA.p, toLocal(m, hit.point));
  if (!sp || sp.err) { updateHud(sp?.err ? "· " + sp.err : undefined); return; }
  // show the cut as a loop round the mass
  const hw = m.w / 2, hd = m.d / 2, pts = [];
  if (sp.axis === "y") pts.push([-hw, sp.at, -hd], [hw, sp.at, -hd], [hw, sp.at, hd], [-hw, sp.at, hd]);
  else if (sp.axis === "x") { const x = -hw + sp.at; pts.push([x, 0, -hd], [x, m.h, -hd], [x, m.h, hd], [x, 0, hd]); }
  else { const z = -hd + sp.at; pts.push([-hw, 0, z], [-hw, m.h, z], [hw, m.h, z], [hw, 0, z]); }
  const o = new THREE.Vector3(m.cx, m.base, m.cz);
  const loop = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts.map((q) => new THREE.Vector3(...q).applyAxisAngle(UP, m.rot).add(o))),
    new THREE.LineBasicMaterial({ color: 0xf08a24, depthTest: false }));
  loop.renderOrder = 999; markers.add(loop);
  updateHud(`· ${sp.at.toFixed(2)} m / ${(sp.len - sp.at).toFixed(2)} m`);
}
// Split a box mass in two along one of its own axes. The pieces stay a group (Shift+drag moves them together).
function splitMass(m, axis, at) {
  if (axis !== "y" && m.roof && m.roof !== "flat") return "Upright splits work on flat-roofed masses for now: set its roof to flat first.";
  pushHistory();
  const group = m.group ?? (Math.max(0, ...masses.map((x) => x.group ?? 0)) + 1);
  const b = { ...m, id: nextId++, group }; m.group = group;
  if (axis === "y") { b.base = m.base + at; b.h = m.h - at; m.h = at; m.roof = "flat"; }
  else {
    const key = axis === "x" ? "w" : "d", len = m[key], lo = at, hi = len - at;
    const dir = new THREE.Vector3(axis === "x" ? 1 : 0, 0, axis === "z" ? 1 : 0).applyAxisAngle(UP, m.rot);
    const c0 = new THREE.Vector3(m.cx, 0, m.cz);
    const cLo = c0.clone().addScaledVector(dir, -len / 2 + lo / 2), cHi = c0.clone().addScaledVector(dir, len / 2 - hi / 2);
    m[key] = lo; m.cx = cLo.x; m.cz = cLo.z; b[key] = hi; b.cx = cHi.x; b.cz = cHi.z;
  }
  masses.push(b); select(b.id);
  return null;
}

// ---------- Drawing like SketchUp: typed sizes in mm, footprints of any shape, direction snapping ----------
var vcb = "", poly = null, lockDir = null, rectInf = null, rubber = null, polyGuide = null;
const AXIS_COL = { x: 0xe0453a, z: 0x3fae5a, perp: 0xd04fd8, par: 0xd04fd8, free: 0x1d1f24 };
function showRubber(a, b, col) {
  if (!rubber) { rubber = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ depthTest: false })); rubber.renderOrder = 999; scene.add(rubber); }
  rubber.geometry.setFromPoints([retilt(a), retilt(b)]); rubber.material.color.setHex(col); rubber.visible = true;
}
function hideRubber() { if (rubber) rubber.visible = false; }
function polyGuideClear() { if (polyGuide) polyGuide.visible = false; }
function drawPolyGuide(extra) {
  if (!polyGuide) { polyGuide = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xf08a24, depthTest: false })); polyGuide.renderOrder = 998; scene.add(polyGuide); }
  polyGuide.geometry.dispose(); polyGuide.geometry = new THREE.BufferGeometry().setFromPoints([...poly.pts, ...(extra ? [extra] : [])].map(retilt));
  polyGuide.visible = true;
}
const drawingNow = () => (isDraw() && drawPts.length > 0) || (mode === "line" && !!poly);
// From a point towards the mouse: snapped to the red or green axis, or square to / along the last edge, when it's
// within 5° of one; otherwise free. Shift (held) locks whatever direction it's on.
function inferDir(from, raw, prev) {
  const v = raw.clone().sub(from); v.y = 0;
  if (lockDir) { const l = v.dot(lockDir.dir); return { dir: lockDir.dir.clone().multiplyScalar(l < 0 ? -1 : 1), len: Math.abs(l), kind: lockDir.kind }; }
  const len = v.length();
  if (len < 1e-6) return { dir: new THREE.Vector3(1, 0, 0), len: 0, kind: "free" };
  v.divideScalar(len);
  const cands = [];
  if (prev && prev.lengthSq() > 1e-9) {
    const pv = prev.clone().setY(0).normalize(), q = new THREE.Vector3(-pv.z, 0, pv.x);
    cands.push([q, "perp"], [q.clone().negate(), "perp"], [pv, "par"], [pv.clone().negate(), "par"]);
  }
  cands.push([new THREE.Vector3(1, 0, 0), "x"], [new THREE.Vector3(-1, 0, 0), "x"], [new THREE.Vector3(0, 0, 1), "z"], [new THREE.Vector3(0, 0, -1), "z"]);
  const cos5 = Math.cos(THREE.MathUtils.degToRad(5));
  for (const [d, k] of cands) if (v.dot(d) > cos5) return { dir: d.clone(), len: len * v.dot(d), kind: k };
  return { dir: v, len, kind: "free" };
}
function screenPx(p) { const v = retilt(p.clone()).project(camera), r = el.getBoundingClientRect(); return [(v.x + 1) / 2 * r.width, (1 - v.y) / 2 * r.height]; }
function polyMassFrom(pts, h) {
  const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  const m = { id: -1, kind: "mass", poly: pts.map((p) => [p.x - cx, p.z - cz]), cx, cz, rot: 0, w: 0, d: 0, h, base: level,
    roof: "flat", pitch: 40, ridge: "w", tilt: tiltOf() };
  polyBounds(m); return m;
}
function polyClick() {
  if (!poly) {
    if (work.kind === "v") { updateHud("· footprints are drawn on level surfaces: pick the ground or a level (S), or use the rectangle (D) on walls"); return; }
    const p = pickDraw(); if (!p) return;
    poly = { pts: [p], phase: "draw" }; drawPolyGuide(); updateHud(); return;
  }
  if (poly.phase === "draw") {
    if (!poly.next) return;
    if (poly.closing) return polyClose();
    if (poly.next.distanceTo(poly.pts[poly.pts.length - 1]) < 0.02) return;
    poly.pts.push(poly.next.clone()); drawPolyGuide(); updateHud();
  } else polyFinish();
}
function polyMove() {
  const p = pickDraw(); if (!p) return;
  if (poly.phase === "height") {
    const c = new THREE.Vector3(preview.cx, level, preview.cz);
    poly.h = Math.max(0.05, snapV(lineParam(retilt(c), retiltDir(UP))));
    preview.h = poly.h; rebuild(); updateHud(`height ${mm(poly.h)}`); return;
  }
  const a = poly.pts[poly.pts.length - 1], prev = poly.pts.length > 1 ? a.clone().sub(poly.pts[poly.pts.length - 2]) : null;
  const inf = inferDir(a, p, prev); poly.inf = inf;
  poly.next = a.clone().addScaledVector(inf.dir, snapV(inf.len));
  poly.closing = false;
  if (poly.pts.length >= 3) {
    const [x0, y0] = screenPx(poly.pts[0]), [x1, y1] = screenPx(p);
    if (Math.hypot(x1 - x0, y1 - y0) < 14) { poly.next = poly.pts[0].clone(); poly.closing = true; }
  }
  showRubber(a, poly.next, poly.closing ? 0xf08a24 : AXIS_COL[inf.kind]); drawPolyGuide(poly.next);
  const ang = prev ? Math.round(THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(prev.clone().normalize().dot(inf.dir), -1, 1)))) : null;
  updateHud(`· ${mm(poly.next.distanceTo(a))}${ang != null ? ` · turn ${ang}°` : ""}${poly.closing ? " · close" : ""}`);
}
function polyClose() {
  if (poly.pts.length < 3) { updateHud("· a footprint needs at least three corners"); return; }
  poly.phase = "height"; poly.h = 0.1; hideRubber();
  preview = polyMassFrom(poly.pts, 0.1); polyGuideClear(); rebuild(); updateHud();
}
function polyFinish() {
  pushHistory();
  const m = finishMass({ ...polyMassFrom(poly.pts, poly.h), id: nextId++ });
  masses.push(m); poly = null; preview = null; polyGuideClear(); hideRubber(); select(m.id); updateHud();
}
function rectExact(A, B, P) {
  const u = B.clone().sub(A).setY(0); const w = u.length(); u.normalize();
  const n = new THREE.Vector3(-u.z, 0, u.x); let d = P.clone().sub(A).dot(n); if (d < 0) { n.negate(); d = -d; }
  const c = A.clone().addScaledVector(u, w / 2).addScaledVector(n, d / 2);
  return { id: -1, cx: c.x, cz: c.z, rot: Math.atan2(-u.z, u.x), w: Math.max(0.02, w), d: Math.max(0.02, d), h: 0.1, base: level, roof: "flat", pitch: 40, ridge: "w" };
}
// Enter after typing: what the numbers mean depends on the step you're on
function applyTyped() {
  const vals = vcb.split(/[,;xX*]/).map((t) => parseFloat(t)).filter((v) => isFinite(v) && v > 0).map((v) => v / 1000);
  vcb = "";
  if (mode === "line" && poly) {
    if (!vals.length) { if (poly.phase === "draw") polyClose(); else polyFinish(); return; }
    if (poly.phase === "height") { poly.h = vals[0]; polyFinish(); return; }
    const a = poly.pts[poly.pts.length - 1], dir = poly.inf?.dir || new THREE.Vector3(1, 0, 0);
    poly.pts.push(a.clone().addScaledVector(dir, vals[0])); poly.next = null; drawPolyGuide(); updateHud(); return;
  }
  if (!vals.length || !drawPts.length) { updateHud(); return; }
  const raw = pickDraw();
  if (work.kind === "v") {
    const A = drawPts[0];
    if (drawPts.length === 1) {
      const su = raw ? Math.sign(raw.clone().sub(A).dot(work.u)) || 1 : 1, sv = raw ? Math.sign(raw.y - A.y) || 1 : 1;
      const W = vals[0], H = vals[1] ?? vals[0];
      return drawClick(A.clone().addScaledVector(work.u, su * W).add(new THREE.Vector3(0, sv * H, 0)));
    }
    if (drawPts.length === 2 && preview) { preview = { ...wallRect(drawPts[0], drawPts[1], vals[0]), kind: drawKind(), tilt: tiltOf() }; return drawClick(); }
    return;
  }
  const A = drawPts[0];
  if (drawPts.length === 1) {
    if (vals.length >= 2) {
      // length along the red axis, width along the green one, towards wherever the mouse is
      const sx = raw ? Math.sign(raw.x - A.x) || 1 : 1, sz = raw ? Math.sign(raw.z - A.z) || 1 : 1;
      const B = A.clone().add(new THREE.Vector3(sx * vals[0], 0, 0)), P = A.clone().add(new THREE.Vector3(0, 0, sz * vals[1]));
      drawPts.push(B); marker(retilt(B)); return drawClick(P);
    }
    const inf = rectInf || { dir: new THREE.Vector3(1, 0, 0) };
    return drawClick(A.clone().addScaledVector(inf.dir, vals[0]));
  }
  if (drawPts.length === 2) {
    const B = drawPts[1], u = B.clone().sub(A).setY(0).normalize(), n = new THREE.Vector3(-u.z, 0, u.x);
    const sg = raw ? Math.sign(raw.clone().sub(A).dot(n)) || 1 : 1;
    return drawClick(A.clone().addScaledVector(n, sg * vals[0]));
  }
  if (drawPts.length === 3 && preview) { preview.h = vals[0]; return drawClick(); }
}

// ---------- Bulge: sculpt the scan ----------
// Moves the scan's splats out along the surface (or in, for a dent) inside a circle. "Edge" sets how it meets the
// surface round it: sharp is a flat-topped step with no fillet, bell is a smooth bell curve. Where the surface gets
// stretched (the sides of a tall or sharp bulge), copies of the nearby splats fill the gap so no holes open up; a dent
// just packs splats closer, so nothing is taken away. Each bulge can be undone exactly.
const bulge = { r: 0.3, h: 0.1, soft: 0.6, strokes: [], n: new THREE.Vector3(0, 1, 0) };
let bulgeMesh = null;
var bulgeRing = new THREE.Mesh(new THREE.RingGeometry(0.96, 1, 72), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthTest: false }));
bulgeRing.renderOrder = 999; bulgeRing.visible = false; scene.add(bulgeRing);
const readBulge = () => { bulge.r = Math.max(0.02, +$("bgR").value / 1000); bulge.h = Math.max(0.001, +$("bgH").value / 1000); bulge.soft = +$("bgS").value; bulge.k = +$("bgK").value; };
for (const id of ["bgR", "bgH", "bgS", "bgK"]) $(id).oninput = () => { readBulge(); bulgeRing.scale.setScalar(bulge.r); };
function setBulgeR(r) { bulge.r = THREE.MathUtils.clamp(r, 0.02, 20); $("bgR").value = Math.round(bulge.r * 1000); bulgeRing.scale.setScalar(bulge.r); }
function bulgeProfile(t) {
  if (t >= 1) return 0;
  const s = Math.max(1e-3, bulge.soft);
  if (t <= 1 - s) return 1;
  return 0.5 + 0.5 * Math.cos(Math.PI * (t - (1 - s)) / s);
}
function bulgeHover() {
  const p = pickSplat(); if (!p) { bulgeRing.visible = false; return; }
  bulgeRing.visible = true; bulgeRing.position.copy(p).addScaledVector(bulge.n, 0.004);
  bulgeRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), bulge.n); bulgeRing.scale.setScalar(bulge.r);
}
// Spark's packed format: the turn of a splat is stored in 24 bits (an octahedral axis plus an angle) and its sizes
// as logs in 8 bits each. These write them back for a splat whose position, turn and size the bulge has changed.
function encQuat(q) {
  const qn = q.clone().normalize(); if (qn.w < 0) qn.set(-qn.x, -qn.y, -qn.z, -qn.w);
  const theta = 2 * Math.acos(Math.min(1, qn.w)), xyz = Math.hypot(qn.x, qn.y, qn.z);
  const ax = xyz < 1e-6 ? [1, 0, 0] : [qn.x / xyz, qn.y / xyz, qn.z / xyz];
  const sum = Math.abs(ax[0]) + Math.abs(ax[1]) + Math.abs(ax[2]);
  let px = ax[0] / sum, py = ax[1] / sum;
  if (ax[2] < 0) { const t = px; px = (1 - Math.abs(py)) * (px >= 0 ? 1 : -1); py = (1 - Math.abs(t)) * (py >= 0 ? 1 : -1); }
  return [Math.round((px * 0.5 + 0.5) * 255), Math.round((py * 0.5 + 0.5) * 255), Math.round(theta * (255 / Math.PI))];
}
function encScale(v, enc) {
  const lo = enc?.lnScaleMin ?? -12, hi = enc?.lnScaleMax ?? 9;
  return v < Math.exp(-30) ? 0 : Math.min(255, Math.max(1, Math.round((Math.log(v) - lo) * (254 / (hi - lo))) + 1));
}
function writeSplat(arr, i, enc, Wi, posW, qLocal, sc) {
  const q = posW.clone().applyMatrix4(Wi);
  const hx = THREE.DataUtils.toHalfFloat(q.x), hy = THREE.DataUtils.toHalfFloat(q.y), hz = THREE.DataUtils.toHalfFloat(q.z);
  const [u, v, a] = encQuat(qLocal);
  arr[i * 4 + 1] = (hx | (hy << 16)) >>> 0;
  arr[i * 4 + 2] = (hz | (u << 16) | (v << 24)) >>> 0;
  arr[i * 4 + 3] = (encScale(sc.x, enc) | (encScale(sc.y, enc) << 8) | (encScale(sc.z, enc) << 16) | (a << 24)) >>> 0;
}
function bulgeClick(dent) {
  if (!splat?.packedSplats?.packedArray) return;
  const t0 = performance.now();
  readBulge();
  const p = pickSplat(); if (!p) { updateHud("· click on the scan"); return; }
  const f = fitSurface(p);
  const n = f.error ? UP.clone() : f.raw.clone().normalize();
  if (n.dot(camera.position.clone().sub(p)) < 0) n.negate();
  bulge.n.copy(n);
  const R = bulge.r, H = (dent ? -1 : 1) * bulge.h, depth = Math.max(R * 0.35, Math.abs(H) + 0.05);
  const ps = splat.packedSplats, arr = ps.packedArray, enc = ps.splatEncoding, W = splat.matrixWorld, Wi = W.clone().invert(), k = splat.scale.x;
  const Qw = splat.getWorldQuaternion(new THREE.Quaternion()), Qwi = Qw.clone().invert();
  const idx = [], w1 = [], w2 = [], w3 = [], fill = [];
  const cw = new THREE.Vector3(), v = new THREE.Vector3(), rh = new THREE.Vector3(), Rt = new THREE.Quaternion();
  const prof = (r) => H * bulgeProfile(Math.max(0, r) / R), eps = Math.max(R * 0.01, 0.002);
  ps.forEachSplat((i, c, sc, quat, op, col) => {
    if (op < 0.02) return;
    cw.copy(c).applyMatrix4(W); v.copy(cw).sub(p);
    const along = v.dot(n); if (Math.abs(along) > depth) return;
    rh.copy(v).addScaledVector(n, -along); const r = rh.length(); if (r >= R) return;
    const d = prof(r); if (Math.abs(d) < 1e-5) return;
    if (r > 1e-6) rh.divideScalar(r); else rh.set(0, 0, 0);
    // the slope of the new surface here: turn the splat to lie along it, and stretch it along the slope so the
    // surface stays closed (a splat left lying flat on a slope is what looks fluffy)
    const g = (prof(r + eps) - prof(r - eps)) / (2 * eps);
    const n2 = n.clone().addScaledVector(rh, -g).normalize();
    Rt.setFromUnitVectors(n, n2);
    const qL = Qwi.clone().multiply(Rt).multiply(Qw).multiply(quat);
    const stretch = Math.min(3, Math.sqrt(1 + g * g)), sk = Math.sqrt(stretch);
    const s2 = sc.clone(), thin = sc.x <= sc.y && sc.x <= sc.z ? "x" : sc.y <= sc.z ? "y" : "z";
    for (const a of ["x", "y", "z"]) if (a !== thin) s2[a] *= sk;
    idx.push(i); w1.push(arr[i * 4 + 1]); w2.push(arr[i * 4 + 2]); w3.push(arr[i * 4 + 3]);
    writeSplat(arr, i, enc, Wi, cw.clone().addScaledVector(n, d), qL, s2);
    // still a gap up the side (a tall or sharp bulge)? fill it with copies, turned to face out like the side
    if (H > 0) {
      const gs = Math.max(sc.x, sc.y, sc.z) * k * 1.5 + 1e-4;
      const din = prof(r - gs / 2), dout = prof(r + gs / 2), gap = Math.abs(din - dout);
      if (gap > gs * 1.2 && r > 1e-6) {
        const cnt = Math.min(24, Math.ceil(gap / gs));
        const side = n.clone().addScaledVector(rh, gap / gs).normalize();          // facing out and up, like the wall
        const qWorld = new THREE.Quaternion().setFromUnitVectors(n, side).multiply(Qw).multiply(quat);
        for (let j = 1; j < cnt; j++) {
          const pw = cw.clone().addScaledVector(n, dout + (din - dout) * j / cnt);
          fill.push(pw.x, pw.y, pw.z, sc.x * k, sc.y * k, sc.z * k, qWorld.x, qWorld.y, qWorld.z, qWorld.w, col.r, col.g, col.b, op);
        }
      }
    }
  });
  if (!idx.length) { updateHud("· nothing to move there"); return; }
  bulge.strokes.push({ idx: Int32Array.from(idx), w1: Uint32Array.from(w1), w2: Uint32Array.from(w2), w3: Uint32Array.from(w3), fill: Float32Array.from(fill) });
  afterBulge();
  const secs = ((performance.now() - t0) / 1000).toFixed(2);
  updateHud(`· ${dent ? "dent" : "bulge"}: ${idx.length.toLocaleString()} splats moved and turned${fill.length ? `, ${(fill.length / 14).toLocaleString()} added up the sides` : ""} (${secs} s)`);
}
function afterBulge() {
  erase.moved++;
  splat.packedSplats.needsUpdate = true; splat.updateVersion?.(); sshadow?.invalidate(); scanEdited();
  if (bulgeMesh) { scene.remove(bulgeMesh); bulgeMesh.dispose?.(); bulgeMesh = null; }
  const total = bulge.strokes.reduce((a, s) => a + s.fill.length / 14, 0);
  if (!total) return;
  const pk = new PackedSplats(), v = new THREE.Vector3(), sc = new THREE.Vector3(), qq = new THREE.Quaternion(), c = new THREE.Color();
  for (const st of bulge.strokes) for (let i = 0; i < st.fill.length; i += 14) {
    const a = st.fill; v.set(a[i], a[i + 1], a[i + 2]); sc.set(a[i + 3], a[i + 4], a[i + 5]); qq.set(a[i + 6], a[i + 7], a[i + 8], a[i + 9]);
    c.setRGB(a[i + 10], a[i + 11], a[i + 12]); pk.pushSplat(v, sc, qq, a[i + 13], c);
  }
  bulgeMesh = new SplatMesh({ packedSplats: pk, editable: false, raycastable: false });
  scene.add(bulgeMesh);
}
function bulgeUndo() {
  const st = bulge.strokes.pop(); if (!st) { updateHud("· nothing to undo"); return; }
  const arr = splat.packedSplats.packedArray;
  for (let j = st.idx.length - 1; j >= 0; j--) { const i = st.idx[j]; arr[i * 4 + 1] = st.w1[j]; arr[i * 4 + 2] = st.w2[j]; if (st.w3) arr[i * 4 + 3] = st.w3[j]; }
  afterBulge(); updateHud("· undone");
}
// Flatten: fit a plane to the surface in a ring just outside the circle (the ground round the bump), then pull the
// splats inside the circle onto it: all the way at full strength, part way below, eased out at the edge as set by
// "Edge". Shares the bulge's undo.
function flattenClick() {
  if (!splat?.packedSplats?.packedArray) return;
  const t0 = performance.now();
  readBulge();
  const p = pickSplat(); if (!p) { updateHud("· click on the scan"); return; }
  const R = bulge.r, ps = splat.packedSplats, arr = ps.packedArray, W = splat.matrixWorld, Wi = W.clone().invert();
  const cw = new THREE.Vector3(), near = [], ring = [];
  ps.forEachSplat((i, c, sc, quat, op) => {
    if (op < 0.02) return;
    cw.copy(c).applyMatrix4(W); const d = cw.distanceTo(p);
    if (d < R * 1.7) { near.push({ i, c: cw.clone() }); if (d > R * 1.05) ring.push(cw.clone()); }
  });
  if (ring.length < 20) { updateHud("· not enough surface round the circle to level to: try a bigger radius"); return; }
  // plane through the ring (least squares), facing the camera
  const o = ring.reduce((a, b) => a.add(b), new THREE.Vector3()).divideScalar(ring.length);
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const v of ring) { const d = [v.x - o.x, v.y - o.y, v.z - o.z]; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) C[a][b] += d[a] * d[b]; }
  const { vals, V } = eigSym3(C), j0 = [0, 1, 2].sort((a, b) => vals[a] - vals[b])[0];
  const n = new THREE.Vector3(V[0][j0], V[1][j0], V[2][j0]).normalize();
  if (n.dot(camera.position.clone().sub(o)) < 0) n.negate();
  bulge.n.copy(n);
  const idx = [], w1 = [], w2 = [], q = new THREE.Vector3();
  const pc = p.clone().addScaledVector(n, -p.clone().sub(o).dot(n));   // the click, on the plane
  for (const e of near) {
    const off = e.c.clone().sub(o).dot(n);                 // height above (or below) the plane
    if (Math.abs(off) > R) continue;
    const rv = e.c.clone().sub(pc); const r = rv.addScaledVector(n, -rv.dot(n)).length();
    if (r >= R) continue;
    const d = -off * bulge.k * bulgeProfile(r / R); if (Math.abs(d) < 1e-5) continue;
    const i = e.i; idx.push(i); w1.push(arr[i * 4 + 1]); w2.push(arr[i * 4 + 2]);
    q.copy(e.c).addScaledVector(n, d).applyMatrix4(Wi);
    const hx = THREE.DataUtils.toHalfFloat(q.x), hy = THREE.DataUtils.toHalfFloat(q.y), hz = THREE.DataUtils.toHalfFloat(q.z);
    arr[i * 4 + 1] = (hx | (hy << 16)) >>> 0;
    arr[i * 4 + 2] = ((arr[i * 4 + 2] & 0xffff0000) | hz) >>> 0;
  }
  if (!idx.length) { updateHud("· already flat there"); return; }
  bulge.strokes.push({ idx: Int32Array.from(idx), w1: Uint32Array.from(w1), w2: Uint32Array.from(w2), fill: new Float32Array(0) });
  afterBulge(); updateHud(`· flattened: ${idx.length.toLocaleString()} splats levelled (${((performance.now() - t0) / 1000).toFixed(2)} s)`);
}


function rectFrom(A, B, P, h) {
  const u = B.clone().sub(A).setY(0); const w = u.length(); u.normalize();
  const n = new THREE.Vector3(-u.z, 0, u.x);
  let d = P.clone().sub(A).dot(n);
  const ws = snapV(w), ds = snapV(Math.abs(d)) || 0.1; if (d < 0) n.negate();
  const c = A.clone().addScaledVector(u, ws / 2).addScaledVector(n, ds / 2);
  return { id: -1, cx: c.x, cz: c.z, rot: Math.atan2(-u.z, u.x), w: Math.max(0.1, ws), d: ds, h, base: level,
    roof: "flat", pitch: 40, ridge: "w" };
}
let wallC = null;
const drawKind = () => (mode === "remove" ? "remove" : "mass");
// A remove box drawn on the ground goes 3 cm below it, so nothing of what's removed is left at its foot; the heal then
// covers the footprint and fades out over the ground round it.
function finishMass(m) {
  if (!m.tilt) delete m.tilt;
  if (m.kind === "remove" && !m.tilt && Math.abs(m.base - groundY) < 0.05) { m.base = groundY - 0.03; m.h += 0.03; }
  return m;
}
function drawClick(forced) {
  hideRubber();
  if (work.kind === "v") {
    const p = drawPts.length < 2 ? (forced || pickDraw()) : null;
    if (drawPts.length === 0) { if (!p) return; drawPts.push(p); marker(retilt(p)); }
    else if (drawPts.length === 1) {
      if (!p) return; drawPts.push(p);
      const r = wallRect(drawPts[0], p, 0); wallC = new THREE.Vector3(r.cx, r.base + r.h / 2, r.cz);
      preview = { ...wallRect(drawPts[0], p, 0.1), kind: drawKind(), tilt: tiltOf() };
    } else {
      pushHistory();
      const m = finishMass({ ...preview, id: nextId++ });
      masses.push(m); preview = null; drawPts = []; clearMarkers();
      if (m.kind === "remove") { selected = m.id; setMode("select", true); return; }   // adjust it, or add another from the Remove panel
      select(m.id);
    }
    updateHud(); return;
  }
  if (drawPts.length < 2) {
    let p = forced || pickDraw(); if (!p) return;
    if (drawPts.length === 1 && !forced && rectInf) p = drawPts[0].clone().addScaledVector(rectInf.dir, snapV(rectInf.len));
    if (drawPts.length === 1 && p.distanceTo(drawPts[0]) < 0.02) return;
    drawPts.push(p); marker(retilt(p));
  } else if (drawPts.length === 2) {
    const p = forced || pickDraw(); if (!p) return;
    drawPts.push(p); preview = { ...(forced ? rectExact(drawPts[0], drawPts[1], p) : rectFrom(drawPts[0], drawPts[1], p, 0.1)), kind: drawKind(), tilt: tiltOf() };
  } else {
    pushHistory();
    const m = finishMass({ ...preview, id: nextId++ });
    masses.push(m); preview = null; drawPts = []; clearMarkers();
    if (m.kind === "remove") { selected = m.id; setMode("select", true); return; }   // adjust it, or add another from the Remove panel
    select(m.id);
  }
  updateHud();
}
$("bWorkGround").onclick = () => { setLevel(groundY); surfPatch.visible = false; setMode(mode === "remove" ? "remove" : "draw"); };
$("bCal").onclick = () => {
  if (!splat || measurePts.length !== 2) return;
  const f = +$("calTrue").value / measurePts[0].distanceTo(measurePts[1]);
  if (!(f > 0) || !isFinite(f)) return;
  const p1 = measurePts[0];
  splat.scale.multiplyScalar(f);
  splat.position.sub(p1).multiplyScalar(f).add(p1);
  wiz.scale = (wiz.scale || 1) * f;
  setMode("select"); updateHud(`· scan scaled by ${f.toFixed(4)}`); wizAfter("scale");
};

addEventListener("keydown", (e) => {
  if (job.block) { e.preventDefault(); return; }
  keys.ctrl = e.ctrlKey || e.metaKey; keys.shift = e.shiftKey;
  // typing in a text or number box, or choosing from a list, isn't a shortcut; ticking a box shouldn't block them
  if (e.target.matches("input[type=number],input[type=text],textarea,select")) return;
  if (elev.on) return evKey(e);
  if (plan.on) return plKey(e);
  // typed sizes while drawing (millimetres), SketchUp style
  if (drawingNow()) {
    if (/^[0-9.,]$/.test(e.key)) { vcb += e.key; updateHud(); e.preventDefault(); return; }
    if (e.key === "Backspace" && vcb) { vcb = vcb.slice(0, -1); updateHud(); e.preventDefault(); return; }
    if (e.key === "Enter") { e.preventDefault(); applyTyped(); return; }
    if (e.key === "Shift" && !lockDir) { const inf = poly?.inf || rectInf; if (inf) lockDir = { dir: inf.dir.clone(), kind: inf.kind }; }
  }
  if ((mode === "bulge" || mode === "flatten") && (e.key === "[" || e.key === "]")) { setBulgeR(bulge.r * (e.key === "[" ? 0.8 : 1.25)); return; }
  if ((mode === "bulge" || mode === "flatten") && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); bulgeUndo(); return; }
  const k = e.key.toLowerCase();
  if (keys.ctrl && k === "z") { e.preventDefault(); if (mode === "clone" && paint.strokes.length) { paint.strokes.pop(); rebuildPaint(); } else if (mode === "erase") eraseUndo(); else undo(); }
  else if (mode === "clone" && (k === "[" || k === "]")) cloneSize(k === "[" ? 0.8 : 1.25);
  else if (k === "escape") { if (!$("evSplat").classList.contains("hidden")) $("evSplat").classList.add("hidden"); else if (document.body.classList.contains("clean")) toggleClean(); else if (mode === "parts" || mode === "placeModel") { el.style.cursor = ""; setMode("select", true); } else setMode(mode); }
  else if (k === "h") toggleClean();
  else if (k === "d") setMode("draw");
  else if (k === "r") setMode("remove");
  else if (k === "x") setMode("erase");
  else if (k === "m") setMode("measure");
  else if (k === "c" && !keys.ctrl) setMode("clone");
  else if (k === "g") $("bWorkGround").click();
  else if (k === "s") setMode("surface");
  else if (k === "l") setMode("line");
  else if (k === "b") setMode("bulge");
  else if (k === "f") setMode("flatten");
  else if (e.key === "Tab") { e.preventDefault(); setDock(document.body.dataset.dock === "scan" ? "model" : "scan"); }
  else if (k === "v") setMode("select");
  else if (k === "p" && !keys.ctrl) setParallel(camera !== ortho);
  else if (k === "o" && !keys.ctrl) { if (!showingOriginal && !peekOriginal) { peekOriginal = true; setOriginal(true); } }   // hold to peek at the scan before removal
  else if (k === "delete" || k === "backspace") deleteSelected();
  else if ((k === "q" || k === "e") && byId(selected)) {
    pushHistory(); byId(selected).rot += THREE.MathUtils.degToRad(k === "q" ? 5 : -5); rebuild();
  }
});
addEventListener("keyup", (e) => { keys.ctrl = e.ctrlKey || e.metaKey; keys.shift = e.shiftKey; if (e.key === "Shift") lockDir = null; if (e.key.toLowerCase() === "o" && peekOriginal) { peekOriginal = false; setOriginal(false); } });
addEventListener("blur", () => { if (peekOriginal) { peekOriginal = false; setOriginal(false); } });   // don't stay peeking if the key-up is lost

// ---------- Views and prompt ----------
$("fov").onchange = (e) => {
  const d = camera.position.distanceTo(controls.target), size = d * halfTan();
  persp.fov = +e.target.value; persp.updateProjectionMatrix();
  // (in parallel view the picture stays the same size: the stand-in distance changes instead)
  if (camera === ortho) ortho.position.sub(controls.target).multiplyScalar(size / halfTan() / Math.max(1e-6, d)).add(controls.target);
};
$("bView").onclick = () => setParallel(camera !== ortho);
function shot(name, showMass, then, tries = 0) {
  // wait for the full-detail picture (but not for ever: after a minute save what there is)
  if (tries < 600 && settling()) {
    if (tries === 3) updateHud("· getting the whole scan on screen for the picture…");
    setTimeout(() => shot(name, showMass, then, tries + 1), 100); return;
  }
  if (tries >= 3) updateHud();
  const vis = [massGroup.visible, grid.visible, markers.visible, modelGroup.visible], op = matMass.opacity;
  const gv = guides.visible, rv = removeGroup.visible; guides.visible = false; removeGroup.visible = false;
  massGroup.visible = showMass; modelGroup.visible = showMass; grid.visible = false; markers.visible = false; partGlow.visible = false;
  const sel = selected; if (sel != null) { selected = null; rebuild(); }   // no orange outline in the picture
  setOpacity(1);
  // The picture is drawn at up to twice the size and scaled back down, which smooths the edges of the massing (the
  // view itself is drawn without anti-aliasing, for speed). It comes out the same size as the view on screen.
  const cv = renderer.domElement, W = cv.width, H = cv.height;
  const ss = smooth ? 1 : Math.min(2, Math.sqrt(24e6 / (W * H)), 8192 / Math.max(W, H));
  let url;
  if (ss >= 1.25) {
    const mpr = spark.maxPixelRadius;
    renderer.setPixelRatio(fullPR * ss); spark.maxPixelRadius = mpr * ss;   // (Spark caps a splat's size in pixels)
    renderer.render(scene, camera);
    const k = document.createElement("canvas"); k.width = W; k.height = H;
    const g = k.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(cv, 0, 0, W, H);
    url = k.toDataURL("image/png");
    renderer.setPixelRatio(fullPR); spark.maxPixelRadius = mpr;
  } else { renderer.render(scene, camera); url = cv.toDataURL("image/png"); }
  [massGroup.visible, grid.visible, markers.visible, modelGroup.visible] = vis; setOpacity(op); guides.visible = gv; removeGroup.visible = rv;
  if (sel != null) { selected = sel; rebuild(); }
  renderer.render(scene, camera);   // put the ordinary view straight back (the drawing surface was resized)
  speed.exporting = false; syncCuts();
  const a = document.createElement("a"); a.href = url; a.download = name; a.click();
  then?.();
}
const stem = () => (splatName.replace(/\.[^.]+$/, "") || "site") + "-" + new Date().toTimeString().slice(0, 8).replace(/:/g, "");
$("bPair").onclick = $("bPair2").onclick = () => {
  const s = stem();
  shot(s + "-1-context.png", false, () => setTimeout(() => shot(s + "-2-massing.png", true), 150));
};
$("bShot").onclick = () => shot(stem() + "-view.png", true);
function updatePrompt() {
  $("prompt").value =
`Image 1 is a view of an existing site. Image 2 is the identical view with a proposed building shown as a massing model${masses.some((m) => m.mat && m.mat !== "white") ? " with its intended materials" : " in plain white"}.

Produce a photorealistic version of Image 1 with the proposal built exactly where the white massing is: the same footprint, height, roof form and position, seen from the same camera. Do not change its size or proportions.

Proposal materials: ${(() => { const used = [...new Set(masses.filter((m) => m.kind !== "remove").flatMap((m) => [m.mat, m.roofMat]).filter((k) => k && k !== "white").map((k) => MATS[k].name.toLowerCase()))]; return used.length ? used.join(", ") : $("mats").value; })()}.

Keep everything else in Image 1 unchanged: the existing buildings, trees, ground and sky.${voids.length ? " Gaps where parts of the scene have been cleared are demolished: fill them naturally with ground and background, not with the old structure." : ""} Natural overcast daylight, eye-level architectural photograph, no people.

(If you also have a site photo from the same spot, attach it as Image 3 and ask for the result to match its lighting and detail.)`;
}
$("mats").oninput = updatePrompt; updatePrompt();
$("bCopy").onclick = () => navigator.clipboard.writeText($("prompt").value);

// ---------- Project ----------
let pendingSplatState = null;
function splatState() {
  return splat ? { name: splatName, position: splat.position.toArray(), quaternion: splat.quaternion.toArray(), scale: splat.scale.x } : null;
}
function applySplatState(s) {
  splat.position.fromArray(s.position); splat.quaternion.fromArray(s.quaternion); splat.scale.setScalar(s.scale);
}
$("bSave").onclick = () => {
  const data = { app: "MassSplat", version: 1, level, groundY, splat: splatState(), masses, voids, nextId, paint: paint.strokes, erased: eraseState(), models: models.map(modelState), elevations: evState(), plan: plState(),
    camera: { position: camera.position.toArray(), target: controls.target.toArray(), fov: persp.fov, parallel: camera === ortho } };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }));
  a.download = (splatName.replace(/\.[^.]+$/, "") || "site") + "-masssplat.json"; a.click();
};
$("bOpen").onclick = () => $("projFile").click();
$("projFile").onchange = (e) => e.target.files[0] && openProject(e.target.files[0]);
async function openProject(file) {
  const d = JSON.parse(await file.text());
  paint.strokes = d.paint || []; rebuildPaint();
  eraseRestoreAll(); erase.pending = d.erased || null; eraseApplyPending();
  evApply(d.elevations);
  plApply(d.plan);
  pendingModels = d.models || []; for (const m of models) applyModelState(m);
  if (pendingModels.some((pm) => !models.some((m) => m.name === pm.name))) setTimeout(() => updateHud("This project used " + pendingModels.map((pm) => pm.name).join(", ") + ": import it again (Model) and it goes back where it was."), 600);
  masses = d.masses || []; voids = d.voids || []; nextId = d.nextId || masses.length + 1; groundY = d.groundY ?? d.level ?? 0; setLevel(d.level || 0);
  if (d.camera) {
    camera.position.fromArray(d.camera.position); controls.target.fromArray(d.camera.target);
    persp.fov = d.camera.fov; $("fov").value = d.camera.fov; persp.updateProjectionMatrix();
    setParallel(!!d.camera.parallel); if (camera === ortho) { ortho.zoom = 1; ortho.top = camDist(controls.target) * halfTan(); fitCamera(); }
  }
  if (d.splat) {
    if (splat && splatName === d.splat.name) applySplatState(d.splat);
    else { pendingSplatState = d.splat; $("splatInfo").textContent = `Now load ${d.splat.name} to place it as saved.`; }
  }
  history.length = 0; select(null); updatePrompt();
}
$("bGlb").onclick = () => {
  new GLTFExporter().parse(massGroup, (glb) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([glb], { type: "model/gltf-binary" }));
    a.download = "massing.glb"; a.click();
  }, (err) => alert("Export failed: " + err), { binary: true, onlyVisible: true });
};

// ---------- Imported models (OBJ / FBX) ----------
// Pick the model together with its material file and pictures (.obj + .mtl + textures, or .fbx + textures): a browser
// can only read the files it is handed, so anything the model points to has to be in the same pick. The materials
// are rebuilt as the same kind the massing uses, so they sit in the same light and shadow as everything else.
const UNITS = { mm: 0.001, cm: 0.01, m: 1, in: 0.0254, ft: 0.3048 };
// drawn over the part under the mouse while hiding parts
const partGlow = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: 0xf08a24, transparent: true, opacity: 0.45, depthTest: false, side: THREE.DoubleSide }));
partGlow.matrixAutoUpdate = false; partGlow.visible = false; partGlow.renderOrder = 998; partGlow.frustumCulled = false; scene.add(partGlow);

function standardMaterial(m, note) {
  if (!m || (!m.isMeshPhongMaterial && !m.isMeshLambertMaterial && !m.isMeshBasicMaterial && !m.isMeshStandardMaterial)) return m;
  const live = (t) => (t && t.image ? t : null);            // a picture that never arrived is dropped, not drawn black
  if (m.map && !m.map.image) note.lost = true;
  const out = m.isMeshStandardMaterial ? m : new THREE.MeshStandardMaterial({
    name: m.name, color: m.color ? m.color.clone() : new THREE.Color(0xcccccc), map: live(m.map),
    // shininess (0 to about 1000) to roughness: mirror-smooth finishes are rare in building models, so it stays above 0.3
    roughness: Math.min(1, Math.max(0.3, Math.sqrt(2 / (2 + (m.shininess ?? 10))))), metalness: 0,
    normalMap: live(m.normalMap), bumpMap: live(m.bumpMap), bumpScale: m.bumpScale ?? 1, alphaMap: live(m.alphaMap),
    emissive: m.emissive ? m.emissive.clone() : new THREE.Color(0), emissiveMap: live(m.emissiveMap), emissiveIntensity: m.emissiveIntensity ?? 1,
    aoMap: live(m.aoMap), opacity: m.opacity ?? 1, transparent: !!m.transparent || (m.opacity ?? 1) < 1, alphaTest: m.alphaTest ?? 0,
    vertexColors: !!m.vertexColors, flatShading: !!m.flatShading,
  });
  if (m.normalMap && m.normalScale && out.normalScale) out.normalScale.copy(m.normalScale);
  // some programs write a black colour next to a picture, meaning "use the picture": black times anything is black
  // (and if that picture is missing, a neutral grey rather than a black wall)
  if (m.map && out.color.r + out.color.g + out.color.b < 0.02) out.color.set(out.map ? 0xffffff : 0xb8b8b8);
  out.side = THREE.DoubleSide;                              // exported faces are often wound the wrong way round
  if (out.map) out.map.anisotropy = 8;
  return out;
}
async function importModel(files) {
  const main = files.find((f) => /\.(obj|fbx)$/i.test(f.name));
  if (!main) { updateHud("Pick an .obj or .fbx file (with its .mtl and pictures)."); return; }
  busy("Opening " + main.name + "…", true); await new Promise((r) => setTimeout(r, 30));
  const urls = [];
  try {
    const byName = new Map(files.map((f) => [f.name.toLowerCase(), f])), missing = new Set(), note = {};
    const manager = new THREE.LoadingManager();
    let started = false, finished; const done = new Promise((r) => (finished = r));
    manager.onStart = () => (started = true); manager.onLoad = () => finished();
    manager.setURLModifier((url) => {
      if (/^(blob|data):/i.test(url)) return url;            // (FBX files can carry their pictures inside)
      let base = url.split(/[\\/]/).pop().split("?")[0]; try { base = decodeURIComponent(base); } catch (e) {}
      const f = byName.get(base.toLowerCase());
      if (!f) { missing.add(base); return "data:,"; }
      const u = URL.createObjectURL(f); urls.push(u); return u;
    });
    if (files.some((f) => /\.tga$/i.test(f.name))) { const { TGALoader } = await import("three/addons/loaders/TGALoader.js"); manager.addHandler(/\.tga$/i, new TGALoader(manager)); }
    let obj, fileUnit = null;
    if (/\.fbx$/i.test(main.name)) {
      const { FBXLoader } = await import("three/addons/loaders/FBXLoader.js");
      obj = new FBXLoader(manager).parse(await main.arrayBuffer(), "");
      const cm = obj.userData?.unitScaleFactor ?? 1;         // FBX says how many centimetres its unit is
      fileUnit = Object.keys(UNITS).find((k) => Math.abs(UNITS[k] - cm * 0.01) < 1e-4 * UNITS[k]) ?? null;
    } else {
      const [{ OBJLoader }, { MTLLoader }] = await Promise.all([import("three/addons/loaders/OBJLoader.js"), import("three/addons/loaders/MTLLoader.js")]);
      const text = await main.text(), loader = new OBJLoader(manager);
      const want = (text.match(/^mtllib\s+(.+)$/m)?.[1] ?? "").trim().split(/[\\/]/).pop().toLowerCase();
      const mtl = byName.get(want) ?? files.find((f) => /\.mtl$/i.test(f.name));
      if (mtl) { const mc = new MTLLoader(manager).parse(await mtl.text(), ""); mc.preload(); loader.setMaterials(mc); }
      else note.noMtl = true;
      obj = loader.parse(text);
    }
    await new Promise((r) => setTimeout(r, 0));
    if (started) await Promise.race([done, new Promise((r) => setTimeout(r, 30000))]);   // wait for the pictures
    // lights and cameras saved in the file would change the scene's own lighting: leave them out
    const drop = []; obj.traverse((o) => { if (o.isLight || o.isCamera) drop.push(o); }); drop.forEach((o) => o.parent?.remove(o));
    const parts = [], seen = new Map();
    obj.traverse((o) => {
      if (!o.isMesh) return;
      const fix = (mm) => { if (!seen.has(mm)) seen.set(mm, standardMaterial(mm, note)); return seen.get(mm); };
      o.material = Array.isArray(o.material) ? o.material.map(fix) : fix(o.material);
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      o.castShadow = !mats.every((mm) => mm.transparent); o.receiveShadow = true;
      if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
      o.userData.part = parts.length; parts.push(o);
    });
    if (!parts.length) throw new Error("there are no surfaces in it");
    const root = new THREE.Group(), inner = new THREE.Group(); inner.add(obj); root.add(inner);
    const raw = new THREE.Box3().setFromObject(obj), big = Math.max(...raw.getSize(new THREE.Vector3()).toArray());
    const m = { id: ++modelSeq, name: main.name, root, inner, parts, hidden: new Set(), urls,
      // the file's own unit if it says; otherwise a guess from its size (a building is rarely 2 km or 2 m long)
      unit: fileUnit ?? (big > 2000 ? "mm" : big > 200 ? "cm" : "m"), zup: false, turn: 0, lift: 0,
      pos: new THREE.Vector3(controls.target.x, groundY, controls.target.z), note: "" };
    const bits = [];
    if (note.noMtl) bits.push("No .mtl file was picked with it, so it is shown plain.");
    if (missing.size) bits.push(`${missing.size} picture${missing.size > 1 ? "s" : ""} it uses ${missing.size > 1 ? "were" : "was"} not in the pick (${[...missing].slice(0, 4).join(", ")}${missing.size > 4 ? "…" : ""}): import again with ${missing.size > 1 ? "them" : "it"} selected too.`);
    m.note = bits.join(" ");
    models.push(m); curModel = m; modelGroup.add(root);
    applyModelState(m); layoutModel(m);
    shadowsStale = true; showModel(true);
    updateHud(`Imported ${m.name}: ${parts.length.toLocaleString()} part${parts.length > 1 ? "s" : ""}.`);
  } catch (e) { console.warn("model import failed", e); urls.forEach((u) => URL.revokeObjectURL(u)); updateHud("Could not open " + main.name + ": " + (e.message || e)); }
  busy();
}
// Stand the model where its settings say: scaled to metres, turned upright, its base centre on "pos".
function layoutModel(m) {
  const { root, inner } = m;
  root.position.set(0, 0, 0); root.rotation.set(0, 0, 0);
  inner.position.set(0, 0, 0); inner.rotation.set(m.zup ? -Math.PI / 2 : 0, 0, 0); inner.scale.setScalar(UNITS[m.unit] ?? 1);
  root.updateMatrixWorld(true);
  const box = new THREE.Box3(); for (const o of m.parts) box.expandByObject(o);   // (whole model, hidden parts included, so it does not shift)
  const c = box.getCenter(new THREE.Vector3()); m.size = box.getSize(new THREE.Vector3());
  inner.position.set(-c.x, -box.min.y, -c.z);
  root.rotation.y = THREE.MathUtils.degToRad(m.turn); root.position.copy(m.pos); root.position.y += m.lift;
  root.updateMatrixWorld(true); shadowsStale = true;
}
const modelState = (m) => ({ name: m.name, unit: m.unit, zup: m.zup, turn: m.turn, lift: m.lift, pos: m.pos.toArray(), hidden: [...m.hidden] });
// a project file remembers where each model stood and which parts were hidden: applied when that file is imported
function applyModelState(m) {
  const i = pendingModels.findIndex((pm) => pm.name === m.name); if (i < 0) return;
  const st = pendingModels.splice(i, 1)[0];
  m.unit = st.unit in UNITS ? st.unit : m.unit; m.zup = !!st.zup; m.turn = +st.turn || 0; m.lift = +st.lift || 0; m.pos.fromArray(st.pos);
  m.hidden = new Set((st.hidden || []).filter((k) => k < m.parts.length)); m.parts.forEach((o, k) => (o.visible = !m.hidden.has(k)));
  layoutModel(m);
}
const partName = (o, k) => o.name || (Array.isArray(o.material) ? o.material[0] : o.material)?.name || "Part " + (k + 1);
function showModel(open) {
  if (open != null) $("mdBox").classList.toggle("hidden", !open);
  $("bModel").classList.toggle("on", !$("mdBox").classList.contains("hidden"));
  const m = curModel, has = !!m;
  $("mdPick").classList.toggle("hidden", models.length < 2);
  $("mdPick").innerHTML = models.map((x) => `<option value="${x.id}">${x.name.replace(/[<>&"]/g, "")}</option>`).join(""); if (m) $("mdPick").value = m.id;
  $("mdRows").classList.toggle("hidden", !has);
  $("mdInfo").textContent = has ? `${m.name} · ${m.parts.length.toLocaleString()} part${m.parts.length > 1 ? "s" : ""} · ${m.size.x.toFixed(1)} × ${m.size.z.toFixed(1)} × ${m.size.y.toFixed(1)} m high` : "No model yet. Pick an .obj with its .mtl and pictures, or an .fbx with its pictures, all in one go.";
  if (!has) return;
  $("mdUnit").value = m.unit; $("mdZup").checked = m.zup; $("mdTurn").value = +m.turn.toFixed(2); $("mdLift").value = Math.round(m.lift * 1000);
  $("mdNote").textContent = m.note; $("mdNote").classList.toggle("hidden", !m.note);
  $("mdHide").classList.toggle("on", mode === "parts"); $("mdHide").textContent = mode === "parts" ? "Click parts to hide…" : "Hide parts";
  $("mdPlace").classList.toggle("on", mode === "placeModel");
  $("mdShowAll").disabled = !m.hidden.size;
  $("mdHidden").innerHTML = [...m.hidden].sort((a, b) => a - b).map((k) => `<button class="chip" data-part="${k}" title="Show this part again">${partName(m.parts[k], k).replace(/[<>&"]/g, "").slice(0, 28)} ✕</button>`).join("");
  $("mdHiddenCount").textContent = m.hidden.size ? `${m.hidden.size} hidden (click one to bring it back)` : "";
}
function showPart(m, k, on) {
  m.parts[k].visible = on; if (on) m.hidden.delete(k); else m.hidden.add(k);
  shadowsStale = true; partGlow.visible = false; showModel();
}
// The model part under the mouse: the nearest one that is showing.
function pickPart() {
  for (const h of ray.intersectObjects(modelGroup.children, true)) {
    const o = h.object; if (!o.isMesh || o.userData.part == null) continue;
    let vis = true; for (let q = o; q; q = q.parent) vis = vis && q.visible;
    if (!vis) continue;
    return { o, m: models.find((x) => x.parts[o.userData.part] === o), point: h.point };
  }
  return null;
}
function partsHover() {
  const h = pickPart();
  partGlow.visible = !!h;
  if (h) { partGlow.geometry = h.o.geometry; partGlow.matrix.copy(h.o.matrixWorld); partGlow.matrixWorld.copy(h.o.matrixWorld); }
  el.style.cursor = h ? "pointer" : "";
}
function partsClick() { const h = pickPart(); if (h?.m) { curModel = h.m; showPart(h.m, h.o.userData.part, false); } }
function placeModelClick() {
  const p = pickAny(); if (!p || !curModel) return;
  curModel.pos.copy(p); layoutModel(curModel); setMode("select", true); showModel();
}
function removeModel(m) {
  modelGroup.remove(m.root); models = models.filter((x) => x !== m); if (curModel === m) curModel = models[models.length - 1] ?? null;
  const texes = new Set(), mats = new Set();
  for (const o of m.parts) { o.geometry.dispose(); for (const mm of Array.isArray(o.material) ? o.material : [o.material]) mats.add(mm); }
  for (const mm of mats) { for (const k in mm) if (mm[k]?.isTexture) texes.add(mm[k]); mm.dispose(); }
  texes.forEach((t) => t.dispose()); m.urls.forEach((u) => URL.revokeObjectURL(u));
  partGlow.visible = false; shadowsStale = true; if (mode === "parts" || mode === "placeModel") setMode("select", true); showModel();
}
$("bModel").onclick = () => { if (!models.length && $("mdBox").classList.contains("hidden")) $("modelFile").click(); showModel($("mdBox").classList.contains("hidden")); };
$("mdImport").onclick = () => $("modelFile").click();
$("modelFile").onchange = (e) => { const fs = [...e.target.files]; e.target.value = ""; if (fs.length) importModel(fs); };
$("mdPick").onchange = (e) => { curModel = models.find((m) => m.id === +e.target.value) ?? curModel; showModel(); };
$("mdUnit").onchange = (e) => { if (curModel) { curModel.unit = e.target.value; layoutModel(curModel); showModel(); } };
$("mdZup").onchange = (e) => { if (curModel) { curModel.zup = e.target.checked; layoutModel(curModel); showModel(); } };
$("mdTurn").onchange = (e) => { if (curModel) { curModel.turn = +e.target.value || 0; layoutModel(curModel); } };
$("mdLift").onchange = (e) => { if (curModel) { curModel.lift = (+e.target.value || 0) / 1000; layoutModel(curModel); } };
$("mdPlace").onclick = () => { setMode(mode === "placeModel" ? "select" : "placeModel", true); showModel(); };
$("mdHide").onclick = () => { setMode(mode === "parts" ? "select" : "parts", true); el.style.cursor = ""; showModel(); };
$("mdShowAll").onclick = () => { const m = curModel; if (!m) return; m.parts.forEach((o) => (o.visible = true)); m.hidden.clear(); shadowsStale = true; showModel(); };
$("mdHidden").onclick = (e) => { const b = e.target.closest("[data-part]"); if (b && curModel) showPart(curModel, +b.dataset.part, true); };
$("mdRemove").onclick = () => { if (curModel) removeModel(curModel); };
$("mdClose").onclick = () => { if (mode === "parts" || mode === "placeModel") setMode("select", true); showModel(false); };

// ---------- Four elevations ----------
// The screen splits into four parallel (no perspective) views of the same spot: elev1 looks at it from the north,
// elev2 from the east, elev3 from the south and elev4 from the west (until they are turned). They turn together, share one scale and one top and bottom, and each has its own left and right
// crop and its own cutting plane: everything nearer the viewer than that plane is left out, so it can be stepped
// forward past whatever stands in front. Spark keeps the splats in order for one viewpoint at a time, so the panels
// are still pictures drawn one after another, each once the splats have been put in order for its view.
const EV = [
  { name: "elev1", n: new THREE.Vector3(0, 0, -1), col: "#1f6feb" },   // n: from the centre towards the viewer
  { name: "elev2", n: new THREE.Vector3(1, 0, 0), col: "#12915a" },
  { name: "elev3", n: new THREE.Vector3(0, 0, 1), col: "#d9480f" },
  { name: "elev4", n: new THREE.Vector3(-1, 0, 0), col: "#8b3fd9" },
];
const evCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.001, 3000);
const evPanels = [], evDirty = new Set();
let evBusy = false, evKeep = null;
const evN = (i) => EV[i].n.clone().applyAxisAngle(UP, THREE.MathUtils.degToRad(elev.twist));
const evRight = (i) => new THREE.Vector3().crossVectors(UP, evN(i));   // screen-right in view i
const evState = () => (elev.set ? { c: elev.c.toArray(), mpp: elev.mpp, twist: elev.twist, cut: elev.cut, far: elev.far, top: elev.top, bot: elev.bot, l: elev.l, r: elev.r, sx: elev.sx, sy: elev.sy, planCut: elev.planCut, tidy: elev.tidy, mass: elev.mass, bg: elev.bg, scale: elev.scale, dpi: elev.dpi } : undefined);
function evApply(d) {
  if (!d) return;
  elev.c.fromArray(d.c); for (const k of ["mpp", "twist", "far", "top", "bot", "mass", "bg", "scale", "dpi"]) if (d[k] != null) elev[k] = d[k];
  elev.planCut = d.planCut ?? 0; elev.tidy = d.tidy ?? 0; if (elev.on) evTidy();
  elev.cut = [...d.cut]; elev.l = [...d.l]; elev.r = [...d.r]; elev.sx = [...(d.sx ?? [1, 1, 1, 1])]; elev.sy = [...(d.sy ?? [1, 1, 1, 1])]; elev.set = true;
  if (elev.on) evTouch();
}
EV.forEach((v, i) => {
  const box = document.createElement("div"); box.className = "ev";
  box.innerHTML = `<canvas></canvas><div class="evCrop"><i class="t" title="Drag: top of all four elevations"></i><i class="b" title="Drag: bottom of all four elevations"></i><i class="l" title="Drag: left edge of this elevation"></i><i class="r" title="Drag: right edge of this elevation"></i><div class="evTiles"></div><span class="evDim"></span></div>
    <div class="evLabel" style="border-left:4px solid ${v.col}">${v.name}</div>
    <div class="evSplit" title="Cut this elevation's crop into equal pieces that join up exactly. Each piece is saved as its own picture, so a long elevation can be exported large."><button class="btn" data-split="x" title="Split into pieces side by side">Split X</button><input type="number" min="2" max="60" step="1" data-n="x" value="2" title="How many pieces side by side"><button class="btn" data-split="y" title="Split into pieces one above another">Split Y</button><input type="number" min="2" max="60" step="1" data-n="y" value="2" title="How many pieces one above another"></div>
    <div class="evCut"><button class="btn" data-cut="1" title="Step this elevation's cutting plane back towards the viewer: more of what stands in front is drawn (Shift: 1 m)">◀ Back</button><input type="number" step="0.25" title="Where this elevation is cut, in metres in front of the centre. Everything nearer the viewer is left out."><span>m</span><button class="btn" data-cut="-1" title="Step it forward into the scene, past what stands in front (Shift: 1 m)">Forward ▶</button></div>`;
  $("evGrid").appendChild(box);
  const p = { box, canvas: box.querySelector("canvas"), crop: box.querySelector(".evCrop"), dim: box.querySelector(".evDim"), cutIn: box.querySelector(".evCut input"), tiles: box.querySelector(".evTiles"), split: box.querySelector(".evSplit"), shot: null };
  p.ctx = p.canvas.getContext("2d"); evPanels.push(p);
  box.addEventListener("pointerenter", () => (elev.hover = i));
  box.addEventListener("pointermove", (e) => { if (elev.erase) evEraseMove(i, e); });
  box.addEventListener("pointerleave", () => { if (elev.erase && !erase.stroke) eraseRing(null); });
  box.addEventListener("wheel", (e) => { e.preventDefault(); if (elev.erase) eraseRing(null); elev.mpp = Math.min(2, Math.max(0.0005, elev.mpp * Math.pow(1.0015, e.deltaY))); evTouch(); }, { passive: false });
  // the crop frame's edges
  p.crop.addEventListener("pointerdown", (e) => {
    const edge = e.target.tagName === "I" ? e.target.className : ""; if (!edge) return;
    e.stopPropagation(); e.preventDefault(); const h = e.target; h.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const r = box.getBoundingClientRect(), x = (ev.clientX - r.left - r.width / 2) * elev.mpp, y = (r.height / 2 - (ev.clientY - r.top)) * elev.mpp, min = 24 * elev.mpp;
      if (edge === "t") elev.top = Math.max(elev.bot + min, y); if (edge === "b") elev.bot = Math.min(elev.top - min, y);
      if (edge === "l") elev.l[i] = Math.min(elev.r[i] - min, x); if (edge === "r") elev.r[i] = Math.max(elev.l[i] + min, x);
      evLayout();
    };
    const up = () => { h.removeEventListener("pointermove", move); h.removeEventListener("pointerup", up); evMapSee([i]); };
    h.addEventListener("pointermove", move); h.addEventListener("pointerup", up);
  });
  // "Move centre": drag the picture under the frame
  box.addEventListener("pointerdown", (e) => {
    if (elev.erase && e.button === 0 && !e.target.closest(".evCut, .evSplit")) return evEraseDown(i, e);
    if (!elev.move || e.button !== 0 || e.target.closest(".evCut, .evSplit")) return;
    box.setPointerCapture(e.pointerId); let last = [e.clientX, e.clientY];
    const move = (ev) => { elev.c.addScaledVector(evRight(i), -(ev.clientX - last[0]) * elev.mpp); elev.c.y += (ev.clientY - last[1]) * elev.mpp; last = [ev.clientX, ev.clientY]; evTouch(); };
    const up = () => { box.removeEventListener("pointermove", move); box.removeEventListener("pointerup", up); evMapSee(); };
    box.addEventListener("pointermove", move); box.addEventListener("pointerup", up);
  });
  box.querySelectorAll("[data-cut]").forEach((b) => (b.onclick = (e) => { elev.cut[i] += +b.dataset.cut * (e.shiftKey ? 1 : 0.25); evTouch([i]); evMapSee([i]); }));
  p.cutIn.onchange = () => { elev.cut[i] = +p.cutIn.value || 0; evTouch([i]); evMapSee([i]); };
  // splits: a button switches each on and off, the number beside it says how many pieces
  const mem = { x: 2, y: 2 };                                // the count to come back to when switched on again
  p.split.querySelectorAll("[data-split]").forEach((b) => (b.onclick = () => { const a = b.dataset.split, arr = a === "x" ? elev.sx : elev.sy; if (arr[i] > 1) { mem[a] = arr[i]; arr[i] = 1; } else arr[i] = mem[a]; evLayout(); }));
  p.split.querySelectorAll("[data-n]").forEach((inp) => (inp.onchange = () => { const a = inp.dataset.n, n = Math.min(60, Math.max(2, Math.round(+inp.value) || 2)); mem[a] = n; (a === "x" ? elev.sx : elev.sy)[i] = n; evLayout(); }));
});
// Point the elevation camera for view i at the centre, showing l..r by b..t metres round it.
function evAim(i, l, r, b, t) {
  const n = evN(i);
  evCam.position.copy(elev.c).addScaledVector(n, elev.cut[i]); evCam.up.copy(UP); evCam.lookAt(evCam.position.clone().sub(n));
  Object.assign(evCam, { left: l, right: r, bottom: b, top: t, near: 0.001, far: elev.far > 0 ? elev.far : 1e5, zoom: 1 });   // (empty: everything, however far)
  evCam.updateProjectionMatrix(); evCam.updateMatrixWorld(true);
}
// Draw the scene from the elevation camera at W x H on the main drawing surface, and keep at it until the splats are
// in order for that view (and, for an export, until the whole scan is on screen). False if called off part-way.
async function evShoot(W, H, off, full, span, centre) {
  // Always the whole scan, never the thinned-out copy: these are still pictures to judge a drawing by, and the
  // thinning is worked out for a view with perspective (from here it would leave only a few thousand splats).
  if (splat?.enableLod) { splat.enableLod = false; splat.raycastIndices = undefined; }
  if (renderer.getPixelRatio() !== 1) renderer.setPixelRatio(1);
  const sz = renderer.getSize(new THREE.Vector2()); if (sz.x !== W || sz.y !== H) renderer.setSize(W, H, false);
  placeSun(centre ?? elev.c, span ?? Math.max(evCam.right - evCam.left, evCam.top - evCam.bottom) / 2); syncShadows();
  const t0 = performance.now(), nap = (ms) => new Promise((r) => setTimeout(r, ms)); let draws = 0, waits = 0;
  for (let clean = 0; draws < 120 && clean < 2;) {
    updateShadows(); renderer.render(scene, evCam); draws++;
    await nap(16); if (off?.()) return false;
    // The splats are put in order in the background: until that is done there is nothing new to draw, so wait
    // quietly rather than redraw. (The same while the whole scan is still on its way to the screen.)
    for (let w = 0; w < 1500 && (spark.sorting || (spark.sortDirty && w < 20)); w++, waits++) { await nap(16); if (off?.()) return false; }
    const whole = fullOnScreen(); if (!whole) { await nap(60); if (off?.()) return false; }
    clean = !spark.sorting && !spark.sortDirty && whole ? clean + 1 : 0;
  }
  renderer.render(scene, evCam);
  elev.last = { draws: draws + 1, waits, ms: Math.round(performance.now() - t0) };   // (for the curious, and for tests)
  return true;
}
// The crop frames and read-outs, from the numbers.
function evLayout() {
  evPanels.forEach((p, i) => {
    const pw = p.box.clientWidth, ph = p.box.clientHeight, m = elev.mpp;
    const x0 = pw / 2 + elev.l[i] / m, x1 = pw / 2 + elev.r[i] / m, y0 = ph / 2 - elev.top / m, y1 = ph / 2 - elev.bot / m;
    Object.assign(p.crop.style, { left: x0 + "px", top: y0 + "px", width: x1 - x0 + "px", height: y1 - y0 + "px" });
    const nx = elev.sx[i], ny = elev.sy[i];
    p.dim.textContent = `${(elev.r[i] - elev.l[i]).toFixed(2)} × ${(elev.top - elev.bot).toFixed(2)} m` + (nx * ny > 1 ? ` · ${nx * ny} pieces` : "");
    if (document.activeElement !== p.cutIn) p.cutIn.value = +elev.cut[i].toFixed(2);
    p.box.classList.toggle("moving", elev.move); p.box.classList.toggle("erasing", elev.erase);
    let lines = ""; for (let k = 1; k < nx; k++) lines += `<b class="v" style="left:${k / nx * 100}%"></b>`; for (let k = 1; k < ny; k++) lines += `<b class="h" style="top:${k / ny * 100}%"></b>`;
    if (p.tiles.dataset.sig !== nx + "x" + ny) { p.tiles.dataset.sig = nx + "x" + ny; p.tiles.innerHTML = lines; }
    for (const [a, n] of [["x", nx], ["y", ny]]) {
      p.split.querySelector(`[data-split=${a}]`).classList.toggle("on", n > 1);
      const inp = p.split.querySelector(`[data-n=${a}]`); inp.classList.toggle("hidden", n < 2); if (n > 1 && document.activeElement !== inp) inp.value = n;
    }
  });
  evMapMarks(); if (!$("evExport").classList.contains("hidden")) evDialog();
  $("evTwist").textContent = `${elev.twist > 0 ? "+" : ""}${+elev.twist.toFixed(1)}°`;
  $("evMove").classList.toggle("on", elev.move); $("evErase").classList.toggle("on", elev.erase);
  // (Undo is there for as long as Erase is on, so the bar does not grow - and the views shift - in the middle of a drag)
  const gone = eraseCount(); $("evEraseUndo").classList.toggle("hidden", !elev.erase); $("evEraseUndo").disabled = !gone;
  $("evHint").textContent = elev.erase ? (gone ? `${gone.toLocaleString()} deleted · ` : "") + "Erase: click a Gaussian to delete it · drag to rub out one after another · Ctrl+Z puts the last lot back" : evHintText;
  if (document.activeElement !== $("evFar")) $("evFar").value = elev.far > 0 ? elev.far : "";
  $("evMass").checked = elev.mass; $("evTidy").value = elev.tidy;
}
// Something changed: redraw these views (all four unless told). Until each is redrawn, its last picture is slid and
// scaled to where it now belongs, so zooming and moving the centre answer at once.
function evTouch(which) {
  elev.gen++; (which ?? [0, 1, 2, 3]).forEach((i) => evDirty.add(i));
  evLayout();
  evPanels.forEach((p, i) => {
    p.box.classList.toggle("stale", evDirty.has(i));
    const sh = p.shot; if (!sh || !evDirty.has(i) || sh.twist !== elev.twist) return;
    const pw = p.canvas.width, ph = p.canvas.height, k = sh.mpp / elev.mpp, px = pw / Math.max(1, p.box.clientWidth) / elev.mpp;
    const d = sh.c.clone().sub(elev.c), w = sh.img.width * k, h = sh.img.height * k;
    p.ctx.fillStyle = "#fff"; p.ctx.fillRect(0, 0, pw, ph);
    p.ctx.drawImage(sh.img, pw / 2 + d.dot(evRight(i)) * px - w / 2, ph / 2 - d.y * px - h / 2, w, h);
  });
  evPump();
}
async function evPump() {
  if (evBusy || !elev.on) return; evBusy = true;
  try {
    while (elev.on && !job.on) {
      const todo = () => [...evDirty].filter((k) => k !== "map" || elev.map.open); if (!todo().length) break;
      const g = elev.gen; await new Promise((r) => setTimeout(r, 60));
      if (g !== elev.gen || !elev.on || job.on) continue;    // still being changed: wait for it to stop
      const off = () => g !== elev.gen || !elev.on, t = todo(); if (!t.length) break;
      // the one under the mouse first; the plan first if it has never been drawn or a wall is being picked in it
      const i = t.includes(elev.hover) ? elev.hover : t.includes("map") && (!elev.map.shot || elev.map.align) ? "map" : t.find((k) => k !== "map") ?? "map";
      if (i === "map") { if (await evMapPaint(off)) { evDirty.delete("map"); evMapBox.classList.remove("stale"); } continue; }
      const p = evPanels[i], pw = p.box.clientWidth, ph = p.box.clientHeight, W = Math.max(2, Math.round(pw * fullPR)), H = Math.max(2, Math.round(ph * fullPR)), m = elev.mpp;
      evAim(i, -pw / 2 * m, pw / 2 * m, -ph / 2 * m, ph / 2 * m);
      if (!(await evShoot(W, H, off))) continue;
      if (p.canvas.width !== W || p.canvas.height !== H) { p.canvas.width = W; p.canvas.height = H; }
      p.ctx.drawImage(renderer.domElement, 0, 0);
      const img = p.shot?.img ?? document.createElement("canvas"); img.width = W; img.height = H; img.getContext("2d").drawImage(renderer.domElement, 0, 0);
      p.shot = { c: elev.c.clone(), mpp: m, twist: elev.twist, img };
      evDirty.delete(i); p.box.classList.remove("stale");
    }
  } finally { evBusy = false; }
}
function evOpen() {
  if (elev.on) return;
  if (plan.on) plClose();
  setOriginal(false);   // the elevations draw the scan as it stands
  elev.on = true; document.body.classList.add("elev"); $("elev").classList.remove("hidden"); $("bElev").classList.add("on");
  if (mode !== "select") setMode("select", true);
  if (selected != null) select(null);
  if (!elev.set) {                                           // first time: look at what the view was looking at, about as large
    const d = camDist(controls.target), half = d * halfTan(), pw = evPanels[0].box.clientWidth || 500, ph = evPanels[0].box.clientHeight || 300;
    if (!evStartInside(half, pw, ph)) {                      // (no scan to go by: round what the view was looking at, about as large)
      elev.c.copy(controls.target); elev.mpp = half * 2.1 / ph; elev.cut = [d, d, d, d];
      elev.top = half * 0.85; elev.bot = -half * 0.85;
      const g = groundY - 0.3 - elev.c.y; if (g > elev.bot && g < elev.top - 1) elev.bot = g;   // start the crop just below the ground, if it is in view
      const hw = Math.min(half * 1.3, pw * elev.mpp * 0.44); elev.l = [-hw, -hw, -hw, -hw]; elev.r = [hw, hw, hw, hw];
    }
    elev.set = true;
  }
  const hide = [grid, guides, markers, removeGroup, partGlow];
  evKeep = { vis: [...hide, massGroup, modelGroup].map((o) => [o, o.visible]), bg: scene.background, radial: spark.sortRadial };
  hide.forEach((o) => (o.visible = false)); massGroup.visible = modelGroup.visible = elev.mass;
  scene.background = new THREE.Color(0xffffff); spark.sortRadial = false;
  speed.exporting = true; syncCuts();                        // (no faint "waiting to be removed" zones in an elevation)
  evTidy(); shStraight.on = true;
  evDirty.add("map"); evMapShow(elev.map.open, elev.map.big);
  evTouch();
}
// Floaters. A scan carries haze: big soft splats standing in for sky and blur, and strays hanging in mid-air. Seen
// from the side without perspective they smear across the roofline and the upper windows. While the elevations are
// open they can be hidden: the big ones (the brick, slate and glazing bars of a building are small splats, haze is
// large ones) and the loners (those with few neighbours in their half-metre cube of space). They are made fully
// transparent in the scan's own data, as removed splats are, and put back on leaving or when the setting changes;
// nothing is lost and nothing saved is altered.
const evTidyLevels = [null, { big: 0.6, lone: 6 }, { big: 0.3, lone: 15 }, { big: 0.15, lone: 25 }], evTidySaved = new Map();
function evTidy() {
  const ps = splat?.packedSplats, arr = ps?.packedArray; if (!arr) { evTidySaved.clear(); return; }
  const had = evTidySaved.size > 0; for (const [i, w] of evTidySaved) arr[i * 4] = w; evTidySaved.clear();
  const lv = elev.on ? evTidyLevels[elev.tidy] : plan.on ? evTidyLevels[plan.tidy] : null;
  if (lv) {
    const s = splat.scale.x, cell = 0.5 / s, count = new Map();
    const key = (c) => { const x = Math.floor(c.x / cell) + 512, y = Math.floor(c.y / cell) + 512, z = Math.floor(c.z / cell) + 512; return x < 0 || y < 0 || z < 0 || x > 1023 || y > 1023 || z > 1023 ? -1 : x + y * 1024 + z * 1048576; };
    ps.forEachSplat((i, c) => { if (arr[i * 4] >>> 24) { const k = key(c); count.set(k, (count.get(k) ?? 0) + 1); } });
    ps.forEachSplat((i, c, sc) => {
      if (!(arr[i * 4] >>> 24)) return;                       // (already removed)
      const k = key(c); if (Math.max(sc.x, sc.y, sc.z) * s > lv.big || k < 0 || count.get(k) < lv.lone) { evTidySaved.set(i, arr[i * 4]); arr[i * 4] &= 0x00ffffff; }
    });
  }
  if (lv || had) { ps.needsUpdate = true; splat.updateVersion?.(); }
}
function evClose() {
  if (!elev.on) return;
  evAlignEnd(); $("evExport").classList.add("hidden"); $("evSplat").classList.add("hidden");
  elev.on = false; elev.gen++; evDirty.clear(); document.body.classList.remove("elev"); $("elev").classList.add("hidden"); $("bElev").classList.remove("on");
  elev.erase = false; eraseRing(null); eraseEnd();
  evTidy(); shStraight.on = false;                           // (the floaters come back, and the colour as seen from the camera)
  eraseSettle();
  for (const [o, v] of evKeep.vis) o.visible = v; scene.background = evKeep.bg; spark.sortRadial = evKeep.radial;
  speed.exporting = false; syncCuts();
  renderer.setPixelRatio(fullPR); speed.pr = fullPR; resize(); spark.sortedCenter.set(1e9, 1e9, 1e9);
}
const evTurn = (deg) => { elev.twist = ((elev.twist + deg + 180) % 360 + 360) % 360 - 180; evTouch(); if (elev.map.open && elev.map.mpp) evMapDirty(); evMapSee(); };   // (the plan turns with the views)
function evKey(e) {
  if (elev.erase && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") eraseUndo();
  else if (e.key === "Escape") { if (elev.erase && $("evExport").classList.contains("hidden") && $("evSplat").classList.contains("hidden") && !elev.map.align) evEraseSet(false); else if (elev.map.align) evAlignEnd(); else if (!$("evExport").classList.contains("hidden")) $("evExport").classList.add("hidden"); else if (!$("evSplat").classList.contains("hidden")) $("evSplat").classList.add("hidden"); else evClose(); }
  else if (e.key === "ArrowLeft") evTurn(+$("evStep").value); else if (e.key === "ArrowRight") evTurn(-$("evStep").value);
  else return; e.preventDefault();
}
$("bElev").onclick = () => (elev.on ? evClose() : evOpen());
$("evDone").onclick = evClose;
$("evL").onclick = () => evTurn(+$("evStep").value); $("evR").onclick = () => evTurn(-$("evStep").value);
const evHintText = $("evHint").textContent;
$("evMove").onclick = () => { if (elev.erase) evEraseSet(false); elev.move = !elev.move; evLayout(); };
const evEraseSet = (on) => { const h = $("evGrid").clientHeight; elev.erase = on; if (on) elev.move = false; eraseRing(null); evLayout(); if ($("evGrid").clientHeight !== h) evTouch(); };   // (if the bar took another line, the views are a different size)
$("evErase").onclick = () => evEraseSet(!elev.erase);
$("evEraseUndo").onclick = () => eraseUndo();
$("evFar").onchange = (e) => { elev.far = Math.max(0, +e.target.value || 0); evTouch(); };
$("evTidy").onchange = (e) => { elev.tidy = +e.target.value; evTidy(); evDirty.add("map"); evTouch(); };
$("evMass").onchange = (e) => { elev.mass = e.target.checked; massGroup.visible = modelGroup.visible = elev.mass; evDirty.add("map"); evTouch(); };

// ---- The little plan ----
// A small floating plan of the scan, seen from above with north (the scan's -z) at the top. It shows where each of
// the four elevations is cut from and how wide its crop is, and they can be dragged there: a line moves its elevation
// forwards, backwards and sideways, the dots at its ends set the crop's left and right, and the cross is the centre.
// The box drags by its title, folds away, and has a large size. "Align to a wall" is done in it too.
const evMapBox = $("evMap"), evMapBody = $("evMapBody"), evMapCv = evMapBody.querySelector("canvas"), evMapSvg = evMapBody.querySelector("svg");
const evMapSize = () => (elev.map.big ? Math.max(320, Math.round(Math.min($("evGrid").clientWidth, $("evGrid").clientHeight) * 0.82)) : 250);
// Where the scan is, seen from above: the middle nine tenths of it each way (scans often have a few far-flung splats).
function evScanBox() {
  if (!splat?.packedSplats?.numSplats) return null;
  splat.updateMatrixWorld(true);
  const key = splat.uuid + splat.matrixWorld.elements.map((v) => v.toFixed(3)).join(); if (evScanBox.key === key) return evScanBox.box;
  const xs = [], zs = [], pts = [], up = [], n = splat.packedSplats.numSplats, step = Math.max(1, Math.floor(n / 150000)), v = new THREE.Vector3(), nv = new THREE.Vector3(), W = splat.matrixWorld;
  try {
    splat.packedSplats.forEachSplat((i, c, sc, q, op) => {
      if (i % step !== 0 || !(op > 0.2)) return;
      v.copy(c).applyMatrix4(W); xs.push(v.x); zs.push(v.z); pts.push(v.x, v.y, v.z);
      // A splat lying on a surface is flat: much thinner one way than the other two, and that way is the surface's
      // facing. Noted here (as an angle in plan) for flat splats that stand upright, as the splats of a wall do.
      const a = sc.x, b = sc.y, d = sc.z, k = a <= b && a <= d ? 0 : b <= d ? 1 : 2, thin = Math.min(a, b, d), mid = a + b + d - thin - Math.max(a, b, d);
      let ang = NaN;
      if (thin < 0.4 * mid) { nv.set(k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0).applyQuaternion(q).transformDirection(W); if (Math.abs(nv.y) < 0.45) ang = Math.atan2(nv.z, nv.x); }
      up.push(ang);
    });
  } catch (e) { return null; }
  if (xs.length < 10) return null;
  xs.sort((a, b) => a - b); zs.sort((a, b) => a - b);
  // (inner: the middle four fifths; pts: the sampled splats themselves; up: which way each upright flat one faces)
  evScanBox.key = key; return (evScanBox.box = { x0: evPc(xs, 0.05), x1: evPc(xs, 0.95), z0: evPc(zs, 0.05), z1: evPc(zs, 0.95), inner: { x0: evPc(xs, 0.1), x1: evPc(xs, 0.9), z0: evPc(zs, 0.1), z1: evPc(zs, 0.9) }, pts, up });
}
// Where the buildings are, as against trees, hedges, haze and ground. A splat lying on a surface is flat, and on a
// wall it stands upright; walls are where such splats are packed thickest between knee and eaves height. The plan is
// cut into 1.5 m squares, the squares about as thick with them as the thickest are kept, squares that touch are
// taken together as one building, and the box goes round the largest of those and any others not much smaller
// (which leaves out a garden wall, a bridge or a clipped bush). Null if too little is found to go by.
function evWallBox(within) {
  const sb = evScanBox(); if (!sb) return null;
  const { pts, up } = sb, cell = 1.5, lo = groundY + 0.5, hi = groundY + 4.5, cells = new Map();
  const R = within ? { x0: Math.max(sb.x0, within.x0), x1: Math.min(sb.x1, within.x1), z0: Math.max(sb.z0, within.z0), z1: Math.min(sb.z1, within.z1) } : sb;
  if (!(R.x1 > R.x0 && R.z1 > R.z0)) return null;
  for (let k = 0, j = 0; k < pts.length; k += 3, j++) {
    const x = pts[k], y = pts[k + 1], z = pts[k + 2];
    if (up[j] !== up[j] || y < lo || y > hi || x < R.x0 || x > R.x1 || z < R.z0 || z > R.z1) continue;
    const key = Math.floor(x / cell) + "," + Math.floor(z / cell); cells.set(key, (cells.get(key) ?? 0) + 1);
  }
  // "the thickest": the count that only 3 squares in 100 of the whole area beat (empty squares included)
  const squares = (Math.floor(R.x1 / cell) - Math.floor(R.x0 / cell) + 1) * (Math.floor(R.z1 / cell) - Math.floor(R.z0 / cell) + 1);
  const counts = [...cells.values()].sort((a, b) => a - b), at = Math.floor(0.97 * (squares - 1)) - (squares - counts.length), strong = at >= 0 ? counts[at] : 0;
  const need = Math.max(6, 0.5 * strong), dense = new Set(); for (const [key, c] of cells) if (c >= need) dense.add(key);
  const groups = [], seen = new Set();
  for (const key of dense) {
    if (seen.has(key)) continue; const g = [], todo = [key]; seen.add(key);
    while (todo.length) {
      const [ix, iz] = todo.pop().split(",").map(Number); g.push([ix, iz]);
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) { const m = ix + dx + "," + (iz + dz); if (dense.has(m) && !seen.has(m)) { seen.add(m); todo.push(m); } }
    }
    groups.push(g);
  }
  groups.sort((a, b) => b.length - a.length); if (!groups.length || groups[0].length < 6) return null;
  const kept = groups.filter((g) => g.length >= Math.max(4, 0.35 * groups[0].length)).flat();
  return { x0: Math.min(...kept.map((q) => q[0])) * cell, x1: (Math.max(...kept.map((q) => q[0])) + 1) * cell, z0: Math.min(...kept.map((q) => q[1])) * cell, z1: (Math.max(...kept.map((q) => q[1])) + 1) * cell, squares: kept.length, groups: groups.slice(0, 8).map((g) => g.length) };
}
// A street, lane or yard scanned from inside it: two frontages facing each other across open paving, with nothing
// scanned behind them. Elevations standing outside such a scan would look at the backs of buildings that were never
// captured. Found from the same upright flat splats as the walls are: the direction most of them line up in, and the
// two lines along it that they are thickest on. It is a street if those two lines hold a good part of all the walls,
// there is paving between them and next to none behind, and hardly any wall in between. Returns which way it runs
// (deg, as elev.twist turns), the middle of it, half its width and length, and the height of its paving; else null.
function evStreet() {
  const sb = evScanBox(); if (!sb) return null;
  const { pts, up } = sb, D = Math.PI / 180;
  // the paving: the height more of the scan sits at than any other (in bands of 20 cm)
  const bands = new Map(); for (let k = 1; k < pts.length; k += 3) { const b = Math.round(pts[k] * 5); bands.set(b, (bands.get(b) ?? 0) + 1); }
  let floor = 0, most = 0; for (const [b, c] of bands) if (c > most) { most = c; floor = b / 5; }
  const wx = [], wz = [], gx = [], gz = [];                  // walls between knee height and the first floor; paving
  for (let k = 0, j = 0; k < pts.length; k += 3, j++) {
    const y = pts[k + 1] - floor;
    if (up[j] === up[j] && y > 1 && y < 5) { wx.push(pts[k]); wz.push(pts[k + 2]); } else if (Math.abs(y) < 0.25) { gx.push(pts[k]); gz.push(pts[k + 2]); }
  }
  if (wx.length < 400 || gx.length < 400) return null;
  // which way the walls run: the turn at which, counted in 25 cm strips, they pile up in the fewest strips
  const bin = 0.25, tally = (xs, zs, c, s, step = 1) => { const h = new Map(); for (let j = 0; j < xs.length; j += step) { const b = Math.round((xs[j] * c - zs[j] * s) / bin); h.set(b, (h.get(b) ?? 0) + 1); } return h; };
  const score = (deg, step) => { let t = 0; for (const v of tally(wx, wz, Math.cos(deg * D), Math.sin(deg * D), step).values()) t += v * v; return t; };
  let deg = 0, best = -1; const thin = Math.max(1, Math.floor(wx.length / 8000));
  for (let d = 0; d < 180; d++) { const t = score(d, thin); if (t > best) { best = t; deg = d; } }
  best = -1; for (let i = 0, d0 = deg - 1; i <= 20; i++) { const d = d0 + i * 0.1, t = score(d, 1); if (t > best) { best = t; deg = d; } }
  const c = Math.cos(deg * D), s = Math.sin(deg * D), hw = tally(wx, wz, c, s), hg = tally(gx, gz, c, s);
  // the two lines the walls are thickest along (each 75 cm wide), between 1.5 and 40 m apart
  const at = (h, b) => (h.get(b - 1) ?? 0) + (h.get(b) ?? 0) + (h.get(b + 1) ?? 0);
  let b1 = 0, p1 = 0, b2 = null, p2 = 0;
  for (const b of hw.keys()) { const t = at(hw, b); if (t > p1) { p1 = t; b1 = b; } }
  for (const b of hw.keys()) { const gap = Math.abs(b - b1) * bin, t = at(hw, b); if (gap >= 1.5 && gap <= 40 && t > p2) { p2 = t; b2 = b; } }
  if (b2 == null || p2 < 0.3 * p1 || p1 + p2 < 0.4 * wx.length) return null;
  const ba = Math.min(b1, b2), bb = Math.max(b1, b2), wide = bb - ba; let wallsIn = 0, gIn = 0, gOut = 0;
  for (const [b, v] of hw) if (b > ba + 2 && b < bb - 2) wallsIn += v;
  for (const [b, v] of hg) { if (b >= ba && b <= bb) gIn += v; else if (b >= ba - wide && b <= bb + wide) gOut += v; }
  if (wallsIn > 0.2 * (p1 + p2) || gIn < 400 || gIn < 2 * gOut) return null;
  // how far it runs: where the two frontages are, bar their last stragglers
  const vs = []; for (let j = 0; j < wx.length; j++) { const b = Math.round((wx[j] * c - wz[j] * s) / bin); if (Math.abs(b - ba) <= 1 || Math.abs(b - bb) <= 1) vs.push(wx[j] * s + wz[j] * c); }
  vs.sort((a, q) => a - q); const v0 = evPc(vs, 0.01), v1 = evPc(vs, 0.99), um = (ba + bb) / 2 * bin, vm = (v0 + v1) / 2, half = wide * bin / 2, len = (v1 - v0) / 2;
  if (len < 1.5 * half || len < 3) return null;
  // how tall: the highest things standing along it, bar the odd stray splat
  const ys = []; for (let k = 0; k < pts.length; k += 3) { const u = pts[k] * c - pts[k + 2] * s - um, v = pts[k] * s + pts[k + 2] * c - vm; if (Math.abs(u) < half + 1.5 && Math.abs(v) < len) ys.push(pts[k + 1]); }
  ys.sort((a, q) => a - q);
  return { deg, x: um * c + vm * s, z: -um * s + vm * c, half, len, floor, top: evPc(ys, 0.999) };
}
const evPc = (sorted, q) => sorted[Math.floor(q * (sorted.length - 1))];
// Where the four elevations start out the first time: close in round the buildings, each standing just in front of
// the walls and looking at them, so the building is what is drawn sharp and the trees are behind it, not in front.
// (Out where the 3D view's camera was they would look from outside the scan, through its trees, haze and sky.) If no
// walls can be made out they stand round the middle half of the scan instead. If the 3D view was zoomed in on part
// of the scan, it is that part they stand round.
function evStartInside(half, pw, ph) {
  const sb = evScanBox(), t = controls.target; if (!sb) return false;
  if (evStartStreet(pw, ph)) return true;
  const hv = half * 1.3, view = { x0: t.x - hv, x1: t.x + hv, z0: t.z - hv, z1: t.z + hv }, meet = (a, c) => ({ x0: Math.max(a.x0, c.x0), x1: Math.min(a.x1, c.x1), z0: Math.max(a.z0, c.z0), z1: Math.min(a.z1, c.z1) });
  const big = (q) => q && q.x1 - q.x0 > 2 && q.z1 - q.z0 > 2, grow = (q, m) => ({ x0: q.x0 - m, x1: q.x1 + m, z0: q.z0 - m, z1: q.z1 + m });
  const seen = meet(sb, view), walls = evWallBox(big(seen) ? seen : null) ?? evWallBox(null);
  let b;
  if (big(walls)) b = grow(walls, 2);                         // two metres clear of the walls
  else {
    const mx = (sb.x0 + sb.x1) / 2, mz = (sb.z0 + sb.z1) / 2, qx = (sb.inner.x1 - sb.inner.x0) * 0.3, qz = (sb.inner.z1 - sb.inner.z0) * 0.3;
    b = { x0: mx - qx, x1: mx + qx, z0: mz - qz, z1: mz + qz }; const part = meet(b, view); if (big(part)) b = part;
  }
  if (!(b.x1 - b.x0 > 0.5 && b.z1 - b.z0 > 0.5)) return false;
  elev.start = { walls: !!walls, box: b };                   // (for the curious, and for tests)
  // how tall: from just under the ground to the top of nearly everything that stands in that footprint
  const ys = []; for (let k = 0; k < sb.pts.length; k += 3) if (sb.pts[k] >= b.x0 && sb.pts[k] <= b.x1 && sb.pts[k + 2] >= b.z0 && sb.pts[k + 2] <= b.z1) ys.push(sb.pts[k + 1]);
  if (ys.length < 10) return false; ys.sort((a, c) => a - c);
  // (the top: the highest things standing there, bar the odd stray splat, and a metre and a half clear above them,
  // so that ridges and chimneys are not cut off)
  let lo = evPc(ys, 0.02), hi = evPc(ys, 0.999) + 1.5; if (groundY - 0.3 > lo - 3 && groundY - 0.3 < hi - 1) lo = groundY - 0.3;
  if (hi - lo < 2) hi = lo + 2;
  elev.c.set((b.x0 + b.x1) / 2, (lo + hi) / 2, (b.z0 + b.z1) / 2); elev.top = (hi - lo) / 2; elev.bot = -elev.top;
  const corners = [[b.x0, b.z0], [b.x0, b.z1], [b.x1, b.z0], [b.x1, b.z1]].map(([x, z]) => new THREE.Vector3(x - elev.c.x, 0, z - elev.c.z));
  let wide = 0;
  for (let i = 0; i < 4; i++) {
    const n = evN(i), r = evRight(i), along = corners.map((q) => q.dot(r));
    elev.cut[i] = Math.max(0.5, ...corners.map((q) => q.dot(n))); elev.l[i] = Math.min(...along); elev.r[i] = Math.max(...along); wide = Math.max(wide, elev.r[i] - elev.l[i]);
  }
  elev.mpp = Math.max(wide / (pw * 0.86), (elev.top - elev.bot) / (ph * 0.6));
  // Everything behind the cut is drawn, however far: a limit would cut away the trees and hedges that stand further
  // back, and every gap between nearer things would show white instead of what is behind it.
  elev.far = 0;
  return true;
}
// In a street the elevations start down the middle of it instead: turned to run with it, two of the views standing
// on its centre line and looking at a frontage each, drawn to three metres behind the face of the wall and no
// further (there is nothing but haze back there). The other two are sections across the street, a quarter of the
// way in from each end. The plan is cut at head height, as a floor plan is, since nobody scanned the roofs.
function evStartStreet(pw, ph) {
  const st = evStreet(); if (!st) return false;
  // turned so that the street runs across the plan, as a street elevation is drawn: elev1 and elev3 look at its two
  // frontages from the top and the bottom of the plan, elev2 and elev4 are the sections
  const tw = ((st.deg % 180) + 180) % 180 - 90;
  const D = Math.PI / 180, U = new THREE.Vector3(Math.cos(st.deg * D), 0, -Math.sin(st.deg * D)), V = new THREE.Vector3(Math.sin(st.deg * D), 0, Math.cos(st.deg * D));
  const lo = st.floor - 0.3, hi = Math.max(st.top + 1.5, lo + 2);
  elev.twist = Math.round(tw * 10) / 10; elev.c.set(st.x, (lo + hi) / 2, st.z); elev.top = (hi - lo) / 2; elev.bot = -elev.top;
  let wide = 0;
  for (let i = 0; i < 4; i++) {
    const across = Math.abs(evN(i).dot(U)) > 0.7;             // looks across the street, at a frontage
    elev.cut[i] = across ? 0 : Math.round(st.len / 2 * 10) / 10;
    const w = across ? st.len : st.half + 3; elev.l[i] = -w; elev.r[i] = w; wide = Math.max(wide, 2 * w);
  }
  elev.far = 0; elev.planCut = 2.8; elev.tidy = 2;          // (everything behind drawn, and its haze hidden: a street scan is full of it)
  elev.mpp = Math.max(wide / (pw * 0.86), (elev.top - elev.bot) / (ph * 0.6));
  elev.start = { street: st };
  return true;
}
// The two ends of elevation i's cut line (its crop's left and right), and the middle of the cut, on the ground.
function evLine(i) { const o = elev.c.clone().addScaledVector(evN(i), elev.cut[i]), r = evRight(i); return [o.clone().addScaledVector(r, elev.l[i]), o.clone().addScaledVector(r, elev.r[i])]; }
// The plan turns with the four views, so whatever they are squared up to - a building, a street - lies square in
// the plan as well: elev1 always looks from the top of it, elev2 from the right, elev3 from the bottom, elev4 from
// the left. Right and down on the plan, as directions in the scan; where a point of the scan falls on the plan (px);
// and a move of so many px across the plan, as a move in the scan.
const evMapR = () => evN(1), evMapD = () => evN(2);
function evMapXY(P) { const m = elev.map, S = evMapSize(), d = P.clone().sub(m.c).setY(0); return [S / 2 + d.dot(evMapR()) / m.mpp, S / 2 + d.dot(evMapD()) / m.mpp]; }
const evMapMove = (dx, dy, k = elev.map.mpp) => evMapR().multiplyScalar(dx * k).addScaledVector(evMapD(), dy * k);
// Show the whole scan, centred on it, with the four cut lines in view as well.
function evMapFit() {
  const m = elev.map, S = evMapSize(), b = evScanBox(), box = b ? { ...b } : { x0: elev.c.x - 2, x1: elev.c.x + 2, z0: elev.c.z - 2, z1: elev.c.z + 2 };
  const c = new THREE.Vector3((box.x0 + box.x1) / 2, 0, (box.z0 + box.z1) / 2), R = evMapR(), D = evMapD(); let half = 0;
  const see = (P) => { const d = P.clone().sub(c).setY(0); half = Math.max(half, Math.abs(d.dot(R)), Math.abs(d.dot(D))); };
  for (const x of [box.x0, box.x1]) for (const z of [box.z0, box.z1]) see(new THREE.Vector3(x, 0, z));
  for (let i = 0; i < 4; i++) evLine(i).forEach(see);
  m.c.copy(c); m.mpp = Math.max(half, 2) * 2 / (S - 60);   // (room round the edge for the numbers)
  evMapDirty();
}
// After something has been moved: if it has gone off the edge of the plan, step back to show everything again.
function evMapSee(which = [0, 1, 2, 3]) {
  const m = elev.map; if (!elev.on || !m.open || !m.mpp || m.align) return;
  const S = evMapSize(), half = S / 2 - 6, off = (P) => { const [x, y] = evMapXY(P); return Math.abs(x - S / 2) > half || Math.abs(y - S / 2) > half; };
  if (off(elev.c) || which.some((i) => evLine(i).some(off))) evMapFit();
}
// The plan needs drawing again. Until it is, the last picture is slid, scaled and turned to where it now belongs.
function evMapDirty() {
  const m = elev.map, sh = m.shot, S = evMapSize(), W = Math.round(S * fullPR);
  elev.gen++; evDirty.add("map"); evMapBox.classList.add("stale");
  if (evMapCv.width !== W) evMapCv.width = evMapCv.height = W;
  if (sh) {
    const g = evMapCv.getContext("2d"), px = W / S, w = sh.img.width * sh.mpp / m.mpp;
    g.fillStyle = "#fff"; g.fillRect(0, 0, W, W);
    const [x, y] = evMapXY(sh.c);
    g.save(); g.translate(x * px, y * px); g.rotate(THREE.MathUtils.degToRad(elev.twist - sh.twist)); g.drawImage(sh.img, -w / 2, -w / 2, w, w); g.restore();
  }
  evMapMarks(); evPump();
}
async function evMapPaint(off) {
  const m = elev.map, S = evMapSize(), W = Math.round(S * fullPR), c = m.c.clone(), mpp = m.mpp, twist = elev.twist;
  // from just above the top of the crop (plus a storey or two), so far-off sky splats overhead do not blot it out
  // (or, cut: from that far above the bottom of the crop, as a floor plan is, where the view from above is only haze)
  evCam.position.set(c.x, elev.planCut > 0 ? elev.c.y + elev.bot + elev.planCut : elev.c.y + Math.max(elev.top, 0) + 8, c.z); evCam.up.copy(evN(0)); evCam.lookAt(c.x, evCam.position.y - 1, c.z);   // (elev1's side at the top)
  Object.assign(evCam, { left: -S / 2 * mpp, right: S / 2 * mpp, bottom: -S / 2 * mpp, top: S / 2 * mpp, near: 0.001, far: 3000, zoom: 1 }); evCam.updateProjectionMatrix(); evCam.updateMatrixWorld(true);
  if (!(await evShoot(W, W, off))) return false;
  if (evMapCv.width !== W) evMapCv.width = evMapCv.height = W;
  evMapCv.getContext("2d").drawImage(renderer.domElement, 0, 0);
  const img = m.shot?.img ?? document.createElement("canvas"); img.width = img.height = W; img.getContext("2d").drawImage(renderer.domElement, 0, 0);
  m.shot = { c, mpp, twist, img };
  return true;
}
// The lines, dots and cross over the plan picture.
function evMapMarks() {
  const m = elev.map; if (!elev.on || !m.open || !m.mpp) return;
  const xy = evMapXY, f = (v) => v.toFixed(1), R = evMapR(), D = evMapD();
  let h = "";
  EV.forEach((v, i) => {
    const n3 = evN(i), t3 = evRight(i), n = [n3.dot(R), n3.dot(D)], t = [t3.dot(R), t3.dot(D)], [A, B] = evLine(i), a = xy(A), b = xy(B), mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const at = (q, dn, dt = 0) => `${f(q[0] + n[0] * dn + t[0] * dt)},${f(q[1] + n[1] * dn + t[1] * dt)}`;   // dn: px towards the viewer
    h += `<g style="--c:${v.col}"><line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(b[0])}" y2="${f(b[1])}" class="cut"/>`;
    for (let k = 1; k < elev.sx[i]; k++) { const q = [a[0] + (b[0] - a[0]) * k / elev.sx[i], a[1] + (b[1] - a[1]) * k / elev.sx[i]]; h += `<path d="M${at(q, 5)} L${at(q, -5)}" class="tick"/>`; }
    h += `<path d="M${at(mid, 0)} L${at(mid, -9)} M${at(mid, -16)} L${at(mid, -8, 4.5)} L${at(mid, -8, -4.5)} Z" class="cut arrow"/>`;   // which way it looks
    h += `<line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(b[0])}" y2="${f(b[1])}" class="hit" data-ev="${i}"><title>${v.name}: drag to move it forwards, backwards or sideways</title></line>`;
    h += `<circle cx="${f(a[0])}" cy="${f(a[1])}" r="5" class="end" data-ev="${i}" data-end="l"><title>${v.name}: left edge of its crop</title></circle><circle cx="${f(b[0])}" cy="${f(b[1])}" r="5" class="end" data-ev="${i}" data-end="r"><title>${v.name}: right edge of its crop</title></circle>`;
    const [lx, ly] = at(mid, 13).split(","); h += `<text x="${lx}" y="${+ly + 4}" text-anchor="middle">${i + 1}</text></g>`;
  });
  const c = xy(elev.c);
  h += `<path d="M${f(c[0] - 8)},${f(c[1])} h16 M${f(c[0])},${f(c[1] - 8)} v16" class="c"/><circle cx="${f(c[0])}" cy="${f(c[1])}" r="9" class="hit" data-centre="1"><title>The centre all four look at: drag to move it</title></circle>`;
  if (m.align) {
    const pts = [...m.align.pts]; if (m.align.mouse && pts.length === 1) pts.push(m.align.mouse);
    if (pts.length === 2) h += `<line x1="${pts[0][0]}" y1="${pts[0][1]}" x2="${pts[1][0]}" y2="${pts[1][1]}" class="wall"/>`;
    for (const q of m.align.pts) h += `<circle cx="${q[0]}" cy="${q[1]}" r="4" class="pt"/>`;
  }
  evMapSvg.innerHTML = h; evMapSvg.classList.toggle("align", !!m.align);
  $("evMapTip").textContent = m.align ? (m.align.pts.length ? "Now click a second point further along the same wall" : "Click a point on a wall (wheel zooms · Esc cancels)") : "";
}
// Keep the box on the screen. The first time it sits in the middle, just above where the four views meet: over the
// empty lower corners of the top two, clear of the names and Split buttons of the bottom two.
function evMapKeepIn() {
  const m = elev.map, host = $("evGrid"), w = evMapBox.offsetWidth, h = evMapBox.offsetHeight;
  if (m.x == null) { m.x = (host.clientWidth - w) / 2; m.y = host.clientHeight / 2 - h - 6; }
  m.x = Math.round(Math.max(0, Math.min(host.clientWidth - w, m.x))); m.y = Math.round(Math.max(0, Math.min(host.clientHeight - 26, m.y)));   // (whole pixels: the plan stays sharp)
  evMapBox.style.left = m.x + "px"; evMapBox.style.top = m.y + "px";
}
function evMapShow(open, big) {
  const m = elev.map, S0 = evMapSize(), was = m.open; m.open = open; m.big = big; const S = evMapSize();
  evMapBox.classList.toggle("open", open); evMapBox.classList.toggle("big", big);
  evMapBody.style.width = evMapBody.style.height = S + "px";
  $("evMapFold").textContent = open ? "▾" : "▸"; $("evMapFold").title = open ? "Fold the plan away" : "Show the plan";
  $("evMapBig").textContent = big ? "⤡" : "⤢"; $("evMapBig").title = big ? "Small plan" : "Large plan";
  evMapCutBtn();
  if (S !== S0 && m.mpp) m.mpp *= S0 / S;                    // the same ground on show, larger or smaller
  evMapKeepIn();
  if (!open || !elev.on) return;
  if (!m.mpp) evMapFit(); else if (S !== S0 || !m.shot || !was || evDirty.has("map")) evMapDirty(); else evMapMarks();
}
evMapBox.addEventListener("pointerenter", () => (elev.hover = "map"));
$("evMapFold").onclick = () => evMapShow(!elev.map.open, elev.map.big);
function evMapCutBtn() {
  const on = elev.planCut > 0; $("evMapCut").classList.toggle("on", on);
  if (on && document.activeElement !== $("evMapCutH")) $("evMapCutH").value = elev.planCut;
  $("evMapCut").title = on ? "The plan is cut at head height, as a floor plan is. Click to look down from above the roofs instead." : "Cut the plan at head height, as a floor plan is: for streets, yards and rooms, where the view from above shows only haze";
}
$("evMapCut").onclick = () => { elev.planCut = elev.planCut > 0 ? 0 : (evMapCutBtn.last ?? 2.8); evMapCutBtn(); evMapDirty(); };
$("evMapCutH").onchange = (e) => { const v = +e.target.value; if (v > 0) { elev.planCut = evMapCutBtn.last = v; evMapCutBtn(); evMapDirty(); } };
$("evMapCutH").addEventListener("pointerdown", (e) => e.stopPropagation());   // (typing in it is not dragging the box)
$("evMapBig").onclick = () => evMapShow(true, !elev.map.big);
$("evMapHead").addEventListener("pointerdown", (e) => {     // drag the box by its title
  if (e.target.closest("button,input")) return; const hd = $("evMapHead"), m = elev.map, at = [e.clientX - m.x, e.clientY - m.y]; hd.setPointerCapture(e.pointerId);
  const move = (ev) => { m.x = ev.clientX - at[0]; m.y = ev.clientY - at[1]; evMapKeepIn(); };
  const up = () => { hd.removeEventListener("pointermove", move); hd.removeEventListener("pointerup", up); };
  hd.addEventListener("pointermove", move); hd.addEventListener("pointerup", up);
});
evMapSvg.addEventListener("wheel", (e) => {                  // zoom the plan about the mouse
  e.preventDefault(); const m = elev.map, r = evMapSvg.getBoundingClientRect(), ox = e.clientX - r.left - r.width / 2, oz = e.clientY - r.top - r.height / 2;
  const n = Math.min(5, Math.max(0.002, m.mpp * Math.pow(1.0015, e.deltaY)));
  m.c.add(evMapMove(ox, oz, m.mpp - n)); m.mpp = n; if (m.align) m.align.pts = []; evMapDirty();
}, { passive: false });
evMapSvg.addEventListener("dblclick", (e) => { if (e.target === evMapSvg && !elev.map.align) evMapFit(); });
evMapSvg.addEventListener("pointermove", (e) => { const m = elev.map; if (m.align?.pts.length === 1) { const r = evMapSvg.getBoundingClientRect(); m.align.mouse = [e.clientX - r.left, e.clientY - r.top]; evMapMarks(); } });
evMapSvg.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return; e.preventDefault();
  // (the marks are redrawn as they move, so what was grabbed is noted now and the plan itself holds the mouse)
  const m = elev.map, t = e.target.dataset ?? {}, i = t.ev != null ? +t.ev : -1, kind = m.align ? "pan" : t.end ? t.end : i >= 0 ? "line" : t.centre ? "centre" : "pan";
  evMapSvg.setPointerCapture(e.pointerId); let last = [e.clientX, e.clientY], moved = 0; const start = [e.clientX, e.clientY];
  const move = (ev) => {
    const d = evMapMove(ev.clientX - last[0], ev.clientY - last[1]); last = [ev.clientX, ev.clientY];
    moved = Math.max(moved, Math.hypot(ev.clientX - start[0], ev.clientY - start[1]));
    if (kind === "pan") { if (moved > 3) { m.c.sub(d); evMapDirty(); } return; }
    if (kind === "centre") { elev.c.add(d); evTouch(); return; }
    const along = d.dot(evRight(i)), min = 24 * elev.mpp;
    if (kind === "line") { elev.cut[i] += d.dot(evN(i)); elev.l[i] += along; elev.r[i] += along; evTouch([i]); return; }
    if (kind === "l") elev.l[i] = Math.min(elev.r[i] - min, elev.l[i] + along); else elev.r[i] = Math.max(elev.l[i] + min, elev.r[i] + along);
    evLayout();
  };
  const up = (ev) => { evMapSvg.removeEventListener("pointermove", move); evMapSvg.removeEventListener("pointerup", up); if (m.align && moved <= 3) evAlignClick(ev); else if (kind !== "pan") evMapSee(i >= 0 ? [i] : undefined); };
  evMapSvg.addEventListener("pointermove", move); evMapSvg.addEventListener("pointerup", up);
});
// "Align to a wall": the plan opens large; click two points along a wall in it, and the four views turn the least
// they have to for one of them to face that wall square on.
function evAlignStart() {
  const m = elev.map; if (m.align) return evAlignEnd();
  m.align = { pts: [], mouse: null, was: [m.open, m.big] }; $("evAlign").classList.add("on"); evMapShow(true, true); evMapMarks();
}
function evAlignEnd() { const m = elev.map; if (!m.align) return; const [o, b] = m.align.was; m.align = null; $("evAlign").classList.remove("on"); evMapShow(o, b); evMapMarks(); }
function evAlignClick(e) {
  const m = elev.map, r = evMapSvg.getBoundingClientRect(); m.align.pts.push([e.clientX - r.left, e.clientY - r.top]);
  if (m.align.pts.length < 2) return evMapMarks();
  const [a, b] = m.align.pts, v = evMapMove(b[0] - a[0], b[1] - a[1], 1);   // (the wall's direction in the scan)
  if (v.length() < 6) { m.align.pts.pop(); return; }           // (the same spot twice: no direction in that)
  const r0 = evRight(0); let turn = THREE.MathUtils.radToDeg(Math.atan2(new THREE.Vector3().crossVectors(r0, v).dot(UP), r0.dot(v)));
  turn = ((turn + 45) % 90 + 90) % 90 - 45;                   // the least turn that squares one of the four views to the wall
  evAlignEnd(); evTurn(turn);
}
$("evAlign").onclick = evAlignStart;

// Export: a drawing scale and a resolution turn the crop, which is in metres, into pixels. Each elevation is saved as
// one picture, or as its pieces if it is split. Pieces are all the same size in pixels and are drawn on one shared
// pixel grid from the same viewpoint, each showing exactly the strip of ground next to its neighbour's, so they join
// with nothing missing and nothing doubled. The files carry their resolution, so they place at true scale.
function evSizes() {
  const ppm = elev.dpi / 0.0254 / elev.scale, hm = elev.top - elev.bot;   // ppm: pixels per metre of the real thing
  const v = EV.map((e, i) => {
    const nx = elev.sx[i], ny = elev.sy[i], tw = Math.max(1, Math.round((elev.r[i] - elev.l[i]) * ppm / nx)), th = Math.max(1, Math.round(hm * ppm / ny));
    return { nx, ny, tw, th, w: tw * nx, h: th * ny };       // tw x th: one piece; w x h: the whole elevation
  });
  return { ppm, h: Math.max(1, Math.round(hm * ppm)), w: v.map((x) => x.w), v, files: v.reduce((a, x) => a + x.nx * x.ny, 0), big: Math.max(...v.map((x) => Math.max(x.tw, x.th))) };
}
const evMaxPx = () => Math.min(8192, renderer.capabilities.maxTextureSize);
function evDialog() {
  const z = evSizes(), max = evMaxPx();
  for (const [id, v] of [["evScale", elev.scale], ["evDpi", Math.round(elev.dpi * 10) / 10], ["evHpx", z.h]]) if (document.activeElement !== $(id)) $(id).value = v;
  if (z.files > 6 && evDialog.files !== z.files) elev.as = "zip";   // (a browser may refuse a long run of separate downloads)
  evDialog.files = z.files;
  $("evBg").value = elev.bg; $("evAs").value = elev.as;
  $("evAs").options[0].textContent = z.files === 4 ? "Four PNG files" : `${z.files} PNG files`;
  $("evList").innerHTML = EV.map((e, i) => { const x = z.v[i], n = x.nx * x.ny, wm = elev.r[i] - elev.l[i], hm = elev.top - elev.bot;
    return `<div><span>${e.name}</span><b>${n > 1 ? `${n} pieces (${x.nx} × ${x.ny}), each ` : ""}${x.tw.toLocaleString()} × ${x.th.toLocaleString()} px</b><i>${wm.toFixed(2)} × ${hm.toFixed(2)} m · ${(wm / elev.scale * 1000).toFixed(0)} × ${(hm / elev.scale * 1000).toFixed(0)} mm on paper${n > 1 ? ` · ${x.w.toLocaleString()} × ${x.h.toLocaleString()} px joined` : ""}</i></div>`; }).join("");
  $("evWarn").textContent = z.big > max ? `Too large for this graphics card (${max.toLocaleString()} px a side at most for one picture): split it into more pieces, lower the resolution, use a smaller scale, or tighten the crop.` : "";
  $("evGo").disabled = z.big > max;
}
$("evExportBtn").onclick = () => { $("evSplat").classList.add("hidden"); $("evExport").classList.remove("hidden"); evDialog(); };

// Save splat, from the elevations: the scan itself, as the elevations show it. Floaters that are hidden are left out,
// and, if asked, so is everything outside the crops: a splat is kept if it lies inside any of the four views' boxes,
// that is in front of that view's cut, no deeper than Depth shown, and within its dashed frame. It is the way to
// take one building or one street out of a larger scan, cleaned up, as a splat file of its own.
function evCropTest() {
  const V = EV.map((e, i) => ({ n: evN(i), r: evRight(i), cut: elev.cut[i], lo: elev.l[i], hi: elev.r[i] })), far = elev.far > 0 ? elev.far : Infinity, c = elev.c.clone(), top = elev.top, bot = elev.bot;
  return (x, y, z) => {
    const dx = x - c.x, dy = y - c.y, dz = z - c.z; if (dy < bot || dy > top) return false;
    for (const v of V) { const deep = v.cut - (dx * v.n.x + dz * v.n.z), a = dx * v.r.x + dz * v.r.z; if (deep >= 0 && deep <= far && a >= v.lo && a <= v.hi) return true; }
    return false;
  };
}
// The scan and the patches laid over it (healed surfaces, clone brush), each with where it sits.
const evSplatLayers = () => [splat, ...healMeshes.values(), paintMesh].filter((m) => m?.packedSplats?.numSplats && m.packedSplats.packedArray).map((m) => { m.updateMatrixWorld(true); return { ps: m.packedSplats, W: m.matrixWorld }; });
// How many splats would be saved: all those showing, and those of them inside the crops.
function evSplatCount() {
  const inside = evCropTest(), v = new THREE.Vector3(); let all = 0, crop = 0;
  for (const { ps, W } of evSplatLayers()) { const arr = ps.packedArray; ps.forEachSplat((i, c) => { if (!(arr[i * 4] >>> 24)) return; all++; v.copy(c).applyMatrix4(W); if (inside(v.x, v.y, v.z)) crop++; }); }
  return { all, crop, floaters: evTidySaved.size };
}
function evSplatDialog() {
  $("evSplatWhatRow").classList.toggle("hidden", !elev.on);   // (outside the elevations there are no crops: the whole scan)
  const n = evSplatCount(), crop = elev.on && $("evSplatWhat").value === "crop", f = (v) => v.toLocaleString(), ply = $("evSplatAs").value === "ply";
  const mb = (b) => (b >= 1073741824 ? (b / 1073741824).toFixed(1) + " GB" : Math.round(b / 1048576) + " MB");
  $("evSplatNote").textContent = (crop ? `${f(n.crop)} of ${f(n.all)} splats: those inside any of the four crops, in front of its cut${elev.far > 0 ? ` and no more than ${elev.far} m deep (Depth shown)` : ""}.` : `${f(n.all)} splats.`)
    + (!elev.on ? " Removed and erased parts are left out; healed patches and brush strokes are included." : n.floaters ? ` The ${f(n.floaters)} floaters hidden now are left out.` : " Floaters are showing, so they are saved too.")
    + (ply ? ` Saved level and to scale as a .ply file, the plain format nearly every splat program reads: about ${mb((crop ? n.crop : n.all) * scanPlyPlan().stride * 4)}, several times the size of the .spz.` : " Saved level and to scale, as one compact .spz file.") + " The scan you have open is not changed.";
  $("evSplatGo").textContent = ply ? "Save .ply" : "Save .spz";
  $("evSplatGo").disabled = !(crop ? n.crop : n.all);
}
async function evSaveSplat(crop, opts = {}) {
  if (!splat?.packedSplats?.packedArray) return null;
  setOriginal(false);   // a saved splat is the scan as it stands, never the original view
  const ply = (opts.as ?? $("evSplatAs").value) === "ply"; crop = crop && elev.on;
  $("evSplat").classList.add("hidden"); elev.gen++;
  busy("Writing the scan…", true); job.last = performance.now();
  while (evBusy) await new Promise((r) => setTimeout(r, 30));
  await new Promise((r) => setTimeout(r, 30));              // get the note on screen first
  const undo = []; let out = null;
  try {
    if (crop) {                                              // what is outside is made see-through for the writing, then put back
      const inside = evCropTest(), v = new THREE.Vector3();
      for (const { ps, W } of evSplatLayers()) {
        const arr = ps.packedArray, idx = new Uint32Array(ps.numSplats), was = new Uint32Array(ps.numSplats); let k = 0;
        ps.forEachSplat((i, c) => { if (!(arr[i * 4] >>> 24)) return; v.copy(c).applyMatrix4(W); if (!inside(v.x, v.y, v.z)) { idx[k] = i; was[k++] = arr[i * 4]; arr[i * 4] &= 0x00ffffff; } });
        undo.push({ arr, idx, was, k });
      }
    }
    const bytes = ply ? await scanPly() : await scanBytes(), name = (splatName.replace(/\.[^.]+$/, "") || "scan") + (crop ? "-cropped" : "-edited") + (ply ? ".ply" : ".spz");
    out = { name, bytes };
    if (!opts.quiet) { saveBytes(bytes, name, "application/octet-stream"); if (!elev.on) updateHud(`Saved ${name} (${((bytes.size ?? bytes.length) / 1048576).toFixed(1)} MB).`); }
  } catch (e) { console.warn("save scan failed", e); if (!opts.quiet) alert("Could not save the scan: " + e.message); }
  finally { for (const u of undo) for (let j = 0; j < u.k; j++) u.arr[u.idx[j] * 4] = u.was[j]; busy(); evPump(); }
  return out;
}
$("evSplatBtn").onclick = () => { $("evExport").classList.add("hidden"); $("evSplat").classList.remove("hidden"); evSplatDialog(); };
$("evSplatWhat").onchange = evSplatDialog; $("evSplatAs").onchange = evSplatDialog;
$("evSplatCancel").onclick = () => $("evSplat").classList.add("hidden");
$("evSplatGo").onclick = () => evSaveSplat($("evSplatWhat").value === "crop");
$("evCancel").onclick = () => $("evExport").classList.add("hidden");
$("evScale").oninput = (e) => { const v = +e.target.value; if (v > 0) { elev.scale = v; evDialog(); } };
$("evDpi").oninput = (e) => { const v = +e.target.value; if (v > 0) { elev.dpi = v; evDialog(); } };
$("evHpx").oninput = (e) => { const v = +e.target.value; if (v > 0) { elev.dpi = v * 0.0254 * elev.scale / (elev.top - elev.bot); evDialog(); } };   // a height in pixels fixes the resolution
$("evBg").onchange = (e) => (elev.bg = e.target.value); $("evAs").onchange = (e) => (elev.as = e.target.value);
$("evGo").onclick = () => evExport();

const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
// A PNG with its resolution written in (a "pHYs" note straight after the header), so programs open it at true size.
function pngWithDpi(png, dpi) {
  const ppm = Math.round(dpi / 0.0254), chunk = new Uint8Array(21), v = new DataView(chunk.buffer);
  v.setUint32(0, 9); chunk.set([112, 72, 89, 115], 4); v.setUint32(8, ppm); v.setUint32(12, ppm); chunk[16] = 1;
  let c = 0xffffffff; for (let i = 4; i < 17; i++) c = crcTable[(c ^ chunk[i]) & 255] ^ (c >>> 8); v.setUint32(17, (c ^ 0xffffffff) >>> 0);
  const out = new Uint8Array(png.length + 21); out.set(png.subarray(0, 33)); out.set(chunk, 33); out.set(png.subarray(33), 54); return out;
}
function saveBytes(bytes, name, type) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(bytes instanceof Blob ? bytes : new Blob([bytes], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
// Draw every crop (every piece of it) at full detail and save them. Returns what was made: name, width, height
// (and, when asked to keep quiet instead of saving, the bytes).
async function evExport(opts = {}) {
  const z = evSizes(), base = (splatName.replace(/\.[^.]+$/, "") || "site"), files = [];
  if (z.big > evMaxPx()) return files;
  $("evExport").classList.add("hidden"); elev.gen++;
  busy("Drawing the elevations…", true);
  while (evBusy) await new Promise((r) => setTimeout(r, 30));
  const lodWas = splat?.enableLod, mpr = spark.maxPixelRadius, clipWas = spark.clipXY, bgWas = scene.background;
  // one sun and shadow set-up for everything, so shadows are the same from piece to piece
  const span = Math.max(...elev.l.map(Math.abs), ...elev.r.map(Math.abs), Math.abs(elev.top), Math.abs(elev.bot), 2);
  let zip = null, parts = [], zipDone = null;
  try {
    if (!opts.quiet && elev.as === "zip") {                   // written piece by piece, so a long run does not pile up in memory
      const { Zip, ZipPassThrough } = await import("three/addons/libs/fflate.module.js");
      zipDone = new Promise((res, rej) => { zip = new Zip((err, chunk, final) => { if (err) return rej(err); parts.push(new Blob([chunk])); if (final) res(); }); });
      zip.put = (name, bytes) => { const f = new ZipPassThrough(name); zip.add(f); f.push(bytes, true); };
    }
    if (splat && splat.enableLod) splat.enableLod = false;    // every splat, not the thinned copy
    spark.maxPixelRadius = mpr * Math.max(1, z.ppm * elev.mpp / fullPR);   // (Spark caps a splat's size in pixels)
    let made = 0;
    for (let i = 0; i < 4; i++) {
      const x = z.v[i], W = x.tw, H = x.th, n = x.nx * x.ny, digits = (k) => String(k).length;
      // Spark leaves out splats whose middle is well outside the picture. A big splat just outside one piece still
      // reaches into it, so for pieces that margin is widened to the largest a splat can be drawn.
      spark.clipXY = Math.max(clipWas, 1 + 2.2 * spark.maxPixelRadius / Math.min(W, H));
      const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
      const ctx = cv.getContext("2d", { willReadFrequently: elev.bg === "clear" });
      for (let ty = 0; ty < x.ny; ty++) for (let tx = 0; tx < x.nx; tx++) {
        made++; $("busyText").textContent = `Drawing ${EV[i].name}${n > 1 ? `, piece ${ty * x.nx + tx + 1} of ${n}` : ""} (picture ${made} of ${z.files})…`;
        // this piece's strip of the shared pixel grid, in metres from the centre
        const l = elev.l[i] + tx * W / z.ppm, t = elev.top - ty * H / z.ppm;
        evAim(i, l, l + W / z.ppm, t - H / z.ppm, t);
        scene.background = elev.bg === "scene" ? evKeep.bg : new THREE.Color(0xffffff);
        await evShoot(W, H, null, true, span); ctx.clearRect(0, 0, W, H); ctx.drawImage(renderer.domElement, 0, 0);
        if (elev.bg === "clear") {
          // See-through background: the same picture on white and on black. Where the two differ, the background
          // shows through by that much; the black one, divided by how solid each pixel is, is the colour.
          const onWhite = ctx.getImageData(0, 0, W, H).data;
          scene.background = new THREE.Color(0x000000); renderer.render(scene, evCam); ctx.clearRect(0, 0, W, H); ctx.drawImage(renderer.domElement, 0, 0);
          const im = ctx.getImageData(0, 0, W, H), d = im.data;
          for (let k = 0; k < d.length; k += 4) {
            const a = Math.max(0, Math.min(1, 1 - (onWhite[k] - d[k] + onWhite[k + 1] - d[k + 1] + onWhite[k + 2] - d[k + 2]) / 765));
            if (a > 0.002) { d[k] = Math.min(255, d[k] / a); d[k + 1] = Math.min(255, d[k + 1] / a); d[k + 2] = Math.min(255, d[k + 2] / a); }
            d[k + 3] = Math.round(a * 255);
          }
          ctx.putImageData(im, 0, 0);
        }
        const blob = await new Promise((r) => cv.toBlob(r, "image/png")), bytes = pngWithDpi(new Uint8Array(await blob.arrayBuffer()), elev.dpi);
        const name = `${base}-${EV[i].name}` + (x.nx > 1 ? `-x${String(tx + 1).padStart(digits(x.nx), "0")}of${x.nx}` : "") + (x.ny > 1 ? `-y${String(ty + 1).padStart(digits(x.ny), "0")}of${x.ny}` : "") + `-1to${elev.scale}.png`;
        files.push({ name, width: W, height: H, elev: i, tx, ty, bytes: opts.quiet ? bytes : undefined });
        if (zip) zip.put(name, bytes); else if (!opts.quiet) { saveBytes(bytes, name, "image/png"); await new Promise((r) => setTimeout(r, 350)); }
      }
    }
    if (zip) { zip.end(); await zipDone; saveBytes(new Blob(parts, { type: "application/zip" }), `${base}-elevations-1to${elev.scale}.zip`); }
  } catch (e) { console.warn("elevation export failed", e); setTimeout(() => alert("Could not export the elevations: " + (e.message || e)), 50); }
  finally {
    if (splat && lodWas != null) splat.enableLod = lodWas; spark.maxPixelRadius = mpr; spark.clipXY = clipWas; scene.background = elev.on ? new THREE.Color(0xffffff) : bgWas;
    busy(); if (elev.on) evTouch();
  }
  return files;
}

// ---------- Plan and ceiling ----------
// Two panels side by side, drawn with the same still-picture machinery as the elevations. The plan looks straight
// down from its camera's height: everything below the cut is drawn, so dropping the camera slices the scan lower,
// the way a floor plan is cut at head height. The ceiling looks straight up from its own height: everything above
// it is drawn. The ceiling's picture is mirrored left to right, so both panels keep one orientation - the scan's
// -z at the top, +x to the right - and what stands on one side in the plan stands on the same side in the ceiling.
const plan = { on: false, set: false, c: new THREE.Vector3(), mpp: 0.02,
  h: [3, 2.4],                                     // each camera's height above the ground (m): the plan looks down from h[0], the ceiling up from h[1]
  l: [-5, -5], r: [5, 5], t: [3, 3], b: [-3, -3],   // each panel's crop, in metres from the centre, along screen-right and screen-up
  mass: true, tidy: 2, scale: 100, dpi: 150, gen: 0, hover: 0 };
const PL = [
  { name: "plan", col: "#1f6feb", down: true },
  { name: "ceiling", col: "#8b3fd9", down: false },
];
const PL_R = new THREE.Vector3(1, 0, 0), PL_U = new THREE.Vector3(0, 0, -1);   // screen-right and screen-up in the scan, the same for both panels
const plPanels = [], plDirty = new Set();
let plBusy = false, plKeep = null;
PL.forEach((v, i) => {
  const box = document.createElement("div"); box.className = "ev";
  box.innerHTML = `<canvas></canvas><div class="evCrop"><i class="t" title="Drag: top of this crop"></i><i class="b" title="Drag: bottom of this crop"></i><i class="l" title="Drag: left edge of this crop"></i><i class="r" title="Drag: right edge of this crop"></i></div>
    <span class="evDim"></span>
    <div class="evLabel" style="border-left:4px solid ${v.col}">${v.name}</div>
    <div class="evCut"><button class="btn" data-h="-1" title="Drop the camera a step (Shift: 1 m): the ${v.name} cuts lower, showing everything ${v.down ? "below a lower plane" : "above a lower plane"}">▼ Drop</button><input type="number" step="0.25" title="The camera's height above the ground, in metres. The ${v.name} shows everything ${v.down ? "below" : "above"} it."><span>m</span><button class="btn" data-h="1" title="Lift the camera a step (Shift: 1 m): the ${v.name} cuts higher, showing everything ${v.down ? "below a higher plane" : "above a higher plane"}">Lift ▲</button></div>`;
  $("plGrid").appendChild(box);
  const p = { box, canvas: box.querySelector("canvas"), crop: box.querySelector(".evCrop"), dim: box.querySelector(".evDim"), hIn: box.querySelector(".evCut input"), shot: null };
  p.ctx = p.canvas.getContext("2d"); plPanels.push(p);
  box.addEventListener("pointerenter", () => (plan.hover = i));
  box.addEventListener("pointerleave", () => { if (plan.hover === i) plan.hover = 0; });
  box.addEventListener("wheel", (e) => { e.preventDefault(); plan.mpp = Math.min(2, Math.max(0.0005, plan.mpp * Math.pow(1.0015, e.deltaY))); plTouch(); }, { passive: false });
  // the crop frame's edges (the crop is an overlay: it sets what an export saves, not what the panel draws)
  p.crop.addEventListener("pointerdown", (e) => {
    const edge = e.target.tagName === "I" ? e.target.className : ""; if (!edge) return;
    e.stopPropagation(); e.preventDefault(); const h = e.target; h.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const r = box.getBoundingClientRect(), x = (ev.clientX - r.left - r.width / 2) * plan.mpp, y = (r.height / 2 - (ev.clientY - r.top)) * plan.mpp, min = 24 * plan.mpp;
      if (edge === "t") plan.t[i] = Math.max(plan.b[i] + min, y); if (edge === "b") plan.b[i] = Math.min(plan.t[i] - min, y);
      if (edge === "l") plan.l[i] = Math.min(plan.r[i] - min, x); if (edge === "r") plan.r[i] = Math.max(plan.l[i] + min, x);
      plLayout();
    };
    const up = () => { h.removeEventListener("pointermove", move); h.removeEventListener("pointerup", up); };
    h.addEventListener("pointermove", move); h.addEventListener("pointerup", up);
  });
  // drag the picture to move the centre both panels look at
  box.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest(".evCut")) return;
    box.setPointerCapture(e.pointerId); let last = [e.clientX, e.clientY];
    const move = (ev) => { const dx = (ev.clientX - last[0]) * plan.mpp, dy = (ev.clientY - last[1]) * plan.mpp; last = [ev.clientX, ev.clientY];
      plan.c.addScaledVector(PL_R, -dx).addScaledVector(PL_U, dy); plTouch(); };
    const up = () => { box.removeEventListener("pointermove", move); box.removeEventListener("pointerup", up); };
    box.addEventListener("pointermove", move); box.addEventListener("pointerup", up);
  });
  box.querySelectorAll("[data-h]").forEach((b) => (b.onclick = (e) => { plan.h[i] = Math.max(0, plan.h[i] + +b.dataset.h * (e.shiftKey ? 1 : 0.25)); plTouch([i]); }));
  p.hIn.onchange = () => { plan.h[i] = Math.max(0, +p.hIn.value || 0); plTouch([i]); };
});
// Point the camera for panel i at the centre: the plan stands at its height looking down, the ceiling at its own
// looking up. l, r, b, t are in metres from the centre, in the panel's displayed orientation; the ceiling's camera
// sees its left and right the other way round, because its picture is mirrored to keep the plan's orientation.
function plAim(i, l, r, b, t) {
  evCam.position.set(plan.c.x, groundY + plan.h[i], plan.c.z);
  evCam.up.copy(PL_U);
  evCam.lookAt(plan.c.x, evCam.position.y + (PL[i].down ? -1 : 1), plan.c.z);
  Object.assign(evCam, PL[i].down ? { left: l, right: r } : { left: -r, right: -l }, { bottom: b, top: t, near: 0.001, far: 1e5, zoom: 1 });
  evCam.updateProjectionMatrix(); evCam.updateMatrixWorld(true);
}
// Copy the drawing surface into a canvas, mirrored for the ceiling so it keeps the plan's orientation.
function plDraw(ctx, i, W, H) {
  ctx.save();
  if (!PL[i].down) { ctx.translate(W, 0); ctx.scale(-1, 1); }
  ctx.drawImage(renderer.domElement, 0, 0, W, H);
  ctx.restore();
}
// The crop frames and read-outs, from the numbers.
function plLayout() {
  plPanels.forEach((p, i) => {
    const pw = p.box.clientWidth, ph = p.box.clientHeight, m = plan.mpp;
    const x0 = pw / 2 + plan.l[i] / m, x1 = pw / 2 + plan.r[i] / m, y0 = ph / 2 - plan.t[i] / m, y1 = ph / 2 - plan.b[i] / m;
    Object.assign(p.crop.style, { left: x0 + "px", top: y0 + "px", width: x1 - x0 + "px", height: y1 - y0 + "px" });
    p.dim.textContent = `${(plan.r[i] - plan.l[i]).toFixed(2)} × ${(plan.t[i] - plan.b[i]).toFixed(2)} m`;
    if (document.activeElement !== p.hIn) p.hIn.value = +plan.h[i].toFixed(2);
  });
  $("plMass").checked = plan.mass; $("plTidy").value = plan.tidy;
  if (!$("plExport").classList.contains("hidden")) plDialog();
}
// Something changed: redraw these panels (both unless told). Until each is redrawn, its last picture is slid and
// scaled to where it now belongs, so zooming and panning answer at once.
function plTouch(which) {
  plan.gen++; (which ?? [0, 1]).forEach((i) => plDirty.add(i));
  plLayout();
  plPanels.forEach((p, i) => {
    p.box.classList.toggle("stale", plDirty.has(i));
    const sh = p.shot; if (!sh || !plDirty.has(i)) return;
    const pw = p.canvas.width, ph = p.canvas.height, k = sh.mpp / plan.mpp, px = pw / Math.max(1, p.box.clientWidth) / plan.mpp;
    const d = sh.c.clone().sub(plan.c), w = sh.img.width * k, h = sh.img.height * k;
    p.ctx.fillStyle = "#fff"; p.ctx.fillRect(0, 0, pw, ph);
    p.ctx.drawImage(sh.img, pw / 2 + d.dot(PL_R) * px - w / 2, ph / 2 - d.dot(PL_U) * px - h / 2, w, h);
  });
  plPump();
}
async function plPump() {
  if (plBusy || !plan.on) return; plBusy = true;
  try {
    while (plan.on && !job.on) {
      if (!plDirty.size) break;
      const g = plan.gen; await new Promise((r) => setTimeout(r, 60));
      if (g !== plan.gen || !plan.on || job.on) continue;    // still being changed: wait for it to stop
      const off = () => g !== plan.gen || !plan.on; if (!plDirty.size) break;
      const i = plDirty.has(plan.hover) ? plan.hover : [...plDirty][0];
      const p = plPanels[i], pw = p.box.clientWidth, ph = p.box.clientHeight, W = Math.max(2, Math.round(pw * fullPR)), H = Math.max(2, Math.round(ph * fullPR)), m = plan.mpp;
      plAim(i, -pw / 2 * m, pw / 2 * m, -ph / 2 * m, ph / 2 * m);
      if (!(await evShoot(W, H, off, false, undefined, plan.c))) continue;
      if (p.canvas.width !== W || p.canvas.height !== H) { p.canvas.width = W; p.canvas.height = H; }
      plDraw(p.ctx, i, W, H);
      const img = p.shot?.img ?? document.createElement("canvas"); img.width = W; img.height = H;
      plDraw(img.getContext("2d"), i, W, H);
      p.shot = { c: plan.c.clone(), mpp: m, img };
      plDirty.delete(i); p.box.classList.remove("stale");
    }
  } finally { plBusy = false; }
}
// First time: fit the scan. The centre is the middle of it in plan and the crop a little clear of its edges; the
// plan's camera starts just above its highest splats, so everything shows, and the ceiling's halfway up, so the
// top half shows. Both are there to be lifted and dropped.
function plFit() {
  const sb = evScanBox(), pw = plPanels[0].box.clientWidth || 500, ph = plPanels[0].box.clientHeight || 300;
  if (!sb) { plan.c.set(controls.target.x, groundY, controls.target.z); return; }
  const b = sb.inner;
  plan.c.set((b.x0 + b.x1) / 2, groundY, (b.z0 + b.z1) / 2);
  const w = Math.max(0.5, b.x1 - b.x0), d = Math.max(0.5, b.z1 - b.z0);
  plan.mpp = Math.max(w / (pw * 0.86), d / (ph * 0.86), 0.0005);
  for (let i = 0; i < 2; i++) { plan.l[i] = -w / 2 - 0.5; plan.r[i] = w / 2 + 0.5; plan.b[i] = -d / 2 - 0.5; plan.t[i] = d / 2 + 0.5; }
  const ys = []; for (let k = 1; k < sb.pts.length; k += 3) ys.push(sb.pts[k]);
  ys.sort((a, c) => a - c);
  const hi = ys.length > 10 ? evPc(ys, 0.999) : groundY + 3;
  plan.h[0] = Math.max(0.5, hi - groundY + 0.5);
  plan.h[1] = Math.max(0.3, (hi - groundY) / 2);
}
function plOpen() {
  if (plan.on) return;
  if (elev.on) evClose();
  setOriginal(false);   // the plan draws the scan as it stands
  plan.on = true; document.body.classList.add("plan"); $("planView").classList.remove("hidden"); $("bPlan").classList.add("on");
  if (mode !== "select") setMode("select", true);
  if (selected != null) select(null);
  if (!plan.set) { plFit(); plan.set = true; }
  const hide = [grid, guides, markers, removeGroup, partGlow];
  plKeep = { vis: [...hide, massGroup, modelGroup].map((o) => [o, o.visible]), bg: scene.background, radial: spark.sortRadial };
  hide.forEach((o) => (o.visible = false)); massGroup.visible = modelGroup.visible = plan.mass;
  scene.background = new THREE.Color(0xffffff); spark.sortRadial = false;
  speed.exporting = true; syncCuts();                        // (no faint "waiting to be removed" zones in a plan)
  evTidy(); shStraight.on = true;
  plTouch();
}
function plClose() {
  if (!plan.on) return;
  $("plExport").classList.add("hidden");
  plan.on = false; plan.gen++; plDirty.clear(); document.body.classList.remove("plan"); $("planView").classList.add("hidden"); $("bPlan").classList.remove("on");
  evTidy(); shStraight.on = false;                           // (the floaters come back, and the colour as seen from the camera)
  for (const [o, v] of plKeep.vis) o.visible = v; scene.background = plKeep.bg; spark.sortRadial = plKeep.radial;
  speed.exporting = false; syncCuts();
  renderer.setPixelRatio(fullPR); speed.pr = fullPR; resize(); spark.sortedCenter.set(1e9, 1e9, 1e9);
}
function plKey(e) {
  if (e.key === "Escape") { if (!$("plExport").classList.contains("hidden")) $("plExport").classList.add("hidden"); else plClose(); }
  else return; e.preventDefault();
}
$("bPlan").onclick = () => (plan.on ? plClose() : plOpen());
$("plDone").onclick = plClose;
$("plMass").onchange = (e) => { plan.mass = e.target.checked; massGroup.visible = modelGroup.visible = plan.mass; plTouch(); };
$("plTidy").onchange = (e) => { plan.tidy = +e.target.value; evTidy(); plTouch(); };
// Export: a drawing scale and a resolution turn each panel's crop, which is in metres, into pixels. The files carry
// their resolution, so they place at true scale.
function plSizes() {
  const ppm = plan.dpi / 0.0254 / plan.scale;
  const v = PL.map((e, i) => ({ w: Math.max(1, Math.round((plan.r[i] - plan.l[i]) * ppm)), h: Math.max(1, Math.round((plan.t[i] - plan.b[i]) * ppm)) }));
  return { ppm, v, big: Math.max(...v.map((x) => Math.max(x.w, x.h))) };
}
function plDialog() {
  const z = plSizes(), max = evMaxPx();
  for (const [id, v] of [["plScale", plan.scale], ["plDpi", Math.round(plan.dpi * 10) / 10]]) if (document.activeElement !== $(id)) $(id).value = v;
  $("plList").innerHTML = PL.map((e, i) => { const x = z.v[i], wm = plan.r[i] - plan.l[i], hm = plan.t[i] - plan.b[i];
    return `<div><span>${e.name}</span><b>${x.w.toLocaleString()} × ${x.h.toLocaleString()} px</b><i>${wm.toFixed(2)} × ${hm.toFixed(2)} m · ${(wm / plan.scale * 1000).toFixed(0)} × ${(hm / plan.scale * 1000).toFixed(0)} mm on paper · camera at ${plan.h[i].toFixed(2)} m</i></div>`; }).join("");
  $("plWarn").textContent = z.big > max ? `Too large for this graphics card (${max.toLocaleString()} px a side at most): lower the resolution, use a smaller scale, or tighten the crop.` : "";
  $("plGo").disabled = z.big > max;
}
$("plExportBtn").onclick = () => { $("plExport").classList.remove("hidden"); plDialog(); };
$("plCancel").onclick = () => $("plExport").classList.add("hidden");
$("plScale").oninput = (e) => { const v = +e.target.value; if (v > 0) { plan.scale = v; plDialog(); } };
$("plDpi").oninput = (e) => { const v = +e.target.value; if (v > 0) { plan.dpi = v; plDialog(); } };
$("plGo").onclick = () => plExport();
async function plExport(opts = {}) {
  const z = plSizes(), base = (splatName.replace(/\.[^.]+$/, "") || "site"), files = [];
  if (z.big > evMaxPx()) return files;
  $("plExport").classList.add("hidden"); plan.gen++;
  busy("Drawing the plan and ceiling…", true);
  while (plBusy) await new Promise((r) => setTimeout(r, 30));
  const lodWas = splat?.enableLod, mpr = spark.maxPixelRadius;
  try {
    if (splat && splat.enableLod) splat.enableLod = false;    // every splat, not the thinned copy
    spark.maxPixelRadius = mpr * Math.max(1, z.ppm * plan.mpp / fullPR);   // (Spark caps a splat's size in pixels)
    for (let i = 0; i < 2; i++) {
      const W = z.v[i].w, H = z.v[i].h;
      $("busyText").textContent = `Drawing the ${PL[i].name}…`;
      plAim(i, plan.l[i], plan.r[i], plan.b[i], plan.t[i]);
      const span = Math.max(Math.abs(plan.l[i]), Math.abs(plan.r[i]), Math.abs(plan.t[i]), Math.abs(plan.b[i]), 2);
      if (!(await evShoot(W, H, null, true, span, plan.c))) continue;
      const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
      plDraw(cv.getContext("2d"), i, W, H);
      const blob = await new Promise((r) => cv.toBlob(r, "image/png")), bytes = pngWithDpi(new Uint8Array(await blob.arrayBuffer()), plan.dpi);
      const name = `${base}-${PL[i].name}-1to${plan.scale}.png`;
      files.push({ name, width: W, height: H, bytes: opts.quiet ? bytes : undefined });
      if (!opts.quiet) { saveBytes(bytes, name, "image/png"); await new Promise((r) => setTimeout(r, 350)); }
    }
  } catch (e) { console.warn("plan export failed", e); setTimeout(() => alert("Could not export the plan: " + (e.message || e)), 50); }
  finally {
    if (splat && lodWas != null) splat.enableLod = lodWas; spark.maxPixelRadius = mpr;
    busy(); if (plan.on) plTouch();
  }
  return files;
}
// In the project file: where the plan and ceiling were left.
const plState = () => (plan.set ? { c: plan.c.toArray(), mpp: plan.mpp, h: plan.h, l: plan.l, r: plan.r, t: plan.t, b: plan.b, mass: plan.mass, tidy: plan.tidy, scale: plan.scale, dpi: plan.dpi } : undefined);
function plApply(d) {
  if (!d) return;
  plan.c.fromArray(d.c); for (const k of ["mpp", "mass", "tidy", "scale", "dpi"]) if (d[k] != null) plan[k] = d[k];
  for (const k of ["h", "l", "r", "t", "b"]) if (d[k]) plan[k] = [...d[k]];
  plan.set = true;
  if (plan.on) { evTidy(); plTouch(); }
}

// ---------- Save the scan as edited ----------
// One .spz file holding the scan as it now stands: removed parts left out, bulges and flattening as edited, healed
// patches and clone-brush strokes added in. It is written the way it sits here (level, to scale, ground at zero,
// y up), so it opens the same way in other viewers and here. Spark writes the file and its converter turns and
// scales the splats and joins the layers - but it leaves the view-dependent colour (spherical harmonics) pointing
// the old way, so that is turned here first.

// The colour of a splat seen from direction d is a sum of stored values times these functions of d (three levels,
// exactly as Spark's shader has them). Turning the scan means finding new values that give the same colour for the
// turned direction: for each level that is one small matrix, found here by fitting over a spread of directions.
const SH_LEVELS = [
  { name: "sh1", words: 2, bits: 7, f: (x, y, z) => [-0.4886025 * y, 0.4886025 * z, -0.4886025 * x] },
  { name: "sh2", words: 4, bits: 8, f: (x, y, z) => [1.0925484 * x * y, -1.0925484 * y * z, 0.3153915 * (2 * z * z - x * x - y * y), -1.0925484 * x * z, 0.5462742 * (x * x - y * y)] },
  { name: "sh3", words: 4, bits: 6, f: (x, y, z) => { const xx = x * x, yy = y * y, zz = z * z;
      return [-0.5900436 * y * (3 * xx - yy), 2.8906114 * x * y * z, -0.4570458 * y * (4 * zz - xx - yy), 0.3731763 * z * (2 * zz - 3 * xx - 3 * yy), -0.4570458 * x * (4 * zz - xx - yy), 1.4453057 * z * (xx - yy), -0.5900436 * x * (xx - 3 * yy)]; } },
];
function shTurnMatrix(level, quat) {
  const n = level.f(0, 0, 1).length, back = quat.clone().invert(), d = new THREE.Vector3();
  const A = Array.from({ length: n }, () => new Float64Array(2 * n));     // [ BtB | BtB' ], solved in place
  const N = 96;
  for (let i = 0; i < N; i++) {                              // an even spread of directions
    const y = 1 - 2 * (i + 0.5) / N, r = Math.sqrt(1 - y * y), a = i * 2.399963229728653;
    d.set(Math.cos(a) * r, y, Math.sin(a) * r);
    const now = level.f(d.x, d.y, d.z); d.applyQuaternion(back);
    const was = level.f(d.x, d.y, d.z);
    for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) { A[j][k] += now[j] * now[k]; A[j][n + k] += now[j] * was[k]; }
  }
  for (let c = 0; c < n; c++) {                              // Gauss-Jordan
    let best = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[best][c])) best = r;
    [A[c], A[best]] = [A[best], A[c]];
    const pv = A[c][c]; for (let k = 0; k < 2 * n; k++) A[c][k] /= pv;
    for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c]; if (f) for (let k = 0; k < 2 * n; k++) A[r][k] -= f * A[c][k]; }
  }
  return A.map((row) => Array.from(row.subarray(n)));        // new values = this matrix x old values
}
// A copy of one level's packed values for the whole scan, turned by quat. The values are small signed whole numbers
// packed side by side (red, green, blue for the first function, then the second...), so they are turned as they are.
async function shTurned(src, count, level, quat) {
  const D = shTurnMatrix(level, quat), n = D.length, { words, bits } = level;
  const out = new Uint32Array(src.length), top = (1 << (bits - 1)) - 1, mask = (1 << bits) - 1, size = 1 << bits;
  const v = new Float64Array(n * 3);
  for (let i = 0; i < count; i++) {
    const base = i * words;
    for (let k = 0; k < n * 3; k++) {
      const b = k * bits, w = b >>> 5, off = b & 31;
      let x = src[base + w] >>> off; if (off + bits > 32) x |= src[base + w + 1] << (32 - off);
      x &= mask; v[k] = x > top ? x - size : x;
    }
    for (let j = 0; j < n; j++) for (let c = 0; c < 3; c++) {
      let t = 0; const row = D[j]; for (let m = 0; m < n; m++) t += row[m] * v[m * 3 + c];
      const x = Math.round(Math.max(-top, Math.min(top, t))) & mask;
      const b = (j * 3 + c) * bits, w = b >>> 5, off = b & 31;
      out[base + w] |= (x << off) >>> 0;
      if (off + bits > 32) out[base + w + 1] |= x >>> (32 - off);
    }
    if ((i & 16383) === 0) await breathe();
  }
  return out;
}
async function scanBytes() {
  if (!splat?.packedSplats?.packedArray) throw new Error("Load a scan first.");
  const held = job.hold; job.hold = true;                  // no redrawing while this runs: it would only slow it down
  try { return await scanBytesNow(); } finally { job.hold = held; }
}
async function scanBytesNow() {
  splat.updateMatrixWorld(true);
  let main = splat.packedSplats;
  const turn = splat.quaternion, turnedAtAll = Math.abs(turn.w) < 0.9999999;
  if (turnedAtAll && SH_LEVELS.some((l) => main.extra?.[l.name])) {
    const extra = { ...main.extra };
    for (const l of SH_LEVELS) if (extra[l.name]) extra[l.name] = await shTurned(extra[l.name], main.numSplats, l, turn);
    main = Object.create(main, { extra: { value: extra } });   // the same scan, with the turned colour values swapped in
  }
  const layers = [{ ps: main, transform: { translate: splat.position.toArray(), quaternion: turn.toArray(), scale: splat.scale.x } }];
  for (const m of [...healMeshes.values(), paintMesh]) if (m?.packedSplats?.numSplats) layers.push({ ps: m.packedSplats });   // already in place
  const inputs = [];
  for (const l of layers) {
    const { fileBytes } = await writeSpz(l.ps, { maxSh: 3 });
    inputs.push({ fileBytes, fileType: "spz", transform: l.transform });
    await new Promise((r) => setTimeout(r, 0));             // let the page breathe between the big steps
  }
  // (anything fully transparent is a removed splat: leave it out)
  const out = await transcodeSpz({ inputs, maxSh: 3, opacityThreshold: 0.002 });
  return out.fileBytes;
}
// The same scan as a .ply file: the plain, uncompressed format that Gaussian-splat programs were first written round
// and nearly all of them read. It is written the way trained scans come - y pointing down - so it opens the right way
// up elsewhere (and here), with the view-dependent colour turned to match. Position, size, turn, opacity and colour
// go in as plain numbers, 4 bytes each, which is why the file is several times the size of the .spz.
function scanPlyPlan() {
  const meshes = [splat, ...healMeshes.values(), paintMesh].filter((m) => m?.packedSplats?.numSplats && m.packedSplats.packedArray);
  const levels = SH_LEVELS.filter((l, i) => SH_LEVELS.slice(0, i + 1).every((k) => splat.packedSplats.extra?.[k.name]));
  const nsh = levels.reduce((a, l) => a + l.f(0, 0, 1).length, 0), stride = 17 + 3 * nsh;
  let count = 0; for (const m of meshes) { const a = m.packedSplats.packedArray, n = m.packedSplats.numSplats; for (let i = 0; i < n; i++) if (a[i * 4] >>> 24) count++; }
  return { meshes, levels, nsh, stride, count, bytes: count * stride * 4 };
}
async function scanPly() {
  if (!splat?.packedSplats?.packedArray) throw new Error("Load a scan first.");
  const held = job.hold; job.hold = true;
  try {
    const { meshes, levels, nsh, stride, count } = scanPlyPlan();
    const props = ["x", "y", "z", "nx", "ny", "nz", "f_dc_0", "f_dc_1", "f_dc_2", ...Array.from({ length: 3 * nsh }, (_, i) => "f_rest_" + i), "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"];
    const head = `ply\nformat binary_little_endian 1.0\ncomment MassSplat\nelement vertex ${count}\n` + props.map((q) => `property float ${q}\n`).join("") + "end_header\n";
    const parts = [new Blob([head])], CH = 16384, flip = new THREE.Quaternion(1, 0, 0, 0);   // (half a turn about x: y up -> y down)
    let buf = new Float32Array(CH * stride), k = 0;
    const v = new THREE.Vector3(), qt = new THREE.Quaternion(), sv = new Float64Array(21);
    for (const m of meshes) {
      m.updateMatrixWorld(true);
      const ps = m.packedSplats, arr = ps.packedArray, W = m.matrixWorld, size = m.getWorldScale(new THREE.Vector3()).x, Q = flip.clone().multiply(m.getWorldQuaternion(new THREE.Quaternion())), enc = ps.splatEncoding ?? {};
      let at = 0; const sh = levels.map((l) => { const n = l.f(0, 0, 1).length, o = { l, n, at, src: ps.extra?.[l.name], D: shTurnMatrix(l, Q), unit: l.name === "sh1" ? (enc.sh1Max ?? 1) / 63 : l.name === "sh2" ? (enc.sh2Max ?? 1) / 127 : (enc.sh3Max ?? 1) / 31 }; at += n; return o; });
      ps.forEachSplat((i, c, sc, q, op, col) => {
        if (!(arr[i * 4] >>> 24)) return;                     // (removed, erased or a hidden floater)
        const o = k * stride; v.copy(c).applyMatrix4(W); qt.copy(Q).multiply(q).normalize();
        buf[o] = v.x; buf[o + 1] = -v.y; buf[o + 2] = -v.z;
        buf[o + 6] = (col.r - 0.5) / 0.28209479; buf[o + 7] = (col.g - 0.5) / 0.28209479; buf[o + 8] = (col.b - 0.5) / 0.28209479;
        for (const h of sh) {
          if (!h.src) continue;                               // (a patch without it: left at nought)
          const { words, bits } = h.l, base = i * words, top = (1 << (bits - 1)) - 1, mask = (1 << bits) - 1, full = 1 << bits;
          for (let j = 0; j < h.n * 3; j++) { const b = j * bits, w = b >>> 5, off = b & 31; let x = h.src[base + w] >>> off; if (off + bits > 32) x |= h.src[base + w + 1] << (32 - off); x &= mask; sv[j] = x > top ? x - full : x; }
          for (let j = 0; j < h.n; j++) { const row = h.D[j]; for (let ch = 0; ch < 3; ch++) { let t = 0; for (let n = 0; n < h.n; n++) t += row[n] * sv[n * 3 + ch]; buf[o + 9 + ch * nsh + h.at + j] = t * h.unit; } }
        }
        const p = o + 9 + 3 * nsh, a = Math.min(0.9999, Math.max(0.0001, op));
        buf[p] = Math.log(a / (1 - a));
        buf[p + 1] = Math.log(Math.max(1e-7, sc.x * size)); buf[p + 2] = Math.log(Math.max(1e-7, sc.y * size)); buf[p + 3] = Math.log(Math.max(1e-7, sc.z * size));
        buf[p + 4] = qt.w; buf[p + 5] = qt.x; buf[p + 6] = qt.y; buf[p + 7] = qt.z;
        if (++k === CH) { parts.push(new Blob([buf])); buf = new Float32Array(CH * stride); k = 0; }   // (handed over piece by piece, so it does not pile up in memory)
      });
      await new Promise((r) => setTimeout(r, 0));
    }
    if (k) parts.push(new Blob([buf.subarray(0, k * stride)]));
    return new Blob(parts, { type: "application/octet-stream" });
  } finally { job.hold = held; }
}
$("bSplatOut").onclick = () => {
  if (!splat) { updateHud("Load a scan first."); return; }
  $("evSplat").classList.remove("hidden"); evSplatDialog();
};

// ---------- Sun, ground shadow layer, site reflections ----------
const shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ opacity: 0.38, depthWrite: false }));
shadowCatcher.receiveShadow = true; shadowCatcher.renderOrder = 10; scene.add(shadowCatcher);   // drawn after the splats so they don't cover it
const sunAt = new THREE.Vector3();
function placeSun(ct = controls.target, far = camera.position.distanceTo(controls.target)) {
  const az = THREE.MathUtils.degToRad(+$("sunAz").value), el = THREE.MathUtils.degToRad(+$("sunEl").value);
  // The shadow camera is stepped, not slid: it follows the orbit centre on a coarse grid and changes size in steps
  // of a quarter. Every time it changes, the shadows are redrawn and Spark goes through every splat of the scan
  // again; sliding it with every frame of a zoom or pan made those slow on a big scan.
  const dist = Math.max(1e-3, far), dq = Math.pow(1.25, Math.ceil(Math.log(dist) / Math.log(1.25)));
  const grid4 = dq / 4, t = sunAt.set(Math.round(ct.x / grid4) * grid4, Math.round(ct.y / grid4) * grid4, Math.round(ct.z / grid4) * grid4);
  const R = Math.max(20, dq * 3);
  // bearing measured from the scan's -z axis, clockwise seen from above
  sun.position.set(t.x + Math.sin(az) * Math.cos(el) * R, t.y + Math.sin(el) * R, t.z - Math.cos(az) * Math.cos(el) * R);
  sun.target.position.copy(t); sun.target.updateMatrixWorld();
  const span = Math.max(4, dq * 1.5), c = sun.shadow.camera;
  c.left = c.bottom = -span; c.right = c.top = span; c.near = 0.1; c.far = R * 2.5; c.updateProjectionMatrix();
  // the tick-box switches the sun's shadows; "Scan casts shadows" decides whether the scan itself throws shadows
  const on = $("sunShadows").checked;
  sun.castShadow = on;
  sun.shadow.intensity = +$("shStrength").value;   // (the overcast scans we test with have soft daylight: 60% sits better than black)
  shadowCatcher.visible = false;   // (shadows now land on the scan itself)
  if (splat && sshadow && splat.castShadow !== $("scanShadows").checked) { splat.castShadow = $("scanShadows").checked; }
  shadowCatcher.position.set(t.x, groundY + 0.003, t.z); shadowCatcher.scale.setScalar(span * 2.5);
}
// reflections of the real site: a 360° capture of the scan from the orbit centre, used by the metals and glass
$("bEnv").onclick = () => {
  // high resolution: a flat mirror face magnifies a small patch of the capture, so a coarse one shows as blobs
  const rt = new THREE.WebGLCubeRenderTarget(1024), cam = new THREE.CubeCamera(0.05, 2000, rt);
  cam.position.copy(controls.target).add(new THREE.Vector3(0, 1.2, 0));
  const hide = [massGroup, modelGroup, removeGroup, grid, guides, markers, shadowCatcher], was = hide.map((o) => o.visible);
  hide.forEach((o) => (o.visible = false));
  // where the scan has no sky (straight up, gaps), reflect a pale overcast sky rather than black
  // (a dome 40 m out: nearer than the capture's own far backdrop, which is often dark, but beyond the site itself)
  const dome = new THREE.Mesh(new THREE.SphereGeometry(40, 32, 16), new THREE.MeshBasicMaterial({ color: 0xd9e0e6, side: THREE.BackSide }));
  dome.position.copy(cam.position); scene.add(dome);
  cam.update(renderer, scene);
  scene.remove(dome); dome.geometry.dispose(); dome.material.dispose();
  hide.forEach((o, i) => (o.visible = was[i]));
  scene.environment = pmrem.fromCubemap(rt.texture).texture; scene.environmentIntensity = 0.4;
  updateHud("· reflections now show the site from the orbit centre");
};

// ---------- Clone brush ----------
// Like Photoshop's clone stamp, on the picked surface: set a source, then paint; each dab copies what the source
// area looks like on screen (at the same offset) onto new splats laid flat on the surface.
const paint = { strokes: [], src: null, offset: null, r: 0.15, stroke: null, last: null, seen: null, t: 0 };
let paintMesh = null;
const brushRing = new THREE.Mesh(new THREE.RingGeometry(0.92, 1, 48),
  new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthTest: false }));
brushRing.renderOrder = 999; brushRing.visible = false; guides.add(brushRing);
const srcMark = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([
  new THREE.Vector3(-1, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 1, 0)]),
  new THREE.LineBasicMaterial({ color: 0xf08a24, depthTest: false }));
srcMark.renderOrder = 999; srcMark.visible = false; guides.add(srcMark);
function workPlane() {
  const n = work.kind === "v" ? retiltDir(work.n).clone() : work.tilt ? retiltDir(UP).clone() : UP.clone();
  const o = work.kind === "v" ? work.o : work.tilt ? work.tilt.pv : new THREE.Vector3(0, level, 0);
  return { n, o };
}
function pickPaint() {
  const { n, o } = workPlane(), p = new THREE.Vector3();
  return ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, o), p) ? p : null;
}
function placeOnPlane(obj, p, size) {
  const { n } = workPlane();
  obj.position.copy(p).addScaledVector(n, 0.004);
  obj.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  obj.scale.setScalar(size);
}
function rebuildPaint() {
  if (paintMesh) { scene.remove(paintMesh); paintMesh.dispose?.(); paintMesh = null; }
  const pk = new PackedSplats(), c = new THREE.Color(), v = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
  let n = 0;
  for (const st of paint.stroke ? [...paint.strokes, paint.stroke] : paint.strokes) {
    q.fromArray(st.q); sc.set(st.s, st.s, st.s * 0.1);
    const a = st.d;
    for (let i = 0; i < a.length; i += 7) { v.set(a[i], a[i + 1], a[i + 2]); c.setRGB(a[i + 3], a[i + 4], a[i + 5]); pk.pushSplat(v, sc, q, a[i + 6], c); n++; }
  }
  if (!n) return;
  paintMesh = new SplatMesh({ packedSplats: pk, editable: false, raycastable: false });
  scene.add(paintMesh);
}
function dab(p) {
  const { n } = workPlane(), st = paint.stroke, r = paint.r, step = Math.max(r / 9, 0.004);
  const u = new THREE.Vector3(Math.abs(n.y) < 0.9 ? 0 : 1, Math.abs(n.y) < 0.9 ? 1 : 0, 0).cross(n).normalize();
  const w = new THREE.Vector3().crossVectors(n, u);
  const count = Math.round(Math.PI * r * r / (step * step));
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * r;
    const t = p.clone().addScaledVector(u, Math.cos(a) * d).addScaledVector(w, Math.sin(a) * d);
    const col = paint.seen(t.clone().add(paint.offset)); if (!col) continue;
    t.addScaledVector(n, 0.015);   // just clear of the scan's own splats, which sit a centimetre or two thick
    st.d.push(+t.x.toFixed(4), +t.y.toFixed(4), +t.z.toFixed(4), +col.r.toFixed(3), +col.g.toFixed(3), +col.b.toFixed(3), +(0.97 * (1 - (d / r) ** 4)).toFixed(2));
  }
}
function cloneDown(e) {
  const p = pickPaint(); if (!p) return;
  if (e.altKey || !paint.src) {
    paint.src = p.clone(); paint.offset = null;
    placeOnPlane(srcMark, p, paint.r * 0.4); srcMark.visible = true;
    updateHud(); return;
  }
  if (!paint.offset) paint.offset = paint.src.clone().sub(p);      // aligned: the offset holds until a new source is set
  controls.enabled = false; el.setPointerCapture(e.pointerId);
  paint.seen = screenSampler();
  const { n } = workPlane();
  paint.stroke = { q: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n).toArray(), s: +(Math.max(paint.r / 9, 0.004) * 1.3).toFixed(4), d: [] };
  paint.last = p; dab(p); rebuildPaint();
}
function cloneMove() {
  const p = pickPaint(); if (!p) { brushRing.visible = false; return; }
  placeOnPlane(brushRing, p, paint.r); brushRing.visible = true;
  if (paint.offset) { placeOnPlane(srcMark, p.clone().add(paint.offset), paint.r * 0.4); srcMark.visible = true; }
  if (paint.stroke && p.distanceTo(paint.last) > paint.r * 0.3) {
    dab(p); paint.last = p;
    const now = performance.now(); if (now - paint.t > 120) { paint.t = now; rebuildPaint(); }
  }
}
function cloneUp(e) {
  if (!paint.stroke) return false;
  if (paint.stroke.d.length) paint.strokes.push(paint.stroke);
  paint.stroke = null; rebuildPaint(); controls.enabled = true; el.releasePointerCapture(e.pointerId);
  updateHud(); return true;
}
function cloneSize(f) { paint.r = THREE.MathUtils.clamp(paint.r * f, 0.01, 3); brushRing.scale.setScalar(paint.r); updateHud(); }

// ---------- Erase ----------
// Deleting Gaussians one at a time, by hand: for the strays no rule catches. The one under the pointer is ringed; a
// click deletes it, and dragging rubs out one after another. It works in the 3D view (the Erase tool) and in the
// Elevations (the Erase button there), on the scan itself - not on healed patches or clone-brush strokes.
// "Under the pointer" is worked out from the scan's own numbers, not the picture: every Gaussian the pointer's line
// of sight passes through is weighed by how solid it is just there (its opacity, falling off from its middle), and
// the nearest one that is plainly visible is taken; if none is, the one that shows most. A deleted Gaussian is made
// fully transparent in the scan's data, as removed parts are, so it casts no shadow and is left out of anything
// saved. Each click or drag can be undone, and the list is kept in the project file.
function eraseCache() {                                     // where every Gaussian is, and how far it reaches
  const ps = splat.packedSplats; splat.updateMatrixWorld(true);
  const key = ps.numSplats + ":" + erase.moved + ":" + splat.matrixWorld.elements.map((x) => x.toFixed(6)).join();
  if (erase.cache?.key === key) return erase.cache;
  const n = ps.numSplats, P = new Float32Array(n * 3), R = new Float32Array(n), W = splat.matrixWorld, size = splat.getWorldScale(new THREE.Vector3()).x, v = new THREE.Vector3();
  ps.forEachSplat((i, c, sc) => { v.copy(c).applyMatrix4(W); P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z; R[i] = Math.max(sc.x, sc.y, sc.z) * size; });
  return (erase.cache = { key, P, R, size, q: splat.getWorldQuaternion(new THREE.Quaternion()) });
}
// The Gaussian a line of sight lands on: from o along d, between t0 and t1 metres along it. rho0 + rhoK x distance
// is the ground a pixel or so covers there, so that a Gaussian smaller than a pixel can still be pointed at.
function erasePick(o, d, t0, t1, rho0, rhoK) {
  if (!splat?.packedSplats?.packedArray) return null;
  const { P, R, size, q: mq } = eraseCache(), ps = splat.packedSplats, arr = ps.packedArray, n = ps.numSplats;
  const ox = o.x, oy = o.y, oz = o.z, dx = d.x, dy = d.y, dz = d.z, near = [];
  for (let i = 0, j = 0; i < n; i++, j += 3) {              // quickly: those whose reach the line passes within
    const vx = P[j] - ox, vy = P[j + 1] - oy, vz = P[j + 2] - oz, t = vx * dx + vy * dy + vz * dz;
    if (t < t0 || t > t1) continue;
    const reach = 3 * (R[i] + rho0 + rhoK * t), p2 = vx * vx + vy * vy + vz * vz - t * t;
    if (p2 > reach * reach || !(arr[i * 4] >>> 24)) continue;
    near.push(i);
  }
  const hits = [], a = new THREE.Vector3(), b = new THREE.Vector3(), q = new THREE.Quaternion(), qi = new THREE.Quaternion();
  for (const i of near) {                                    // properly: how solid each is where the line passes it
    const g = ps.getSplat(i), c = new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
    q.copy(mq).multiply(g.quaternion).normalize(); qi.copy(q).invert();
    a.copy(o).sub(c); const rho = rho0 + rhoK * -a.dot(d), sx = Math.hypot(g.scales.x * size, rho), sy = Math.hypot(g.scales.y * size, rho), sz = Math.hypot(g.scales.z * size, rho);
    a.applyQuaternion(qi); b.copy(d).applyQuaternion(qi); a.x /= sx; a.y /= sy; a.z /= sz; b.x /= sx; b.y /= sy; b.z /= sz;
    const bb = b.dot(b), ab = a.dot(b), w = g.opacity * Math.exp(-(a.dot(a) - ab * ab / bb) / 2);
    if (w >= 0.02) hits.push({ i, w, t: -ab / bb, c, q: q.clone(), s: [g.scales.x * size, g.scales.y * size, g.scales.z * size] });
  }
  if (!hits.length) return null;
  hits.sort((p, r) => p.t - r.t);
  const front = hits.find((h) => h.w >= 0.15); if (front) return front;
  let best = null, top = 0, through = 1; for (const h of hits) { const share = h.w * through; if (share > top) { top = share; best = h; } through *= 1 - h.w; }
  return best;
}
// A Gaussian's outline as seen: its three axes (at two widths) carried to the screen make an ellipse.
function eraseEllipse(hit, toScreen) {
  const c = toScreen(hit.c), ax = new THREE.Vector3(); let xx = 0, xy = 0, yy = 0;
  for (let k = 0; k < 3; k++) { ax.set(k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0).applyQuaternion(hit.q).multiplyScalar(2 * hit.s[k]).add(hit.c); const p = toScreen(ax), ux = p[0] - c[0], uy = p[1] - c[1]; xx += ux * ux; xy += ux * uy; yy += uy * uy; }
  const half = (xx + yy) / 2, disc = Math.sqrt(Math.max(0, half * half - (xx * yy - xy * xy)));
  return { x: c[0], y: c[1], a: Math.sqrt(half + disc), b: Math.sqrt(Math.max(0, half - disc)), ang: 0.5 * Math.atan2(2 * xy, xx - yy) };
}
function eraseRing(hit, toScreen) {
  const ring = $("eraseRing"); if (!hit || !toScreen) { ring.style.display = "none"; return; }
  const e = eraseEllipse(hit, toScreen), a = Math.max(5, e.a), b = Math.max(5, e.b);   // (never too small to see)
  if (!isFinite(e.x + e.y + a + b)) { ring.style.display = "none"; return; }
  Object.assign(ring.style, { display: "block", left: e.x - a + "px", top: e.y - b + "px", width: 2 * a + "px", height: 2 * b + "px", transform: `rotate(${e.ang}rad)` });
}
const eraseCount = () => erase.strokes.reduce((a, s) => a + s.idx.length, 0) + (erase.stroke?.idx.length ?? 0);
function eraseOne(hit) {                                     // true if it went
  const arr = splat.packedSplats.packedArray, st = erase.stroke; if (!st || !(arr[hit.i * 4] >>> 24)) return false;
  st.idx.push(hit.i); st.was.push(arr[hit.i * 4]); arr[hit.i * 4] &= 0x00ffffff; erase.dirty = true; return true;
}
// Get the change on screen. The thinned-out copy (see "Speed") no longer matches, so the whole scan is drawn; a new
// copy is only built once the erasing is over (eraseSettle), not after every click.
function eraseShow() {
  if (!erase.dirty || !splat) return; erase.dirty = false;
  const ps = splat.packedSplats; ps.needsUpdate = true; splat.updateVersion?.(); sshadow?.invalidate();
  scanEdited(); clearTimeout(lod.timer); erase.lodStale = true;
  if (elev.on) { evDirty.add("map"); evTouch(); } else updateHud();
}
function eraseSettle() { if (erase.lodStale) { erase.lodStale = false; scanEdited(); } }
function eraseEnd() {                                        // the click or drag is over: it becomes one step to undo
  const st = erase.stroke; if (!st) return false; erase.stroke = null;
  if (st.idx.length) erase.strokes.push({ idx: Uint32Array.from(st.idx), was: Uint32Array.from(st.was) });
  return true;
}
function eraseBack(st) {                                     // (a part removed with a box since then stays removed, but gets its own value back)
  const arr = splat.packedSplats.packedArray;
  for (let j = st.idx.length - 1; j >= 0; j--) { const i = st.idx[j]; if (cutSaved.has(i)) cutSaved.set(i, st.was[j]); else arr[i * 4] = st.was[j]; }
  erase.dirty = true;
}
function eraseUndo() {
  eraseEnd(); const st = erase.strokes.pop(); if (!st || !splat) { if (!elev.on) updateHud("· nothing to undo"); return false; }
  eraseBack(st); eraseRing(null); eraseShow(); if (elev.on) evLayout();
  return true;
}
function eraseRestoreAll() { eraseEnd(); if (!splat?.packedSplats?.packedArray) { erase.strokes = []; return; } while (erase.strokes.length) eraseBack(erase.strokes.pop()); eraseShow(); }
// In the project file: which Gaussians, by their number in the scan file, and how many the file held (they only mean
// anything for that same file).
function eraseState() {
  if (!splat?.packedSplats || !erase.strokes.length) return undefined;
  const idx = []; for (const st of erase.strokes) for (const i of st.idx) idx.push(i);
  return { of: splat.packedSplats.numSplats, idx };
}
function eraseApplyPending() {
  const d = erase.pending; if (!d || !splat?.packedSplats?.packedArray) return;
  erase.pending = null;
  if (d.of !== splat.packedSplats.numSplats) { setTimeout(() => updateHud("· the Gaussians erased in this project belong to a different scan file, so they are left alone here"), 800); return; }
  const arr = splat.packedSplats.packedArray, st = { idx: [], was: [] };
  for (const i of d.idx) {
    const boxed = cutSaved.has(i), w = boxed ? cutSaved.get(i) : arr[i * 4]; if (!(i >= 0 && i < d.of) || !(w >>> 24)) continue;
    st.idx.push(i); st.was.push(w); if (boxed) cutSaved.set(i, w & 0x00ffffff); else arr[i * 4] = w & 0x00ffffff;
  }
  if (st.idx.length) { erase.strokes.push({ idx: Uint32Array.from(st.idx), was: Uint32Array.from(st.was) }); erase.dirty = true; eraseShow(); }
}
// In the 3D view.
const eraseScreen = (P) => { const r = renderer.domElement.getBoundingClientRect(), v = P.clone().project(camera); return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height]; };
function eraseStep() {
  const h = renderer.domElement.clientHeight || 1, o = ray.ray.origin, d = ray.ray.direction;
  erase.hit = camera === ortho ? erasePick(o, d, 0, Infinity, (ortho.top - ortho.bottom) / ortho.zoom / h * 1.5, 0)
    : erasePick(o, d, persp.near, Infinity, 0, 2 * Math.tan(THREE.MathUtils.degToRad(persp.fov) / 2) / h * 1.5);
  eraseRing(erase.hit, eraseScreen);
  if (erase.stroke && erase.hit && eraseOne(erase.hit)) eraseShow();
}
function eraseDown(e) { if (!splat) return; controls.enabled = false; el.setPointerCapture(e.pointerId); erase.stroke = { idx: [], was: [] }; eraseStep(); }
function eraseMove(e) {
  if (e.buttons && !erase.stroke) { eraseRing(null); return; }   // (turning or sliding the view with another button: nothing to point at)
  if (!splat || erase.raf) return; erase.raf = requestAnimationFrame(() => { erase.raf = 0; if (mode === "erase" && !elev.on) eraseStep(); });
}
function eraseUp(e) { if (!eraseEnd()) return false; controls.enabled = true; try { el.releasePointerCapture(e.pointerId); } catch (err) { /* already let go */ } updateHud(); return true; }
el.addEventListener("wheel", () => { if (mode === "erase") eraseRing(null); }, { passive: true });
el.addEventListener("pointerleave", () => { if (mode === "erase" && !erase.stroke) eraseRing(null); });
// In an elevation: straight in from the cut, as far as Depth shown.
function evEraseStep(i, x, y) {
  const p = evPanels[i], r = p.box.getBoundingClientRect(), n = evN(i), R = evRight(i);
  const o = elev.c.clone().addScaledVector(n, elev.cut[i]).addScaledVector(R, (x - r.left - r.width / 2) * elev.mpp); o.y += (r.height / 2 - (y - r.top)) * elev.mpp;
  erase.hit = erasePick(o, n.clone().negate(), 0, elev.far > 0 ? elev.far : Infinity, elev.mpp * 1.5, 0);
  eraseRing(erase.hit, (P) => [r.left + r.width / 2 + P.clone().sub(elev.c).dot(R) / elev.mpp, r.top + r.height / 2 - (P.y - elev.c.y) / elev.mpp]);
  if (!(erase.stroke && erase.hit && eraseOne(erase.hit))) return;
  const sh = p.shot;                                         // until the view is redrawn, mark it on the picture there is
  if (sh && sh.twist === elev.twist) {
    const k = sh.img.width / Math.max(1, r.width) / sh.mpp, e = eraseEllipse(erase.hit, (P) => [sh.img.width / 2 + P.clone().sub(sh.c).dot(R) * k, sh.img.height / 2 - (P.y - sh.c.y) * k]), g = sh.img.getContext("2d");
    g.save(); g.translate(e.x, e.y); g.rotate(e.ang); g.beginPath(); g.ellipse(0, 0, Math.max(2, e.a), Math.max(2, e.b), 0, 0, 7); g.fillStyle = "rgba(255,59,48,.5)"; g.fill(); g.restore();
  }
  eraseShow();
}
function evEraseMove(i, e) { erase.at = [i, e.clientX, e.clientY]; if (!splat || erase.raf) return; erase.raf = requestAnimationFrame(() => { erase.raf = 0; if (elev.on && elev.erase) evEraseStep(...erase.at); }); }
function evEraseDown(i, e) {
  if (!splat) return; const box = evPanels[i].box; box.setPointerCapture(e.pointerId); erase.stroke = { idx: [], was: [] }; evEraseStep(i, e.clientX, e.clientY);
  const up = () => { box.removeEventListener("pointerup", up); box.removeEventListener("pointercancel", up); eraseEnd(); evLayout(); };
  box.addEventListener("pointerup", up); box.addEventListener("pointercancel", up);
}

// ---------- Square up or follow the surface ----------
// Near level ground or a near-plumb wall: build level/plumb (the usual), or follow the surface as it was scanned.
const askPrefs = (() => { try { return JSON.parse(localStorage.getItem("masssplat-ask") || "{}"); } catch (e) { return {}; } })();
function askSquareOrFollow(f) {
  const off = f.kind === "h" ? f.tilt : 90 - f.tilt;
  if (off < (f.kind === "h" ? 0.5 : 0.3)) return applySurface(f, "square");      // already level / plumb
  if (askPrefs[f.kind]) return applySurface(f, askPrefs[f.kind]);
  const h = f.kind === "h";
  $("askTitle").textContent = h ? `Ground slopes ${off.toFixed(1)}°` : `Wall leans ${off.toFixed(1)}°`;
  $("askSquare").textContent = h ? "Build level" : "Square it up";
  $("askFollow").textContent = h ? "Follow the slope" : "Follow the lean";
  $("askNote").textContent = h ? "Level: walls go straight up from this point. Follow: the mass tilts with the ground."
                               : "Square: drawn on a plumb face here. Follow: the mass leans with the wall.";
  $("askRemember").checked = false;
  $("ask").classList.remove("hidden");
  const done = (choice) => {
    $("ask").classList.add("hidden");
    if ($("askRemember").checked) { askPrefs[f.kind] = choice; try { localStorage.setItem("masssplat-ask", JSON.stringify(askPrefs)); } catch (e) {} }
    applySurface(f, choice);
  };
  $("askSquare").onclick = () => done("square");
  $("askFollow").onclick = () => done("follow");
}
function applySurface(f, choice) {
  const follow = choice === "follow";
  if (f.kind === "h") {
    setLevel(f.o.y);
    if (!wiz.ground) groundY = f.o.y;   // ground not set in the wizard: the first level surface picked stands in for it
    if (follow) {
      const nr = f.raw.clone(); if (nr.y < 0) nr.negate();
      const q = new THREE.Quaternion().setFromUnitVectors(UP, nr);
      work = { kind: "h", tilt: { q, qi: q.clone().invert(), pv: f.o.clone() } };
      $("surfInfo").textContent = `Plane: following a ${f.tilt.toFixed(1)}° slope`;
    }
    setMode("draw");
    updateHud(follow ? "· following the slope" : `· level at ${f.o.y.toFixed(2)} m`);
  } else {
    work = { kind: "v", o: f.o.clone(), n: f.n.clone(), u: new THREE.Vector3().crossVectors(UP, f.n).normalize() };
    if (follow) {
      const nr = f.raw.clone(); if (nr.dot(f.n) < 0) nr.negate();
      const q = new THREE.Quaternion().setFromUnitVectors(f.n, nr);
      work.tilt = { q, qi: q.clone().invert(), pv: f.o.clone() };
    }
    $("surfInfo").textContent = follow ? `Plane: wall, following its ${(90 - f.tilt).toFixed(1)}° lean` : `Plane: wall (${f.tilt.toFixed(1)}° → 90°)`;
    setMode("draw");
    updateHud(follow ? "· following the wall's lean" : "· upright surface, squared to 90°");
  }
}
$("askReset").onclick = () => { for (const k in askPrefs) delete askPrefs[k]; try { localStorage.removeItem("masssplat-ask"); } catch (e) {} $("askReset").textContent = "Done"; };

// ---------- Interface: popovers, hide all, import wizard ----------
for (const b of document.querySelectorAll("[data-pop]")) b.onclick = () => {
  const id = b.dataset.pop, p = $(id), open = p.classList.contains("hidden");
  document.querySelectorAll(".pop").forEach((x) => x.classList.add("hidden"));
  document.querySelectorAll("[data-pop]").forEach((x) => x.classList.remove("on"));
  if (open) {
    if (id === "popRender") updatePrompt();
    p.classList.remove("hidden"); b.classList.add("on");
    const r = b.getBoundingClientRect();
    p.style.left = Math.max(8, Math.min(innerWidth - p.offsetWidth - 8, r.left + r.width / 2 - p.offsetWidth / 2)) + "px";
  }
};
let cleanState = null;
function toggleClean() {
  const on = !document.body.classList.contains("clean");
  document.body.classList.toggle("clean", on); syncCuts();
  if (on) { cleanState = [grid.visible, guides.visible, markers.visible, removeGroup.visible]; grid.visible = guides.visible = markers.visible = removeGroup.visible = false; }
  else if (cleanState) [grid.visible, guides.visible, markers.visible, removeGroup.visible] = cleanState;
}
$("bHide").onclick = toggleClean;

const wiz = { step: 0, flipped: false, auto: false, level: false, ground: false, scale: null, open: true };
const wizModes = { 2: "level3", 3: "ground", 4: "measure" };
function wizGo(i) {
  wiz.step = Math.max(0, Math.min(5, i)); wiz.open = true;
  $("wiz").classList.remove("hidden");
  document.querySelectorAll("#wiz section").forEach((s) => s.classList.toggle("hidden", +s.dataset.step !== wiz.step));
  document.querySelectorAll("#wiz .dots i").forEach((d, k) => d.classList.toggle("on", k <= wiz.step));
  $("wiz").querySelector("[data-wiz=back]").classList.toggle("hidden", wiz.step <= 1);
  $("wiz").querySelector("[data-wiz=skip]").classList.toggle("hidden", wiz.step === 0 || wiz.step === 5);
  if (wiz.step === 1) {
    $("wUpNote").textContent = wiz.auto ? "MassSplat found the ground in the scan and stood it on that. The ground should be at the bottom." : "The ground should be at the bottom.";
    $("wAsFile").classList.toggle("hidden", !wiz.auto);
  }
  if (wiz.step === 2) $("wLevelCount").textContent = "0 / 3";
  setMode(wizModes[wiz.step] || "select");
  if (wiz.step === 5) {
    const chip = (ok, t) => `<span class="chip${ok ? " ok" : ""}">${t}</span>`;
    $("wSummary").innerHTML = chip(true, wiz.flipped ? "Flipped upright" : "Upright") +
      chip(wiz.level || wiz.auto, wiz.level ? "Levelled" : wiz.auto ? "Levelled from the scan" : "Not levelled") + chip(wiz.ground, wiz.ground ? "Ground set" : "Ground not set") +
      chip(!!wiz.scale, wiz.scale ? "Scaled ×" + wiz.scale.toFixed(3) : "Not scaled");
  }
}
function wizClose() { wiz.open = false; $("wiz").classList.add("hidden"); setMode("draw"); }
function wizAfter(what) {
  if (what === "level") wiz.level = true;
  if (what === "ground") wiz.ground = true;
  if (!wiz.open) return;
  const at = { level: 2, ground: 3, scale: 4 }[what];
  if (wiz.step === at) setTimeout(() => wizGo(at + 1), 350);
}
document.querySelectorAll("[data-wiz]").forEach((b) => (b.onclick = () => {
  const a = b.dataset.wiz;
  if (a === "next" || a === "skip") wizGo(wiz.step + 1);
  if (a === "back") wizGo(wiz.step - 1);
}));
$("wOpen").onclick = () => $("file").click();
$("wProj").onclick = () => $("projFile").click();
$("wDone").onclick = wizClose;
// drag the wizard card out of the way of the part of the scan you need
{
  const card = $("wiz"); let d = null;
  card.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button,input,select,#dz")) return;
    d = [e.clientX - card.offsetLeft, e.clientY - card.offsetTop]; card.setPointerCapture(e.pointerId);
  });
  card.addEventListener("pointermove", (e) => { if (d) { card.style.left = e.clientX - d[0] + "px"; card.style.top = Math.max(40, e.clientY - d[1]) + "px"; } });
  card.addEventListener("pointerup", () => (d = null));
}
$("bWiz").onclick = () => (wiz.open && !$("wiz").classList.contains("hidden") ? wizClose() : wizGo(splat ? 1 : 0));

// handle for scripting and tests in the browser console
window.MassSplat = { shStraight, evTouch, THREE, get camera() { return camera; }, persp, ortho, setParallel, controls, scene, spark, speed, lod, perf: perfText, fullOnScreen, pickAt: (x, y) => { setRay({ clientX: x, clientY: y }); return pickSplat(); }, fitSurface, findUp, scanBytes, elev, evOpen, evClose, evExport, plan, plOpen, plClose, plExport, plState, plApply, plAim, evPanels, evSizes, evMapFit, evLine, evScanBox, evWallBox, evStreet, evSaveSplat, evSplatCount, erase, erasePick, eraseUndo, eraseState, evEraseStep, scanPly, scanPlyPlan, SH_LEVELS, importModel, get models() { return models; }, modelGroup, shTurnMatrix, shTurned, SH_LEVELS, get splat() { return splat; }, get masses() { return masses; }, get voids() { return voids; }, healMeshes, processRemove, job, get removal() { return { waiting: waiting().length, voids: voids.length, cut: cutSaved.size, healed: healMeshes.size, faint: dimEdit.children.length, hiding: cutEdit.children.length }; }, get groundY() { return groundY; }, get poly() { return poly; }, writeSplat: (...a) => writeSplat(...a), get vcb() { return vcb; }, get level() { return level; }, get work() { return work; }, get wizStep() { return wiz.step; }, healNotes, paint, setOriginal, get showingOriginal() { return showingOriginal; }, sampler: () => screenSampler(),
  addMass(m) { pushHistory(); const n = { roof: "flat", pitch: 40, ridge: "w", kind: "mass", ...m, id: nextId++ }; masses.push(n); rebuild(); return n.id; },
  setMat(id, mat) { const m = byId(id); if (m) { m.mat = mat; rebuild(); updatePrompt(); } }, MATS };
wizGo(0);
setDock("scan", true);   // starts on the scan tools, with the import wizard
})();
