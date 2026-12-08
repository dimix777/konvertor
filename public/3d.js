// Konvertor – 3D modely: náhľad, veľkosť, zjednodušenie, export (GLB/STL/OBJ), G-code pre Prusa MK4S, Knižnica 3D.
// Všetko sa spracúva v telefóne; do cloudu ide model len keď ho uložíš do knižnice.
const K = window.KONV;
const { $, esc, fmtB, toast, run, prog, done, showResult, chips, setChip } = K;
const T = await import(new URL('lib/k3d.js', location.href).href);
const { THREE } = T;

/* ---------------- stav ---------------- */
const S = {
  file: null, name: 'model', root: null,      // pôvodný načítaný objekt (jednotky mm)
  meshes: [],                                  // [{mesh, geo0 (zvarená, indexovaná), tris0}]
  rot: new THREE.Euler(0, 0, 0), size: 'orig', custom: 50, pct: 100, detail: 100,
  fmt: 'glb', tex: 1024, gl: null,
};
const PRUSA = { w: 250, d: 210, h: 220 };     // tlačová plocha Prusa MK4S (mm)

/* ---------------- prehliadač ---------------- */
const cv = $('m3Cv');
const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true, preserveDrawingBuffer: true, alpha: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1)); renderer.localClippingEnabled = true;
const scene = new THREE.Scene();
const cam = new THREE.PerspectiveCamera(40, 1, 0.1, 100000);
const ctl = new T.OrbitControls(cam, cv); ctl.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x445544, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(1, 2, 1.5); scene.add(sun);
const holder = new THREE.Group(); scene.add(holder);
let grid = null, raf = 0;
function resize() { const w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return; renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); draw(); }
new ResizeObserver(resize).observe(cv);
function draw() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; ctl.update(); renderer.render(scene, cam); }); }
ctl.addEventListener('change', draw);
const anim = () => { if (ctl.update()) renderer.render(scene, cam); requestAnimationFrame(anim); }; anim();

/* ---------------- pomocné ---------------- */
const fmtMM = (v) => v >= 100 ? Math.round(v) : v >= 10 ? v.toFixed(1).replace('.', ',') : v.toFixed(2).replace('.', ',');
const triCount = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;
function weld(g) {
  // zvar vrcholov (STL má každý trojuholník zvlášť) – potrebné na zjednodušenie
  g = g.clone();
  const keep = ['position', 'uv', 'color'];
  for (const k of Object.keys(g.attributes)) if (!keep.includes(k)) g.deleteAttribute(k);
  for (const k of Object.keys(g.attributes)) if (g.attributes[k].isInterleavedBufferAttribute) g.setAttribute(k, g.attributes[k].clone());
  g = T.BufferGeometryUtils.mergeVertices(g, 1e-5);
  if (!g.index) { const n = g.attributes.position.count; const ix = new Uint32Array(n); for (let i = 0; i < n; i++) ix[i] = i; g.setIndex(new THREE.BufferAttribute(ix, 1)); }
  return g;
}
function compact(g, idx) {
  // ponechá len použité vrcholy (aby bol súbor naozaj menší)
  const map = new Int32Array(g.attributes.position.count).fill(-1); let n = 0;
  const ni = new Uint32Array(idx.length);
  for (let i = 0; i < idx.length; i++) { let v = map[idx[i]]; if (v < 0) { v = map[idx[i]] = n++; } ni[i] = v; }
  const out = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(g.attributes)) {
    const s = a.itemSize, src = a.array, dst = new src.constructor(n * s);
    for (let i = 0; i < map.length; i++) if (map[i] >= 0) for (let c = 0; c < s; c++) dst[map[i] * s + c] = src[i * s + c];
    out.setAttribute(k, new THREE.BufferAttribute(dst, s, a.normalized));
  }
  out.setIndex(new THREE.BufferAttribute(n > 65535 ? ni : new Uint16Array(ni), 1));
  out.computeVertexNormals();
  return out;
}
async function simplifyGeo(m, ratio) {
  if (ratio >= 0.999) { const g = m.geo0.clone(); g.computeVertexNormals(); return g; }
  await T.MeshoptSimplifier.ready;
  const g = m.geo0, idx = g.index.array instanceof Uint32Array ? g.index.array : new Uint32Array(g.index.array);
  const pos = g.attributes.position.array;
  const target = Math.max(3, Math.floor(idx.length * ratio / 3) * 3);
  const [res] = T.MeshoptSimplifier.simplify(idx, pos instanceof Float32Array ? pos : new Float32Array(pos), 3, target, 1, ['LockBorder']);
  let out = res;
  if (out.length > target * 1.15) { const [r2] = T.MeshoptSimplifier.simplify(idx, pos instanceof Float32Array ? pos : new Float32Array(pos), 3, target, 1, []); if (r2.length < out.length) out = r2; }
  return compact(g, out);
}

