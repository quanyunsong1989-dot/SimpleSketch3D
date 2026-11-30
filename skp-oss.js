// .skp 열기 (공개판): Trimble SDK 없이 openskp(MIT, 오픈소스 해독기)로 읽는다.
// main.js가 따로 띄운 프로세스(utilityProcess)에서 돌려서, 큰 파일이 메모리를 많이 먹어도 앱 창은 안 꺼지게 한다.
// 돌려주는 모양은 skp.js(SDK판)의 readSkp와 같다 → io.js readSkp가 그대로 받음:
//   { units, newer, materials:[{key,name,color,opacity,tex,texW,texH}], layers:[{key,name,visible}],
//     defs:[{key,name,desc,isGroup,ents}], root: ents, camera, skipped }
//   ents = { verts:[x,y,z…](mm), faces:[{loops,mat,back,layer,hidden}], edges:[{a,b,soft,smooth,hidden,layer}], insts:[{def,m(16, mm),name,mat,layer,hidden}] }
const fs = require('fs');

const IN = 25.4;      // 스케치업 안은 인치

function hex(c) {
  const h = (x) => Math.max(0, Math.min(255, Math.round(x || 0))).toString(16).padStart(2, '0');
  return '#' + h(c.r) + h(c.g) + h(c.b);
}
function mime(b) {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
  return 'image/png';
}
// openskp 변환: 12~13개(3×3 회전·크기 + 이동 + 배율, 행 순서) 또는 16개(열 순서) → 열 순서 4×4, 이동은 mm
function mat16(m) {
  if (!m) return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  if (m.length >= 16) { const o = m.slice(0, 16); o[12] *= IN; o[13] *= IN; o[14] *= IN; return o; }
  const s = m.length >= 13 && m[12] !== 1 ? m[12] : 1;     // openskp transformPoint와 같은 배율 처리
  const a = m.slice(0, 12).map((v) => v * s);
  return [a[0], a[3], a[6], 0, a[1], a[4], a[7], 0, a[2], a[5], a[8], 0, a[9] * IN, a[10] * IN, a[11] * IN, 1];
}

function convert(model) {
  const skipped = { images: 0, texts: 0, dims: 0 };
  // 재질
  const materials = [], matKey = new Map();
  for (const m of model.materials || []) {
    const it = { key: materials.length + 1, name: m.name || '', color: hex(m.color || {}), opacity: Math.max(0.05, Math.min(1, m.transparency ?? 1)), tex: null, texW: 1000, texH: 1000 };
    const t = m.texture;
    if (t && t.data && t.data.length > 8) {
      const b = Buffer.from(t.data);
      it.tex = 'data:' + mime(b) + ';base64,' + b.toString('base64');
      it.texW = t.width > 0 ? t.width * IN : 1000;
      it.texH = t.height > 0 ? t.height * IN : it.texW;
    }
    materials.push(it);
    matKey.set(m.id, it.key);
  }
  const M = (id) => (id == null ? null : matKey.get(id) ?? null);
  // 태그 (Layer0 = 기본 태그 0)
  const layers = [], layKey = new Map();
  for (const l of model.layers || []) {
    if (!l.name || l.name === 'Layer0') continue;
    layers.push({ key: layers.length + 1, name: l.name, visible: !l.hidden });
    layKey.set(l.name, layers.length);
  }
  const Ly = (name) => (name ? layKey.get(name) || 0 : 0);
  // 정의: 모델에서 실제로 놓인 것만 (그림 정의는 건너뜀)
  const defs = [], defKey = new Map();
  const defOf = (id) => {
    if (defKey.has(id)) return defKey.get(id);
    const d = model.definitions.get(id);
    if (!d || d.isImage) { defKey.set(id, null); if (d && d.isImage) skipped.images++; return null; }
    const it = { key: defs.length + 1, name: d.name || '', desc: '', isGroup: !!d.isGroup, ents: null };
    defKey.set(id, it.key);
    defs.push(it);
    it.ents = readEnts(d);
    return it.key;
  };
  function readEnts(E) {
    const verts = [], vIdx = new Map();
    for (const v of E.vertices || []) { vIdx.set(v.id, verts.length / 3); verts.push(v.x * IN, v.y * IN, v.z * IN); }
    const edgeById = new Map();
    const edges = [];
    for (const e of E.edges || []) {
      edgeById.set(e.id, e);
      const a = vIdx.get(e.v1Id), b = vIdx.get(e.v2Id);
      if (a === undefined || b === undefined) continue;
      edges.push({ a, b, soft: !!e.soft, smooth: !!e.smooth, hidden: !!e.hidden, layer: Ly(e.layer) });
    }
    const faces = [];
    for (const f of E.faces || []) {
      // 고리 = 방향 붙은 선들 → 각 선의 시작점을 차례로
      let bad = false;
      const loops = (f.loops || []).map((lp) => lp.map((r) => {
        const e = edgeById.get(r.edgeId);
        const i = e ? vIdx.get(r.orientation < 0 ? e.v2Id : e.v1Id) : undefined;
        if (i === undefined) bad = true;
        return i;
      }));
      if (bad || !loops.length || loops[0].length < 3) continue;
      faces.push({ loops, mat: M(f.materialId), back: M(f.backMaterialId), layer: Ly(f.layer), hidden: !!f.hidden });
    }
    const insts = [];
    for (const i of E.instances || []) {
      const def = defOf(i.refIdx);
      if (!def) continue;
      insts.push({ def, m: mat16(i.matrix), name: i.name || '', mat: M(i.materialId), layer: Ly(i.layer), hidden: !!i.hidden });
    }
    skipped.texts += (E.texts || []).length;
    skipped.dims += (E.dimensions || []).length;
    return { verts, faces, edges, insts };
  }
  const root = readEnts(model.root);
  skipped.dims += (model.dimensions || []).length;
  return { units: 'mm', newer: false, materials, layers, defs, root, camera: null, skipped };
}

// openskp는 ES 모듈(earcut 3)을 써서 require 대신 import로 부름 (Electron 33의 Node 20은 require로 ES 모듈을 못 읽음)
async function readSkp(file) {
  const { SkpFile } = await import('openskp');
  let model;
  try { model = SkpFile.open(file).parse(); } catch (e) {
    const msg = String((e && e.message) || e);
    if (/not found|ENOENT/i.test(msg)) throw new Error('OSS:' + msg);
    throw new Error('BAD_FILE');
  }
  return convert(model);
}

if (process.parentPort) {
  process.parentPort.on('message', async (e) => {
    const msg = e.data || {};
    try {
      if (msg.cmd === 'read') process.parentPort.postMessage({ ok: true, data: await readSkp(msg.path) });
      else process.parentPort.postMessage({ ok: false, error: 'NO_WRITE' });
    } catch (err) {
      const s = String((err && err.message) || err);
      process.parentPort.postMessage({ ok: false, error: /^(BAD_FILE|OSS:)/.test(s) ? s : 'OSS:' + s });
    }
  });
}

module.exports = { readSkp, convert, mat16 };
