// Full-window viewer: orbit a model before the slicer opens. Images, video and
// text companions open here too.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadModel, loadSet, boxesOf, contactsOf, stage, disposeObject } from './meshload.js';
import { assess } from './assembly.js';
import { createWindTunnel, flowSupported } from './windtunnel.js';
import { h, icon, fmtNum, fmtSize, toast } from './ui.js';

const MESH = new Set(['stl', '3mf', 'obj', 'ply', 'glb', 'gltf', 'fbx']);
let current = null;

export function closeViewer() {
  const el = document.getElementById('viewer');
  // Whatever goes wrong while freeing the model, the viewer must still close,
  // or the Library button and Esc stop working.
  try { if (current) current.dispose(); }
  catch (e) { console.error('Viewer clean-up failed:', e); }
  finally {
    current = null;
    el.hidden = true;
    el.replaceChildren();
  }
}

export function isViewerOpen() { return !document.getElementById('viewer').hidden; }

export async function openViewer(file, actions = {}) {
  closeViewer();
  const el = document.getElementById('viewer');
  el.hidden = false;
  const stageEl = h('div', { class: 'v-stage' });
  const tools = h('div', { class: 'row' });
  el.append(
    h('div', { class: 'v-bar' },
      h('button', { class: 'btn', onClick: closeViewer, title: 'Back to library (Esc)' }, icon('left', 14), 'Library'),
      h('div', { class: 'title' }, file.name),
      tools,
      actions.onSlicer && h('button', { class: 'btn primary', onClick: actions.onSlicer }, icon('external', 14), 'Open in slicer'),
      h('button', { class: 'btn', onClick: () => window.api.native('reveal', { id: file.id }) }, icon('folder', 14), 'Reveal')),
    stageEl);

  if (MESH.has(file.ext)) return openMesh({ size: file.size, load: () => loadModel(`/file/${file.id}`, file.ext) }, stageEl, tools);
  const media = h('div', { class: 'media' });
  stageEl.append(media);
  const url = `/file/${file.id}`;
  if (file.kind === 'image' || file.ext === 'svg') media.append(h('img', { src: url }));
  else if (file.kind === 'video') media.append(h('video', { src: url, controls: true, autoplay: true }));
  else if (['txt', 'md', 'markdown', 'gcode', 'gco', 'dxf'].includes(file.ext) && file.size < 3e6) {
    media.append(h('pre', {}, (await (await fetch(url)).text()).slice(0, 400000)));
  } else if (file.thumb_state === 1) {
    media.append(h('img', { src: `/thumb/${file.id}?v=${file.thumb_ver}`, style: { background: 'none', minWidth: '320px', imageRendering: 'auto' } }));
  } else {
    media.append(h('div', { class: 'empty' }, icon('file', 40), h('h2', {}, 'No preview for .' + file.ext),
      h('p', {}, 'This type is indexed and searchable. Open it in its own app to see it.'),
      h('button', { class: 'btn', onClick: () => window.api.native('open_default', { id: file.id }) }, 'Open with default app')));
  }
}

/** Show several files together, each exactly where its own coordinates put it. */
export function openTogether(files, actions = {}) {
  closeViewer();
  const el = document.getElementById('viewer');
  el.hidden = false;
  const stageEl = h('div', { class: 'v-stage' });
  const tools = h('div', { class: 'row' });
  el.append(
    h('div', { class: 'v-bar' },
      h('button', { class: 'btn', onClick: closeViewer, title: 'Back to library (Esc)' }, icon('left', 14), 'Library'),
      h('div', { class: 'title' }, `${files.length} files together`),
      tools,
      actions.onSlicer && h('button', { class: 'btn primary', onClick: actions.onSlicer }, icon('external', 14), 'Open in slicer')),
    stageEl);
  return openMesh({ size: files.reduce((n, f) => n + (f.size || 0), 0), together: true, load: (progress, alive) => loadSet(files, progress, alive) }, stageEl, tools);
}