/* ---------------- načítanie ---------------- */
async function loadModel(files) {
  const f = files.find((x) => /\.(stl|obj|glb|gltf|ply|3mf)$/i.test(x.name)) || files[0];
  if (!f) return;
  const ext = (f.name.match(/\.([a-z0-9]+)$/i) || [, ''])[1].toLowerCase();
  run('Načítavam 3D model…'); prog(0.2, fmtB(f.size));
  try {
    const buf = await f.arrayBuffer(); let obj, unit = 1;
    if (ext === 'stl') { const g = new T.STLLoader().parse(buf); obj = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x3fbf98, roughness: 0.55, metalness: 0.05 })); }
    else if (ext === 'ply') { const g = new T.PLYLoader().parse(buf); obj = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x3fbf98, vertexColors: !!g.attributes.color, roughness: 0.6 })); }
    else if (ext === 'obj') {
      const L = new T.OBJLoader();
      const mtl = files.find((x) => /\.mtl$/i.test(x.name));
      if (mtl) { const urls = {}; files.forEach((x) => urls[x.name.toLowerCase()] = URL.createObjectURL(x)); const ml = new T.MTLLoader(); ml.setResourcePath(''); const mm = ml.parse(await mtl.text(), ''); mm.manager.setURLModifier((u) => urls[u.split('/').pop().toLowerCase()] || u); mm.preload(); L.setMaterials(mm); }
      obj = L.parse(new TextDecoder().decode(buf));
      obj.traverse((o) => { if (o.isMesh && !mtl) o.material = new THREE.MeshStandardMaterial({ color: 0x3fbf98, roughness: 0.55 }); });
    }
    else if (ext === 'glb' || ext === 'gltf') {
      const L = new T.GLTFLoader(); L.setMeshoptDecoder(T.MeshoptDecoder);
      const gl = await new Promise((res, rej) => L.parse(ext === 'glb' ? buf : new TextDecoder().decode(buf), '', res, rej));
      obj = gl.scene; unit = 1000; // glTF je v metroch
    }
    else if (ext === '3mf') { obj = new T.ThreeMFLoader().parse(buf); }
    else throw new Error('Tento formát nepoznám');
    // prevod do mm a zoznam sietí
    const root = new THREE.Group(); root.add(obj); root.scale.setScalar(unit);
    if (['stl', '3mf', 'ply'].includes(ext)) root.rotation.x = -Math.PI / 2; // formáty pre 3D tlač majú Z hore, náhľad Y hore
    root.updateMatrixWorld(true);
    // zapečie transformácie do geometrie (jednoduchšie ďalšie úpravy)
    const meshes = [];
    root.traverse((o) => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      const g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld);
      const geo0 = weld(g);
      const mat = Array.isArray(o.material) ? o.material[0] : o.material;
      meshes.push({ mat: mat || new THREE.MeshStandardMaterial({ color: 0x3fbf98 }), geo0, tris0: triCount(geo0) });
    });
    if (!meshes.length) throw new Error('V súbore nie je žiadna sieť (mesh).');
    S.file = f; S.name = f.name.replace(/\.[^.]+$/, ''); S.meshes = meshes; S.rot.set(0, 0, 0); S.detail = 100; $('m3Det').value = 100;
    // ak je model obrovský (napr. zlé jednotky), predvolene ponúkni zmenšenie
    $('m3Pick').hidden = true; $('m3Work').hidden = false; done();
    await rebuild(true);
  } catch (e) { done(); toast('Model sa nepodarilo otvoriť: ' + (e.message || e)); console.error(e); }
}

/* ---------------- prestavba náhľadu ---------------- */
let built = null; // {group, dims, tris}
async function rebuild(fit) {
  const ratio = S.detail / 100;
  const group = new THREE.Group();
  for (const m of S.meshes) {
    const g = await simplifyGeo(m, ratio);
    const mat = m.mat.clone ? m.mat.clone() : m.mat; if (mat.side !== undefined) mat.side = THREE.DoubleSide;
    group.add(new THREE.Mesh(g, mat));
  }
  // otočenie, mierka, položenie na podložku a vycentrovanie
  group.rotation.copy(S.rot); group.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(group); const sz = box.getSize(new THREE.Vector3());
  const longest = Math.max(sz.x, sz.y, sz.z) || 1;
  let k = 1;
  if (S.size === 'orig') k = S.pct / 100;
  else k = (S.size === 'cust' ? S.custom : +S.size) / longest;
  group.scale.setScalar(k); group.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(group); const c = box.getCenter(new THREE.Vector3());
  group.position.set(-c.x, -box.min.y, -c.z);       // náhľad: Y hore
  const wrap = new THREE.Group(); wrap.add(group);
  holder.clear(); holder.add(wrap);
  const d = box.getSize(new THREE.Vector3());
  let tris = 0; group.traverse((o) => { if (o.isMesh) tris += triCount(o.geometry); });
  built = { group: wrap, dims: [d.x, d.z, d.y], tris };   // X šírka, Y hĺbka, Z výška (tlač)
  // podložka (Prusa MK4S) alebo mriežka podľa veľkosti
  if (grid) scene.remove(grid);
  const span = Math.max(d.x, d.z, 20) * 1.6; grid = new THREE.GridHelper(span, 10, 0x6b8f84, 0x2c3c37); scene.add(grid);
  if (fit) { const r = Math.max(d.x, d.y, d.z); const asp = cv.clientWidth / (cv.clientHeight || 1); const dist = r * 1.7 * Math.max(1, 1 / asp); cam.position.copy(new THREE.Vector3(0.62, 0.48, 0.72).normalize().multiplyScalar(dist)); ctl.target.set(0, d.y / 2, 0); cam.near = r / 200; cam.far = r * 200; cam.updateProjectionMatrix(); }
  colorPreview(); slRange(); draw(); info(); estimate();
}

