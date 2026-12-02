// Riddle Gardens: rendering, input and play loop. World rules live in core.js.
(function () {
  'use strict';
  const C = window.Core, T = C.T;
  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage may be blocked */ } },
  };

  const randomSeed = () => 1 + Math.floor(Math.random() * 999999);
  const hashSeed = () => { const m = /^#garden-(\d{1,7})$/.exec(location.hash); return m ? Number(m[1]) : 0; };
  let blurOn = store.get('rg.blur', true);

  let L = null, st = null, undoStack = [], moves = 0, truths = [], readSigns = new Set(), won = false;
  const pl = { x: 0, z: 0, face: 0, ang: Math.PI, walk: 0 };
  // Shared play. role: 'solo', 'host' (this device owns the garden) or 'guest'. See "playing together" below.
  const net = {
    room: null, me: null, role: 'solo', host: null, peers: [], others: new Map(),
    seq: 0, lastSeq: -1, lastJson: '', lastPos: '', lastPub: 0, lastSweep: 0, lastApplied: false,
    reqId: 0, pending: 0, pendingAt: 0, handled: {}, acks: {}, declined: {}, gone: {}, loading: false, hostGone: 0,
    autoJoin: '', opening: false, joinFailed: '',
  };
  const WALL_H = 0.5, HEDGE_H = 0.44, PR = 0.27;
  const KEY_HEX = [0xd94f4f, 0x4f7fd9, 0x48a868], KEY_CSS = ['#d94f4f', '#4f7fd9', '#48a868'];
  const LEVER_HEX = [0x2bb3a3, 0xd15fa8];
  const PILLAR_HEX = 0x7a5ea8;
  const topOf = (c) => (L.cells[c] === T.HEDGE ? HEDGE_H : L.cells[c] === T.WALL ? WALL_H : 0);

  // ---------- three.js scene ----------
  const renderer = new THREE.WebGLRenderer({ canvas: $('view'), antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x86b871);
  const cam = new THREE.PerspectiveCamera(38, 1, 0.1, 200);
  scene.add(new THREE.HemisphereLight(0xfff6e2, 0x6f9460, 0.7));
  const sun = new THREE.DirectionalLight(0xffffff, 0.38);
  sun.position.set(-4, 8, 5);
  scene.add(sun);
  let world = null;

  // Tilt-shift: draw the scene to a texture, then blur it more the further a pixel is from the focus line.
  let target = null;
  const postScene = new THREE.Scene(), postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const postMat = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: null }, focus: { value: 0.5 }, px: { value: new THREE.Vector2() }, maxR: { value: 8 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: [
      'uniform sampler2D tDiffuse; uniform float focus; uniform vec2 px; uniform float maxR; varying vec2 vUv;',
      'void main(){',
      '  float r = smoothstep(0.13, 0.5, abs(vUv.y - focus)) * maxR;',
      '  vec3 acc = texture2D(tDiffuse, vUv).rgb; float w = 1.0;',
      '  for (int i = 0; i < 18; i++) {',
      '    float a = float(i) * 2.39996, rad = sqrt((float(i) + 0.5) / 18.0) * r;',
      '    acc += texture2D(tDiffuse, vUv + vec2(cos(a), sin(a)) * rad * px).rgb; w += 1.0;',
      '  }',
      '  vec3 c = acc / w; float l = dot(c, vec3(0.299, 0.587, 0.114));',
      '  gl_FragColor = vec4(mix(vec3(l), c, 1.14), 1.0);',
      '}'].join('\n'),
    depthTest: false, depthWrite: false,
  });
  postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMat));
  const focusPoint = new THREE.Vector3();

  let statueMesh = [], fixtureMesh = [], pillarMesh = [], leverMesh = [], gateMesh = [], keyMesh = [], toolMesh = [], bedMesh = [], playerMesh = null, ring = null;
  const anims = [];

  const matCache = {}, texCache = {};
  function mat(color, opts) {
    const key = color + JSON.stringify(opts || {});
    return matCache[key] || (matCache[key] = new THREE.MeshLambertMaterial(Object.assign({ color }, opts || {})));
  }
  function emojiTex(ch) {
    if (texCache[ch]) return texCache[ch];
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const g = cv.getContext('2d');
    g.font = '96px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(ch, 64, 72);
    return (texCache[ch] = new THREE.CanvasTexture(cv));
  }
  function drawTex(key, draw) {
    if (texCache[key]) return texCache[key];
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    draw(cv.getContext('2d'));
    return (texCache[key] = new THREE.CanvasTexture(cv));
  }
  // Number badge worn by a statue.
  const numTex = (n) => drawTex('num' + n, (g) => {
    g.fillStyle = '#fff8e1'; g.beginPath(); g.arc(64, 64, 56, 0, 7); g.fill();
    g.lineWidth = 9; g.strokeStyle = '#3d5a3a'; g.stroke();
    g.fillStyle = '#2c3f2a'; g.font = 'bold 84px Nunito, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(n), 64, 70);
  });
  // Arrow painted on a tile, pointing north; the tile mesh is turned to suit.
  const arrowTex = () => drawTex('arrow', (g) => {
    g.fillStyle = '#fffdf2';
    g.beginPath(); g.moveTo(64, 14); g.lineTo(110, 66); g.lineTo(80, 66); g.lineTo(80, 114); g.lineTo(48, 114); g.lineTo(48, 66); g.lineTo(18, 66); g.closePath(); g.fill();
  });
  function sprite(ch, size) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: emojiTex(ch), transparent: true, depthWrite: false }));
    sp.scale.set(size, size, 1);
    return sp;
  }
  function box(w, h, d, color, x, y, z, opts) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color, opts));
    m.position.set(x, y, z);
    return m;
  }
  function blob(r) {
    const m = new THREE.Mesh(new THREE.CircleGeometry(r, 20), new THREE.MeshBasicMaterial({ color: 0x24402a, transparent: true, opacity: 0.22, depthWrite: false }));
    m.rotation.x = -Math.PI / 2; m.position.y = 0.012;
    return m;
  }
  const cellX = (c) => c % L.W, cellY = (c) => (c / L.W) | 0;
  const FLOWER_HEX = [0, 0xe2574c, 0x4f7fd9, 0xf2c230];
  const ROOM_TINT = [[0xa3d184, 0x99c979], [0xb1d68f, 0xa7cd84], [0x9ccf8f, 0x92c684]];

  // Static scenery is drawn as instanced batches: one draw call per shape and colour.
  let batches = null;
  function sbox(w, h, d, color, x, y, z) {
    const k = 'b' + [w, h, d, color].join();
    let b = batches.get(k);
    if (!b) { b = { geo: () => new THREE.BoxGeometry(w, h, d), color, items: [] }; batches.set(k, b); }
    b.items.push(x, y, z);
  }
  function sball(r, color, x, y, z) {
    const k = 's' + r + ',' + color;
    let b = batches.get(k);
    if (!b) { b = { geo: () => new THREE.SphereGeometry(r, 8, 6), color, items: [] }; batches.set(k, b); }
    b.items.push(x, y, z);
  }
  function flushBatches() {
    const dummy = new THREE.Object3D();
    batches.forEach((b) => {
      const n = b.items.length / 3, mesh = new THREE.InstancedMesh(b.geo(), mat(b.color), n);
      for (let i = 0; i < n; i++) {
        dummy.position.set(b.items[i * 3], b.items[i * 3 + 1], b.items[i * 3 + 2]);
        dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      world.add(mesh);
    });
  }

  function buildStatue(s) {
    const g = new THREE.Group(), stt = L.statues[s];
    g.add(blob(0.36));
    let top = 0.55;
    if (stt.mech === 'slide') {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.34, 0.5, 18), mat(0x9fdcf0, { transparent: true, opacity: 0.8 }));
      m.position.y = 0.25; g.add(m);
    } else if (stt.mech === 'push') {
      g.add(box(0.64, 0.5, 0.64, 0x9a9d98, 0, 0.25, 0));
      g.add(box(0.5, 0.08, 0.5, 0xb4b7b1, 0, 0.54, 0));
      top = 0.62;
    } else if (stt.mech === 'leap') {
      const core = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.42, 10), mat(0xc77b3c));
      core.position.y = 0.21; g.add(core);
      for (let i = 0; i < 3; i++) {
        const t = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.05, 8, 18), mat(0xe39a4f));
        t.rotation.x = Math.PI / 2; t.position.y = 0.1 + i * 0.14; g.add(t);
      }
      g.add(box(0.5, 0.07, 0.5, 0xc77b3c, 0, 0.47, 0));
    } else if (stt.mech === 'twin') {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.32, 0.46, 6), mat(0xc9a23f));
      m.position.y = 0.23; g.add(m);
      g.add(box(0.46, 0.07, 0.46, 0xe0bd55, 0, 0.5, 0));
    } else {
      g.add(box(0.44, 0.34, 0.44, 0xa9773f, 0, 0.17, 0));
      g.add(box(0.5, 0.06, 0.5, 0x8f5f2c, 0, 0.37, 0));
      top = 0.42;
    }
    const sp = sprite(stt.emoji, 0.78);
    sp.position.y = top + 0.36;
    g.add(sp);
    if (L.numbers) {
      const b = new THREE.Sprite(new THREE.SpriteMaterial({ map: numTex(stt.num), transparent: true, depthWrite: false }));
      b.scale.set(0.36, 0.36, 1); b.position.set(0.32, top + 0.1, 0.12); b.renderOrder = 2;
      g.add(b);
    }
    return g;
  }

  function buildFixture(f) {
    const g = new THREE.Group();
    g.position.set(cellX(f.cell), topOf(f.cell), cellY(f.cell));
    if (f.type === 'sign' && f.stone) {
      g.add(box(0.34, 0.05, 0.34, 0xe9dfc4, 0, 0.5, 0));
      const sp = sprite('❓', 0.46); sp.position.y = 0.92; g.add(sp); g.userData.icon = sp;
    } else if (f.type === 'winch') {
      const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.5, 12), mat(0xd98a3a));
      drum.rotation.z = Math.PI / 2; drum.position.y = 0.24; g.add(drum);
      g.add(box(0.08, 0.3, 0.6, 0x7a5a36, -0.28, 0.15, 0)); g.add(box(0.08, 0.3, 0.6, 0x7a5a36, 0.28, 0.15, 0));
      const sp = sprite('⚙️', 0.44); sp.position.y = 0.78; g.add(sp);
    } else if (f.type === 'spin') {
      g.add(box(0.4, 0.3, 0.4, 0xb9ae92, 0, 0.15, 0));
      const sp = sprite('🔄', 0.46); sp.position.y = 0.66; g.add(sp);
    } else if (f.type === 'oracle') {
      g.add(box(0.3, 0.16, 0.3, 0x6a5a8a, 0, 0.08, 0));
      const sp = sprite('🔮', 0.52); sp.position.y = 0.5; g.add(sp);
    } else if (f.type === 'sign') {
      g.add(box(0.08, 0.4, 0.08, 0x7a5a36, 0, 0.2, 0));
      g.add(box(0.66, 0.42, 0.09, f.cross ? 0x6d8fc9 : 0xc79a61, 0, 0.56, 0));
      const sp = sprite('❓', 0.5); sp.position.y = 1.08; g.add(sp); g.userData.icon = sp;
    } else if (f.type === 'plaque') {
      g.add(box(0.56, 0.6, 0.16, 0xa4acb0, 0, 0.3, 0));
      const sp = sprite('📖', 0.46); sp.position.y = 0.9; g.add(sp);
    } else if (f.type === 'bell') {
      g.add(box(0.08, 0.5, 0.08, 0x7a5a36, 0, 0.25, 0));
      const sp = sprite('🔔', 0.56); sp.position.y = 0.78; g.add(sp);
    } else if (f.type === 'lever') {
      const col = f.kind === 'gate' ? LEVER_HEX[f.lever] : PILLAR_HEX;
      g.add(box(0.56, 0.18, 0.56, col, 0, 0.09, 0));
      const arm = new THREE.Group();
      arm.position.y = 0.16;
      const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.62, 8), mat(0x4a4038));
      stick.position.y = 0.31; arm.add(stick);
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 10), mat(col));
      knob.position.y = 0.64; arm.add(knob);
      g.add(arm); g.userData.arm = arm;
    }
    return g;
  }

  function buildGate(gt) {
    const g = new THREE.Group(), c = gt.c;
    g.position.set(cellX(c), 0, cellY(c));
    const walk = (q) => L.cells[q] === T.PATH || L.cells[q] === T.DOOR || L.cells[q] === T.FLOOR;
    const alongX = walk(c - L.W) || walk(c + L.W);   // corridor runs north-south, so the bar lies west-east
    const col = gt.kind === 'key' ? KEY_HEX[gt.key] : LEVER_HEX[gt.lever];
    const inner = new THREE.Group();
    const bw = alongX ? 0.96 : 0.16, bd = alongX ? 0.16 : 0.96;
    inner.add(box(bw, 0.14, bd, col, 0, 0.72, 0));
    inner.add(box(bw, 0.14, bd, col, 0, 0.3, 0));
    for (let i = -1; i <= 1; i++) inner.add(box(0.1, 0.78, 0.1, col, alongX ? i * 0.32 : 0, 0.39, alongX ? 0 : i * 0.32));
    if (gt.kind === 'key') {
      inner.add(box(0.26, 0.24, 0.26, 0xf2c84b, 0, 0.5, 0));
      const sp = sprite('🔒', 0.4); sp.position.y = 1.1; inner.add(sp);
    }
    g.add(inner); g.userData.inner = inner;
    return g;
  }
  function buildKey(k) {
    const g = new THREE.Group();
    g.position.set(cellX(k.c), 0, cellY(k.c));
    g.add(blob(0.2));
    const inner = new THREE.Group(), m = mat(KEY_HEX[k.id]);
    const ringM = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.05, 8, 16), m);
    ringM.position.y = 0.2; inner.add(ringM);
    inner.add(box(0.07, 0.34, 0.07, KEY_HEX[k.id], 0, -0.1, 0));
    inner.add(box(0.16, 0.07, 0.07, KEY_HEX[k.id], 0.08, -0.22, 0));
    inner.position.y = 0.55;
    g.add(inner); g.userData.inner = inner;
    return g;
  }

  // A watering can in its flower colour, or a hoe. Used for the pickups and for the one in the gardener's hand.
  const TOOL_CSS = ['#b98a4e', '#e2574c', '#4f7fd9', '#f2c230'];
  function toolModel(col) {
    const g = new THREE.Group();
    if (col === 0) {
      const shaft = box(0.06, 0.7, 0.06, 0x8f5f2c, 0, 0.1, 0); shaft.rotation.z = 0.35; g.add(shaft);
      g.add(box(0.26, 0.05, 0.14, 0x8d9088, -0.2, 0.42, 0));
    } else {
      const hex = FLOWER_HEX[col];
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.17, 0.26, 12), mat(hex));
      g.add(body);
      const spout = box(0.06, 0.3, 0.06, hex, 0.24, 0.06, 0); spout.rotation.z = -0.9; g.add(spout);
      g.add(box(0.12, 0.04, 0.12, 0xf4efe0, 0.36, 0.16, 0));
      const handle = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.025, 6, 12), mat(0xf4efe0));
      handle.position.set(-0.18, 0.02, 0); g.add(handle);
    }
    return g;
  }
  function buildTool(t) {
    const g = new THREE.Group();
    g.position.set(cellX(t.c), 0, cellY(t.c));
    g.add(blob(0.24));
    const inner = toolModel(t.col);
    inner.position.y = 0.5;
    g.add(inner); g.userData.inner = inner;
    return g;
  }
  // A flowerbed: dark soil, with one hidden flower patch per colour that refresh() shows or hides.
  function buildBed(b) {
    const x = cellX(b.c), y = cellY(b.c), R = C.makeRng(b.c * 31 + 5), patches = [null];
    sbox(0.94, 0.05, 0.94, 0x5d4126, x, 0.0, y);
    for (let i = -1; i <= 1; i++) sbox(0.8, 0.03, 0.08, 0x4a3320, x, 0.025, y + i * 0.26);
    for (let col = 1; col <= 3; col++) {
      const g = new THREE.Group(), hex = FLOWER_HEX[col];
      for (let i = 0; i < 9; i++) {
        const fx = (R.r() - 0.5) * 0.72, fz = (R.r() - 0.5) * 0.72;
        g.add(box(0.03, 0.14, 0.03, 0x3f7d4a, fx, 0.1, fz));
        const m = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), mat(hex));
        m.position.set(fx, 0.2, fz); g.add(m);
      }
      g.position.set(x, 0, y); g.visible = false;
      world.add(g); patches.push(g);
    }
    bedMesh.push({ b, patches });
  }
  function holdTool() {
    const inner = playerMesh.userData.inner, old = playerMesh.userData.tool;
    if (old) inner.remove(old);
    playerMesh.userData.tool = null;
    if (st.tool < 0) return;
    const m = toolModel(L.tools[st.tool].col);
    m.scale.set(0.7, 0.7, 0.7); m.position.set(0.3, 0.36, 0.12); m.rotation.y = -Math.PI / 2;
    inner.add(m); playerMesh.userData.tool = m;
  }
  function selectTool(id) {
    st.tool = st.tool === id ? -1 : id;
    holdTool(); refresh();
  }

  function gardener(hex) {
    const g = new THREE.Group();
    g.add(blob(0.3));
    const inner = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.26, 0.5, 14), mat(hex));
    body.position.y = 0.3; inner.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.21, 14, 12), mat(0xf6d7b0));
    head.position.y = 0.72; inner.add(head);
    const hat = new THREE.Mesh(new THREE.ConeGeometry(0.33, 0.22, 16), mat(0xe9cf7a));
    hat.position.y = 0.94; inner.add(hat);
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), mat(0xe8a98a));
    nose.position.set(0, 0.7, 0.2); inner.add(nose);
    g.add(inner); g.userData.inner = inner;
    return g;
  }

  function buildWorld() {
    if (world) {
      scene.remove(world);
      world.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    }
    world = new THREE.Group();
    scene.add(world);
    batches = new Map();
    statueMesh = []; fixtureMesh = []; pillarMesh = []; leverMesh = []; gateMesh = []; keyMesh = []; toolMesh = []; bedMesh = []; anims.length = 0;
    const R = C.makeRng(L.seed ^ 0x51ed);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(160, 160), mat(0x86b871));
    ground.rotation.x = -Math.PI / 2; ground.position.set(L.W / 2, -0.21, L.H / 2);
    world.add(ground);
    for (let c = 0; c < L.cells.length; c++) {
      const x = cellX(c), y = cellY(c), t = L.cells[c];
      if (t === T.FLOOR || t === T.ROCK) {
        let r = L.roomOf[c];
        if (r < 0) r = L.rooms.findIndex((rm) => x >= rm.x0 && x < rm.x0 + rm.w && y >= rm.y0 && y < rm.y0 + rm.h);
        sbox(1, 0.2, 1, ROOM_TINT[Math.max(0, r) % 3][(x + y) % 2], x, -0.1, y);
        if (t === T.ROCK) {
          const m = new THREE.Mesh(new THREE.DodecahedronGeometry(0.4, 0), mat(0x8d9088));
          m.position.set(x, 0.24, y); m.scale.set(1, 0.75, 1); m.rotation.y = R.r() * 3;
          world.add(m);
        }
        if (L.flower[c]) {
          const hex = FLOWER_HEX[L.flower[c]];
          const patch = new THREE.Mesh(new THREE.PlaneGeometry(0.92, 0.92), new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.3, depthWrite: false }));
          patch.rotation.x = -Math.PI / 2; patch.position.set(x, 0.006, y);
          world.add(patch);
          for (let i = 0; i < 6; i++) sball(0.07, hex, x + (R.r() - 0.5) * 0.74, 0.1, y + (R.r() - 0.5) * 0.74);
        }
        if (L.pond[c]) {
          sbox(0.96, 0.05, 0.96, 0x6fb7d9, x, 0.0, y);
          sball(0.1, 0x4f9a55, x - 0.2, 0.02, y + 0.15);
        }
        if (L.moss[c]) sbox(0.9, 0.05, 0.9, 0x355e33, x, 0.0, y);
        if (L.arrow[c] >= 0) {
          sbox(0.9, 0.04, 0.9, 0xe2a04a, x, 0.0, y);
          const ar = new THREE.Mesh(new THREE.PlaneGeometry(0.74, 0.74), new THREE.MeshBasicMaterial({ map: arrowTex(), transparent: true, depthWrite: false }));
          ar.rotation.x = -Math.PI / 2; ar.rotation.z = -L.arrow[c] * Math.PI / 2; ar.position.set(x, 0.03, y);
          world.add(ar);
        }
        if (L.pillarAt[c]) {
          const rim = new THREE.Mesh(new THREE.RingGeometry(0.36, 0.46, 24), new THREE.MeshBasicMaterial({ color: 0x4d3b6e, side: THREE.DoubleSide }));
          rim.rotation.x = -Math.PI / 2; rim.position.set(x, 0.008, y); world.add(rim);
          const m = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.7, 20), mat(PILLAR_HEX));
          m.position.set(x, -0.36, y); world.add(m);
          pillarMesh.push({ m, c });
        }
      } else if (t === T.PATH || t === T.DOOR) {
        sbox(1, 0.2, 1, (x + y) % 2 ? 0xe6d3a3 : 0xdfca96, x, -0.1, y);
      } else if (t === T.WALL) {
        sbox(1, WALL_H + 0.2, 1, 0xcdb994, x, (WALL_H - 0.2) / 2, y);
        sbox(1.04, 0.08, 1.04, 0xdccaa6, x, WALL_H, y);
      } else if (t === T.HEDGE) {
        sbox(1, HEDGE_H + 0.2, 1, (x * 7 + y * 3) % 5 ? 0x4f8a4a : 0x47803f, x, (HEDGE_H - 0.2) / 2, y);
      }
    }
    L.rooms.forEach((room) => {
      if (room.plate >= 0) {
        sbox(0.72, 0.07, 0.72, 0xa58fd0, cellX(room.plate), 0.0, cellY(room.plate));
        sbox(0.5, 0.09, 0.5, PILLAR_HEX, cellX(room.plate), 0.0, cellY(room.plate));
      }
      for (const w of room.winches) {
        const ns = Math.abs(w.step) !== 1;
        for (const c of [w.stand].concat(w.line)) sbox(ns ? 0.08 : 1, 0.03, ns ? 1 : 0.08, 0x9a7446, cellX(c), 0.005, cellY(c));
      }
      room.beds.forEach(buildBed);
      if (room.spin) {
        const q = room.spin.cells;
        const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.0, 0.05, 36), mat(0xd9d0b8));
        disc.position.set(cellX(q[0]) + 0.5, 0.0, cellY(q[0]) + 0.5); world.add(disc);
        const rimM = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.0, 36), new THREE.MeshBasicMaterial({ color: 0x8a8068, side: THREE.DoubleSide }));
        rimM.rotation.x = -Math.PI / 2; rimM.position.set(cellX(q[0]) + 0.5, 0.03, cellY(q[0]) + 0.5); world.add(rimM);
      }
    });
    flushBatches();
    for (let i = 0; i < 70; i++) {
      const side = R.int(0, 3), along = R.r(), out = 1.2 + R.r() * 3, s = 0.8 + R.r() * 0.6;
      const tx = side === 1 ? L.W - 1 + out : side === 3 ? -out : along * (L.W + 4) - 2;
      const tz = side === 0 ? -out : side === 2 ? L.H - 1 + out : along * (L.H + 4) - 2;
      world.add(box(0.2 * s, 0.5 * s, 0.2 * s, 0x7a5a36, tx, 0.25 * s - 0.2, tz));
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.62 * s, 1.5 * s, 7), mat(R.r() < 0.5 ? 0x3f7d4a : 0x4a8a52));
      cone.position.set(tx, 1.15 * s - 0.2, tz); world.add(cone);
    }
    L.statues.forEach((_, s) => { const g = buildStatue(s); statueMesh.push(g); world.add(g); });
    L.fixtures.forEach((f) => {
      const g = buildFixture(f); fixtureMesh.push(g); world.add(g);
      if (f.type === 'lever') leverMesh.push({ g, f });
    });
    L.gates.forEach((gt) => { const g = buildGate(gt); gateMesh.push(g); world.add(g); });
    L.keys.forEach((k) => { const g = buildKey(k); keyMesh.push(g); world.add(g); });
    L.tools.forEach((t) => { const g = buildTool(t); toolMesh.push(g); world.add(g); });
    playerMesh = gardener(0xd9694a);
    world.add(playerMesh);
    holdTool();
    ring = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.47, 28), new THREE.MeshBasicMaterial({ color: 0xfff1a8, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthTest: false }));
    ring.rotation.x = -Math.PI / 2; ring.renderOrder = 5;
    world.add(ring);
  }

  // ---------- state ----------
  // st.keys / st.opened / st.bits are bit masks: keys found, key gates unlocked, gate levers pulled.
  function snap() { return { pos: st.pos.slice(), lever: st.lever.slice(), held: st.held, carry: Object.assign({}, st.carry), keys: st.keys, tools: st.tools, opened: st.opened, bits: st.bits, px: pl.x, pz: pl.z }; }
  function pushUndo() { undoStack.push(snap()); if (undoStack.length > 300) undoStack.shift(); }
  function syncMeshes() {
    anims.length = 0;
    L.statues.forEach((_, s) => {
      const c = st.pos[s];
      if (c >= 0) statueMesh[s].position.set(cellX(c), 0, cellY(c));
    });
    refresh();
  }
  function refresh() {
    truths = L.clues.map((c) => C.evalClue(L, st.pos, c));
    L.fixtures.forEach((f, i) => {
      if (f.type !== 'sign') return;
      const icon = !readSigns.has(f.id) ? '❓' : truths[f.clue] ? '✅' : '📜';
      const sp = fixtureMesh[i].userData.icon;
      sp.material.map = emojiTex(icon); sp.material.needsUpdate = true;
    });
    L.keys.forEach((k, i) => { keyMesh[i].visible = !((st.keys >> k.id) & 1); });
    L.tools.forEach((t, i) => { toolMesh[i].visible = !((st.tools >> t.id) & 1); });
    for (const bm of bedMesh) for (let col = 1; col <= 3; col++) bm.patches[col].visible = st.pos[bm.b.slot] === col;
    if (st.tool >= 0 && !((st.tools >> st.tool) & 1)) { st.tool = -1; holdTool(); }
    let bh = '';
    for (const t of L.tools) if ((st.tools >> t.id) & 1) {
      bh += '<button type="button" data-tool="' + t.id + '"' + (st.tool === t.id ? ' class="on" aria-pressed="true"' : ' aria-pressed="false"') +
        ' style="background:' + TOOL_CSS[t.col] + '" aria-label="' + C.TOOL_NAMES[t.col] + '" title="' + C.TOOL_NAMES[t.col] + '">' + (t.col ? '💧' : '⛏️') + '</button>';
    }
    if ($('belt').innerHTML !== bh) $('belt').innerHTML = bh;
    let kh = '';
    for (const k of L.keys) if (((st.keys >> k.id) & 1) && !((st.opened >> k.gate) & 1)) kh += '<i class="key" style="background:' + KEY_CSS[k.id] + '" title="' + C.KEY_NAMES[k.id] + ' key"></i>';
    $('keys').innerHTML = kh ? 'Keys ' + kh : '';
    const left = L.clues.length - truths.filter(Boolean).length;
    $('progress').textContent = readSigns.size < L.clues.length
      ? readSigns.size + ' of ' + L.clues.length + ' signs found'
      : left ? left + (left === 1 ? ' clue' : ' clues') + ' still false' : 'All clues true';
    if (!won && st.held < 0 && truths.every(Boolean)) {
      won = true;
      setTimeout(showWin, 650);
    }
    if (net.role === 'host') publish();
  }
  function playerCell() { return Math.round(pl.z) * L.W + Math.round(pl.x); }
  const gateShut = (c) => { const g = L.gateAt[c]; return !!g && !C.gateOpen(g, st.opened, st.bits); };

  // A gardener about to act: where they stand and face, what they carry and hold.
  // key is 'host' for the player who owns the game state, or a guest's room label.
  function myCtx() { return { key: net.role === 'guest' ? net.me : 'host', pc: playerCell(), face: pl.face, held: st.held, tool: st.tool }; }

  // What would Interact do right now, for this gardener?
  function probe(ctx) {
    ctx = ctx || myCtx();
    const pc = ctx.pc, fc = pc + C.dirStep(L, ctx.face);
    if (fc < 0 || fc >= L.cells.length) return null;
    if (ctx.held >= 0) {
      const res = C.act(L, st.pos, st.lever, { t: 'put', s: ctx.held, c: fc }, pc);
      return res ? { t: 'put', c: fc, res, label: 'Set down' } : null;
    }
    const s = C.occupant(st.pos, fc);
    if (s >= 0) {
      const mech = L.statues[s].mech;
      if (mech === 'carry') return { t: 'pick', s, c: fc, label: 'Pick up' };
      const res = C.act(L, st.pos, st.lever, { t: 'move', s, d: ctx.face }, pc);
      return { t: res ? 'move' : 'stuck', s, res, c: fc, label: C.MECH[mech].verb };
    }
    if (gateShut(fc)) {
      const g = L.gateAt[fc];
      if (g.kind === 'key') return ((st.keys >> g.key) & 1) ? { t: 'unlock', g, c: fc, label: 'Unlock' } : { t: 'locked', g, c: fc, label: 'Locked' };
      return { t: 'barred', g, c: fc, label: 'Barred' };
    }
    if (L.bedAt[fc] >= 0) {
      if (ctx.tool < 0) return { t: 'bed', c: fc, label: 'Flowerbed' };
      const col = L.tools[ctx.tool].col;
      const res = C.act(L, st.pos, st.lever, { t: 'tool', c: fc, col }, pc);
      return { t: res ? 'tool' : 'toolno', col, res, c: fc, label: col ? 'Water' : 'Hoe' };
    }
    const f = L.fixtureAt[fc];
    if (!f) return null;
    const a = { t: f.type, f, c: fc, label: { sign: 'Read', plaque: 'Read', lever: 'Pull', bell: 'Ring', winch: 'Crank', spin: 'Turn', oracle: 'Ask' }[f.type] };
    if (f.type === 'winch' || f.type === 'spin') a.res = C.act(L, st.pos, st.lever, { t: f.type, room: f.room, i: f.i }, pc);
    else if (f.type === 'lever' && f.kind === 'pillar') a.res = C.act(L, st.pos, st.lever, { t: 'lever', room: f.room });
    return a;
  }

  function animate(dur, fn, done) { anims.push({ t: 0, dur, fn, done }); }

  function interact() {
    if (!L || $('veil').hidden === false) return;
    if (!$('dialog').hidden) { closeDialog(); return; }
    if (!$('notes').hidden) { $('notes').hidden = true; return; }
    if (won || anims.length || net.pending) return;
    const ctx = myCtx(), a = probe(ctx);
    if (!a) { if (st.held >= 0) toast('No room to set it down there.'); return; }
    // Things that only concern this gardener: reading, asking, and moves that cannot happen.
    if (a.t === 'stuck') {
      const mesh = statueMesh[a.s], bx = mesh.position.x;
      animate(0.22, (k) => { mesh.position.x = bx + Math.sin(k * Math.PI * 4) * 0.04; }, () => { mesh.position.x = bx; });
      toast(L.statues[a.s].name + " won't budge that way.");
    } else if (a.t === 'locked') {
      toast('Locked. It needs the ' + C.KEY_NAMES[a.g.key] + ' key.');
    } else if (a.t === 'barred') {
      toast('Barred. A ' + C.LEVER_NAMES[a.g.lever] + ' lever somewhere moves it.');
    } else if (a.t === 'sign') {
      readSigns.add(a.f.id);
      const c = L.clues[a.f.clue];
      refresh();
      showDialog(a.f.stone ? 'Carving on a rock' : a.f.cross ? 'Sign about two gardens' : 'Sign about the ' + L.rooms[c.rooms[0]].name + ' Garden',
        '<p class="clue">' + c.text + '</p><p class="state ' + (truths[a.f.clue] ? 'yes' : 'no') + '">' +
        (truths[a.f.clue] ? 'True right now.' : 'Not true yet.') + '</p>');
    } else if (a.t === 'plaque') {
      showDialog(L.rooms[a.f.room].name + ' Garden', rulesHtml(a.f.room));
    } else if (a.t === 'oracle') {
      const S = L.rooms[a.f.room].statues, k = S.filter((q) => st.pos[q] === L.target[q]).length;
      toast('The crystal glows: ' + k + ' of ' + S.length + ' statues here stand in their final place.');
    } else if (a.t === 'toolno') {
      toast(a.col ? 'Flowers already grow here. Only a bare bed takes new seed.' : 'This bed is already bare.');
    } else if (a.t === 'bed') {
      toast(st.tools ? 'A flowerbed. Tap a tool on the right to hold it.' : 'A flowerbed. Garden tools must lie somewhere among the hedges.');
    } else if ((a.t === 'winch' || a.t === 'spin') && !a.res) {
      toast(a.t === 'winch' ? 'The winch strains, but nothing on its rope can move.' : 'The table will not turn: it is empty, or a pillar is in the way.');
    } else if (a.t === 'lever' && a.f.kind === 'pillar' && !a.res) {
      toast('The lever is stuck. A statue stands on a sunken pillar.');
    } else {
      // Everything else changes the garden. A guest asks the host to do it.
      if (a.t === 'unlock') toast('The ' + C.KEY_NAMES[a.g.key] + ' key turns. The gate sinks away.');
      else if (a.t === 'lever' && a.f.kind === 'gate') {
        const n = L.gates.filter((g) => g.kind === 'lever' && g.lever === a.f.lever).length;
        toast(n === 1 ? 'A ' + C.LEVER_NAMES[a.f.lever] + ' gate moves somewhere.' : n + ' ' + C.LEVER_NAMES[a.f.lever] + ' gates move at once.');
      } else if (a.t === 'lever') toast('Stone grinds in the ' + L.rooms[a.f.room].name + ' Garden.');
      else if (a.t === 'tool') toast(a.col ? 'Fresh ' + C.FLOWERS[a.col] + ' spring up.' : 'The bed is bare soil again.');
      else if (a.t === 'bell') toast('The ' + L.rooms[a.f.room].name + ' Garden is back as you found it.');
      if (net.role === 'guest') { sendReq({ k: 'act', pc: ctx.pc, f: ctx.face, tl: ctx.tool }); return; }
      if (a.t !== 'put') pushUndo();
      exec(a, ctx, true);
    }
  }

  // Carry out a garden-changing action for the gardener in ctx. `mine` is true for this device's own player.
  function exec(a, ctx, mine) {
    const setHeld = (q) => {
      if (ctx.key === 'host') { st.held = q; return; }
      for (const k of Object.keys(st.carry)) if (st.carry[k] === ctx.key) delete st.carry[k];
      if (q >= 0) st.carry[q] = ctx.key;
    };
    if (a.t === 'move' || a.t === 'winch' || a.t === 'spin') {
      if (mine) apply(a.res, a.t === 'move' ? a.s : -1);
      else { const old = st.pos; st.pos = a.res.pos; st.lever = a.res.lever; moves++; tween(old); refresh(); }
    } else if (a.t === 'pick') {
      st.pos[a.s] = -1; setHeld(a.s);
      refresh();
    } else if (a.t === 'put') {
      const q = ctx.held;
      setHeld(-1); st.pos = a.res.pos; st.lever = a.res.lever; moves++;
      statueMesh[q].position.set(cellX(st.pos[q]), 0, cellY(st.pos[q]));
      refresh();
    } else if (a.t === 'unlock') {
      st.opened |= 1 << a.g.id;
      refresh();
    } else if (a.t === 'lever' && a.f.kind === 'gate') {
      st.bits ^= 1 << a.f.lever;
      refresh();
    } else if (a.t === 'lever') {
      st.lever = a.res.lever; moves++;
      refresh();
    } else if (a.t === 'tool') {
      st.pos = a.res.pos; moves++;
      refresh();
    } else if (a.t === 'bell') {
      const r = a.f.room, room = L.rooms[r], pc = playerCell();
      if (st.held >= 0 && L.statues[st.held].room === r) st.held = -1;
      room.statues.forEach((q) => { delete st.carry[q]; st.pos[q] = L.statues[q].start; });
      room.beds.forEach((b) => { st.pos[b.slot] = b.start; });
      st.lever[r] = L.lever0[r];
      if (mine && (L.roomOf[pc] === r || pc === room.doorCell)) { pl.x = cellX(room.outCell); pl.z = cellY(room.outCell); }
      syncMeshes();
    }
  }

  // Slide every statue that changed tile from where it was in `old` to where it is now.
  function tween(old) {
    const list = [];
    L.statues.forEach((_, q) => {
      const from = old[q], to = st.pos[q];
      if (!(to >= 0)) return;
      if (from >= 0 && from !== to) list.push([statueMesh[q], cellX(from), cellY(from), cellX(to), cellY(to)]);
      else statueMesh[q].position.set(cellX(to), 0, cellY(to));
    });
    if (list.length) animate(0.2, (k) => {
      const e = k * (2 - k);
      for (const m of list) m[0].position.set(m[1] + (m[3] - m[1]) * e, 0, m[2] + (m[4] - m[2]) * e);
    });
  }

  // Take on the result of Core.act and glide every statue that moved to its new tile.
  function apply(res, primary) {
    const old = st.pos, list = [];
    st.pos = res.pos; st.lever = res.lever; moves++;
    let longest = 1;
    old.forEach((from, s) => {
      const to = res.pos[s];
      if (s >= L.statues.length || from < 0 || to < 0 || from === to) return;
      const pts = (s === primary && res.trail ? res.trail : [from, to]).map((c) => [cellX(c), cellY(c)]);
      const seg = [];
      let len = 0;
      for (let i = 1; i < pts.length; i++) { const d = Math.abs(pts[i][0] - pts[i - 1][0]) + Math.abs(pts[i][1] - pts[i - 1][1]); seg.push(d); len += d; }
      longest = Math.max(longest, len);
      list.push({ mesh: statueMesh[s], pts, seg, len, hop: L.statues[s].mech === 'leap' && s === primary });
    });
    const mech = primary >= 0 ? L.statues[primary].mech : '';
    animate(mech === 'leap' ? 0.32 : mech === 'slide' ? 0.07 + 0.07 * longest : 0.2, (k) => {
      const e = mech === 'slide' ? k : k * (2 - k);
      for (const m of list) {
        let d = e * m.len, i = 0;
        while (i < m.seg.length - 1 && d > m.seg[i]) { d -= m.seg[i]; i++; }
        const f = m.seg[i] ? Math.min(1, d / m.seg[i]) : 1, p = m.pts[i], q = m.pts[i + 1];
        m.mesh.position.set(p[0] + (q[0] - p[0]) * f, m.hop ? Math.sin(k * Math.PI) * 0.8 : 0, p[1] + (q[1] - p[1]) * f);
      }
    }, refresh);
  }

  // `remote` is true when the host undoes on a guest's behalf: the host's own gardener then stays put.
  function undo(remote) {
    if (net.role === 'guest') { if (!net.pending && !won) sendReq({ k: 'undo' }); return; }
    if (won || anims.length || !undoStack.length) return;
    const q = undoStack.pop();
    st.pos = q.pos; st.lever = q.lever; st.held = q.held; st.carry = q.carry; st.keys = q.keys; st.tools = q.tools; st.opened = q.opened; st.bits = q.bits;
    if (remote !== true) { pl.x = q.px; pl.z = q.pz; }
    unstick();
    syncMeshes();
  }

  // ---------- playing together ----------
  // The host's device owns the garden. It shares the whole state in its room presence, which the
  // platform hands to everyone present and to late joiners. Guests show that state, walk about on
  // their own, and ask the host to act for them through a request field in their own presence.
  const ARTIFACT_URL = 'https://claude.ai/artifact/SdQ99rGqVrVZinT9pxVsqo';
  // Outside Claude (the web build) there is no platform room. The page then makes its own: the host's
  // browser takes direct WebRTC connections from the guests (PeerJS), and the invite link carries
  // the host's id as ?j=<id>, so opening the link is all a guest has to do.
  const WEB = !(window.claude && typeof window.claude.use === 'function');
  const joinId = WEB ? ((/[?&]j=([A-Za-z0-9_-]{4,64})/.exec(location.search) || [])[1] || '') : '';
  const inviteUrl = () => (WEB && net.me ? location.origin + location.pathname + '?j=' + net.me : ARTIFACT_URL);

  // A stand-in for the platform room with the two calls the game uses: presence(patch) and onPeers(fn).
  // Star shaped: guests send their presence to the host, the host sends everyone the whole table.
  function webRoom(hostId) {
    return new Promise((resolve, reject) => {
      if (typeof window.Peer !== 'function') { reject(new Error('no peer library')); return; }
      const hosting = !hostId, mine = {}, table = {}, conns = new Map();
      let myId = '', up = null, handler = null, errFn = null, dirty = false, timer = 0, dead = false, ready = false;
      const peer = new window.Peer();
      const emit = () => {
        if (!handler || dead) return;
        handler({ peers: Object.keys(table).map((id) => ({ peer: id, sameTab: id === myId, isMe: id === myId, presence: table[id] })) });
      };
      const flush = () => {
        timer = 0;
        if (!dirty || dead) return;
        dirty = false;
        table[myId] = Object.assign({}, mine);
        if (hosting) { const msg = { t: 's', peers: table }; conns.forEach((c) => { if (c.open) c.send(msg); }); }
        else if (up && up.open) up.send({ t: 'p', presence: mine });
        emit();
      };
      const touch = () => { dirty = true; if (!timer) timer = setTimeout(flush, 80); };
      const fail = (message) => {
        if (dead) return;
        if (!ready) { dead = true; try { peer.destroy(); } catch (e) { /* already gone */ } reject(new Error(message)); return; }
        dead = true;
        try { peer.destroy(); } catch (e) { /* already gone */ }
        if (errFn) errFn({ code: 'upstream_error', message });
      };
      const room = {
        get id() { return myId; },
        presence(patch) {
          for (const k of Object.keys(patch)) { if (patch[k] === null) delete mine[k]; else mine[k] = patch[k]; }
          touch();
          return Promise.resolve();
        },
        onPeers(fn, onErr) { handler = fn; errFn = onErr || null; touch(); return () => { handler = null; }; },
        close() { dead = true; clearTimeout(timer); try { peer.destroy(); } catch (e) { /* already gone */ } },
      };
      peer.on('open', (id) => {
        myId = id; table[id] = {};
        if (hosting) { ready = true; resolve(room); return; }
        up = peer.connect(hostId, { reliable: true });
        setTimeout(() => { if (!ready) fail('no direct connection'); }, 10000);
        up.on('open', () => { ready = true; resolve(room); touch(); });
        up.on('data', (d) => {
          if (!d || d.t !== 's' || !d.peers || typeof d.peers !== 'object') return;
          for (const k of Object.keys(table)) delete table[k];
          for (const id of Object.keys(d.peers).slice(0, 12)) if (d.peers[id] && typeof d.peers[id] === 'object') table[id] = d.peers[id];
          table[myId] = Object.assign({}, mine);
          emit();
        });
        up.on('close', () => { for (const k of Object.keys(table)) if (k !== myId) delete table[k]; emit(); });
        up.on('error', () => fail('connection to the host failed'));
      });
      peer.on('connection', (c) => {
        if (!hosting || conns.size >= 7) { try { c.close(); } catch (e) { /* nothing to close */ } return; }
        conns.set(c.peer, c);
        const drop = () => { if (conns.get(c.peer) === c) { conns.delete(c.peer); delete table[c.peer]; touch(); } };
        c.on('open', touch);
        c.on('data', (d) => { if (d && d.t === 'p' && d.presence && typeof d.presence === 'object') { table[c.peer] = d.presence; touch(); } });
        c.on('close', drop);
        c.on('error', drop);
      });
      // Losing the broker only stops new guests finding the host; open connections carry on.
      peer.on('disconnected', () => { if (!dead) { try { peer.reconnect(); } catch (e) { /* retried on the next drop */ } } });
      peer.on('error', (e) => { if (!ready || (e && (e.type === 'peer-unavailable' || e.type === 'browser-incompatible'))) fail(e && e.type ? e.type : 'error'); });
      setTimeout(() => { if (!ready) fail('timeout'); }, 15000);
    });
  }
  function roomLost() { const was = net.role; net.room = null; if (was !== 'solo') leaveGame('The link to the other gardeners was lost.'); }
  function useRoom(room) { net.room = room; if (room.id) net.me = room.id; room.onPeers(onPeers, roomLost); }
  const PLAYER_HEX = [0x4f7fd9, 0x8a5fc9, 0x2bb3a3, 0xd15fa8, 0xe2a04a, 0x5a8f3c];
  const CHANGES = { move: 1, pick: 1, put: 1, unlock: 1, lever: 1, winch: 1, spin: 1, bell: 1, tool: 1 };
  const validSeed = (v) => Number.isInteger(v) && v >= 1 && v <= 9999999;
  const say = (patch) => { if (net.room) net.room.presence(patch).catch(() => {}); };

  function gamePeers() {
    if (net.role === 'solo' || !net.me) return [];
    const hostKey = net.role === 'host' ? net.me : net.host;
    return net.peers.filter((p) => !p.sameTab && p.presence && (p.peer === hostKey || p.presence.j === hostKey));
  }
  function openGames() {
    return net.peers.filter((p) => !p.sameTab && p.presence && p.presence.h === 1 && p.presence.g && validSeed(p.presence.g.seed));
  }
  function updateMp() {
    const n = gamePeers().length + 1;
    $('mp').textContent = net.role === 'host' ? 'Hosting · ' + n + (n === 1 ? ' gardener' : ' gardeners')
      : net.role === 'guest' ? 'Shared garden · ' + n + ' gardeners' : '';
  }

  function onPeers(change) {
    net.peers = change.peers;
    const me = change.peers.find((p) => p.sameTab);
    if (me) net.me = me.peer;
    if (net.role === 'host') hostTick();
    else if (net.role === 'guest') syncFromHost();
    else if (net.autoJoin) { if (openGames().some((p) => p.peer === net.autoJoin)) { const id = net.autoJoin; net.autoJoin = ''; joinGame(id); } }
    else offerJoin();
    updateMp();
  }

  // --- host side ---
  function publish() {
    const g = {
      seed: L.id, pos: Array.from(st.pos, (v) => (v === undefined ? null : v)), lv: st.lever, k: st.keys, t: st.tools,
      o: st.opened, b: st.bits, r: Array.from(readSigns), m: moves, c: Object.keys(st.carry).map((k) => [Number(k), st.carry[k]]), hh: st.held, ak: net.acks,
    };
    const js = JSON.stringify(g);
    if (js === net.lastJson) return;
    net.lastJson = js; g.q = ++net.seq;
    say({ h: 1, j: null, rq: null, rd: null, g });
  }
  function hostGame() {
    if (WEB && !net.room) {
      if (net.opening) return;
      net.opening = true;
      toast('Opening a room…');
      webRoom('').then((room) => { net.opening = false; useRoom(room); hostGame(); })
        .catch(() => { net.opening = false; toast('Could not open a room. Check your connection and try again.'); });
      return;
    }
    if (!net.room || !net.me) { toast('Playing together is not available in this view.'); return; }
    if (net.role === 'guest') return;
    if (net.role !== 'host') { net.role = 'host'; net.acks = {}; net.handled = {}; net.lastJson = ''; }
    publish(); updateMp();
    showInvite();
  }
  function hostTick() {
    if (!L || !$('veil').hidden) return;
    let changed = false;
    for (const p of net.peers) {
      const pr = p.presence;
      if (p.sameTab || !pr || pr.j !== net.me) continue;
      if (Array.isArray(pr.rd)) for (const id of pr.rd.slice(0, 60)) {
        if (Number.isInteger(id) && L.fixtures[id] && L.fixtures[id].type === 'sign' && !readSigns.has(id)) { readSigns.add(id); changed = true; }
      }
      if (Number.isFinite(pr.x) && Number.isFinite(pr.z)) {
        const c = Math.round(pr.z) * L.W + Math.round(pr.x);
        const key = L.keyAt[c], tool = L.toolAt[c];
        if (key && !((st.keys >> key.id) & 1)) { st.keys |= 1 << key.id; toast('Another gardener found the ' + C.KEY_NAMES[key.id] + ' key.'); changed = true; }
        if (tool && !((st.tools >> tool.id) & 1)) { st.tools |= 1 << tool.id; toast('Another gardener found the ' + C.TOOL_NAMES[tool.col] + '.'); changed = true; }
      }
      const rq = pr.rq;
      if (rq && Number.isInteger(rq.id) && net.handled[p.peer] !== rq.id) {
        net.handled[p.peer] = rq.id; net.acks[p.peer] = rq.id;
        if (!won) handleReq(p.peer, rq);
        changed = true;
      }
    }
    if (changed) { unstick(); refresh(); }
  }
  function handleReq(peer, rq) {
    if (rq.k === 'undo') { undo(true); return; }
    if (rq.k !== 'act' || !Number.isInteger(rq.pc) || rq.pc < 0 || rq.pc >= L.cells.length || ![0, 1, 2, 3].includes(rq.f)) return;
    const t = L.cells[rq.pc];
    if (t !== T.FLOOR && t !== T.PATH && t !== T.DOOR) return;
    let held = -1;
    for (const k of Object.keys(st.carry)) if (st.carry[k] === peer) held = Number(k);
    const tool = Number.isInteger(rq.tl) && L.tools[rq.tl] && ((st.tools >> rq.tl) & 1) ? rq.tl : -1;
    const ctx = { key: peer, pc: rq.pc, face: rq.f, held, tool }, a = probe(ctx);
    if (!a || !CHANGES[a.t]) return;
    if ((a.t === 'winch' || a.t === 'spin' || (a.t === 'lever' && a.f.kind === 'pillar')) && !a.res) return;
    if (a.t !== 'put') pushUndo();
    exec(a, ctx, false);
  }
  // A statue nobody carries any more (its gardener left) goes back onto a free tile of its garden.
  function dropOrphans(keep) {
    let any = false;
    L.statues.forEach((stt, q) => {
      if (st.pos[q] >= 0 || q === st.held || (keep && keep(q))) return;
      const spot = [stt.start].concat(L.rooms[stt.room].cellList).find((c) => C.statueFree(L, st.pos, st.lever, c, stt.room));
      if (spot === undefined) return;
      st.pos[q] = spot; delete st.carry[q]; any = true;
    });
    if (any) syncMeshes();
  }

  // --- guest side ---
  function sendReq(o) {
    o.id = ++net.reqId;
    net.pending = o.id; net.pendingAt = performance.now();
    say({ rq: o });
  }
  function joinGame(peer) {
    if (!net.room || net.role !== 'solo') return;
    net.role = 'guest'; net.host = peer; net.lastSeq = -1; net.pending = 0; net.hostGone = 0;
    net.reqId = Math.floor(Math.random() * 1e6);
    say({ h: null, g: null, j: peer, rq: null });
    $('notes').hidden = true;
    syncFromHost(); updateMp();
  }
  function syncFromHost() {
    const h = net.peers.find((p) => p.peer === net.host);
    if (!h || !h.presence || h.presence.h !== 1 || !h.presence.g) { if (!net.hostGone) net.hostGone = performance.now(); return; }
    net.hostGone = 0;
    const g = h.presence.g;
    if (!validSeed(g.seed) || !Array.isArray(g.pos) || net.loading) return;
    if (!L || L.id !== g.seed) { net.loading = true; net.lastSeq = -1; startLevel(g.seed); return; }
    if (g.ak && g.ak[net.me] === net.pending) net.pending = 0;
    if (g.q === net.lastSeq) return;
    net.lastSeq = g.q;
    applyShared(g);
  }
  // Take on the host's state. Everything in g came over the room, so it is checked before use.
  function applyShared(g) {
    const n = L.statues.length, old = st.pos, pos = [];
    for (let i = 0; i < g.pos.length && i < 40; i++) { const v = g.pos[i]; if (Number.isInteger(v) && v >= -1 && v < L.cells.length) pos[i] = v; }
    for (let q = 0; q < n; q++) if (pos[q] === undefined) return;
    for (const room of L.rooms) for (const b of room.beds) if (!(pos[b.slot] >= 0 && pos[b.slot] <= 3)) return;
    const keys = g.k | 0, tools = g.t | 0;
    for (const k of L.keys) if (((keys >> k.id) & 1) && !((st.keys >> k.id) & 1) && net.lastApplied) toast('The ' + C.KEY_NAMES[k.id] + ' key has been found.');
    for (const t of L.tools) if (((tools >> t.id) & 1) && !((st.tools >> t.id) & 1)) {
      if (net.lastApplied) toast('The ' + C.TOOL_NAMES[t.col] + ' has been found.');
      if (st.tool < 0) st.tool = t.id;
    }
    net.lastApplied = true;
    st.pos = pos; st.lever = L.lever0.map((_, r) => (g.lv && g.lv[r] ? 1 : 0));
    st.keys = keys; st.tools = tools; st.opened = g.o | 0; st.bits = g.b | 0; moves = g.m | 0;
    if (Array.isArray(g.r)) for (const id of g.r.slice(0, 60)) if (Number.isInteger(id) && L.fixtures[id] && L.fixtures[id].type === 'sign') readSigns.add(id);
    st.carry = {}; st.held = -1;
    if (Array.isArray(g.c)) for (const e of g.c.slice(0, 12)) {
      if (!Array.isArray(e) || !Number.isInteger(e[0]) || e[0] < 0 || e[0] >= n || typeof e[1] !== 'string' || pos[e[0]] >= 0) continue;
      st.carry[e[0]] = e[1];
      if (e[1] === net.me) st.held = e[0];
    }
    tween(old); holdTool(); unstick(); refresh();
  }
  function leaveGame(msg) {
    const was = net.role;
    net.role = 'solo'; net.host = null; net.pending = 0; net.hostGone = 0; net.lastApplied = false; net.lastJson = '';
    say({ h: null, g: null, j: null, rq: null, rd: null });
    if (WEB && net.room) {
      net.room.close(); net.room = null; net.me = null; net.peers = []; net.autoJoin = '';
      try { if (joinId) history.replaceState(null, '', location.pathname + location.hash); } catch (e) { /* history may be unavailable */ }
    }
    if (L && st) { st.carry = {}; dropOrphans(); }
    if (msg && was !== 'solo') toast(msg);
    updateMp();
  }
  function offerJoin() {
    if (!L || won || !$('veil').hidden || net.role !== 'solo') return;
    const h = openGames().find((p) => !net.declined[p.peer]);
    if (!h) return;
    net.declined[h.peer] = 1;
    dialogAction = null;
    showDialog('A shared garden is open', '<p class="clue">Another gardener is in Garden #' + h.presence.g.seed + ' and has invited company.</p>' +
      '<div class="mprow"><button id="joinYes" class="primary" type="button">Join their garden</button></div>', 'Play alone');
    $('joinYes').onclick = () => { $('dialog').hidden = true; joinGame(h.peer); };
  }
  function showInvite() {
    dialogAction = null;
    const url = inviteUrl();
    showDialog('Play together', '<canvas id="qr" width="220" height="220" aria-label="QR code for this page"></canvas>' +
      '<p class="dim link">' + url + '</p>' +
      '<ul class="rules">' + (WEB ? '<li>Other players scan the code. The page opens and puts them in your garden.</li>'
        : '<li>Other players scan the code, open the page signed in to Claude, and tap <b>Join their garden</b>.</li>' +
          '<li>They need access to this page first. Share it with them from its Share menu.</li>') +
      '<li>Your device runs the garden. Keep this page open. If you leave, the others carry on alone.</li></ul>', 'Done');
    const cv = $('qr');
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(url); qr.make();
      const n = qr.getModuleCount(), cell = Math.floor(220 / (n + 4)), off = Math.floor((220 - cell * n) / 2), g = cv.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, 220, 220);
      g.fillStyle = '#1d2b1f';
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) g.fillRect(off + x * cell, off + y * cell, cell, cell);
    } catch (e) { cv.hidden = true; }
  }
  // A gardener must never end up inside a statue, a raised pillar or a shut gate after someone else's move.
  function blocked(c) {
    const t = L.cells[c];
    if (t === T.FLOOR) return C.raised(L, st.lever, c) || C.occupant(st.pos, c) >= 0;
    if (t === T.DOOR || t === T.PATH) return gateShut(c);
    return true;
  }
  function unstick() {
    const pc = playerCell();
    if (!blocked(pc)) return;
    const seen = new Set([pc]), queue = [pc];
    for (let i = 0; i < queue.length && i < 600; i++) {
      for (const c of [queue[i] - L.W, queue[i] + 1, queue[i] + L.W, queue[i] - 1]) {
        if (c < 0 || c >= L.cells.length || seen.has(c)) continue;
        seen.add(c);
        if (!blocked(c)) { pl.x = cellX(c); pl.z = cellY(c); return; }
        queue.push(c);
      }
    }
  }
  // Runs every frame: send my position, draw the other gardeners, notice people leaving.
  function netFrame(now, dt) {
    if (!net.room || net.role === 'solo') {
      net.others.forEach((o) => { if (o.g && o.g.parent) o.g.parent.remove(o.g); });
      net.others.clear();
      return;
    }
    if (now - net.lastPub > 120) {
      net.lastPub = now;
      const p = { x: Math.round(pl.x * 100) / 100, z: Math.round(pl.z * 100) / 100, a: Math.round(pl.ang * 100) / 100 };
      if (net.role === 'guest') p.rd = Array.from(readSigns);
      const js = JSON.stringify(p);
      if (js !== net.lastPos) { net.lastPos = js; say(p); }
    }
    if (net.pending && now - net.pendingAt > 2500) net.pending = 0;
    if (net.role === 'guest' && net.hostGone && now - net.hostGone > 6000) { leaveGame('The host has left. You carry on alone from here.'); return; }
    const live = new Set();
    for (const p of gamePeers()) {
      const pr = p.presence;
      if (!Number.isFinite(pr.x) || !Number.isFinite(pr.z)) continue;
      live.add(p.peer);
      const tx = Math.max(0, Math.min(L.W - 1, pr.x)), tz = Math.max(0, Math.min(L.H - 1, pr.z));
      let o = net.others.get(p.peer);
      if (!o) { o = { g: null, x: tx, z: tz, a: 0, walk: 0 }; net.others.set(p.peer, o); }
      if (!o.g || o.g.parent !== world) {
        let h = 0;
        for (let i = 0; i < p.peer.length; i++) h = (h * 31 + p.peer.charCodeAt(i)) >>> 0;
        o.g = gardener(PLAYER_HEX[h % PLAYER_HEX.length]); world.add(o.g);
        o.x = tx; o.z = tz;
      }
      const moving = Math.abs(tx - o.x) + Math.abs(tz - o.z) > 0.03, k = Math.min(1, dt * 10);
      o.x += (tx - o.x) * k; o.z += (tz - o.z) * k;
      let d = (Number.isFinite(pr.a) ? pr.a : 0) - o.a;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      o.a += d * k; o.walk += dt * 11;
      o.g.position.set(o.x, 0, o.z);
      o.g.userData.inner.rotation.y = o.a;
      o.g.userData.inner.position.y = moving ? Math.abs(Math.sin(o.walk)) * 0.07 : 0;
    }
    net.others.forEach((o, key) => { if (!live.has(key)) { if (o.g && o.g.parent) o.g.parent.remove(o.g); net.others.delete(key); } });
    // Statues in someone else's arms float above that gardener.
    L.statues.forEach((_, q) => {
      if (st.pos[q] >= 0 || q === st.held) return;
      const who = st.carry[q] !== undefined ? st.carry[q] : net.role === 'guest' ? net.host : null;
      const o = who && net.others.get(who);
      if (o) statueMesh[q].position.set(o.x, 1.0, o.z);
    });
    // The host puts down what a departed guest was carrying.
    if (net.role === 'host' && now - net.lastSweep > 1000) {
      net.lastSweep = now;
      const here = new Set(gamePeers().map((p) => p.peer));
      let lost = false;
      for (const k of Object.keys(st.carry)) {
        const peer = st.carry[k];
        if (here.has(peer)) { delete net.gone[peer]; continue; }
        if (!net.gone[peer]) net.gone[peer] = now;
        else if (now - net.gone[peer] > 6000) { delete st.carry[k]; delete net.gone[peer]; lost = true; }
      }
      if (lost) dropOrphans((q) => st.carry[q] !== undefined);
    }
  }
  if (!WEB) {
    window.claude.use('room').then((room) => { if (room) useRoom(room); }).catch(() => {});
  } else if (joinId) {
    // Arrived by an invite link: connect first, then grow the host's garden rather than one of our own.
    net.autoJoin = joinId;
    const alone = (why) => {
      if (net.role !== 'solo' || L) return;
      net.autoJoin = '';
      if (net.room) { net.room.close(); net.room = null; net.me = null; }
      net.joinFailed = why;
      startLevel(store.get('rg.cur', 0) || randomSeed());
    };
    const attempt = (n) => {
      $('veilText').textContent = 'Joining the shared garden…' + (n > 1 ? ' (try ' + n + ' of 3)' : '');
      webRoom(joinId).then((room) => {
        useRoom(room);
        setTimeout(() => alone('The host was found but sent no garden. Ask them to keep the game open on their screen.'), 15000);
      }).catch((e) => {
        if (n < 3) { setTimeout(() => attempt(n + 1), 1200); return; }
        const t = e && e.message;
        alone(t === 'peer-unavailable' ? 'The host could not be found. Their page may be closed or asleep, or the code is from an older session.'
          : t === 'no peer library' ? 'The connection library did not load. Check your internet connection.'
          : 'The two devices could not reach each other (' + (t || 'unknown') + '). Being on the same Wi-Fi usually fixes this.');
      });
    };
    attempt(1);
  }

  // ---------- panels ----------
  function rulesHtml(r) {
    const room = L.rooms[r];
    const mechs = Array.from(new Set(room.statues.map((s) => L.statues[s].mech)));
    let h = '<ul class="rules">';
    for (const m of mechs) {
      const who = room.statues.filter((s) => L.statues[s].mech === m).map((s) => L.statues[s].emoji).join(' ');
      h += '<li><b>' + who + '</b> ' + C.MECH[m].rule + '</li>';
    }
    if (room.lever) h += '<li><b>Purple pillars</b> rise and sink when you pull the purple lever, hidden somewhere among the hedges.</li>';
    for (const g of room.gadgets) h += '<li><b>' + C.GADGET[g].name + '.</b> ' + C.GADGET[g].rule + '</li>';
    if (L.numbers) h += '<li><b>Numbers.</b> Each statue wears a number. Some signs speak of them.</li>';
    if (L.oracle) h += '<li><b>Crystal 🔮.</b> Ask it how many statues here already stand in their final place.</li>';
    h += '<li>Statues never leave their garden. Ring the 🔔 on this wall to put the garden back.</li></ul>';
    return h;
  }
  function showDialog(title, html, button) {
    $('dialogTitle').textContent = title;
    $('dialogBody').innerHTML = html;
    $('dialogBtn').textContent = button || 'Close';
    $('dialog').hidden = false;
  }
  let dialogAction = null;
  function closeDialog() {
    $('dialog').hidden = true;
    const fn = dialogAction; dialogAction = null;
    if (fn) fn();
  }
  function showNotes() {
    let h = '<h3>Signs you have found</h3>';
    const got = L.fixtures.filter((f) => f.type === 'sign' && readSigns.has(f.id));
    if (!got.length) h += '<p class="dim">None yet. Signs stand on the hedges all over the grounds.</p>';
    else {
      h += '<ul class="cluelist">';
      for (const f of got) {
        const c = L.clues[f.clue];
        h += '<li class="' + (truths[f.clue] ? 'yes' : 'no') + '"><span>' + (truths[f.clue] ? '✓' : '·') + '</span>' +
          '<div><small>' + c.rooms.map((r) => L.rooms[r].name).join(' and ') + '</small>' + c.text + '</div></li>';
      }
      h += '</ul>';
    }
    const unread = L.clues.length - got.length;
    if (unread) h += '<p class="dim">' + unread + (unread === 1 ? ' sign' : ' signs') + ' still hidden.</p>';
    h += '<h3>Gates</h3><ul class="rules"><li>A gate with a 🔒 opens for good with the key of its colour.</li>' +
      '<li>Other gates follow the lever of their colour. One pull moves every gate of that colour: shut ones open, open ones shut.</li></ul>';
    h += '<h3>How statues move</h3><ul class="rules">';
    for (const m of L.mechs) h += '<li><b>' + C.MECH[m].material + '.</b> ' + C.MECH[m].rule + '</li>';
    for (const g of L.gadgets) h += '<li><b>' + C.GADGET[g].name + '.</b> ' + C.GADGET[g].rule + '</li>';
    h += '</ul><p class="dim">North is the top of the screen. Statue moves made: ' + moves + '.</p>';
    h += '<h3>Play together</h3><div class="mprow">';
    if (!WEB) h += '<p class="dim">To bring a friend in with nothing but a QR code, both of you play on the web: <span class="link">https://nvmsocool.github.io/riddle-gardens/</span></p>';
    if (!net.room && !WEB) h += '<p class="dim">This view cannot reach the live room, so playing together is off here. The page must be opened signed in to Claude, by someone the owner invited by name from the Share menu. A public link does not connect.</p>';
    else if (net.role === 'host') h += '<button class="primary" type="button" data-mp="invite">Show the QR code</button><button class="quiet" type="button" data-mp="leave">Stop sharing this garden</button>';
    else if (net.role === 'guest') h += '<button class="quiet" type="button" data-mp="leave">Leave the shared garden</button>';
    else {
      for (const p of openGames()) h += '<button class="primary" type="button" data-mp="join" data-peer="' + String(p.peer).replace(/[^a-z0-9]/gi, '') + '">Join Garden #' + p.presence.g.seed + '</button>';
      h += '<button class="primary" type="button" data-mp="invite">Invite players with a QR code</button>';
    }
    h += '</div>';
    h += '<h3>Share this garden</h3><p class="dim">Seed <b class="seed">' + L.id + '</b> grows this exact garden for anyone who enters it.</p>';
    $('notesBody').innerHTML = h;
    $('seedInput').value = L.id;
    $('blur').textContent = 'Tilt-shift blur: ' + (blurOn ? 'on' : 'off');
    $('notesTitle').textContent = 'Garden #' + L.id + ': ' + L.typeName;
    $('notes').hidden = false;
  }
  function showWin() {
    const guest = net.role === 'guest';
    dialogAction = guest ? null : () => startLevel(randomSeed());
    showDialog('The gardens are in harmony',
      '<p class="clue">Every sign is true. You solved <b>' + L.typeName + '</b> in ' + moves + ' moves.</p>' +
      '<p class="dim">' + (guest ? 'The host picks the next garden.' : 'Share seed ' + L.id + ' to let someone else try this garden.') + '</p>', guest ? 'Close' : 'New random garden');
  }
  let toastTimer = 0;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
  }

  // ---------- level flow ----------
  function startLevel(seedId) {
    $('veil').hidden = false;
    $('veilText').textContent = 'Growing garden #' + seedId + '…';
    $('dialog').hidden = true; $('notes').hidden = true;
    setTimeout(() => {
      const made = C.generate(seedId);
      net.loading = false;
      if (!made && net.role === 'guest') leaveGame('That garden would not grow here.');
      if (!made) { $('veilText').textContent = 'Seed ' + seedId + ' would not grow. Tap for another.'; $('veil').onclick = () => { $('veil').onclick = null; startLevel(randomSeed()); }; return; }
      L = made;
      store.set('rg.cur', seedId);
      try { if (hashSeed() !== seedId) location.hash = 'garden-' + seedId; } catch (e) { /* hash may be unavailable */ }
      st = { pos: C.startPos(L), lever: L.lever0.slice(), held: -1, carry: {}, keys: 0, tools: 0, tool: -1, opened: 0, bits: 0 };
      net.lastApplied = false;
      undoStack = []; moves = 0; readSigns = new Set(); won = false;
      pl.x = cellX(L.start); pl.z = cellY(L.start); pl.face = 0; pl.ang = Math.PI;
      buildWorld();
      syncMeshes();
      resize();
      camX = pl.x; camZ = pl.z;
      $('levelName').textContent = 'Garden #' + seedId;
      $('typeName').textContent = L.typeName;
      $('veil').hidden = true;
      if (net.role === 'guest') { toast('You joined Garden #' + seedId + '.'); syncFromHost(); return; }
      if (net.joinFailed) {
        const why = net.joinFailed;
        net.joinFailed = '';
        showDialog('Could not join the shared garden', '<p class="clue" id="joinWhy"></p>' +
          '<div class="mprow"><button id="joinRetry" class="primary" type="button">Try again</button></div>' +
          '<p class="dim">Or play this garden of your own.</p>', 'Play alone');
        $('joinWhy').textContent = why;
        $('joinRetry').onclick = () => { location.reload(); };
        return;
      }
      showDialog('Garden #' + seedId + ': ' + L.typeName,
        '<p class="clue">' + L.rooms.length + ' statue gardens lie locked inside these hedges. Every statue has one right place.</p>' +
        '<ul class="rules"><li>Signs hidden on the hedges say where the statues belong.</li>' +
        '<li>Gates bar the way. Find keys for the locked ones, pull levers for the rest.</li>' +
        '<li>A stone tablet 📖 inside each garden says how its statues move.</li>' +
        (L.tools.length ? '<li>Garden tools lie among the hedges. Walk over one to take it, then tap it on the right to hold it.</li>' : '') + '</ul>', 'Step in');
    }, 40);
  }

  // ---------- input ----------
  const keys = {};
  const stick = { id: null, ox: 0, oy: 0, x: 0, y: 0 };
  const view = $('view');
  view.addEventListener('pointerdown', (e) => {
    if (stick.id !== null) return;
    stick.id = e.pointerId; stick.ox = e.clientX; stick.oy = e.clientY; stick.x = stick.y = 0;
    try { view.setPointerCapture(e.pointerId); } catch (err) { /* older browsers */ }
    const el = $('stick');
    el.style.left = e.clientX + 'px'; el.style.top = e.clientY + 'px'; el.hidden = false;
    $('knob').style.transform = 'translate(-50%,-50%)';
  });
  view.addEventListener('pointermove', (e) => {
    if (e.pointerId !== stick.id) return;
    let dx = e.clientX - stick.ox, dy = e.clientY - stick.oy;
    const len = Math.hypot(dx, dy), max = 46;
    if (len > max) { dx *= max / len; dy *= max / len; }
    stick.x = dx / max; stick.y = dy / max;
    $('knob').style.transform = 'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px))';
  });
  const endStick = (e) => {
    if (e.pointerId !== stick.id) return;
    stick.id = null; stick.x = stick.y = 0; $('stick').hidden = true;
  };
  view.addEventListener('pointerup', endStick);
  view.addEventListener('pointercancel', endStick);
  $('act').addEventListener('pointerdown', (e) => { e.preventDefault(); interact(); });
  $('undo').addEventListener('click', undo);
  $('belt').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tool]');
    if (b && L && !won) selectTool(Number(b.dataset.tool));
  });
  $('book').addEventListener('click', () => { if ($('notes').hidden) showNotes(); else $('notes').hidden = true; });
  $('notesClose').addEventListener('click', () => { $('notes').hidden = true; });
  $('dialogBtn').addEventListener('click', closeDialog);
  $('notesBody').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mp]');
    if (!b) return;
    $('notes').hidden = true;
    if (b.dataset.mp === 'invite') hostGame();
    else if (b.dataset.mp === 'leave') leaveGame(net.role === 'host' ? 'You stopped sharing this garden.' : 'You left the shared garden.');
    else if (b.dataset.mp === 'join') { const p = openGames().find((q) => q.peer === b.dataset.peer); if (p) joinGame(p.peer); }
  });
  $('skip').addEventListener('click', () => {
    const b = $('skip');
    if (net.role === 'guest') { toast('Only the host can change the garden.'); return; }
    if (b.dataset.armed) { delete b.dataset.armed; b.textContent = 'New random garden'; startLevel(randomSeed()); }
    else { b.dataset.armed = '1'; b.textContent = 'Tap again to leave this garden'; }
  });
  $('seedForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = Number(String($('seedInput').value).replace(/\D/g, ''));
    if (!v || v > 9999999) { toast('Enter a seed between 1 and 9999999.'); return; }
    $('seedInput').blur();
    if (net.role === 'guest') { toast('Only the host can change the garden.'); return; }
    if (L && v === L.id) { $('notes').hidden = true; return; }
    startLevel(v);
  });
  $('blur').addEventListener('click', () => {
    blurOn = !blurOn; store.set('rg.blur', blurOn);
    $('blur').textContent = 'Tilt-shift blur: ' + (blurOn ? 'on' : 'off');
  });
  window.addEventListener('hashchange', () => { const h = hashSeed(); if (h && (!L || h !== L.id) && net.role !== 'guest') startLevel(h); });
  window.addEventListener('keydown', (e) => {
    if (e.target && e.target.tagName === 'INPUT') return;
    keys[e.key.toLowerCase()] = true;
    if (e.key === ' ' || e.key === 'Enter' || e.key.toLowerCase() === 'e') { e.preventDefault(); if (!e.repeat) interact(); }
    if (e.key.toLowerCase() === 'z' && !e.repeat) undo();
    if (e.key.startsWith('Arrow')) e.preventDefault();
  });
  window.addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

  function inputVec() {
    let x = stick.x, y = stick.y;
    if (keys.arrowleft || keys.a) x -= 1;
    if (keys.arrowright || keys.d) x += 1;
    if (keys.arrowup || keys.w) y -= 1;
    if (keys.arrowdown || keys.s) y += 1;
    const len = Math.hypot(x, y);
    if (len < 0.18) return [0, 0];
    return len > 1 ? [x / len, y / len] : [x, y];
  }

  // ---------- movement ----------
  function solid(cx, cy) {
    if (cx < 0 || cy < 0 || cx >= L.W || cy >= L.H) return true;
    const c = cy * L.W + cx, t = L.cells[c];
    if (t === T.FLOOR) return C.raised(L, st.lever, c) || C.occupant(st.pos, c) >= 0;
    if (t === T.DOOR) return gateShut(c);
    if (t === T.PATH) return st.held >= 0 || gateShut(c);
    return true;
  }
  function resolve() {
    const cx = Math.round(pl.x), cy = Math.round(pl.z);
    const order = [[0, -1], [1, 0], [0, 1], [-1, 0], [-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (const [ox, oy] of order) {
      const bx = cx + ox, by = cy + oy;
      if (!solid(bx, by)) continue;
      const px = PR + 0.5 - Math.abs(pl.x - bx), pz = PR + 0.5 - Math.abs(pl.z - by);
      if (px <= 0 || pz <= 0) continue;
      if (px < pz) pl.x += pl.x < bx ? -px : px; else pl.z += pl.z < by ? -pz : pz;
    }
  }

  // ---------- camera ----------
  let camX = 0, camZ = 0, camDist = 16, camAhead = 0.4;
  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h, false);
    const buf = renderer.getDrawingBufferSize(new THREE.Vector2());
    if (target) target.dispose();
    target = renderer.capabilities.isWebGL2 ? new THREE.WebGLMultisampleRenderTarget(buf.x, buf.y) : new THREE.WebGLRenderTarget(buf.x, buf.y);
    postMat.uniforms.px.value.set(1 / buf.x, 1 / buf.y);
    postMat.uniforms.maxR.value = 4.5 * (buf.y / h) * Math.max(1, Math.min(w, h) / 420);
    cam.aspect = w / h;
    const vHalf = Math.tan((cam.fov / 2) * Math.PI / 180), hHalf = vHalf * cam.aspect;
    camDist = Math.min(34, Math.max(4.6 / hHalf, 5.6 / vHalf));
    camAhead = cam.aspect < 0.8 ? 1.4 : 0.4;   // on a tall screen, keep the player above the thumb controls
    cam.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);

  // ---------- frame loop ----------
  let last = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000 || 0);
    last = now;
    if (!L) return;
    const frozen = !$('dialog').hidden || !$('notes').hidden || !$('veil').hidden;
    const [vx, vy] = frozen ? [0, 0] : inputVec();
    if (vx || vy) {
      if (!$('hint').hidden) $('hint').hidden = true;
      pl.x += vx * 3.5 * dt; pl.z += vy * 3.5 * dt;
      const ax = Math.abs(vx), ay = Math.abs(vy);
      const horiz = pl.face === 1 || pl.face === 3;
      if (ax > ay * (horiz ? 0.8 : 1.25)) pl.face = vx > 0 ? 1 : 3;
      else pl.face = vy > 0 ? 2 : 0;
      const want = Math.atan2(vx, vy);
      let d = want - pl.ang;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      pl.ang += d * Math.min(1, dt * 14);
      pl.walk += dt * 11;
    }
    resolve(); resolve();
    const key = net.role === 'guest' ? null : L.keyAt[playerCell()];
    if (key && !((st.keys >> key.id) & 1)) {
      st.keys |= 1 << key.id;
      toast('You found the ' + C.KEY_NAMES[key.id] + ' key.');
      refresh();
    }
    const tool = net.role === 'guest' ? null : L.toolAt[playerCell()];
    if (tool && !((st.tools >> tool.id) & 1)) {
      st.tools |= 1 << tool.id;
      if (st.tool < 0) { st.tool = tool.id; holdTool(); }
      toast('You found the ' + C.TOOL_NAMES[tool.col] + '.');
      refresh();
    }
    playerMesh.position.set(pl.x, 0, pl.z);
    playerMesh.userData.inner.rotation.y = pl.ang;
    playerMesh.userData.inner.position.y = (vx || vy) ? Math.abs(Math.sin(pl.walk)) * 0.07 : 0;
    if (st.held >= 0) statueMesh[st.held].position.set(pl.x, 1.0, pl.z);
    netFrame(now, dt);

    for (let i = anims.length - 1; i >= 0; i--) {
      const a = anims[i];
      a.t += dt;
      const k = Math.min(1, a.t / a.dur);
      a.fn(k);
      if (k >= 1) { anims.splice(i, 1); if (a.done) a.done(); }
    }
    const ease = Math.min(1, dt * 9);
    for (const p of pillarMesh) {
      const goal = C.raised(L, st.lever, p.c) ? 0.35 : -0.36;
      p.m.position.y += (goal - p.m.position.y) * ease;
    }
    for (const lv of leverMesh) {
      const on = lv.f.kind === 'gate' ? (st.bits >> lv.f.lever) & 1 : st.lever[lv.f.room];
      const arm = lv.g.userData.arm;
      arm.rotation.z += ((on ? -0.6 : 0.6) - arm.rotation.z) * Math.min(1, dt * 12);
    }
    L.gates.forEach((gt, i) => {
      const inner = gateMesh[i].userData.inner, goal = C.gateOpen(gt, st.opened, st.bits) ? -1.3 : 0;
      inner.position.y += (goal - inner.position.y) * ease;
      inner.visible = inner.position.y > -1.2;
    });
    for (const tm of toolMesh) {
      tm.userData.inner.rotation.y = now / 700;
      tm.userData.inner.position.y = 0.5 + Math.sin(now / 430) * 0.06;
    }
    for (const km of keyMesh) {
      km.userData.inner.rotation.y = now / 600;
      km.userData.inner.position.y = 0.55 + Math.sin(now / 400) * 0.06;
    }

    const a = frozen || won ? null : probe();
    const btn = $('act');
    const label = !$('dialog').hidden ? $('dialogBtn').textContent : net.pending ? '…' : a ? a.label : st.held >= 0 ? 'Carrying' : '·';
    if (btn.textContent !== label) btn.textContent = label;
    btn.classList.toggle('live', !!a || !$('dialog').hidden);
    if (a) {
      ring.visible = true;
      ring.position.set(cellX(a.c), topOf(a.c) + 0.06, cellY(a.c));
      ring.material.opacity = 0.65 + Math.sin(now / 180) * 0.25;
    } else ring.visible = false;

    camX += (pl.x - camX) * Math.min(1, dt * 5);
    camZ += (pl.z - camZ) * Math.min(1, dt * 5);
    const tilt = 56 * Math.PI / 180, lookZ = camZ + camAhead;
    cam.position.set(camX, Math.sin(tilt) * camDist, lookZ + Math.cos(tilt) * camDist);
    cam.lookAt(camX, 0, lookZ);
    if (blurOn && target) {
      focusPoint.set(pl.x, 0, pl.z).project(cam);
      postMat.uniforms.focus.value = focusPoint.y * 0.5 + 0.5;
      postMat.uniforms.tDiffuse.value = target.texture;
      renderer.setRenderTarget(target); renderer.render(scene, cam);
      renderer.setRenderTarget(null); renderer.render(postScene, postCam);
    } else renderer.render(scene, cam);
  }

  resize();
  requestAnimationFrame(frame);
  if (!joinId) startLevel(hashSeed() || store.get('rg.cur', 0) || randomSeed());
  window.addEventListener('load', resize);
  // Debug handle for automated checks.
  window.__rg = { get level() { return L; }, get state() { return st; }, pl, interact, startLevel, probe, selectTool, net, onPeers, hostGame, joinGame, leaveGame };
})();