/** source.load(progress, alive) returns the model; source.together marks a set of files. */
async function openMesh(source, stageEl, tools) {
  const loadText = h('div', {}, `Loading ${fmtSize(source.size)}…`);
  const loading = h('div', { class: 'v-load' }, h('div', { class: 'spin' }), loadText);
  stageEl.append(loading);
  const canvas = h('canvas');
  stageEl.append(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.NeutralToneMapping;
  const scene = new THREE.Scene();
  const sky = new THREE.HemisphereLight(0xffffff, 0x55606c, 1.4);
  scene.add(sky);
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  scene.add(key);
  const cam = new THREE.PerspectiveCamera(32, 1, 0.1, 10000);
  const controls = new OrbitControls(cam, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;

  let raf = 0, alive = true, model = null, dirty = true, tunnel = null, last = 0;
  const resize = () => {
    const w = stageEl.clientWidth, hh = stageEl.clientHeight;
    if (!w || !hh) return;
    renderer.setSize(w, hh, false);
    cam.aspect = w / hh;
    cam.updateProjectionMatrix();
    if (tunnel) tunnel.resize();
    dirty = true;
  };
  const ro = new ResizeObserver(resize);
  ro.observe(stageEl);
  controls.addEventListener('change', () => { dirty = true; });
  const tick = (now = 0) => {
    if (!alive) return;
    raf = requestAnimationFrame(tick);
    const seconds = (now - last) / 1000;
    last = now;
    if (controls.update() || dirty || tunnel) {
      key.position.copy(cam.position).add(new THREE.Vector3(0.4, 0.9, 0.2).multiplyScalar(cam.position.length()));
      if (tunnel) tunnel.frame(Math.max(seconds, 0)); else renderer.render(scene, cam);
      dirty = false;
    }
  };
  current = {
    dispose() {
      alive = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      if (tunnel) { tunnel.dispose(); tunnel = null; }
      controls.dispose();
      // Hidden parts are out of the scene, so put them back to free them too.
      for (const p of pieces) if (p.home && !p.mesh.parent) p.home.add(p.mesh);
      if (model) { setNeutral(false); disposeObject(model.object); }
      if (gridHelper) { gridHelper.geometry.dispose(); gridHelper.material.dispose(); }
      for (const m of grays.values()) m.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };

  // Neutral colour: swap every material for a plain gray one (dark filament
  // colours are hard to read on the dark stage). The originals are kept and
  // put back when it is switched off.
  const grays = new Map();
  let pieces = []; // every mesh in the model, shown or not: {mesh, home}
  let gridHelper = null;
  let wire = false;
  let neutral = false;
  const grayFor = (flat) => {
    if (!grays.has(flat)) grays.set(flat, new THREE.MeshStandardMaterial({ color: 0xb9bdc3, roughness: 0.6, metalness: 0.03, side: THREE.DoubleSide, flatShading: flat }));
    const g = grays.get(flat);
    g.wireframe = wire;
    return g;
  };
  function setNeutral(on) {
    if (!model || on === neutral) return;
    neutral = on;
    pieces.forEach(({ mesh: m }) => {
      if (on) {
        m.userData.origMaterial = m.material;
        m.material = grayFor([].concat(m.material).some((x) => x.flatShading));
      } else if (m.userData.origMaterial) {
        m.material = m.userData.origMaterial;
        delete m.userData.origMaterial;
      }
    });
    dirty = true;
  }

  try {
    model = await source.load((i, n) => { loadText.textContent = `Loading ${i} of ${n}…`; }, () => alive);
  } catch (e) {
    loading.replaceChildren(icon('file', 36), h('div', {}, 'Could not open this model: ' + (e.message || e)));
    return;
  }
  if (!alive) { disposeObject(model.object); return; }
  loading.remove();
  // home = the group a mesh is taken out of to hide it. A file that is a single
  // mesh has none: it is the whole model, so it is never hidden.
  model.object.traverse((m) => { if (m.isMesh) pieces.push({ mesh: m, home: m.parent }); });
  const names = model.names || [];
  // Connector holes, modifiers and support shapes are not part of the print.
  const solid = pieces.filter((p) => !p.mesh.userData.helper);
  if (solid.length) for (const p of pieces) if (p.home && p.mesh.userData.helper) p.home.remove(p.mesh);
  const real = solid.length ? solid : pieces;
  const st = stage(model);
  scene.add(st.root);

  let gridOn = true, target, dist;
  const view = (x, y, z) => {
    controls.target.copy(target);
    cam.position.copy(target).addScaledVector(new THREE.Vector3(x, y, z).normalize(), dist);
    cam.up.set(0, 1, 0);
    controls.update();
    dirty = true;
  };
  const info = h('div', { class: 'v-info' });
  /** Size the ground, camera and figures to whatever is showing. */
  function frameModel() {
    st.fit();
    const r = st.radius;
    if (gridHelper) { scene.remove(gridHelper); gridHelper.geometry.dispose(); gridHelper.material.dispose(); }
    const span = Math.max(st.size.x, st.size.z) * 1.6 + 20;
    const step = Math.pow(10, Math.floor(Math.log10(Math.max(span, 1) / 3)));
    const div = Math.max(4, Math.min(80, Math.round(span / step)));
    gridHelper = new THREE.GridHelper(div * step, div, 0x4a5766, 0x2a333d);
    gridHelper.position.y = -r * 0.0005;
    gridHelper.visible = gridOn;
    scene.add(gridHelper);
    cam.near = r / 200; cam.far = r * 200; cam.updateProjectionMatrix();
    target = new THREE.Vector3(0, st.size.y / 2, 0);
    dist = (r / Math.sin((cam.fov * Math.PI) / 360)) * 1.15;
    view(0.9, 0.62, 1);
    let tris = 0;
    for (const { mesh } of real) if (mesh.parent) tris += (mesh.geometry.index ? mesh.geometry.index.count : mesh.geometry.getAttribute('position').count) / 3;
    const mm = model.zUp ? [st.size.x, st.size.z, st.size.y] : [st.size.x, st.size.y, st.size.z];
    info.replaceChildren(`${fmtNum(Math.round(tris))} triangles`, h('br'), mm.map((n) => n.toFixed(1)).join(' × ') + ' mm');
  }
  frameModel();

  // ---- parts and layouts
  const hidden = new Set(); // part numbers switched off
  let layout = 'plate';
  const partOf = (p) => p.mesh.userData.item;
  const partCount = new Set(real.map(partOf)).size;
  // Judge whole objects, or the pieces of a single object.
  const units = [];
  if (partCount > 1) {
    const byPart = new Map();
    for (const p of real) { if (!byPart.has(partOf(p))) byPart.set(partOf(p), []); byPart.get(partOf(p)).push(p.mesh); }
    units.push(...byPart.values());
  } else units.push(...real.map((p) => [p.mesh]));
  const canAssemble = !source.together && units.length > 1 && real.every((p) => p.mesh.userData.assembled) && layoutsDiffer(real.map((p) => p.mesh));
  let verdict = null;
  const judge = () => {
    if (!verdict) {
      const matrixOf = (m) => (source.together ? m.matrix : m.userData.assembled);
      const boxes = boxesOf(units, matrixOf);
      verdict = assess(boxes, contactsOf(units, matrixOf, boxes));
    }
    return verdict;
  };

  /** Run a change to the parts. The wind tunnel holds the model, so it restarts around it. */
  function rearrange(fn) {
    const windOn = !!tunnel;
    if (windOn) setTunnel(false);
    fn();
    for (const p of real) {
      if (!p.home) continue;
      if (hidden.has(partOf(p))) p.home.remove(p.mesh);
      else if (!p.mesh.parent) p.home.add(p.mesh);
    }
    frameModel();
    drawParts();
    if (windOn) setTunnel(true);
  }
  function setLayout(next) {
    rearrange(() => {
      layout = next;
      hidden.clear();
      for (const { mesh } of real) mesh.userData[next].decompose(mesh.position, mesh.quaternion, mesh.scale);
      if (next === 'assembled' && partCount > 1 && judge().status === 'partial') for (const i of judge().loose) hidden.add(units[i][0].userData.item);
    });
    for (const b of layoutSeg.children) b.classList.toggle('on', b.dataset.layout === layout);
    explain();
  }
  const layoutSeg = h('div', { class: 'seg' }, [['plate', 'Plate', 'Laid out for printing'], ['assembled', 'Assembled', 'The assembly layout saved in this file']].map(([id, label, title]) => {
    const b = h('button', { class: id === layout ? 'on' : '', title, onClick: () => {
      if (id === layout) return;
      setLayout(id);
      try { localStorage.viewerLayout = id; } catch { /* storage unavailable */ }
    } }, label);
    b.dataset.layout = id;
    return b;
  }));

  const note = h('div', { class: 'v-note', hidden: true });
  function say(text, action) {
    note.hidden = !text;
    note.replaceChildren(...(text ? [h('span', {}, text), action, h('button', { class: 'icon-btn', title: 'Dismiss', onClick: () => { note.hidden = true; } }, icon('x', 12))].filter(Boolean) : []));
  }
  /** Say plainly when the positions do not make an assembled model. */
  function explain() {
    if (layout !== 'assembled' && !source.together) return say('');
    const { status, loose, groups, overlapping } = judge();
    const set = source.together;
    const fitted = units.length - loose.length;
    const text = [];
    let action = null;
    if (status === 'scattered') text.push(set ? 'These files don’t appear to contain assembly positions: none of the parts fit together.' : 'This file doesn’t appear to contain assembly positions: none of the parts fit together in its saved layout.');
    else if (status === 'piled') text.push('These parts don’t appear to have assembly positions: they are all centred on the same spot.');
    else {
      if (set && fitted < units.length / 2) text.push(`Most of these files don’t appear to contain assembly positions: only ${fitted} of ${units.length} parts appear to fit together.`);
      else if (status === 'partial') text.push(`${fitted} of ${units.length} parts appear to fit together${set ? '' : ' in the saved layout'}${groups > 1 ? `, in ${groups} separate groups` : ''}.`);
      else if (groups > 1) text.push(`These parts form ${groups} separate groups.`);
      if (status === 'partial' && hidden.size) {
        text.push(loose.length === 1 ? 'The other one is hidden because it sits apart from the rest.' : `The other ${loose.length} are hidden because they sit apart from the rest.`);
        action = h('button', { class: 'btn small', onClick: () => { rearrange(() => hidden.clear()); explain(); } }, 'Show all');
      }
      if (overlapping && partCount > 1) text.push('Some parts take up much of the same space, so they may be alternatives. Use Parts to hide the ones you don’t want.');
    }
    if (model.failed && model.failed.length) text.push(`Could not read: ${model.failed.join(', ')}.`);
    say(text.join(' '), action);
  }

  const partList = h('div', { class: 'v-part-list' });
  const partPanel = h('div', { class: 'v-parts', hidden: true },
    h('div', { class: 'v-parts-head' }, h('b', {}, `${partCount} parts`), h('button', { class: 'btn small', onClick: () => { rearrange(() => hidden.clear()); explain(); } }, 'Show all')),
    partList);
  const boxOf = new Map();
  for (const item of partCount > 1 ? new Set(real.map(partOf)) : []) {
    const name = names[item] || `Part ${item + 1}`;
    const tick = h('input', { type: 'checkbox', onChange: () => {
      // Something always has to be showing.
      if (!tick.checked && hidden.size + 1 >= partCount) { tick.checked = true; return; }
      rearrange(() => { if (tick.checked) hidden.delete(item); else hidden.add(item); });
    } });
    boxOf.set(item, tick);
    partList.append(h('label', { class: 'v-part', title: name }, tick, h('span', {}, name)));
  }
  function drawParts() { for (const [item, tick] of boxOf) tick.checked = !hidden.has(item); }
  drawParts();
  const partsBtn = h('button', { class: 'btn', title: 'Show or hide individual parts', onClick: () => {
    partPanel.hidden = !partPanel.hidden;
    partsBtn.classList.toggle('on', !partPanel.hidden);
  } }, icon('layers', 14), 'Parts');
  stageEl.append(note, partPanel);

  const changeMaterials = (fn) => (tunnel ? tunnel.withMaterials(fn) : fn());
  const wireBtn = h('button', { class: 'btn', title: 'Wireframe', onClick: () => {
    wire = !wire;
    wireBtn.classList.toggle('on', wire);
    changeMaterials(() => { for (const { mesh: m } of pieces) for (const mat of [].concat(m.material, m.userData.origMaterial || [])) mat.wireframe = wire; });
    dirty = true;
  } }, icon('wire', 14));
  let neutralPref = false;
  try { neutralPref = localStorage.viewerNeutral === '1'; } catch { /* storage unavailable */ }
  setNeutral(neutralPref);
  const grayBtn = h('button', { class: 'btn' + (neutral ? ' on' : ''), title: 'Show in neutral gray instead of the colours stored in the file', onClick: () => {
    changeMaterials(() => setNeutral(!neutral));
    grayBtn.classList.toggle('on', neutral);
    try { localStorage.viewerNeutral = neutral ? '1' : '0'; } catch { /* storage unavailable */ }
  } }, icon('drop', 14), 'Gray');
  const gridBtn = h('button', { class: 'btn on', title: 'Ground grid', onClick: () => { gridOn = gridHelper.visible = !gridOn; gridBtn.classList.toggle('on', gridOn); dirty = true; } }, icon('grid', 14));
  function setTunnel(on) {
    if (tunnel) { tunnel.dispose(); tunnel = null; }
    if (on) {
      // An assembled model is tested whole; a print plate one thing at a time.
      try { tunnel = createWindTunnel({ renderer, scene, cam, controls, root: st.root, lights: [sky, key], stageEl, whole: source.together || layout === 'assembled' }); }
      catch (e) { toast('Could not start the wind tunnel: ' + (e.message || e), 'error'); }
    }
    stageEl.tunnel = tunnel; // for tests
    windBtn.classList.toggle('on', !!tunnel);
    dirty = true;
  }
  const windBtn = h('button', { class: 'btn', title: 'Put the model in a wind tunnel', onClick: () => {
    if (!tunnel && !flowSupported(renderer)) return toast('The wind tunnel needs a graphics card with floating-point textures.', 'error');
    setTunnel(!tunnel);
  } }, icon('wind', 14), 'Wind tunnel');
  tools.append(...[
    canAssemble && layoutSeg,
    h('div', { class: 'seg' },
      h('button', { onClick: () => view(0.9, 0.62, 1) }, 'Iso'),
      h('button', { onClick: () => view(0, 0, 1) }, 'Front'),
      h('button', { onClick: () => view(1, 0, 0) }, 'Side'),
      h('button', { onClick: () => view(0, 1, 0.0001) }, 'Top')),
    partCount > 1 && partsBtn, windBtn, grayBtn, wireBtn, gridBtn].filter(Boolean));

  stageEl.append(h('div', { class: 'v-hint' }, 'Drag to rotate · right-drag to pan · scroll to zoom'), info);
  let wanted = '';
  try { wanted = localStorage.viewerLayout; } catch { /* storage unavailable */ }
  if (source.together) { if (partCount > 1) partsBtn.click(); explain(); }
  else if (canAssemble && wanted === 'assembled' && !['scattered', 'piled'].includes(judge().status)) setLayout('assembled');
  resize();
  tick();
}

/** True when the saved assembly is more than the plate layout picked up and moved as one. */
function layoutsDiffer(meshes) {
  const rel = (key) => {
    const inv = meshes[0].userData[key].clone().invert();
    return meshes.map((m) => inv.clone().multiply(m.userData[key]).elements);
  };
  const a = rel('plate'), b = rel('assembled');
  return a.some((m, i) => m.some((n, k) => Math.abs(n - b[i][k]) > (k >= 12 ? 0.1 : 0.01)));
}