/* ---------------- zmena farby podľa výšky (M600) ---------------- */
const stops = []; // [{h, c}]
const lhNow = () => +$('m3Lh').value;
const snap = (h) => { const lh = lhNow(); const n = Math.max(1, Math.floor((h - 0.2) / lh + 1e-6) + 1); return { n, z: +(0.2 + n * lh).toFixed(3), below: +(0.2 + (n - 1) * lh).toFixed(3) }; }; // prvá vrstva nad výškou
function featureHeights() {
  // výšky, kde končí nejaká časť modelu (vodorovné horné plochy) – typicky podklad kľúčenky, písmo…
  if (!built) return [];
  const hs = new Set(); const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  built.group.updateMatrixWorld(true);
  built.group.traverse((o) => {
    if (!o.isMesh) return; const g = o.geometry, p = g.attributes.position, ix = g.index; const tris = ix ? ix.count / 3 : p.count / 3;
    const step = Math.max(1, Math.floor(tris / 60000));
    for (let t = 0; t < tris; t += step) {
      const i0 = ix ? ix.getX(t * 3) : t * 3, i1 = ix ? ix.getX(t * 3 + 1) : t * 3 + 1, i2 = ix ? ix.getX(t * 3 + 2) : t * 3 + 2;
      a.fromBufferAttribute(p, i0).applyMatrix4(o.matrixWorld); b.fromBufferAttribute(p, i1).applyMatrix4(o.matrixWorld); c.fromBufferAttribute(p, i2).applyMatrix4(o.matrixWorld);
      n.subVectors(c, b).cross(new THREE.Vector3().subVectors(a, b)).normalize();
      if (n.y > 0.995 || n.y < -0.995) { if (n.y > 0) { const y = Math.round(((a.y + b.y + c.y) / 3) * 10) / 10; hs.add(y); } }
    }
  });
  const top = built.dims[2];
  return [...hs].filter((y) => y > 0.25 && y < top - 0.15).sort((x, y) => x - y).slice(0, 8);
}
function renderStops() {
  stops.sort((x, y) => x.h - y.h);
  $('m3Stops').innerHTML = stops.map((s, i) => { const sn = snap(s.h); return `<div class="row stopx" data-pick="${i}" aria-current="${i === active}" style="margin-top:6px;padding:2px 4px"><span>Od</span><input type="number" data-sh="${i}" value="${s.h}" step="0.1" min="0.2" inputmode="decimal" style="width:84px" aria-label="Výška v mm"><span>mm</span><input type="color" data-sc="${i}" value="${s.c}" style="width:48px;height:40px;border:0;background:none" aria-label="Farba"><span class="mut">nová farba od vrstvy ${sn.n + 1} (nad ${String(sn.below).replace('.', ',')} mm)</span><button class="chip" data-sx="${i}" aria-label="Odstrániť">×</button></div>`; }).join('');
  const hints = featureHeights();
  $('m3Hints').innerHTML = hints.length ? '<span class="mut" style="align-self:center">Tvar sa mení vo výške:</span>' + hints.map((h) => `<button class="chip" data-hint="${h}">${String(h).replace('.', ',')} mm</button>`).join('') : '';
  colorPreview(); slUpdate(); draw();
}
const PAL = ['#ff6f59', '#ffd84a', '#2f6fde', '#ffffff', '#111111', '#a04bd6'];
function addStop(h) {
  const top = built ? built.dims[2] : 10;
  if (h == null) h = Math.round(Math.min(top - 0.2, (stops.length ? stops[stops.length - 1].h + 1 : top / 2)) * 10) / 10;
  stops.push({ h: Math.max(0.2, +(+h).toFixed(2)), c: PAL[stops.length % PAL.length] }); active = stops.length - 1; renderStops(); setSl(stops[active].h);
}
$('m3AddStop').onclick = () => addStop($('m3SlWrap').hidden ? undefined : +sl.value);
$('m3Hints').addEventListener('click', (e) => { const b = e.target.closest('[data-hint]'); if (b) addStop(+b.dataset.hint); });
$('m3Stops').addEventListener('input', (e) => { const h = e.target.dataset.sh, c = e.target.dataset.sc; if (h != null) { stops[+h].h = Math.max(0.2, +e.target.value || 0.2); colorPreview(); draw(); deb(renderStops, 900); } if (c != null) { stops[+c].c = e.target.value; colorPreview(); draw(); } });
$('m3Stops').addEventListener('click', (e) => {
  const x = e.target.closest('[data-sx]'); if (x) { stops.splice(+x.dataset.sx, 1); active = -1; renderStops(); return; }
  const r = e.target.closest('[data-pick]'); if (r && !e.target.closest('input')) { active = +r.dataset.pick; renderStops(); setSl(stops[active].h); }
});
$('m3C0').oninput = () => { colorPreview(); draw(); };
$('m3Lh').addEventListener('change', () => { slRange(); renderStops(); });

/* ---- posuvník výšky ako v sliceri: ľubovoľná výška po vrstvách, rovina v náhľade ---- */
let active = -1, plane = null;
const sl = $('m3Sl');
function slRange() {
  if (!built) return; const lh = lhNow(), top = built.dims[2];
  const layers = Math.max(1, Math.round((top - 0.2) / lh) + 1);
  sl.min = 0.2; sl.step = lh; sl.max = +(0.2 + (layers - 1) * lh).toFixed(3); $('m3SlN').step = lh; $('m3SlN').max = sl.max;
  sl.parentElement.querySelector('.m3slb').textContent = '0,2';
  if (+sl.value > +sl.max || +sl.value < 0.2) sl.value = +(sl.max / 2).toFixed(1);
  slUpdate();
}
function setSl(h) { sl.value = h; slUpdate(); }
function slUpdate() {
  if (!built) return; const lh = lhNow(), h = +sl.value;
  const layer = Math.round((h - 0.2) / lh) + 1, layers = Math.round((+sl.max - 0.2) / lh) + 1;
  const t = String(+h.toFixed(2)).replace('.', ',');
  $('m3SlV').textContent = t + ' mm'; if (document.activeElement !== $('m3SlN')) $('m3SlN').value = +h.toFixed(2);
  $('m3SlL').textContent = `vrstva ${layer} / ${layers}` + (active >= 0 ? ' · posúvaš zmenu ' + (active + 1) : '');
  // vodorovná rovina vo zvolenej výške
  const on = S.fmt === 'gcode';
  if (!plane) { plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xff6f59, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false })); plane.rotation.x = -Math.PI / 2; scene.add(plane); }
  plane.visible = on; const span = Math.max(built.dims[0], built.dims[1], 10) * 1.25; plane.scale.set(span, span, 1); plane.position.y = h;
  draw();
}
sl.addEventListener('input', () => {
  slUpdate();
  if (active >= 0 && stops[active]) { stops[active].h = +(+sl.value).toFixed(2); colorPreview(); draw(); deb(renderStops, 500); }
});
$('m3SlN').addEventListener('input', () => { const v = +$('m3SlN').value; if (!v) return; sl.value = Math.min(+sl.max, Math.max(0.2, v)); sl.dispatchEvent(new Event('input')); });
$('m3AddHere').onclick = () => addStop(+sl.value);
let prevGroup = null;
function colorPreview() {
  if (prevGroup) { holder.remove(prevGroup); prevGroup = null; }
  if (!built) return;
  const on = S.fmt === 'gcode' && stops.length;
  built.group.visible = !on; if (!on) return;
  prevGroup = new THREE.Group(); built.group.updateMatrixWorld(true);
  const bands = [{ lo: -1e9, c: $('m3C0').value }, ...stops.map((s) => ({ lo: snap(s.h).below + 0.01, c: s.c }))];
  bands.forEach((bd, i) => {
    const hi = i + 1 < bands.length ? bands[i + 1].lo : 1e9;
    const planes = [new THREE.Plane(new THREE.Vector3(0, 1, 0), -bd.lo), new THREE.Plane(new THREE.Vector3(0, -1, 0), hi)];
    const mat = new THREE.MeshStandardMaterial({ color: bd.c, roughness: 0.55, clippingPlanes: planes, side: THREE.DoubleSide });
    built.group.traverse((o) => { if (o.isMesh) { const m = new THREE.Mesh(o.geometry, mat); m.matrixAutoUpdate = false; m.matrix.copy(o.matrixWorld); prevGroup.add(m); } });
  });
  holder.add(prevGroup);
}
function info() {
  const [x, y, z] = built.dims; const t0 = S.meshes.reduce((a, m) => a + m.tris0, 0);
  const fits = x <= PRUSA.w && y <= PRUSA.d && z <= PRUSA.h;
  $('m3Info').innerHTML = `<span><b>${fmtMM(x)} × ${fmtMM(y)} × ${fmtMM(z)}</b> mm</span><span><b>${built.tris.toLocaleString('sk')}</b> trojuholníkov${built.tris < t0 ? ' z ' + t0.toLocaleString('sk') : ''}</span><span>${fmtB(S.file.size)}</span>${S.fmt === 'gcode' && !fits ? '<span style="color:var(--cor)">Nezmestí sa na Prusa MK4S (250 × 210 × 220 mm)</span>' : ''}`;
  $('m3DetV').textContent = S.detail + ' %';
}

/* ---------------- export ---------------- */
function exportScene() {
  // kópia s „zapečenými“ transformáciami; os Z hore pre STL/OBJ/G-code (tlač), Y hore pre GLB
  const sc = new THREE.Scene(); built.group.updateMatrixWorld(true);
  built.group.traverse((o) => { if (o.isMesh) { const g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld); sc.add(new THREE.Mesh(g, o.material)); } });
  return sc;
}
const yUpToZUp = new THREE.Matrix4().makeRotationX(Math.PI / 2);
function printScene() { const sc = exportScene(); sc.traverse((o) => { if (o.isMesh) o.geometry.applyMatrix4(yUpToZUp); }); return sc; }
async function toGLB() {
  const sc = exportScene(); sc.traverse((o) => { if (o.isMesh) { o.geometry.scale(0.001, 0.001, 0.001); const m = o.material; for (const k of ['map', 'emissiveMap', 'roughnessMap', 'metalnessMap', 'aoMap']) if (m && m[k] && m[k].image) m[k].userData.mimeType = 'image/jpeg'; } });
  const ab = await new T.GLTFExporter().parseAsync(sc, { binary: true, maxTextureSize: S.tex });
  // optimalizácia: zlúčenie duplikátov, kvantizácia (menší súbor), voliteľne meshopt kompresia
  try {
    await T.MeshoptEncoder.ready;
    const io = new T.WebIO().registerExtensions(T.ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': T.MeshoptEncoder, 'meshopt.decoder': T.MeshoptDecoder });
    const doc = await io.readBinary(new Uint8Array(ab));
    const steps = [T.dedup(), T.prune(), T.quantize()];
    if ($('m3Mopt').checked) steps.push(T.meshopt({ encoder: T.MeshoptEncoder, level: 'medium' }));
    await doc.transform(...steps);
    return await io.writeBinary(doc);
  } catch (e) { console.warn('optimalizácia GLB preskočená', e); return new Uint8Array(ab); }
}
function toSTL() { return new T.STLExporter().parse(printScene(), { binary: true }); }
function toOBJ() { return new T.OBJExporter().parse(printScene()); }
async function exportFile(fmt) {
  if (fmt === 'glb') return new Blob([await toGLB()], { type: 'model/gltf-binary' });
  if (fmt === 'stl') { const dv = toSTL(); return new Blob([dv.buffer || dv], { type: 'model/stl' }); }
  if (fmt === 'obj') return new Blob([toOBJ()], { type: 'text/plain' });
}

/* ---------------- odhad veľkosti ---------------- */
let estT, estSeq = 0;
function estimate() {
  clearTimeout(estT); const seq = ++estSeq; const e = $('m3Est');
  if (S.fmt === 'gcode') { e.innerHTML = '<b>G-code</b><span>Ťukni „Vytvoriť G-code“ – vypočíta čas tlače a spotrebu filamentu.</span>'; return; }
  e.querySelector('b').textContent = '…';
  estT = setTimeout(async () => {
    const b = await exportFile(S.fmt); if (seq !== estSeq) return;
    const tgt = $('m3TgtOn').checked ? (+$('m3Tgt').value || 1) * 1048576 : 0;
    e.classList.toggle('warn', !!tgt && b.size > tgt);
    e.innerHTML = `<b>${fmtB(b.size)}</b><span>${S.fmt.toUpperCase()} · ${built.tris.toLocaleString('sk')} trojuholníkov · pôvodne ${fmtB(S.file.size)}</span>`;
  }, 400);
}
async function fitTarget() {
  // nájde najvyšší detail, pri ktorom sa súbor zmestí do limitu
  const tgt = (+$('m3Tgt').value || 1) * 1048576;
  run('Hľadám najlepší detail pre ' + fmtB(tgt) + '…');
  let lo = 1, hi = 100, best = null;
  S.detail = 100; await rebuild(false); let b = await exportFile(S.fmt);
  if (b.size <= tgt) { done(); return b; }
  for (let i = 0; i < 8; i++) {
    const mid = Math.round((lo + hi) / 2); S.detail = mid; await rebuild(false); b = await exportFile(S.fmt);
    prog((i + 1) / 8, `detail ${mid} % · ${fmtB(b.size)}`);
    if (b.size <= tgt) { best = { d: mid, b }; lo = mid + 1; } else hi = mid - 1;
    if (lo > hi) break;
  }
  if (!best) { S.detail = 1; await rebuild(false); best = { d: 1, b: await exportFile(S.fmt) }; }
  S.detail = best.d; $('m3Det').value = best.d; await rebuild(false); done();
  return best.b;
}

/* ---------------- G-code pre Prusa MK4S ---------------- */
const MAT = { pla: { t: 215, b: 60, t0: 215, b0: 60, fan: 100, n: 'PLA' }, petg: { t: 240, b: 80, t0: 230, b0: 85, fan: 40, n: 'PETG' } };
function startGcode(m) {
  return [
    '; Prusa MK4S – štart (Konvertor)',
    'M862.3 P "MK4S" ; kontrola modelu tlačiarne',
    'M862.1 P0.4 ; kontrola trysky 0.4',
    'G90 ; absolútne súradnice',
    'M83 ; relatívny extrudér pre úvod',
    `M140 S${m.b0} ; ohrev podložky`,
    'M104 S170 ; tryska na teplotu na meranie',
    'M109 S170',
    'G28 ; domov',
    `M190 S${m.b0} ; počkaj na podložku`,
    'G29 ; meranie podložky (mesh bed leveling)',
    'G1 Z10 F720',
    `M104 S${m.t0}`,
    'G1 X0 Y-4 Z5 F4800',
    `M109 S${m.t0} ; počkaj na trysku`,
    'G92 E0',
    '; čistiaca čiara',
    'G1 Z0.2 F720',
    'G1 X15 E7 F500',
    'G1 X25 E4 F500',
    'G1 X35 E4 F650',
    'G1 X45 E4 F800',
    'G1 X48 Z0.05 F8000',
    'G1 X51 Z0.2 F8000',
    'G92 E0',
    'M82 ; absolútny extrudér (Cura)',
    'G92 E0',
  ].join('\n');
}
const END_G = ['; koniec', 'G1 E-1 F2100', 'G91', 'G1 Z10 F720', 'G90', 'G1 X241 Y170 F3600 ; zaparkovanie', 'M104 S0', 'M140 S0', 'M107', 'M84 X Y E', '; hotovo'].join('\n');
let defP = null, curaP = null;
async function slice() {
  const m = MAT[$('m3Mat').value]; const lh = +$('m3Lh').value, inf = +$('m3Inf').value;
  const [x, y, z] = built.dims;
  if (x > PRUSA.w || y > PRUSA.d || z > PRUSA.h) { toast('Model je väčší ako tlačová plocha – zmenši ho.'); return; }
  run('Pripravujem slicer (iba prvýkrát ~4 MB)…'); prog(0.05, '');
  try {
    if (!curaP) curaP = import(new URL('lib/cura.js', location.href).href);
    if (!defP) defP = fetch('lib/mk4s.json').then((r) => r.json());
    const [{ CuraWASM }, def0] = await Promise.all([curaP, defP]);
    const def = JSON.parse(JSON.stringify(def0));
    const o = def.printer.overrides;
    o.machine_start_gcode = { default_value: startGcode(m) };
    o.machine_end_gcode = { default_value: END_G };
    // STL v mm, vycentrovaný (Cura dáva počiatok do stredu podložky), spodok na Z=0
    const sc = printScene(); const box = new THREE.Box3().setFromObject(sc); const c = box.getCenter(new THREE.Vector3());
    sc.traverse((ob) => { if (ob.isMesh) ob.geometry.translate(-c.x, -c.y, -box.min.z); });
    const dv = new T.STLExporter().parse(sc, { binary: true }); const stl = dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength);
    const sup = $('m3Sup').checked, brim = $('m3Brim').checked;
    const ov = [
      ['layer_height', lh], ['layer_height_0', 0.2], ['infill_sparse_density', inf], ['infill_pattern', inf >= 90 ? 'lines' : 'grid'],
      ['wall_line_count', 2], ['top_layers', Math.ceil(0.8 / lh)], ['bottom_layers', Math.ceil(0.6 / lh)],
      ['material_print_temperature', m.t, 'e0'], ['material_print_temperature_layer_0', m.t0, 'e0'], ['material_bed_temperature', m.b], ['material_bed_temperature_layer_0', m.b0],
      ['cool_fan_speed', m.fan], ['speed_print', 90], ['speed_infill', 120], ['speed_wall_0', 45], ['speed_wall_x', 80], ['speed_topbottom', 60], ['speed_travel', 200], ['speed_layer_0', 25],
      ['retraction_amount', 0.7, 'e0'], ['retraction_speed', 35, 'e0'], ['retraction_hop_enabled', true], ['retraction_hop', 0.2],
      ['support_enable', sup], ['support_type', 'buildplate'], ['support_angle', 55],
      ['adhesion_type', brim ? 'brim' : 'skirt'], ['brim_width', 5], ['skirt_line_count', 1],
      ['material_print_temp_prepend', false], ['material_bed_temp_prepend', false], ['material_print_temp_wait', false], ['material_bed_temp_wait', false],
      ['machine_width', PRUSA.w], ['machine_depth', PRUSA.d], ['machine_height', PRUSA.h], ['machine_center_is_zero', false],
    ].map(([key, value, scope]) => scope ? { key, value, scope } : { key, value });
    const slicer = new CuraWASM({ definition: def, overrides: ov, transfer: true, verbose: false });
    let stop = false; K.setCancel(() => { stop = true; slicer.destroy(); });
    run('Vytváram G-code pre Prusa MK4S…');
    slicer.on('progress', (p) => prog(p / 100, Math.round(p) + ' %'));
    const t0 = performance.now();
    const { gcode, metadata } = await slicer.slice(stl, 'stl');
    await slicer.destroy(); if (stop) return;
    let text = new TextDecoder().decode(gcode);
    // Cura pridáva ohrev pred náš štart – na MK4S chceme merať podložku s chladnejšou tryskou (170 °C), tak ho odstránime
    const si = text.indexOf('; Prusa MK4S – štart');
    if (si > 0) text = text.slice(0, si).split('\n').filter((l) => !/^M(104|109|140|190|105)\b/.test(l)).join('\n') + text.slice(si);
    const mm3 = metadata.filamentUsage || 0, grams = mm3 * (m.n === 'PLA' ? 1.24 : 1.27) / 1000, meters = mm3 / (Math.PI * 0.875 * 0.875) / 1000;
    const secs = metadata.printTime || 0;
    if (stops.length) {
      // vloží M600 na začiatok prvej vrstvy nad každou zvolenou výškou (ako PrusaSlicer)
      const todo = stops.map((s) => ({ ...s, z: snap(s.h).z, b: snap(s.h).below })).sort((x, y) => x.z - y.z);
      text = text.replace(/^;LAYER:(\d+)$/gm, (line, n) => {
        const ztop = 0.2 + (+n) * lh; let add = '';
        while (todo.length && ztop >= todo[0].z - 1e-4) { const s = todo.shift(); add += `\nM117 Zmena farby nad ${s.b} mm\nM600 ; zmena farby nad ${s.b} mm (${s.c})`; }
        return line + add;
      });
    }
    text = `; Vytvorené v appke Konvertor pre Prusa MK4S\n; ${m.n}, vrstva ${lh} mm, výplň ${inf} %${sup ? ', podpery' : ''}${brim ? ', okraj (brim)' : ''}\n${stops.length ? '; zmeny farby (M600): ' + stops.map((s) => 'nad ' + snap(s.h).below + ' mm').join(', ') + '\n' : ''}; odhad: ${fmtTime(secs)}, ${grams.toFixed(1)} g filamentu\n` + text.replace(/;MIN[XYZ]:.*\n|;MAX[XYZ]:.*\n/g, '').replace(/^;TIME:\d+/m, ';TIME:' + Math.round(secs)).replace(/^;Filament used: .*$/m, ';Filament used: ' + meters.toFixed(2) + 'm');
    done();
    const name = (S.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'model') + `_${m.n}_${lh}mm.gcode`;
    showResult([{ name, blob: new Blob([text], { type: 'text/plain' }), kind: 'file', note: `${fmtTime(secs)} · ${grams.toFixed(1)} g · ${meters.toFixed(2).replace('.', ',')} m filamentu${stops.length ? ' · ' + (stops.length + 1) + ' farby' : ''}` }], 0, 'G-code hotový');
    $('resNote').textContent = 'Ulož cez Zdieľať → Uložiť do Súborov a vyber USB kľúč (pripojený do iPhonu cez USB-C), potom ho daj do Prusy MK4S. Skontroluj náhľad v tlačiarni pred tlačou. Vytvorené za ' + Math.round((performance.now() - t0) / 1000) + ' s.';
  } catch (e) { done(); toast('Slicovanie zlyhalo: ' + (e.message || e)); console.error(e); }
}
const fmtTime = (s) => { s = Math.round(s); const h = Math.floor(s / 3600), mi = Math.round((s % 3600) / 60); return h ? `${h} h ${mi} min` : `${mi} min`; };

/* ---------------- UI ---------------- */
$('m3In').onchange = (e) => { loadModel([...e.target.files]); e.target.value = ''; };
$('m3New').onclick = () => $('m3In').click();
$('m3Clr').onclick = () => { holder.clear(); S.meshes = []; S.file = null; $('m3Work').hidden = true; $('m3Pick').hidden = false; };
const rot = (ax) => { S.rot[ax] += Math.PI / 2; rebuild(true); };
$('m3RX').onclick = () => rot('x'); $('m3RY').onclick = () => rot('y'); $('m3RZ').onclick = () => rot('z');
chips('m3Size', (v) => { S.size = v; $('m3CustRow').hidden = v !== 'cust'; $('m3PctRow').hidden = v !== 'orig'; rebuild(true); });
$('m3Cust').oninput = () => { S.custom = Math.max(1, +$('m3Cust').value || 1); deb(() => rebuild(true)); };
$('m3Pct').oninput = () => { S.pct = +$('m3Pct').value; $('m3PctV').textContent = S.pct + ' %'; deb(() => rebuild(true)); };
$('m3Det').oninput = () => { S.detail = +$('m3Det').value; $('m3DetV').textContent = S.detail + ' %'; deb(() => rebuild(false), 250); };
chips('m3Fmt', (v) => { S.fmt = v; ui(); estimate(); info(); if (v === 'gcode') renderStops(); else { colorPreview(); draw(); } });
chips('m3Tex', (v) => { S.tex = +v; estimate(); });
['m3TgtOn', 'm3Mopt'].forEach((id) => $(id).addEventListener('change', () => { ui(); estimate(); }));
$('m3Tgt').oninput = () => deb(estimate, 400);
let debT; const deb = (f, ms = 300) => { clearTimeout(debT); debT = setTimeout(f, ms); };
function ui() {
  const g = S.fmt === 'gcode';
  $('m3SlWrap').hidden = !g; $('m3SlRow').hidden = !g; if (typeof slUpdate === 'function') slUpdate();
  $('m3GOpts').hidden = !g; $('m3GlbOpts').hidden = S.fmt !== 'glb';
  $('m3TgtWrap').hidden = g; $('m3TgtRow').hidden = g || !$('m3TgtOn').checked;
  $('m3Go').textContent = g ? 'Vytvoriť G-code' : 'Konvertovať';
}
$('m3Go').onclick = async () => {
  if (!built) return;
  if (S.fmt === 'gcode') return slice();
  try {
    const b = $('m3TgtOn').checked ? await fitTarget() : (run('Exportujem…'), await exportFile(S.fmt));
    done();
    const name = (S.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'model') + '.' + S.fmt;
    showResult([{ name, blob: b, kind: 'file', note: `${built.tris.toLocaleString('sk')} trojuholníkov · ${built.dims.map(fmtMM).join(' × ')} mm` }], S.file.size, 'Model hotový');
    if (K.cloudOK) { const a = $('resActs'); const btn = document.createElement('button'); btn.className = 'btn big'; btn.textContent = 'Uložiť do Knižnice 3D'; btn.onclick = () => saveToLib(b, name); a.appendChild(btn); }
  } catch (e) { done(); toast('Export zlyhal: ' + (e.message || e)); }
};
setChip('m3Fmt', 'glb'); ui();

/* ---------------- Knižnica 3D (v cloude) ---------------- */
function thumb() {
  return new Promise((res) => { renderer.render(scene, cam); const s = document.createElement('canvas'); const w = 480, h = Math.round(480 * cv.height / cv.width) || 360; s.width = w; s.height = h; const x = s.getContext('2d'); x.fillStyle = '#15211e'; x.fillRect(0, 0, w, h); x.drawImage(cv, 0, 0, w, h); s.toBlob(res, 'image/jpeg', 0.82); });
}
async function saveToLib(blob, name) {
  if (!K.cloudOK) return toast('Knižnica funguje v Safari appke.');
  const ext = name.split('.').pop();
  run('Ukladám do Knižnice 3D…');
  try {
    const meta = await K.api('/api/lib', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: name.replace(/\.[^.]+$/, ''), ext, tris: built.tris, dims: built.dims.map((v) => +v.toFixed(1)) }) });
    prog(0.4, fmtB(blob.size));
    await K.api(`/api/lib/${meta.id}/file`, { method: 'PUT', body: blob });
    prog(0.85, 'náhľad');
    await K.api(`/api/lib/${meta.id}/thumb`, { method: 'PUT', body: await thumb() });
    done(); $('resOv').hidden = true; toast('Uložené do Knižnice 3D'); libList();
  } catch (e) { done(); toast(e.status === 401 ? 'Najprv zadaj kľúč v záložke Cloud.' : 'Uloženie zlyhalo: ' + e.message); }
}
async function libList() {
  const box = $('m3Lib');
  if (!K.cloudOK) { box.innerHTML = '<p class="mut">Knižnica 3D funguje v Safari appke (konvertor.ucebna.workers.dev).</p>'; return; }
  try {
    const { items } = await K.api('/api/lib');
    box.innerHTML = items.length ? items.map((it) => `<div class="libi"><img src="/api/lib/${esc(it.id)}/thumb" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
      <div class="t"><b>${esc(it.name)}</b><span class="mut">${esc(it.ext.toUpperCase())} · ${fmtB(it.size)}${it.dims?.length ? ' · ' + it.dims.map(fmtMM).join('×') + ' mm' : ''}</span>
      <div class="row"><button class="chip" data-open="${esc(it.id)}">Otvoriť</button><button class="chip" data-lcopy="${esc(it.id)}">Odkaz</button><button class="chip" data-ldel="${esc(it.id)}">Zmazať</button></div></div></div>`).join('') : '<p class="mut">Zatiaľ prázdna. Po konverzii ťukni „Uložiť do Knižnice 3D“.</p>';
  } catch (e) { box.innerHTML = `<p class="mut">${e.status === 401 ? 'Najprv zadaj kľúč v záložke Cloud.' : esc(e.message)}</p>`; }
}
$('m3Lib').addEventListener('click', async (e) => {
  const o = e.target.closest('[data-open]'), c = e.target.closest('[data-lcopy]'), d = e.target.closest('[data-ldel]');
  if (o) {
    run('Načítavam z knižnice…');
    try { const meta = await K.api('/api/lib/' + o.dataset.open); const r = await fetch(`/api/lib/${o.dataset.open}/file`); const b = await r.blob(); done(); loadModel([new File([b], meta.name + '.' + meta.ext)]); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    catch (er) { done(); toast(er.message); }
  }
  if (c) { const u = location.origin + '/m/' + c.dataset.lcopy; try { await navigator.clipboard.writeText(u); toast('Odkaz na 3D náhľad skopírovaný'); } catch { toast(u); } }
  if (d) {
    if (d.dataset.sure !== '1') { d.dataset.sure = '1'; d.textContent = 'Naozaj?'; setTimeout(() => { d.dataset.sure = ''; d.textContent = 'Zmazať'; }, 4000); return; }
    try { await K.api('/api/lib/' + d.dataset.ldel, { method: 'DELETE' }); libList(); } catch (er) { toast(er.message); }
  }
});
$('m3LibRef').onclick = libList;
libList();
