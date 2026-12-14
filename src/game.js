// Riddle Gardens: rendering, input and play loop. World rules live in core.js.
(function () {
  'use strict';
  const C = window.Core, T = C.T;
  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage may be blocked */ } },
  };

  // Kept for this tab only, so a reload can pick up where it was.
  const session = {
    get(k) { try { const v = sessionStorage.getItem(k); return v == null ? null : JSON.parse(v); } catch (e) { return null; } },
    set(k, v) { try { if (v == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage may be blocked */ } },
  };
  const randomSeed = () => 1 + Math.floor(Math.random() * 999999);
  // A garden link reads #garden-<seed>-<plots>; the plot count is optional and falls back to the setting.
  const hashMatch = () => /^#garden-(\d{1,7})(?:-([1-4]))?$/.exec(location.hash);
  const hashSeed = () => { const m = hashMatch(); return m ? Number(m[1]) : 0; };
  const hashPlots = () => { const m = hashMatch(); return m && m[2] ? Number(m[2]) : 0; };
  const plotsPref = () => { const v = Number(store.get('rg.plots', 2)); return v >= 1 && v <= 4 ? v : 2; };
  const plotWord = (n) => n + (n === 1 ? ' plot' : ' plots');
  let blurOn = store.get('rg.blur', true);
  let aoOn = store.get('rg.ao', true), partsOn = store.get('rg.parts', true), windOn = store.get('rg.wind', true);

  let L = null, st = null, roomUndo = [], moves = 0, truths = [], readSigns = new Set(), won = false;
  const pl = { x: 0, z: 0, face: 0, ang: Math.PI, walk: 0, kx: 0, kz: 0, slow: 0, dizzy: 0 };
  // Shared play. role: 'solo', 'host' (this device owns the garden) or 'guest'. See "playing together" below.
  const net = {
    room: null, me: null, role: 'solo', host: null, peers: [], others: new Map(),
    seq: 0, lastSeq: -1, lastJson: '', lastPos: '', lastPub: 0, lastSweep: 0, lastApplied: false,
    reqId: 0, pending: 0, pendingAt: 0, handled: {}, acks: {}, declined: {}, gone: {}, loading: false, hostGone: 0, linkLost: 0,
    autoJoin: '', opening: false, joinFailed: '', colors: {}, fxN: 0, seen: {},
  };
  const WALL_H = 0.5, PR = 0.27;
  // Set per garden by its theme (see "theme" below).
  let spinMesh = new Map();
  let hedgeH = 0.44, th = null, themeTex = {}, tickers = [], lowCell = new Set(), courtAt = new Set(), toyKind = 0;
  // Things a gardener can hold, one at a time: every key, every tool, and the garden's toy.
  let items = [], itemMesh = [];
  const KEY_HEX = [0xd94f4f, 0x4f7fd9, 0x48a868], KEY_CSS = ['#d94f4f', '#4f7fd9', '#48a868'];
  const LEVER_HEX = [0x2bb3a3, 0xd15fa8];
  const PILLAR_HEX = 0x7a5ea8;
  const topOf = (c) => (L.cells[c] === T.HEDGE ? hedgeH : L.cells[c] === T.WALL ? WALL_H : 0);

  // ---------- three.js scene ----------
  const renderer = new THREE.WebGLRenderer({ canvas: $('view'), antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  // Checking every shader for errors makes the page wait on the GPU each time one is built.
  renderer.debug.checkShaderErrors = false;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x86b871);
  const cam = new THREE.PerspectiveCamera(38, 1, 0.1, 200);
  const hemi = new THREE.HemisphereLight(0xfff6e2, 0x6f9460, 0.7);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 0.38);
  sun.position.set(-4, 8, 5);
  scene.add(sun);
  let world = null;

  // Tilt-shift: draw the scene to a texture, then blur it more the further a pixel is from the focus line.
  let target = null;
  const postScene = new THREE.Scene(), postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const postMat = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null }, focus: { value: 0.5 }, px: { value: new THREE.Vector2() }, maxR: { value: 8 },
      // The garden's mood: a tint, how rich the colours are, a haze that thickens up the screen, dark corners.
      tint: { value: new THREE.Vector3(1, 1, 1) }, sat: { value: 1.14 }, haze: { value: 0 }, hazeCol: { value: new THREE.Vector3(1, 1, 1) }, vig: { value: 0 },
    },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: [
      'uniform sampler2D tDiffuse; uniform float focus; uniform vec2 px; uniform float maxR; varying vec2 vUv;',
      'uniform vec3 tint; uniform float sat; uniform float haze; uniform vec3 hazeCol; uniform float vig;',
      'void main(){',
      '  float r = smoothstep(0.13, 0.5, abs(vUv.y - focus)) * maxR;',
      // In the sharp band there is nothing to blur, so the 18 extra reads are skipped there.
      '  vec3 c = texture2D(tDiffuse, vUv).rgb;',
      '  if (r > 0.3) {',
      '    vec3 acc = c; float w = 1.0;',
      '    for (int i = 0; i < 18; i++) {',
      '      float a = float(i) * 2.39996, rad = sqrt((float(i) + 0.5) / 18.0) * r;',
      '      acc += texture2D(tDiffuse, vUv + vec2(cos(a), sin(a)) * rad * px).rgb; w += 1.0;',
      '    }',
      '    c = acc / w;',
      '  }',
      '  float l = dot(c, vec3(0.299, 0.587, 0.114));',
      '  c = mix(vec3(l), c, sat) * tint;',
      '  c = mix(c, hazeCol, haze * (0.3 + 0.7 * smoothstep(0.15, 1.0, vUv.y)));',
      '  c *= 1.0 - vig * smoothstep(0.35, 0.95, length(vUv - 0.5) * 1.25);',
      '  gl_FragColor = vec4(c, 1.0);',
      '}'].join('\n'),
    depthTest: false, depthWrite: false,
  });
  postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMat));

  const focusPoint = new THREE.Vector3(), labelAt = new THREE.Vector3();

  let statueMesh = [], fixtureMesh = [], pillarMesh = [], leverMesh = [], gateMesh = [], bedMesh = [], playerMesh = null, ring = null;
  const anims = [];

  const matCache = {}, texCache = {};
  // Toon shading: light falls in a few flat steps. opts.tex names one of the theme's textures.
  const gradMap = new THREE.DataTexture(new Uint8Array([128, 178, 226, 255]), 4, 1, THREE.LuminanceFormat);
  gradMap.minFilter = gradMap.magFilter = THREE.NearestFilter; gradMap.needsUpdate = true;
  // The breeze. Every swaying material reads the same clock and direction, so the whole garden
  // leans together and gusts roll across it downwind. opts.sway is how far a plant bends per unit
  // of height; opts.water makes a textured surface ripple. opts.flow = [x, z] makes the water run that
  // way instead: streaks slide downstream, with broken foam along both banks.
  // wind.near is where the gardener stands: plants within a step lean away, as if brushed aside.
  const wind = { time: { value: 0 }, dir: { value: new THREE.Vector2(1, 0) }, near: { value: new THREE.Vector2(-99, -99) } };
  function mat(color, opts) {
    const key = color + JSON.stringify(opts || {});
    if (matCache[key]) return matCache[key];
    const o = Object.assign({ color, gradientMap: gradMap }, opts || {});
    const sway = o.sway || 0, water = !!o.water, mass = !!o.mass, flow = o.flow;
    delete o.sway; delete o.water; delete o.mass; delete o.flow;
    if (o.tex) { o.map = themeTex[o.tex]; delete o.tex; }
    const m = new THREE.MeshToonMaterial(o);
    if (sway || water) {
      m.onBeforeCompile = (sh) => {
        sh.uniforms.uTime = wind.time; sh.uniforms.uWind = wind.dir; sh.uniforms.uNear = wind.near;
        if (sway) sh.vertexShader = 'uniform float uTime; uniform vec2 uWind; uniform vec2 uNear;\n' + sh.vertexShader.replace('#include <project_vertex>', swayChunk(sway, mass));
        if (water && flow) {
          // The top of a box maps u along x and v against z. Along the flow the texture keeps its
          // scale, so it joins up from tile to tile; across it, it is squeezed into long streaks.
          sh.fragmentShader = 'uniform float uTime; uniform vec2 uWind;\n' + sh.fragmentShader.replace('#include <map_fragment>', [
            '#ifdef USE_MAP',
            '  vec2 rgF = vec2( ' + flow[0].toFixed(1) + ', ' + (-flow[1]).toFixed(1) + ' );',
            '  float rgAl = dot( vUv, rgF ), rgAc = fract( dot( vUv, vec2( -rgF.y, rgF.x ) ) );',
            '  float rgWob = sin( uTime * 1.1 + rgAl * 6.2832 ) * 0.02;',
            '  vec4 rgA = texture2D( map, vec2( rgAl - uTime * 0.3, rgAc * 2.0 + rgWob ) );',
            '  vec4 rgB = texture2D( map, vec2( rgAl * 2.0 - uTime * 0.55, rgAc * 3.0 + 0.37 - rgWob ) );',
            '  float rgR = rgA.r * rgB.r;',
            '  float rgEdge = min( rgAc, 1.0 - rgAc ), rgBank = smoothstep( 0.0, 0.2, rgEdge );',
            '  diffuseColor.rgb *= ( 0.68 + 0.5 * rgR * rgR * rgR * rgR ) * ( 0.78 + 0.22 * rgBank );',
            '  diffuseColor.rgb += vec3( 0.2 ) * smoothstep( 0.95, 1.0, rgA.r ) * rgBank;',
            // Foam streaks in six lanes, each at its own pace: bright at the downstream end, fading upstream.
            '  float rgLaneF = rgAc * 6.0, rgHash = fract( sin( floor( rgLaneF ) * 12.9898 + 4.1 ) * 43758.5453 );',
            '  float rgQ = fract( rgAl - uTime * ( 0.35 + 0.3 * rgHash ) + rgHash * 5.0 );',
            '  float rgMid = abs( fract( rgLaneF ) - 0.5 + 0.18 * sin( rgAl * 6.2832 + rgHash * 6.0 ) );',
            '  diffuseColor.rgb += vec3( 0.32 ) * smoothstep( 0.1, 0.62, rgQ ) * ( 1.0 - smoothstep( 0.62, 0.7, rgQ ) ) * ( 1.0 - smoothstep( 0.05, 0.17, rgMid ) ) * rgBank;',
            '  diffuseColor.rgb += vec3( 0.3 ) * ( 1.0 - smoothstep( 0.02, 0.07, rgEdge ) ) * smoothstep( 0.35, 0.6, sin( rgAl * 12.5664 - uTime * 3.4 + rgAc * 9.0 ) * 0.5 + 0.5 );',
            '#endif'].join('\n'));
        } else if (water) {
          sh.fragmentShader = 'uniform float uTime; uniform vec2 uWind;\n' + sh.fragmentShader.replace('#include <map_fragment>', [
            '#ifdef USE_MAP',
            '  vec4 rgA = texture2D( map, vUv + uWind * uTime * 0.05 + vec2( 0.0, sin( uTime * 0.7 + vUv.x * 9.0 ) * 0.012 ) );',
            '  vec4 rgB = texture2D( map, vUv * 1.37 - uWind.yx * uTime * 0.035 + vec2( sin( uTime * 0.9 + vUv.y * 7.0 ) * 0.012, 0.3 ) );',
            '  float rgR = rgA.r * rgB.r;',
            '  diffuseColor.rgb *= 0.74 + 0.5 * rgR * rgR * rgR * rgR + 0.05 * sin( uTime * 1.3 + ( vUv.x + vUv.y ) * 6.0 );',
            '#endif'].join('\n'));
        }
      };
      m.customProgramCacheKey = () => 'rg' + sway.toFixed(4) + (water ? 'w' : '') + (mass ? 'm' : '') + (flow ? 'f' + flow.join() : '');
    }
    return (matCache[key] = m);
  }
  // Each plant shears as one piece: its timing comes from where it stands (the origin of its mesh or
  // instance), not from each vertex, so it never warps like a heat haze. Only the hedge mass, one mesh
  // for the whole maze, times each vertex by its own place, slowly enough that it rolls rather than warps.
  // Higher up, the bend runs a little late, so each sway climbs the plant from the ground up.
  function swayChunk(sway, mass) {
    return [
      'vec4 rgW = vec4( transformed, 1.0 );',
      'vec4 rgA = vec4( 0.0, 0.0, 0.0, 1.0 );',
      '#ifdef USE_INSTANCING',
      '  rgW = instanceMatrix * rgW;',
      '  rgA = instanceMatrix * rgA;',
      '#endif',
      'rgW = modelMatrix * rgW;',
      mass ? 'rgA = rgW;' : 'rgA = modelMatrix * rgA;',
      'float rgH = max( rgW.y, 0.0 );',
      'float rgAlong = dot( rgA.xz, uWind );',
      'float rgP = uTime * 1.7 - rgAlong * 0.9 - rgH * 1.3;',
      'float rgGust = 0.5 + 0.5 * sin( uTime * 0.45 - rgAlong * 0.22 );',
      'float rgBend = sin( rgP ) * 0.55 + sin( rgP * 2.3 + ' + (mass ? '0.0' : 'rgA.x * 0.7 + rgA.z * 0.5') + ' ) * 0.35 + 0.6;',
      'rgW.xz += uWind * rgBend * ( 0.35 + rgGust ) * ' + sway.toFixed(4) + ' * rgH;',
      // Brushed aside by the gardener. Not the hedge mass: it is one mesh and too stiff to part.
      mass ? '' : 'vec2 rgAway = rgA.xz - uNear; float rgD = length( rgAway ); rgW.xz += rgAway / max( rgD, 0.05 ) * ( 1.0 - smoothstep( 0.15, 0.85, rgD ) ) * 0.3 * min( rgH, 0.7 );',
      'vec4 mvPosition = viewMatrix * rgW;',
      'gl_Position = projectionMatrix * mvPosition;'].join('\n');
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
  const FLOWER_HEX = [0, 0xe2574c, 0x4f7fd9, 0xf2c230, 0x9a5fd0, 0xf08a32, 0xa6d94a];

  // Static scenery is drawn as instanced batches: one draw call per shape and colour.
  let batches = null;
  const WATER = { tex: 'water', water: true };
  const BUSH = 0.05, BLOOM = 0.28;      // how far woody plants and small flowers bend per unit of height
  function inst(key, geo, material, x, y, z, sx, sy, sz, ry) {
    let b = batches.get(key);
    if (!b) { b = { geo, material, items: [] }; batches.set(key, b); }
    b.items.push(x, y, z, sx === undefined ? 1 : sx, sy === undefined ? 1 : sy, sz === undefined ? 1 : sz, ry || 0);
  }
  function sbox(w, h, d, color, x, y, z, tex) {
    inst('b' + [w, h, d, color, tex].join(), () => new THREE.BoxGeometry(w, h, d), () => mat(color, tex === 'water' ? WATER : tex ? { tex } : undefined), x, y, z);
  }
  function sball(r, color, x, y, z, sy, sway) {
    inst('s' + [r, color, sway].join(), () => new THREE.SphereGeometry(r, 8, 6), () => mat(color, sway ? { sway } : undefined), x, y, z, 1, sy || 1, 1);
  }
  // Fixed flowers: small models built from squashed balls, one species per colour (named in Core's FLOWERS).
  // Every part of one colour shares a batch.
  // fsink, when set, collects the parts instead (a flowerbed builds its own meshes to show and hide).
  let fsink = null;
  function fpart(hex, x, y, z, sx, sy, sz, ry) {
    if (fsink) { fsink.balls.push({ x, y, z, sx, sy, sz, ry, col: new THREE.Color(hex) }); return; }
    inst('f' + hex, () => new THREE.SphereGeometry(1, 6, 4), () => mat(hex, { sway: BLOOM }), x, y, z, sx, sy, sz, ry);
  }
  const tint = (hex, l) => new THREE.Color(hex).offsetHSL(0, 0, l).getHex();
  // lift raises the head and grow scales the whole flower: flowerbed blooms stand taller than fixed ones.
  function fixedFlower(col, x, z, R, lift, grow) {
    lift = lift || 0; grow = grow || 1;
    const hex = FLOWER_HEX[col], s = (0.85 + R.r() * 0.45) * grow, a0 = R.r() * 6.28, light = tint(hex, 0.1), dark = tint(hex, -0.08);
    // A ring of n petals at height h: each one a squashed ball, long side pointing outward.
    const ring = (n, rad, h, len, wide, thick, pHex, turn) => {
      for (let k = 0; k < n; k++) {
        const a = a0 + (turn || 0) + k * 6.283 / n;
        fpart(pHex, x + Math.cos(a) * rad * s, h, z + Math.sin(a) * rad * s, len * s, thick * s, wide * s, -a);
      }
    };
    const stem = (h, lean) => {
      const w = 0.018 * grow;
      if (fsink) fsink.stems.push({ x, y: h / 2, z, sx: w, sy: h, sz: w, col: new THREE.Color(0x3f7d4a) });
      else inst('fstem', () => new THREE.BoxGeometry(1, 1, 1), () => mat(0x3f7d4a, { sway: BLOOM }), x, h / 2, z, w, h, w);
      for (let k = 0; k < (lift ? 2 : 1); k++) {
        const a = R.r() * 6.28, d = 0.04 * grow;
        fpart(0x4f9a57, x + Math.cos(a) * d, h * ((lean || 0.4) + k * 0.25), z + Math.sin(a) * d, 0.05 * grow, 0.01 * grow, 0.022 * grow, -a);
      }
    };
    if (col === 1) {          // poppies: four broad cupped petals around a dark heart
      const h = 0.13 + R.r() * 0.08 + lift;
      stem(h);
      ring(4, 0.042, h, 0.058, 0.058, 0.02, hex);
      ring(4, 0.03, h + 0.012, 0.04, 0.04, 0.018, dark, 0.785);
      fpart(0x2b2230, x, h + 0.022, z, 0.024 * s, 0.016 * s, 0.024 * s);
    } else if (col === 2) {   // bluebells: a nodding stem hung with three bells
      const h = 0.2 + R.r() * 0.07 + lift, a = a0;
      stem(h, 0.25);
      for (let k = 0; k < 4; k++) {
        const d = (0.02 + k * 0.03) * s, by = h - k * 0.04 * s, side = (k % 2 ? 1 : -1) * 0.012 * s;
        const bx = x + Math.cos(a) * d - Math.sin(a) * side, bz = z + Math.sin(a) * d + Math.cos(a) * side;
        fpart(0x3f7d4a, bx, by + 0.045 * s, bz, 0.016 * s, 0.016 * s, 0.016 * s);
        fpart(k % 2 ? light : hex, bx, by, bz, 0.04 * s, 0.052 * s, 0.04 * s);
        fpart(k % 2 ? hex : dark, bx, by - 0.03 * s, bz, 0.044 * s, 0.02 * s, 0.044 * s);
      }
    } else if (col === 3) {   // buttercups: five small round petals, low to the ground
      const h = 0.06 + R.r() * 0.07 + lift;
      stem(h);
      ring(5, 0.034, h, 0.034, 0.034, 0.015, hex);
      fpart(0xe0901c, x, h + 0.01, z, 0.02 * s, 0.014 * s, 0.02 * s);
    } else if (col === 4) {   // asters: many thin rays around a yellow eye
      const h = 0.1 + R.r() * 0.08 + lift;
      stem(h);
      ring(9, 0.046, h, 0.04, 0.016, 0.01, hex);
      ring(9, 0.036, h + 0.006, 0.03, 0.014, 0.01, light, 0.35);
      fpart(0xf2c230, x, h + 0.012, z, 0.026 * s, 0.018 * s, 0.026 * s);
    } else if (col === 5) {   // marigolds: a ruffled pom of stacked rings
      const h = 0.1 + R.r() * 0.07 + lift;
      stem(h);
      ring(7, 0.046, h, 0.032, 0.03, 0.02, dark);
      ring(6, 0.028, h + 0.016, 0.028, 0.026, 0.02, hex, 0.5);
      fpart(light, x, h + 0.032, z, 0.026 * s, 0.02 * s, 0.026 * s);
    } else {                  // zinnias: two flat layers of petals and a gold heart
      const h = 0.12 + R.r() * 0.07 + lift;
      stem(h);
      ring(6, 0.05, h, 0.036, 0.032, 0.012, hex);
      ring(6, 0.03, h + 0.01, 0.028, 0.024, 0.012, light, 0.52);
      fpart(0xd9a43a, x, h + 0.02, z, 0.02 * s, 0.016 * s, 0.02 * s);
    }
  }
  // Each batch is cut into square chunks of the map, and each chunk gets a bounding sphere around its
  // own instances, so the camera skips the chunks it cannot see. (three r128 never culls an InstancedMesh
  // by itself: it would only know the bounds of one instance.) The chunks share the batch's buffers.
  const CHUNK = 10;
  function flushBatches() {
    const dummy = new THREE.Object3D();
    batches.forEach((b) => {
      const base = b.geo(), material = b.material(), total = b.items.length / 7;
      if (!base.boundingSphere) base.computeBoundingSphere();
      const reach = base.boundingSphere.center.length() + base.boundingSphere.radius;
      const groups = new Map();
      for (let i = 0; i < total; i++) {
        const k = i * 7, key = total < 48 ? 0 : Math.floor(b.items[k] / CHUNK) * 1000 + Math.floor(b.items[k + 2] / CHUNK);
        let g = groups.get(key);
        if (!g) { g = []; groups.set(key, g); }
        g.push(k);
      }
      groups.forEach((list) => {
        const geo = new THREE.BufferGeometry();
        geo.setIndex(base.index);
        for (const name of Object.keys(base.attributes)) geo.setAttribute(name, base.attributes[name]);
        const mesh = new THREE.InstancedMesh(geo, material, list.length);
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, big = 0;
        list.forEach((k, i) => {
          const it = b.items;
          dummy.position.set(it[k], it[k + 1], it[k + 2]);
          dummy.scale.set(it[k + 3], it[k + 4], it[k + 5]);
          dummy.rotation.y = it[k + 6];
          dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix);
          x0 = Math.min(x0, it[k]); x1 = Math.max(x1, it[k]); y0 = Math.min(y0, it[k + 1]); y1 = Math.max(y1, it[k + 1]); z0 = Math.min(z0, it[k + 2]); z1 = Math.max(z1, it[k + 2]);
          big = Math.max(big, Math.abs(it[k + 3]), Math.abs(it[k + 4]), Math.abs(it[k + 5]));
        });
        // Room for the size of one instance and for plants bending in the wind.
        const c = new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
        geo.boundingSphere = new THREE.Sphere(c, Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2 + reach * big + 1);
        mesh.instanceMatrix.needsUpdate = true;
        mesh.frustumCulled = true;
        world.add(mesh);
      });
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
      // A carved tablet set on the rock.
      g.add(box(0.36, 0.05, 0.3, 0xcfc6ab, 0, 0.5, 0));
      const slab = new THREE.Group();
      slab.add(box(0.3, 0.26, 0.06, 0xe9dfc4, 0, 0.13, 0));
      const arch = cyl(0.15, 0.15, 0.06, 0xe9dfc4, 0, 0.26, 0, 14); arch.rotation.x = Math.PI / 2; slab.add(arch);
      for (let i = 0; i < 3; i++) slab.add(box(0.2 - i * 0.03, 0.02, 0.07, 0x9a927c, 0, 0.24 - i * 0.07, 0));
      slab.position.set(0, 0.52, -0.02); slab.rotation.x = -0.18; g.add(slab);
      const sp = sprite('❓', 0.46); sp.position.y = 0.92; g.add(sp); g.userData.icon = sp;
    } else if (f.type === 'winch') {
      // A rope drum between two trestles, with a crank on one end.
      // The drum, its rope and the crank sit in one reel that turns when the winch is worked.
      const reel = new THREE.Group(); reel.position.y = 0.3; g.add(reel); g.userData.turn = reel; g.userData.axis = 'x';
      const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.46, 16), mat(0xd98a3a));
      drum.rotation.z = Math.PI / 2; reel.add(drum);
      for (const sx of [-1, 1]) {
        const cheek = cyl(0.24, 0.24, 0.04, 0xb56f2c, sx * 0.24, 0, 0, 16); cheek.rotation.z = Math.PI / 2; reel.add(cheek);
        for (const sz of [-1, 1]) { const leg = box(0.07, 0.42, 0.07, 0x7a5a36, sx * 0.3, 0.19, sz * 0.13); leg.rotation.x = sz * 0.5; g.add(leg); }
      }
      for (let i = -2; i <= 2; i++) {
        const rope = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.022, 6, 16), mat(i % 2 ? 0xe8d9b0 : 0xd9c698));
        rope.rotation.y = Math.PI / 2; rope.position.set(i * 0.075, 0, 0); reel.add(rope);
      }
      const crank = new THREE.Group();
      crank.add(box(0.04, 0.26, 0.05, 0x4a4038, 0, 0.1, 0));
      const grip = cyl(0.035, 0.035, 0.16, 0xd9694a, 0.08, 0.22, 0, 8); grip.rotation.z = Math.PI / 2; crank.add(grip);
      crank.position.set(0.37, 0, 0); crank.rotation.x = 0.6; reel.add(crank);
    } else if (f.type === 'spin') {
      // A capstan: a stone post with a spoked wheel to push round.
      g.add(cyl(0.2, 0.24, 0.1, 0xa59a80, 0, 0.05, 0, 12));
      g.add(cyl(0.12, 0.16, 0.4, 0xb9ae92, 0, 0.26, 0, 12));
      const wheel = new THREE.Group();
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.035, 8, 24), mat(0x9a6a3a));
      rim.rotation.x = Math.PI / 2; wheel.add(rim);
      for (let i = 0; i < 4; i++) {
        const a = i * Math.PI / 2 + 0.4, spoke = box(0.74, 0.045, 0.05, 0x7a5a36, 0, 0, 0);
        if (i < 2) { spoke.rotation.y = a; wheel.add(spoke); }
        wheel.add(ball(0.055, 0xd9694a, Math.cos(a) * 0.37, 0, Math.sin(a) * 0.37));
      }
      wheel.add(ball(0.08, 0x7a5a36, 0, 0.02, 0, 0.7));
      wheel.position.y = 0.5; g.add(wheel); g.userData.turn = wheel; g.userData.axis = 'y';
    } else if (f.type === 'oracle') {
      // A crystal ball in a clawed stand.
      g.add(cyl(0.2, 0.24, 0.07, 0x4f4270, 0, 0.035, 0, 14));
      g.add(cyl(0.09, 0.16, 0.14, 0x6a5a8a, 0, 0.13, 0, 12));
      for (let i = 0; i < 3; i++) { const a = i * 2.094 + 0.5; g.add(ball(0.045, 0xe0bd55, Math.cos(a) * 0.15, 0.24, Math.sin(a) * 0.15)); }
      g.add(ball(0.1, 0xf6ecff, 0, 0.42, 0, 1, { emissive: 0xb48cf0 }));
      g.add(ball(0.22, 0xa884ea, 0, 0.42, 0, 1, { transparent: true, opacity: 0.6 }));
      g.add(ball(0.045, 0xffffff, -0.08, 0.53, 0.12));
    } else if (f.type === 'sign') {
      // A framed board on a post, under a little roof, with a few lines of writing.
      const face = f.cross ? 0x6d8fc9 : 0xc79a61, ink = f.cross ? 0x2f4f8a : 0x6b4a2b;
      g.add(cyl(0.045, 0.06, 0.44, 0x7a5a36, 0, 0.22, 0, 8));
      g.add(box(0.7, 0.46, 0.07, tint(face, -0.14), 0, 0.58, 0));
      g.add(box(0.6, 0.36, 0.09, face, 0, 0.58, 0));
      for (let i = 0; i < 3; i++) g.add(box(0.44 - (i === 2 ? 0.16 : 0), 0.035, 0.1, ink, i === 2 ? -0.08 : 0, 0.68 - i * 0.1, 0));
      for (const sx of [-1, 1]) { const roof = box(0.44, 0.05, 0.16, 0x7a5a36, sx * 0.19, 0.86, 0); roof.rotation.z = -sx * 0.3; g.add(roof); }
      const sp = sprite('❓', 0.5); sp.position.y = 1.08; g.add(sp); g.userData.icon = sp;
    } else if (f.type === 'plaque') {
      // A name plaque: a brass plate on a low stone plinth, tilted up towards the reader, with one
      // engraved line for the name, a flourish under it and a rivet in each corner.
      g.add(box(0.76, 0.08, 0.5, 0x8e969a, 0, 0.04, 0));
      g.add(box(0.64, 0.28, 0.4, 0xa4acb0, 0, 0.22, 0));
      const plate = new THREE.Group();
      plate.add(box(0.7, 0.05, 0.4, 0x6b4a2b, 0, 0, 0));            // dark wooden back
      plate.add(box(0.62, 0.03, 0.32, 0xd9a93c, 0, 0.035, 0));       // brass plate
      plate.add(box(0.56, 0.012, 0.26, 0xf0c95a, 0, 0.052, 0));      // polished face
      plate.add(box(0.4, 0.012, 0.055, 0x5a3d14, 0, 0.062, -0.035)); // the name
      plate.add(box(0.2, 0.012, 0.022, 0x5a3d14, 0, 0.062, 0.055));  // flourish
      for (const sx of [-1, 1]) {
        plate.add(ball(0.016, 0x5a3d14, sx * 0.125, 0.066, 0.055));
        for (const sz of [-1, 1]) plate.add(ball(0.024, 0xfff0b0, sx * 0.275, 0.05, sz * 0.125));
      }
      plate.scale.setScalar(0.72);     // the plate is smaller than the plinth it rests on
      plate.position.y = 0.44; plate.rotation.x = 0.7; g.add(plate);
    } else if (f.type === 'bell') {
      // A bronze bell hung from a post.
      g.add(cyl(0.05, 0.065, 1.0, 0x7a5a36, -0.22, 0.5, 0, 8));
      g.add(box(0.44, 0.07, 0.07, 0x7a5a36, -0.04, 0.94, 0));
      const brace = box(0.24, 0.05, 0.05, 0x7a5a36, -0.13, 0.84, 0); brace.rotation.z = 0.8; g.add(brace);
      const bell = new THREE.Group();
      bell.add(lathe([[0, 0], [0.05, 0], [0.085, -0.05], [0.11, -0.17], [0.135, -0.27], [0.185, -0.33], [0.195, -0.36]], 0xe2b33c, 0, 0, 0, { side: THREE.DoubleSide }));
      const lip = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.018, 6, 18), mat(0xc9962a));
      lip.rotation.x = Math.PI / 2; lip.position.y = -0.35; bell.add(lip);
      const loop = new THREE.Mesh(new THREE.TorusGeometry(0.035, 0.014, 6, 10), mat(0x4a4038));
      loop.position.y = 0.03; bell.add(loop);
      bell.add(ball(0.045, 0x4a4038, 0, -0.37, 0));
      bell.position.set(0.1, 0.86, 0); bell.rotation.z = 0.12; g.add(bell); g.userData.bell = bell;
    } else if (f.type === 'lever') {
      const col = f.kind === 'gate' ? LEVER_HEX[f.lever] : PILLAR_HEX;
      g.add(box(0.64, 0.06, 0.64, tint(col, -0.14), 0, 0.03, 0));
      g.add(box(0.54, 0.18, 0.54, col, 0, 0.09, 0));
      g.add(box(0.42, 0.02, 0.14, 0x3a332c, 0, 0.185, 0));
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) g.add(ball(0.035, 0xf4efe0, sx * 0.21, 0.18, sz * 0.21));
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
    // Round bars with a knob on each, between two end posts.
    for (let i = -1; i <= 1; i++) {
      const bx = alongX ? i * 0.26 : 0, bz = alongX ? 0 : i * 0.26;
      inner.add(cyl(0.045, 0.045, 0.84, col, bx, 0.42, bz, 8));
      inner.add(ball(0.07, tint(col, 0.1), bx, 0.88, bz));
    }
    for (const e of [-1, 1]) inner.add(box(0.12, 0.8, 0.12, tint(col, -0.1), alongX ? e * 0.44 : 0, 0.4, alongX ? 0 : e * 0.44));
    if (gt.kind === 'key') {
      // A padlock, facing down the corridor.
      const lock = new THREE.Group();
      lock.add(box(0.28, 0.22, 0.2, 0xf2c84b, 0, 0, 0));
      const shackle = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.028, 6, 12, Math.PI), mat(0xb9bec2));
      shackle.position.y = 0.11; lock.add(shackle);
      for (const sz of [-1, 1]) { lock.add(ball(0.035, 0x3a332c, 0, 0.02, sz * 0.1)); lock.add(box(0.03, 0.07, 0.02, 0x3a332c, 0, -0.03, sz * 0.1)); }
      lock.position.y = 0.5; if (!alongX) lock.rotation.y = Math.PI / 2;
      inner.add(lock);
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
      // A hoe: a turned shaft, an iron socket and an angled blade.
      const hoe = new THREE.Group();
      hoe.add(cyl(0.028, 0.036, 0.74, 0x8f5f2c, 0, 0, 0, 8));
      hoe.add(ball(0.04, 0x6b4a22, 0, -0.37, 0));
      hoe.add(cyl(0.045, 0.045, 0.1, 0x6f7370, 0, 0.34, 0, 8));
      const neck = box(0.14, 0.035, 0.04, 0x6f7370, -0.06, 0.36, 0); hoe.add(neck);
      const blade = box(0.035, 0.2, 0.22, 0xaeb4b0, -0.14, 0.28, 0); blade.rotation.z = 0.3; hoe.add(blade);
      const edge = box(0.036, 0.04, 0.22, 0xdfe4e1, -0.165, 0.19, 0); edge.rotation.z = 0.3; hoe.add(edge);
      hoe.position.y = 0.1; hoe.rotation.z = 0.35; g.add(hoe);
    } else {
      const hex = FLOWER_HEX[col];
      // A watering can: banded body, tapering spout with a rose, and two handles.
      const pale = tint(hex, 0.13), cream = 0xf4efe0;
      g.add(cyl(0.15, 0.17, 0.26, hex, 0, 0, 0, 16));
      g.add(cyl(0.158, 0.168, 0.05, pale, 0, -0.02, 0, 16));
      g.add(cyl(0.13, 0.13, 0.012, 0x6fb7d9, 0, 0.126, 0, 16));
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.016, 6, 18), mat(pale));
      rim.rotation.x = Math.PI / 2; rim.position.y = 0.13; g.add(rim);
      const spout = cyl(0.024, 0.048, 0.34, hex, 0.26, 0.05, 0, 8); spout.rotation.z = -0.9; g.add(spout);
      const rose = cyl(0.085, 0.035, 0.06, cream, 0.405, 0.165, 0, 12); rose.rotation.z = -0.9; g.add(rose);
      const back = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.024, 6, 14), mat(cream));
      back.position.set(-0.18, 0.02, 0); g.add(back);
      const top = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.02, 6, 14, Math.PI), mat(cream));
      top.position.set(0, 0.12, 0); g.add(top);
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
  // A flowerbed: dark soil, with one hidden patch per state that refresh() shows or hides. Blooms
  // stand tall (they block statues and sight); sprouts are low leaves tipped with the first can's colour.
  function buildBed(b) {
    const x = cellX(b.c), y = cellY(b.c), R = C.makeRng(b.c * 31 + 5), patches = {};
    sbox(0.94, 0.05, 0.94, 0x5d4126, x, 0.0, y);
    for (let i = -1; i <= 1; i++) sbox(0.8, 0.03, 0.08, 0x4a3320, x, 0.025, y + i * 0.26);
    const spots = [];
    for (let i = 0; i < 9; i++) spots.push([(R.r() - 0.5) * 0.72, (R.r() - 0.5) * 0.72, 0.42 + R.r() * 0.2]);
    const patch = (v, fill) => { const g = new THREE.Group(); fill(g); g.position.set(x, 0, y); g.visible = false; world.add(g); patches[v] = g; };
    for (let col = 1; col <= 6; col++) {
      patch(col, (g) => {
        // The same species as the fixed flowers of this colour, grown tall.
        const RB = C.makeRng(b.c * 31 + col), sink = fsink = { balls: [], stems: [] };
        for (const [fx, fz, h] of spots) fixedFlower(col, fx, fz, RB, h - 0.14, 1.45);
        fsink = null;
        ivyBatch(g, new THREE.SphereGeometry(1, 7, 5), sink.balls);
        ivyBatch(g, new THREE.BoxGeometry(1, 1, 1), sink.stems);
      });
    }
    for (let col = 1; col <= 3; col++) {
      patch(C.SPROUT + col, (g) => {
        // Seedlings: a short stem, a pair of leaves and a closed bud in the first can's colour.
        const RB = C.makeRng(b.c * 31 + 50 + col), sink = fsink = { balls: [], stems: [] };
        for (const [fx, fz] of spots) {
          const a = RB.r() * 6.28, k = 0.85 + RB.r() * 0.5, h = 0.07 + RB.r() * 0.06;
          sink.stems.push({ x: fx, y: h / 2, z: fz, sx: 0.018, sy: h, sz: 0.018, col: new THREE.Color(0x4f9a57) });
          for (let j = 0; j < 2; j++) {
            const aa = a + j * Math.PI + (RB.r() - 0.5) * 0.6;
            fpart(j ? 0x5aa864 : 0x6dbb6a, fx + Math.cos(aa) * 0.05 * k, h - 0.005, fz + Math.sin(aa) * 0.05 * k, 0.06 * k, 0.012, 0.03 * k, -aa);
          }
          fpart(FLOWER_HEX[col], fx, h + 0.03, fz, 0.028 * k, 0.038 * k, 0.028 * k);
        }
        fsink = null;
        ivyBatch(g, new THREE.SphereGeometry(1, 7, 5), sink.balls);
        ivyBatch(g, new THREE.BoxGeometry(1, 1, 1), sink.stems);
      });
    }
    bedMesh.push({ b, patches });
  }
  // Ivy: a fixed root, and a vine that refresh() rebuilds whenever it grows, is cut, or wraps a statue.
  const IVY_HEX = { red: 0xb8473c, blue: 0x4f7cc0, gold: 0xc9a23a, white: 0xe4e6da, copper: 0xb5703a, silver: 0x9fabb2, violet: 0x8a5fc9, pale: 0xb9d79e };
  let ivyMesh = [];
  function buildIvy(iv) {
    const x = cellX(iv.root), y = cellY(iv.root), hex = IVY_HEX[iv.name];
    sbox(0.7, 0.04, 0.7, 0x5d4126, x, 0.02, y);
    const g = new THREE.Group();
    world.add(g);
    ivyMesh.push({ iv, g, v: -1, at: -2, hex });
  }
  function drawIvy(im) {
    const v = st.pos[im.iv.slot], cells = [im.iv.root].concat(C.ivyPath(L, im.iv, v));
    const tip = cells[cells.length - 1], at = cells.length > 1 ? C.occupant(st.pos, tip) : -1;
    if (v === im.v && at === im.at) return;
    im.v = v; im.at = at;
    for (const ch of im.g.children.slice()) { im.g.remove(ch); ch.geometry.dispose(); }
    // Every part draws from a random stream seeded by where it grows, so a vine keeps its shape
    // when the ivy grows past it or is cut back to it.
    const leaves = [], flowers = [], hearts = [], root = im.iv.root;
    const vine = (R, pts, r) => ivyVine(im.g, R, pts, r, im.hex, leaves, flowers, hearts);
    // The root: a low tangle of looping vines, thick with leaves and tiny flowers.
    {
      const R = C.makeRng(root * 7 + 3), rx = cellX(root), rz = cellY(root);
      const mound = (rad) => 0.05 + (0.4 - rad) * 0.38;
      for (let k = 0, n = 5 + ((R.r() * 2) | 0); k < n; k++) {
        let a = R.r() * Math.PI * 2;
        const pts = [];
        for (let j = 0, m = 5 + ((R.r() * 3) | 0); j < m; j++) {
          const rad = 0.08 + R.r() * 0.32;
          pts.push([rx + Math.cos(a) * rad, mound(rad) + R.r() * 0.05, rz + Math.sin(a) * rad]);
          a += (0.7 + R.r() * 1.1) * (k % 2 ? 1 : -1);
        }
        vine(R, pts, 0.016 + R.r() * 0.014);
      }
      for (let k = 0; k < 26; k++) {
        const a = R.r() * Math.PI * 2, rad = Math.sqrt(R.r()) * 0.38;
        leaves.push(ivyLeaf(R, rx + Math.cos(a) * rad, mound(rad) + 0.02, rz + Math.sin(a) * rad));
      }
      for (let k = 0, n = 8 + ((R.r() * 4) | 0); k < n; k++) {
        const a = R.r() * Math.PI * 2, rad = Math.sqrt(R.r()) * 0.34;
        ivyFlower(R, rx + Math.cos(a) * rad, mound(rad) + 0.06, rz + Math.sin(a) * rad, im.hex, flowers, hearts);
      }
    }
    // Each grown step: two or three vines wander side by side to the next tile.
    for (let i = 1; i < cells.length; i++) {
      const R = C.makeRng(root * 7 + cells[i] * 131 + i * 17);
      const ax = cellX(cells[i - 1]), az = cellY(cells[i - 1]), bx = cellX(cells[i]), bz = cellY(cells[i]);
      const px = az - bz, pz = bx - ax;   // across the step
      for (let k = 0, n = 2 + (R.r() < 0.6 ? 1 : 0); k < n; k++) {
        const lane = (k - (n - 1) / 2) * 0.16 + (R.r() - 0.5) * 0.08, pts = [];
        for (let j = 0; j <= 4; j++) {
          const t = j / 4, sway = (j === 0 || j === 4 ? 0.5 : 1) * (lane + (R.r() - 0.5) * 0.22);
          pts.push([ax + (bx - ax) * t + px * sway, 0.03 + R.r() * 0.05, az + (bz - az) * t + pz * sway]);
        }
        vine(R, pts, 0.012 + R.r() * 0.012);
        for (let f = 0, nf = 1 + ((R.r() * 2) | 0); f < nf; f++) {
          const t = 0.15 + R.r() * 0.7, s = (R.r() - 0.5) * 0.2;
          ivyFlower(R, ax + (bx - ax) * t + px * (lane + s), 0.1, az + (bz - az) * t + pz * (lane + s), im.hex, flowers, hearts);
        }
      }
    }
    // A wrapped statue: vines spiral up around it.
    if (at >= 0) {
      const R = C.makeRng(root * 7 + tip * 131 + 99), tx = cellX(tip), tz = cellY(tip);
      for (let k = 0; k < 3; k++) {
        const a0 = R.r() * Math.PI * 2, turns = (1.2 + R.r() * 0.8) * (k % 2 ? 1 : -1), top = 0.6 + R.r() * 0.3, pts = [];
        for (let j = 0; j <= 12; j++) {
          const t = j / 12, a = a0 + t * turns * Math.PI * 2, rad = 0.3 + (R.r() - 0.5) * 0.05;
          pts.push([tx + Math.cos(a) * rad, 0.04 + t * top, tz + Math.sin(a) * rad]);
        }
        vine(R, pts, 0.014 + R.r() * 0.01);
      }
    }
    ivyBatch(im.g, new THREE.SphereGeometry(1, 6, 4), leaves);
    ivyBatch(im.g, new THREE.IcosahedronGeometry(1, 0), flowers);
    ivyBatch(im.g, new THREE.SphereGeometry(1, 5, 4), hearts);
  }
  const IVY_LEAF = [0x3f7d3a, 0x4f9a46, 0x2f6a35, 0x5aa850, 0x6f9c3e, 0x3c8a52];
  const IVY_STEM = [0x4a5e2e, 0x3f6b37, 0x5b5a34, 0x46703a];
  // One leaf: a flattened, tilted ellipsoid in a slightly varied green.
  function ivyLeaf(R, x, y, z) {
    const s = 0.045 + R.r() * 0.045;
    return { x, y, z, rx: (R.r() - 0.5) * 0.8, ry: R.r() * Math.PI * 2, rz: (R.r() - 0.5) * 0.8, sx: s, sy: s * 0.22, sz: s * 0.6,
      col: new THREE.Color(IVY_LEAF[(R.r() * IVY_LEAF.length) | 0]).offsetHSL((R.r() - 0.5) * 0.03, 0, (R.r() - 0.5) * 0.08) };
  }
  // One tiny flower in the ivy's colour, with a pale heart.
  function ivyFlower(R, x, y, z, hex, flowers, hearts) {
    const s = 0.028 + R.r() * 0.014;
    flowers.push({ x, y, z, ry: R.r() * Math.PI, sx: s, sy: s * 0.45, sz: s, col: new THREE.Color(hex).offsetHSL(0, 0, (R.r() - 0.5) * 0.1) });
    hearts.push({ x, y: y + s * 0.4, z, sx: s * 0.4, sy: s * 0.4, sz: s * 0.4, col: new THREE.Color(0xf4e27a) });
  }
  // One vine: a tube along a smooth curve through pts, with leaves along both sides.
  function ivyVine(g, R, pts, r, hex, leaves, flowers, hearts) {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
    g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, pts.length * 5, r, 5, false), mat(IVY_STEM[(R.r() * IVY_STEM.length) | 0], FLOWERY)));
    const len = curve.getLength(), n = Math.max(2, Math.round(len * (6 + R.r() * 6)));
    for (let k = 0; k < n; k++) {
      const t = (k + R.r()) / n, p = curve.getPointAt(t), d = curve.getTangentAt(t), side = (k % 2 ? 1 : -1) * (0.03 + R.r() * 0.03);
      leaves.push(ivyLeaf(R, p.x - d.z * side, p.y + 0.012, p.z + d.x * side));
    }
    if (R.r() < 0.35) { const p = curve.getPointAt(0.2 + R.r() * 0.6); ivyFlower(R, p.x, p.y + 0.03, p.z, hex, flowers, hearts); }
  }
  // Leaves and flowers go in one instanced mesh each, coloured per instance.
  function ivyBatch(g, geo, list) {
    if (!list.length) { geo.dispose(); return; }
    const m = new THREE.InstancedMesh(geo, mat(0xffffff, FLOWERY), list.length), d = new THREE.Object3D();
    list.forEach((q, i) => {
      d.position.set(q.x, q.y, q.z); d.rotation.set(q.rx || 0, q.ry || 0, q.rz || 0); d.scale.set(q.sx, q.sy, q.sz);
      d.updateMatrix(); m.setMatrixAt(i, d.matrix); m.setColorAt(i, q.col);
    });
    m.frustumCulled = false;   // three r128 would cull by the bounds of one unit instance
    g.add(m);
  }
  // ---------- gardeners ----------
  const PLAYER_HEX = [0xd9694a, 0x4f7fd9, 0x8a5fc9, 0x2bb3a3, 0xd15fa8, 0xe2a04a, 0x5a8f3c, 0x59607a];
  function gardener(idx) {
    const g = new THREE.Group();
    g.add(blob(0.3));
    const inner = new THREE.Group();
    inner.rotation.order = 'YXZ';
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.26, 0.46, 14), mat(PLAYER_HEX[idx]));
    body.position.y = 0.33; inner.add(body);
    const head = new THREE.Group();
    head.position.y = 0.58;
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.21, 14, 12), mat(0xf6d7b0));
    skull.position.y = 0.14; head.add(skull);
    const hat = new THREE.Mesh(new THREE.ConeGeometry(0.33, 0.22, 16), mat(0xe9cf7a));
    hat.position.y = 0.36; head.add(hat);
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), mat(0xe8a98a));
    nose.position.set(0, 0.12, 0.2); head.add(nose);
    inner.add(head);
    const feet = [-1, 1].map((s) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), mat(0x5a4632));
      m.scale.set(1, 0.6, 1.4); m.position.set(s * 0.11, 0.05, 0.02);
      inner.add(m);
      return m;
    });
    g.add(inner);
    g.userData = {
      inner, body, head, feet, col: idx, seed: Math.random() * 10, amp: 0, hand: null, handKey: '', icon: null, iconT: 0, bubble: null,
      fx: { squash: 0, hop: 0, wig: 0, float: 0, wet: 0, swing: 0 },
    };
    return g;
  }
  function paint(g, idx) {
    const u = g.userData;
    if (u.col === idx) return;
    u.col = idx; u.body.material = mat(PLAYER_HEX[idx]);
  }
  // Toddler gait: a waddle, a bob and a wandering lean, all a little out of step with each other.
  // Also plays whatever a silly toy has just done to this gardener.
  function pose(g, ang, walk, moving, dt, now) {
    const u = g.userData, fx = u.fx, inner = u.inner, w = walk, s = u.seed;
    u.amp += ((moving ? 1 : 0) - u.amp) * Math.min(1, dt * 8);
    const a = u.amp;
    let y = a * Math.abs(Math.sin(w)) * 0.1;
    let rz = a * (0.2 * Math.sin(w) + 0.11 * Math.sin(w * 0.43 + s));
    let rx = a * (0.1 * Math.sin(w * 2 + 1) + 0.09 * Math.sin(w * 0.31 + s * 2));
    const side = a * 0.06 * Math.sin(w * 0.5 + s);
    let sx = 1, sy = 1;
    for (const k in fx) if (fx[k] > 0) fx[k] = Math.max(0, fx[k] - dt);
    if (fx.squash > 0) { const e = fx.squash / 0.9, b = e * (0.75 + 0.25 * Math.cos(e * 18)); sy = 1 - 0.55 * b; sx = 1 + 0.35 * b; }
    if (fx.hop > 0) y += Math.sin((1 - fx.hop / 0.5) * Math.PI) * 0.6;
    if (fx.wig > 0) { rz += Math.sin(now / 28) * 0.4; rx += Math.sin(now / 37) * 0.2; }
    if (fx.float > 0) y += 0.75 * Math.min(1, fx.float / 0.3, (1.8 - fx.float) / 0.3) + Math.sin(now / 200) * 0.05;
    if (fx.wet > 0) rz += Math.sin(now / 22) * 0.08;
    inner.position.set(Math.cos(ang) * side, y, -Math.sin(ang) * side);
    inner.rotation.set(rx, ang, rz);
    inner.scale.set(sx, sy, sx);
    u.head.rotation.z = a * 0.18 * Math.sin(w * 0.9 + s * 3);
    u.head.rotation.x = a * 0.12 * Math.sin(w * 1.3 + s);
    u.feet[0].position.z = 0.02 + a * 0.12 * Math.sin(w);
    u.feet[1].position.z = 0.02 - a * 0.12 * Math.sin(w);
    u.feet[0].position.y = 0.05 + a * Math.max(0, Math.cos(w)) * 0.06;
    u.feet[1].position.y = 0.05 + a * Math.max(0, -Math.cos(w)) * 0.06;
    if (u.bubble) u.bubble.visible = fx.float > 0;
    if (u.hand) u.hand.rotation.x = fx.swing > 0 ? Math.sin((1 - fx.swing / 0.3) * Math.PI) * 1.5 : 0;
    if (u.icon) {
      u.iconT -= dt;
      u.icon.visible = u.iconT > 0;
      u.icon.position.y = 1.45 + y + Math.sin(now / 120) * 0.04;
    }
  }
  function showIcon(g, ch, secs) {
    const u = g.userData;
    if (!u.icon) { u.icon = sprite(ch, 0.5); u.icon.renderOrder = 4; g.add(u.icon); }
    u.icon.material.map = emojiTex(ch); u.icon.material.needsUpdate = true;
    u.iconT = secs;
  }
  // What a gardener holds: '' nothing, or 'i' and the item's number.
  function setHand(g, key) {
    const u = g.userData;
    if (u.handKey === key) return;
    if (u.hand) u.inner.remove(u.hand);
    u.hand = null; u.handKey = key;
    if (!key) return;
    const m = itemModel(items[Number(key.slice(1))]);
    m.scale.set(0.7, 0.7, 0.7); m.rotation.y = -Math.PI / 2;
    const h = new THREE.Group();
    h.position.set(0.3, 0.36, 0.12); h.add(m);
    u.inner.add(h); u.hand = h;
  }
  function holdTool() { setHand(playerMesh, handKeyOf(myItem())); }

  // ---------- items ----------
  function listItems() {
    const list = [];
    L.keys.forEach((k) => list.push({ kind: 'key', ref: k.id, home: k.c }));
    L.tools.forEach((t) => list.push({ kind: 'tool', ref: t.id, home: t.c }));
    if (L.sillyCell >= 0) list.push({ kind: 'toy', ref: 0, home: L.sillyCell });
    if (L.shearsCell >= 0) list.push({ kind: 'shears', ref: 0, home: L.shearsCell });
    return list;
  }
  const handKeyOf = (i) => (i >= 0 ? 'i' + i : '');
  const myKey = () => (net.role === 'guest' ? net.me : 'host');
  function heldItem(who) {
    for (let i = 0; i < items.length; i++) if (st.iloc[i] === -2 && st.ihold[i] === who) return i;
    return -1;
  }
  const myItem = () => heldItem(myKey());
  const itemAt = (cell) => st.iloc.indexOf(cell);
  function itemName(i) {
    const it = items[i];
    return it.kind === 'key' ? 'the ' + C.KEY_NAMES[it.ref] + ' key' : it.kind === 'tool' ? 'the ' + C.TOOL_NAMES[L.tools[it.ref].col] : it.kind === 'shears' ? 'the shears' : 'the ' + TOYS[toyKind].name;
  }
  function keyModel(id) {
    const g = new THREE.Group(), hex = KEY_HEX[id];
    const dark = tint(hex, -0.12);
    const ringM = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.045, 8, 18), mat(hex));
    ringM.position.y = 0.2; g.add(ringM);
    g.add(ball(0.055, dark, 0, 0.06, 0));
    g.add(cyl(0.034, 0.034, 0.36, hex, 0, -0.12, 0, 8));
    g.add(cyl(0.046, 0.046, 0.03, dark, 0, -0.02, 0, 8));
    g.add(box(0.14, 0.05, 0.05, hex, 0.07, -0.27, 0));
    g.add(box(0.09, 0.05, 0.05, hex, 0.045, -0.19, 0));
    g.add(box(0.04, 0.05, 0.05, dark, 0.12, -0.23, 0));
    return g;
  }
  function shearsModel() {
    const g = new THREE.Group();
    for (const s of [-1, 1]) {
      const blade = box(0.07, 0.5, 0.03, 0xcfd6d8, 0, 0.3, 0); blade.rotation.z = s * 0.22; blade.position.x = s * -0.05; g.add(blade);
      const loop = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.03, 6, 12), mat(0xd9694a));
      loop.position.set(s * 0.1, -0.05, 0); g.add(loop);
    }
    g.add(ball(0.035, 0x3d3a36, 0, 0.1, 0.02));
    return g;
  }
  const itemModel = (it) => (it.kind === 'key' ? keyModel(it.ref) : it.kind === 'tool' ? toolModel(L.tools[it.ref].col) : it.kind === 'shears' ? shearsModel() : toyModel(toyKind));
  // Shears take out one hedge that is not part of the outer wall and carries no sign or lever.
  function canCut(cell) {
    const x = cell % L.W, y = (cell / L.W) | 0;
    return L.cells[cell] === T.HEDGE && x > 0 && y > 0 && x < L.W - 1 && y < L.H - 1 && !L.fixtureAt[cell] && !lowCell.has(cell);
  }
  // The world is drawn again without that hedge. Everything about its look is keyed to the tile, so nothing else shifts.
  function applyCut(cell) {
    st.cut = cell;
    L.cut = cell; L.cells[cell] = T.PATH;
    buildWorld();
    syncMeshes();
    for (let i = 0; i < 18; i++) spawn('chip', i % 2 ? th.hedge : th.hedgeLight, cellX(cell) + rnd(-0.3, 0.3), rnd(0.2, hedgeH), cellY(cell) + rnd(-0.3, 0.3), rnd(-1.6, 1.6), rnd(1.5, 3.5), rnd(-1.6, 1.6), rnd(0.07, 0.11), rnd(0.8, 1.4), 7);
  }
  function buildItem(it) {
    const g = new THREE.Group();
    g.add(blob(0.22));
    const inner = itemModel(it);
    g.add(inner); g.userData.inner = inner; g.userData.base = it.kind === 'key' ? 0.55 : it.kind === 'tool' ? 0.5 : 0.45;
    return g;
  }
  // Things lie only on plain path tiles: never in a plot (a statue could end up on top) nor in a gateway.
  const canLie = (cell) => L.cells[cell] === T.PATH && !L.gateAt[cell];
  function freeSpot(from) {
    const ok = (q) => canLie(q) && itemAt(q) < 0;
    if (!(from >= 0 && from < L.cells.length)) from = L.start;
    const seen = new Set([from]), queue = [from];
    for (let i = 0; i < queue.length && i < 900; i++) {
      const p = queue[i];
      if (ok(p)) return p;
      for (const q of [p - L.W, p + 1, p + L.W, p - 1]) {
        const t = L.cells[q];
        if (seen.has(q) || (t !== T.PATH && t !== T.DOOR && t !== T.FLOOR)) continue;
        seen.add(q); queue.push(q);
      }
    }
    return L.start;
  }
  function putDown(i, near) {
    st.iloc = st.iloc.slice();
    delete st.ihold[i];
    st.iloc[i] = -1;
    st.iloc[i] = freeSpot(near);
  }
  // A long press on the slot puts the held thing down where the gardener stands.
  function dropItem() {
    if (!L || won || net.pending || !$('veil').hidden) return;
    const ctx = myCtx();
    if (ctx.item < 0) return;
    const under = itemAt(ctx.pc);
    if (under < 0 && !canLie(ctx.pc)) { note('nodrop'); flashCell(ctx.pc, BAD_HEX, false); return; }
    if (net.role === 'guest') { sendReq({ k: 'drop', pc: ctx.pc }); return; }
    exec(under >= 0 ? { t: 'take', i: under, c: ctx.pc } : { t: 'drop', c: ctx.pc }, ctx, true);
  }

  // ---------- silly toys ----------
  // One lies in every garden. It does nothing for the puzzle; it is for pestering the other gardeners.
  const TOYS = [
    { name: 'foam bat', verb: 'Bonk!', icon: '🏏', reach: 1.25 },
    { name: 'party horn', verb: 'Honk!', icon: '🎺', reach: 0 },
    { name: 'bubble wand', verb: 'Blow', icon: '🧼', reach: 2.4 },
    { name: 'tickling feather', verb: 'Tickle', icon: '🪶', reach: 1.25 },
    { name: 'squirting flower', verb: 'Squirt', icon: '🌻', reach: 2.6 },
  ];
  function toyModel(kind) {
    const g = new THREE.Group(), c = th.acc;
    if (kind === 0) {
      g.add(cyl(0.11, 0.05, 0.7, c[0], 0, 0.3, 0, 10));
      g.add(ball(0.11, c[0], 0, 0.65, 0));
      g.add(cyl(0.06, 0.06, 0.06, 0x3d3a36, 0, -0.06, 0, 8));
    } else if (kind === 1) {
      const horn = cone(0.2, 0.5, c[0], 0.12, 0.2, 0, 12); horn.rotation.z = Math.PI / 2; g.add(horn);
      const rim = cyl(0.21, 0.21, 0.04, c[1], -0.12, 0.2, 0, 12); rim.rotation.z = Math.PI / 2; g.add(rim);
      g.add(ball(0.06, 0xf4efe0, 0.38, 0.2, 0));
    } else if (kind === 2) {
      g.add(box(0.05, 0.5, 0.05, c[1], 0, 0.1, 0));
      const loop = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.03, 6, 14), mat(c[0]));
      loop.position.y = 0.5; g.add(loop);
      const film = ball(0.13, 0xdff4ff, 0, 0.5, 0, 1, { transparent: true, opacity: 0.5 }); film.scale.z = 0.2; g.add(film);
    } else if (kind === 3) {
      g.add(box(0.03, 0.4, 0.03, 0xf4efe0, 0, 0.05, 0));
      const vane = ball(0.14, c[0], 0, 0.5, 0); vane.scale.set(1, 2.2, 0.25); vane.rotation.z = 0.2; g.add(vane);
    } else {
      g.add(box(0.04, 0.5, 0.04, 0x3f7d4a, 0, 0.1, 0));
      for (let i = 0; i < 7; i++) g.add(ball(0.08, c[0], Math.cos(i * 0.9) * 0.15, 0.42 + Math.sin(i * 0.9) * 0.15, 0, 1));
      g.add(ball(0.1, 0x6b4a22, 0, 0.42, 0.03));
    }
    return g;
  }

  // Short-lived bits flung about by the toys.
  const parts = [];
  const partGeo = { ball: new THREE.SphereGeometry(1, 8, 6), chip: new THREE.BoxGeometry(1, 1, 0.25) };
  function spawn(shape, color, x, y, z, vx, vy, vz, size, life, grav, opts) {
    const m = shape === 'emoji' ? sprite(color, size) : new THREE.Mesh(partGeo[shape], mat(color, opts));
    if (shape !== 'emoji') m.scale.setScalar(size);
    m.position.set(x, y, z);
    world.add(m);
    parts.push({ m, vx, vy, vz, size, life, age: 0, grav, spin: shape === 'chip' ? 6 + Math.random() * 6 : 0, flat: shape === 'emoji' });
  }
  function stepParts(dt) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.age += dt;
      if (p.age >= p.life) { world.remove(p.m); parts.splice(i, 1); continue; }
      p.vy -= p.grav * dt;
      p.m.position.x += p.vx * dt; p.m.position.y += p.vy * dt; p.m.position.z += p.vz * dt;
      if (p.m.position.y < 0.04 && p.grav > 0) { p.m.position.y = 0.04; p.vx = p.vz = p.vy = 0; }
      if (p.spin) { p.m.rotation.x += p.spin * dt; p.m.rotation.y += p.spin * 0.7 * dt; }
      const k = Math.min(1, (p.life - p.age) / (p.life * 0.3)) * p.size;
      if (p.flat) p.m.scale.set(k, k, 1); else p.m.scale.setScalar(k);
    }
  }
  const rnd = (a, b) => a + Math.random() * (b - a);
  // Dust and footprints. Walking on a plot's soil kicks up a little dust and dirties the feet; wading
  // through a pond washes them. Dirty feet leave prints on the paths and doorways (never in a plot),
  // and the prints stay for as long as this garden is open. Every gardener on this screen leaves them.
  const PRINT_GAP = 0.3, DUST_GAP = 0.16;
  const printTex = (() => {
    const cv = document.createElement('canvas');
    cv.width = 32; cv.height = 64;
    const g = cv.getContext('2d');
    g.fillStyle = '#fff';
    g.beginPath(); g.ellipse(16, 22, 11, 17, 0, 0, Math.PI * 2); g.fill();     // the sole
    g.beginPath(); g.ellipse(16, 51, 8, 10, 0, 0, Math.PI * 2); g.fill();      // the heel
    return new THREE.CanvasTexture(cv);
  })();
  const printMat = new THREE.MeshBasicMaterial({ color: 0x4f3a24, map: printTex, transparent: true, opacity: 0.42, depthWrite: false });
  let prints = null;                     // { mesh, n, seen } for the current world
  const feet = new Map();                // walker key -> { x, z, dirty, walked, dust, side }
  const printSpot = new THREE.Object3D();
  function addPrint(x, z, ang) {
    if (!prints || prints.mesh.parent !== world) prints = { mesh: null, n: 0, seen: new Set() };
    // One print per spot, heading and foot, so walking the same path again does not smear it black.
    const key = Math.round(x * 5) + ',' + Math.round(z * 5) + ',' + (Math.round(ang / (Math.PI / 4)) & 7);
    if (prints.seen.has(key)) return;
    prints.seen.add(key);
    if (!prints.mesh || prints.n >= prints.mesh.instanceMatrix.count) {
      const geo = new THREE.PlaneGeometry(0.09, 0.15);
      geo.rotateX(-Math.PI / 2);
      const old = prints.mesh, mesh = new THREE.InstancedMesh(geo, printMat, old ? old.instanceMatrix.count * 2 : 1024);
      if (old) { mesh.instanceMatrix.array.set(old.instanceMatrix.array); world.remove(old); old.geometry.dispose(); }
      mesh.count = prints.n; mesh.renderOrder = 1;
      prints.mesh = mesh;
      world.add(mesh);
    }
    printSpot.position.set(x, 0.008, z);
    printSpot.rotation.set(0, ang + Math.PI, 0);   // the plane points its toes down -z
    printSpot.updateMatrix();
    prints.mesh.setMatrixAt(prints.n++, printSpot.matrix);
    prints.mesh.count = prints.n;
    prints.mesh.instanceMatrix.needsUpdate = true;
  }
  function stepFeet(key, x, z, ang) {
    let f = feet.get(key);
    if (!f) { f = { x, z, dirty: false, walked: 0, dust: 0, side: 1 }; feet.set(key, f); }
    const d = Math.hypot(x - f.x, z - f.z);
    f.x = x; f.z = z;
    if (d > 1 || d < 1e-4) return;       // standing still, or moved by something other than walking
    const c = Math.round(z) * L.W + Math.round(x);
    if (c < 0 || c >= L.cells.length) return;
    const t = L.cells[c];
    if (t === T.FLOOR && L.roomOf[c] >= 0) {
      if (L.pond[c]) { f.dirty = false; return; }
      f.dirty = true;
      f.dust += d;
      if (f.dust >= DUST_GAP && partsOn) {
        f.dust = 0;
        const col = Math.random() < 0.5 ? 0xb89a6a : 0x9c7c52;
        spawn('ball', col, x + rnd(-0.08, 0.08), 0.05, z + rnd(-0.08, 0.08), rnd(-0.25, 0.25), rnd(0.35, 0.7), rnd(-0.25, 0.25), rnd(0.022, 0.04), rnd(0.35, 0.6), 2.2);
      }
      return;
    }
    if ((t !== T.PATH && t !== T.DOOR) || !f.dirty) { f.walked = 0; return; }
    f.walked += d;
    if (f.walked < PRINT_GAP) return;
    f.walked = 0;
    f.side = -f.side;
    // A step to one side of the line walked, toes pointing the way the gardener faces.
    const sx = Math.cos(ang) * 0.07 * f.side, sz = -Math.sin(ang) * 0.07 * f.side;
    addPrint(x + sx, z + sz, ang);
  }
  function stepAllFeet() {
    stepFeet('me', pl.x, pl.z, pl.ang);
    net.others.forEach((o, k) => stepFeet('o' + k, o.x, o.z, o.a));
    for (const b of bots) stepFeet(b.key, b.x, b.z, b.a);
  }
  // Every gardener on this screen: { g: mesh, x, z, me }.
  function everyone() {
    const list = [{ g: playerMesh, x: pl.x, z: pl.z, me: true }];
    net.others.forEach((o) => { if (o.g) list.push({ g: o.g, x: o.x, z: o.z, me: false }); });
    for (const b of bots) if (b.g) list.push({ g: b.g, x: b.x, z: b.z, me: false });
    return list;
  }
  function gardenerByKey(key) {
    if (key && key === net.me) return { g: playerMesh, x: pl.x, z: pl.z, me: true };
    const o = net.others.get(key) || bots.find((b) => b.key === key);
    return o && o.g ? { g: o.g, x: o.x, z: o.z, me: false } : null;
  }
  // Show a toy being used by the gardener in src ({ g, x, z, a }) on the gardener named by victimKey.
  function playFx(src, victimKey) {
    const kind = toyKind, fx = Math.sin(src.a), fz = Math.cos(src.a);
    src.g.userData.fx.swing = 0.3;
    const victims = [];
    if (kind === 1) { for (const v of everyone()) if (v.g !== src.g && Math.hypot(v.x - src.x, v.z - src.z) < 3.2) victims.push(v); }
    else { const v = gardenerByKey(victimKey); if (v && v.g !== src.g) victims.push(v); }
    const hx = src.x + fx * 0.45, hz = src.z + fz * 0.45;
    if (kind === 1) {
      for (let i = 0; i < 26; i++) spawn('chip', th.acc[i % 3], hx, 0.9, hz, fx * 1.5 + rnd(-1.6, 1.6), rnd(2, 4.5), fz * 1.5 + rnd(-1.6, 1.6), rnd(0.06, 0.1), rnd(1.2, 2), 7);
      spawn('emoji', '🎉', hx, 1.3, hz, 0, 0.6, 0, 0.6, 0.9, 0);
    } else if (kind === 2) {
      for (let i = 0; i < 9; i++) spawn('ball', 0xdff4ff, hx, rnd(0.7, 1), hz, fx * rnd(0.8, 2.2) + rnd(-0.3, 0.3), rnd(0.1, 0.6), fz * rnd(0.8, 2.2) + rnd(-0.3, 0.3), rnd(0.07, 0.16), rnd(1, 1.9), -0.3, { transparent: true, opacity: 0.5 });
    } else if (kind === 4) {
      for (let i = 0; i < 12; i++) spawn('ball', 0x8fd0f2, hx, 0.8, hz, fx * rnd(2.6, 4.2) + rnd(-0.2, 0.2), rnd(0.8, 1.8), fz * rnd(2.6, 4.2) + rnd(-0.2, 0.2), rnd(0.04, 0.07), 0.9, 6);
    } else if (kind === 3) {
      for (let i = 0; i < 4; i++) spawn('chip', th.acc[0], hx + fx * 0.4, 0.8, hz + fz * 0.4, rnd(-0.6, 0.6), rnd(0.4, 1.2), rnd(-0.6, 0.6), 0.07, 1.2, 1.5);
    }
    for (const v of victims) {
      const u = v.g.userData, dx = v.x - src.x, dz = v.z - src.z, d = Math.hypot(dx, dz) || 1;
      if (kind === 0) {
        u.fx.squash = 0.9; showIcon(v.g, '💫', 1.2);
        for (let i = 0; i < 6; i++) spawn('emoji', '⭐', v.x, 1.1, v.z, rnd(-1.4, 1.4), rnd(1.5, 3), rnd(-1.4, 1.4), 0.24, 0.8, 6);
        if (v.me) { pl.kx = dx / d * 5; pl.kz = dz / d * 5; }
      } else if (kind === 1) {
        u.fx.hop = 0.5; showIcon(v.g, '❗', 0.8);
      } else if (kind === 2) {
        u.fx.float = 1.8;
        if (!u.bubble) { u.bubble = ball(0.62, 0xdff4ff, 0, 0.55, 0, 1, { transparent: true, opacity: 0.35, depthWrite: false }); u.inner.add(u.bubble); }
        if (v.me) pl.slow = 1.8;
      } else if (kind === 3) {
        u.fx.wig = 1.5; showIcon(v.g, '😂', 1.5);
        if (v.me) pl.dizzy = 1.5;
      } else {
        u.fx.wet = 2; showIcon(v.g, '💦', 1.4);
        for (let i = 0; i < 8; i++) spawn('ball', 0x8fd0f2, v.x + rnd(-0.2, 0.2), rnd(0.5, 1), v.z + rnd(-0.2, 0.2), rnd(-0.8, 0.8), rnd(0.5, 2), rnd(-0.8, 0.8), 0.05, 0.9, 6);
        if (v.me) { pl.kx = dx / d * 2.2; pl.kz = dz / d * 2.2; }
      }
    }
  }
  let toyCool = 0;
  function useToy() {
    const now = performance.now();
    if (now < toyCool) return;
    toyCool = now + 650;
    const fx = Math.sin(pl.ang), fz = Math.cos(pl.ang), reach = TOYS[toyKind].reach;
    let best = '', bestD = reach;
    const aim = (o, key) => {
      const dx = o.x - pl.x, dz = o.z - pl.z, d = Math.hypot(dx, dz);
      if (d < bestD && (d < 0.6 || (dx * fx + dz * fz) / d > 0.25)) { best = key; bestD = d; }
    };
    net.others.forEach(aim);
    for (const b of bots) aim(b, b.key);
    playFx({ g: playerMesh, x: pl.x, z: pl.z, a: pl.ang }, best);
    if (net.role !== 'solo') say({ fx: { n: ++net.fxN, v: best } });
  }

  // ---------- theme ----------
  // Each garden's look is grown from its seed: colours, light, how the hedges are clipped, what the
  // paving is like, the shape of the trees and of the marvels. Nothing here touches the puzzle.
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const hsl = (h, s, l) => new THREE.Color().setHSL((((h % 360) + 360) % 360) / 360, clamp(s, 0, 1), clamp(l, 0, 1)).getHex();
  const shade = (hex, k) => { const c = new THREE.Color(hex); return new THREE.Color(clamp(c.r * k, 0, 1), clamp(c.g * k, 0, 1), clamp(c.b * k, 0, 1)).getHex(); };
  const cssHex = (hex) => '#' + ('00000' + hex.toString(16)).slice(-6);
  // Palettes are chosen by hand, a few colours that sit well together, and each garden shifts its own a little.
  // Each colour is [hue, saturation, lightness]; acc are the three accent colours of blossoms and trim.
  const PALETTES = [
    { name: 'English', grass: [105, 0.38, 0.62], hedge: [140, 0.42, 0.3], leaf: [122, 0.42, 0.42], path: [40, 0.3, 0.8], wall: [30, 0.1, 0.72], acc: [[350, 0.62, 0.62], [45, 0.8, 0.6], [265, 0.45, 0.66]], water: [200, 0.5, 0.65] },
    { name: 'Provence', grass: [85, 0.32, 0.64], hedge: [150, 0.3, 0.34], leaf: [135, 0.3, 0.46], path: [35, 0.35, 0.82], wall: [25, 0.18, 0.74], acc: [[265, 0.5, 0.66], [45, 0.75, 0.62], [330, 0.5, 0.68]], water: [205, 0.45, 0.66] },
    { name: 'Autumn', grass: [70, 0.36, 0.58], hedge: [22, 0.55, 0.38], leaf: [40, 0.7, 0.5], path: [32, 0.25, 0.78], wall: [20, 0.12, 0.66], acc: [[12, 0.75, 0.55], [42, 0.85, 0.58], [350, 0.5, 0.5]], water: [195, 0.4, 0.62] },
    { name: 'Blossom', grass: [120, 0.3, 0.66], hedge: [158, 0.32, 0.33], leaf: [340, 0.55, 0.76], path: [25, 0.18, 0.84], wall: [350, 0.1, 0.76], acc: [[340, 0.65, 0.72], [50, 0.3, 0.92], [300, 0.35, 0.7]], water: [195, 0.5, 0.7] },
    { name: 'Riviera', grass: [75, 0.34, 0.6], hedge: [165, 0.35, 0.3], leaf: [150, 0.32, 0.4], path: [28, 0.45, 0.76], wall: [40, 0.25, 0.84], acc: [[10, 0.7, 0.58], [210, 0.6, 0.6], [48, 0.8, 0.6]], water: [190, 0.6, 0.62] },
    { name: 'Moss', grass: [135, 0.28, 0.56], hedge: [165, 0.36, 0.27], leaf: [150, 0.34, 0.38], path: [200, 0.08, 0.76], wall: [210, 0.1, 0.66], acc: [[48, 0.7, 0.62], [280, 0.35, 0.66], [190, 0.45, 0.66]], water: [185, 0.45, 0.6] },
    { name: 'Tropic', grass: [128, 0.45, 0.56], hedge: [155, 0.5, 0.3], leaf: [140, 0.5, 0.42], path: [42, 0.38, 0.82], wall: [20, 0.3, 0.72], acc: [[330, 0.75, 0.6], [28, 0.9, 0.58], [175, 0.6, 0.5]], water: [180, 0.6, 0.6] },
    { name: 'Frost', grass: [160, 0.14, 0.8], hedge: [175, 0.25, 0.36], leaf: [165, 0.2, 0.5], path: [210, 0.12, 0.86], wall: [215, 0.12, 0.72], acc: [[350, 0.6, 0.55], [200, 0.4, 0.7], [45, 0.4, 0.8]], water: [200, 0.4, 0.74] },
    { name: 'Heather', grass: [95, 0.25, 0.58], hedge: [290, 0.25, 0.4], leaf: [300, 0.3, 0.52], path: [35, 0.2, 0.76], wall: [30, 0.08, 0.62], acc: [[300, 0.4, 0.66], [55, 0.6, 0.62], [20, 0.5, 0.6]], water: [200, 0.4, 0.62] },
    { name: 'Meadow', grass: [62, 0.42, 0.62], hedge: [112, 0.4, 0.34], leaf: [95, 0.42, 0.44], path: [38, 0.34, 0.8], wall: [35, 0.14, 0.7], acc: [[48, 0.9, 0.6], [15, 0.8, 0.6], [215, 0.5, 0.65]], water: [200, 0.5, 0.66] },
  ];
  // The hour and the weather. el: how high the sun stands (radians, a range). sun and sky are the colours of the
  // direct light and of the light from above. shade: how dark the cast shadows are and their colour (cool against
  // a warm sun). tint, sat, haze and vig are the colour grade laid over the picture.
  const MOODS = {
    noon: { el: [0.8, 1.0], sun: [48, 0.5, 0.92], sunI: 0.44, sky: [205, 0.35, 0.95], hemiI: 0.68, shade: [0.26, '34,44,84'], tint: [1, 1, 1], sat: 1.14, haze: 0, hazeCol: [1, 1, 1], vig: 0.12 },
    golden: { el: [0.5, 0.62], sun: [32, 0.9, 0.78], sunI: 0.56, sky: [38, 0.6, 0.9], hemiI: 0.6, shade: [0.34, '58,36,92'], tint: [1.06, 0.98, 0.86], sat: 1.2, haze: 0.06, hazeCol: [1, 0.86, 0.62], vig: 0.26 },
    mist: { el: [0.75, 0.95], sun: [50, 0.2, 0.95], sunI: 0.26, sky: [200, 0.15, 0.96], hemiI: 0.8, shade: [0.12, '40,52,70'], tint: [0.97, 1, 1.02], sat: 0.86, haze: 0.3, hazeCol: [0.88, 0.92, 0.94], vig: 0.1 },
    dusk: { el: [0.45, 0.58], sun: [265, 0.4, 0.72], sunI: 0.32, sky: [235, 0.4, 0.76], hemiI: 0.64, shade: [0.3, '24,22,70'], tint: [0.76, 0.8, 1.02], sat: 1.06, haze: 0.05, hazeCol: [0.5, 0.45, 0.8], vig: 0.4 },
    rain: { el: [1.0, 1.2], sun: [210, 0.15, 0.86], sunI: 0.22, sky: [210, 0.15, 0.9], hemiI: 0.76, shade: [0.1, '30,40,60'], tint: [0.87, 0.93, 0.99], sat: 0.96, haze: 0.12, hazeCol: [0.72, 0.78, 0.84], vig: 0.22 },
  };
  function makeTheme(seed) {
    const R = C.makeRng(C.mix(seed, 0x7e3e, 3));
    const f = (a, b) => a + R.r() * (b - a);
    const P = PALETTES[R.int(0, PALETTES.length - 1)], dh = f(-6, 6), dl = f(-0.02, 0.02);
    const col = (v, lUp) => hsl(v[0] + dh, v[1], v[2] + dl + (lUp || 0));
    const moodName = R.weighted(['noon', 'golden', 'mist', 'dusk', 'rain'], [34, 22, 14, 15, 15]), M = MOODS[moodName];
    // The sun stands off to one side, a little in front of or behind the garden as the camera sees it: shadows
    // thrown straight away from the camera would hide behind the hedges that cast them.
    const side = f(-0.25, 0.7), az = R.r() < 0.5 ? side : Math.PI - side, el = f(M.el[0], M.el[1]);
    const G = P.grass, gHue = G[0] + dh;
    return {
      palette: P.name, mood: moodName, grade: M,
      acc: P.acc.map((v) => col(v)),
      grass: col(G), outer: col(G, -0.05),
      // Plots keep a checkerboard, a shade lighter than the lawn, so that tiles are easy to count.
      room: [0, 1, 2].map((i) => { const h = gHue + (i - 1) * f(8, 16), l = G[2] + dl + f(0.07, 0.11); return [hsl(h, G[1], l), hsl(h, G[1], l - 0.035)]; }),
      // Paving comes in three near shades, laid in drifts rather than a checkerboard.
      path: [col(P.path), col(P.path, -0.03), col(P.path, 0.02)],
      hedge: col(P.hedge), hedgeLight: col(P.hedge, 0.1),
      leaf: col(P.leaf),
      wall: col(P.wall), stone: hsl(P.wall[0] + dh, P.wall[1] * 0.7, P.wall[2] - 0.14),
      water: col(P.water),
      wood: hsl(f(20, 36), f(0.32, 0.46), f(0.32, 0.4)),
      sun: hsl(M.sun[0], M.sun[1], M.sun[2]), sunI: M.sunI, sky: hsl(M.sky[0], M.sky[1], M.sky[2]), hemiI: M.hemiI,
      sunDir: [Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)],
      // What a thing one tile tall throws on the ground: [east, south] in tiles.
      shadow: [-Math.cos(az) / Math.tan(el), -Math.sin(az) / Math.tan(el)],
      bush: {
        h: f(0.36, 0.58), round: f(0.1, 0.3), bevel: f(0.04, 0.13), lump: R.r() < 0.5 ? f(0.3, 1) : 0, lumpR: f(0.2, 0.3),
        bloom: R.r() < 0.4 ? f(0.2, 0.8) : 0, bloomCol: R.int(0, 2), jitter: f(0, 0.1), rows: R.int(4, 7), leafRound: R.r(),
      },
      ground: { tufts: R.int(5, 14), kind: R.r(), patches: R.int(2, 5) },
      pave: { n: R.int(1, 4), gap: f(2, 6), round: f(0, 1), bond: R.r() < 0.5 ? 0.5 : f(0, 0.5), jit: f(0, 0.2) },
      brick: { rows: R.int(2, 4), bond: f(0.25, 0.5) },
      wind: f(0, Math.PI * 2), breeze: f(0.75, 1.3),
      drift: { n: R.int(26, 54), leaf: R.r(), size: f(0.06, 0.1), speed: f(0.7, 1.3), tint: R.int(0, 2) },
      forest: { tiers: R.int(1, 3), round: R.r(), trunk: f(0.3, 0.8), size: f(0.8, 1.2), bloom: R.r() < 0.25 },
    };
  }
  function applyTheme() {
    scene.background = new THREE.Color(th.outer);
    // Light from below is the lawn's colour pulled towards the cool of the shadows.
    hemi.color.setHex(th.sky); hemi.groundColor.copy(new THREE.Color(shade(th.grass, 0.8)).lerp(new THREE.Color('rgb(' + th.grade.shade[1] + ')'), 0.3)); hemi.intensity = th.hemiI;
    sun.color.setHex(th.sun); sun.intensity = th.sunI; sun.position.set(th.sunDir[0], th.sunDir[1], th.sunDir[2]);
    const u = postMat.uniforms, M = th.grade;
    u.tint.value.set(M.tint[0], M.tint[1], M.tint[2]); u.sat.value = M.sat; u.haze.value = M.haze;
    u.hazeCol.value.set(M.hazeCol[0], M.hazeCol[1], M.hazeCol[2]); u.vig.value = M.vig;
    document.documentElement.style.setProperty('--meadow', cssHex(th.outer));
    applyWind();
  }
  function applyWind() {
    const k = windOn ? th.breeze : 0;
    wind.dir.value.set(Math.cos(th.wind) * k, Math.sin(th.wind) * k);
  }

  // Seeds and leaves riding the breeze. Each keeps its own place in the world; one that leaves the
  // box around the camera comes back in on the far side.
  let drift = null;
  // Depth: each one has a nearness from 0 to 1. A nearer one moves up to half as fast again, is a
  // little bigger, and is drawn softer, as if out of focus close to the lens.
  function buildDrift() {
    if (drift) drift.mesh.material.dispose();
    const d = th.drift, n = d.n, items = [], blur = new Float32Array(n);
    const geo = new THREE.PlaneGeometry(1, 1);
    const material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: [
        'attribute float aBlur; varying vec2 vUv; varying float vBlur; varying vec3 vCol;',
        'void main() {',
        '  vUv = uv; vBlur = aBlur; vCol = vec3(1.0);',
        '  #ifdef USE_INSTANCING_COLOR',
        '    vCol = instanceColor;',
        '  #endif',
        '  vec4 p = vec4(position, 1.0);',
        '  #ifdef USE_INSTANCING',
        '    p = instanceMatrix * p;',
        '  #endif',
        '  gl_Position = projectionMatrix * modelViewMatrix * p;',
        '}'].join('\n'),
      fragmentShader: [
        'varying vec2 vUv; varying float vBlur; varying vec3 vCol;',
        'void main() {',
        '  float r = length(vUv - 0.5) * 2.0;',
        '  float soft = mix(0.14, 1.0, vBlur);',
        '  float a = (1.0 - smoothstep(1.0 - soft, 1.0, r)) * mix(0.9, 0.55, vBlur);',
        '  if (a < 0.01) discard;',
        '  gl_FragColor = vec4(vCol, a);',
        '}'].join('\n'),
    });
    const mesh = new THREE.InstancedMesh(geo, material, n);
    const leafCols = [th.leaf, th.hedgeLight, th.acc[d.tint]], c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const leaf = Math.random() < d.leaf, near = Math.random();
      blur[i] = near;
      items.push({ x: rnd(-14, 14), y: rnd(0.4, 2.6), z: rnd(-13, 9), ph: rnd(0, 6.3), sp: d.speed * 0.5 * (1 + 0.5 * near), leaf, size: d.size * rnd(0.8, 1.2) * (leaf ? 1.5 : 1) * (1 + near) });
      mesh.setColorAt(i, c.setHex(leaf ? leafCols[i % 3] : 0xfffbea));
    }
    geo.setAttribute('aBlur', new THREE.InstancedBufferAttribute(blur, 1));
    mesh.frustumCulled = false; mesh.renderOrder = 3; mesh.visible = partsOn;
    world.add(mesh);
    drift = { mesh, items, dummy: new THREE.Object3D() };
  }
  function stepDrift(dt, now) {
    if (!drift || !partsOn) return;
    const wx = wind.dir.value.x, wz = wind.dir.value.y, t = now / 1000, o = drift.dummy;
    drift.items.forEach((p, i) => {
      // Each keeps its own steady pace. A pace that rose and fell with place bunched them into waves.
      p.x += wx * p.sp * dt + Math.sin(t * 1.1 + p.ph) * 0.25 * dt;
      p.z += wz * p.sp * dt + Math.cos(t * 0.9 + p.ph) * 0.25 * dt;
      p.y += Math.sin(t * 0.8 + p.ph * 2) * 0.18 * dt - (p.leaf ? 0.05 * dt : 0);
      p.x = camX + ((((p.x - camX + 14) % 28) + 28) % 28) - 14;
      p.z = camZ + ((((p.z - camZ + 13) % 22) + 22) % 22) - 13;
      if (p.y < 0.3) p.y = 2.6; else if (p.y > 2.8) p.y = 0.4;
      o.position.set(p.x, p.y, p.z);
      if (p.leaf) { o.rotation.set(t * 1.7 * p.sp + p.ph, t * 1.1 + p.ph, p.ph); o.scale.set(p.size, p.size * 0.55, p.size); }
      else { o.rotation.set(-0.9, 0, t * 0.6 + p.ph); o.scale.setScalar(p.size * (0.85 + 0.15 * Math.sin(t * 3 + p.ph))); }
      o.updateMatrix(); drift.mesh.setMatrixAt(i, o.matrix);
    });
    drift.mesh.instanceMatrix.needsUpdate = true;
  }

  // Weather that falls or floats: rain under a rain mood, fireflies at dusk. Like the drift it lives in a box
  // round the camera and wraps from one side to the other.
  let weather = null;
  function buildWeather() {
    weather = null;
    const kind = th.mood === 'rain' ? 'rain' : th.mood === 'dusk' ? 'fly' : '';
    if (!kind) return;
    const n = kind === 'rain' ? 150 : 34, items = [];
    const material = kind === 'rain'
      ? new THREE.MeshBasicMaterial({ color: 0xdcecf8, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide })
      : new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; vec4 p = vec4(position, 1.0);\n#ifdef USE_INSTANCING\n p = instanceMatrix * p;\n#endif\n gl_Position = projectionMatrix * modelViewMatrix * p; }',
        fragmentShader: 'varying vec2 vUv; void main() { float r = length(vUv - 0.5) * 2.0; float a = pow(max(0.0, 1.0 - r), 2.0); gl_FragColor = vec4(vec3(1.0, 0.92, 0.45) * a, a); }',
      });
    const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), material, n);
    for (let i = 0; i < n; i++) items.push({ x: rnd(-14, 14), y: kind === 'rain' ? rnd(0, 7) : rnd(0.25, 1.3), z: rnd(-13, 9), ph: rnd(0, 6.3), sp: rnd(0.8, 1.2) });
    mesh.frustumCulled = false; mesh.renderOrder = 3; mesh.visible = partsOn;
    world.add(mesh);
    weather = { kind, mesh, items, dummy: new THREE.Object3D() };
  }
  function stepWeather(dt, now) {
    if (!weather || !partsOn) return;
    const t = now / 1000, o = weather.dummy, wx = wind.dir.value.x, wz = wind.dir.value.y;
    weather.items.forEach((p, i) => {
      if (weather.kind === 'rain') {
        p.y -= 9 * p.sp * dt; p.x += wx * 1.6 * dt; p.z += wz * 1.6 * dt;
        if (p.y < 0) { p.y += 7; p.x = camX + rnd(-14, 14); p.z = camZ + rnd(-13, 9); }
        o.position.set(p.x, p.y, p.z); o.rotation.set(0, 0, -wx * 0.18); o.scale.set(0.014, 0.42, 1);
      } else {
        // A firefly wanders slowly and glows in slow pulses, each in its own time.
        p.x += Math.sin(t * 0.7 * p.sp + p.ph) * 0.3 * dt; p.z += Math.cos(t * 0.6 * p.sp + p.ph * 1.7) * 0.3 * dt;
        p.y = 0.7 + Math.sin(t * 0.9 * p.sp + p.ph) * 0.35;
        const glow = Math.max(0, Math.sin(t * 1.4 * p.sp + p.ph * 3));
        o.position.set(p.x, p.y, p.z); o.rotation.set(-0.9, 0, 0); o.scale.setScalar(0.1 + 0.34 * glow);
      }
      p.x = camX + ((((p.x - camX + 14) % 28) + 28) % 28) - 14;
      p.z = camZ + ((((p.z - camZ + 13) % 22) + 22) % 22) - 13;
      o.updateMatrix(); weather.mesh.setMatrixAt(i, o.matrix);
    });
    weather.mesh.instanceMatrix.needsUpdate = true;
  }

  // Petals falling in the courtyards the butterflies keep: each spirals down, lies a moment, and starts again.
  function buildPetals(homes) {
    if (!homes.length) return;
    const per = 6, n = homes.length * per, o = new THREE.Object3D(), c = new THREE.Color();
    const mesh = new THREE.InstancedMesh(new THREE.CircleGeometry(0.05, 6), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), n);
    const list = [];
    for (let i = 0; i < n; i++) {
      const h = homes[(i / per) | 0];
      list.push({ x: cellX(h), z: cellY(h), ph: rnd(0, 6.3), r: rnd(0.2, 0.9), fall: rnd(5, 9), spin: rnd(0.5, 1.4) * (i % 2 ? 1 : -1) });
      mesh.setColorAt(i, c.setHex(th.acc[i % 3]).lerp(new THREE.Color(0xffffff), 0.35));
    }
    mesh.frustumCulled = false;
    world.add(mesh);
    tickers.push((now) => {
      mesh.visible = partsOn;
      if (!partsOn) return;
      const t = now / 1000;
      list.forEach((p, i) => {
        const k = ((t + p.ph * 3) % p.fall) / p.fall, y = Math.max(0.03, 1.5 * (1 - k * 1.25)), a = p.ph + t * p.spin * (y > 0.04 ? 1 : 0);
        o.position.set(p.x + Math.cos(a) * p.r, y, p.z + Math.sin(a) * p.r);
        if (y > 0.04) o.rotation.set(t * 2 + p.ph, a, t * 1.3); else o.rotation.set(-Math.PI / 2, 0, p.ph);
        o.updateMatrix(); mesh.setMatrixAt(i, o.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
    });
  }

  // Small birds perched on the hedges. One flies off when a gardener comes close, and settles on another
  // hedge some way away.
  let birds = [];
  function buildBirds() {
    birds = [];
    const BR = C.makeRng(C.mix(L.seed, 0xB12D, 3)), W = L.W, perches = [];
    for (let c = 0; c < L.cells.length; c++) {
      if (L.cells[c] !== T.HEDGE || lowCell.has(c) || L.fixtureAt[c]) continue;
      const x = c % W, y = (c / W) | 0;
      if (x < 1 || y < 1 || x > W - 2 || y > L.H - 2) continue;
      if ([c - W, c + 1, c + W, c - 1].some((q) => L.cells[q] === T.PATH)) perches.push(c);
    }
    if (perches.length < 4) return;
    const count = Math.min(9, 3 + ((perches.length / 40) | 0));
    for (let i = 0; i < count; i++) {
      const g = new THREE.Group(), col = th.acc[i % 3], wingMat = mat(shade(col, 0.8), { side: THREE.DoubleSide });
      const body = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), mat(col)); body.scale.set(0.8, 0.85, 1.25); body.position.y = 0.07; g.add(body);
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), mat(col)); head.position.set(0, 0.14, 0.07); g.add(head);
      const beak = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.05, 5), mat(0xe8a23a)); beak.rotation.x = Math.PI / 2; beak.position.set(0, 0.135, 0.125); g.add(beak);
      const wings = [-1, 1].map((sd) => {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.06, 0, 0, -0.07, sd * 0.17, 0, -0.02], 3));
        geo.computeVertexNormals();
        const w = new THREE.Mesh(geo, wingMat); w.position.set(sd * 0.04, 0.1, 0); g.add(w);
        return w;
      });
      const at = BR.pick(perches);
      const b = { g, wings, c: at, x: at % W, z: (at / W) | 0, flying: 0, from: null, to: null, ph: BR.r() * 6.3, turn: BR.r() * 6.3 };
      g.position.set(b.x, hedgeH, b.z); g.rotation.y = b.turn;
      world.add(g); birds.push(b);
    }
    let last = 0;
    tickers.push((now) => {
      const dt = Math.min(0.05, last ? (now - last) / 1000 : 0), t = now / 1000;
      last = now;
      for (const b of birds) {
        if (!b.flying) {
          // Perched: wings folded, a peck now and then.
          const peck = Math.max(0, Math.sin(t * 1.3 + b.ph) - 0.9) * 10;
          b.g.rotation.x = peck * 0.5; b.g.position.y = hedgeH + Math.abs(Math.sin(t * 6 + b.ph)) * 0.02 * (Math.sin(t * 0.5 + b.ph) > 0.7 ? 1 : 0);
          b.wings[0].rotation.z = 1.2; b.wings[1].rotation.z = -1.2;
          let near = Math.hypot(pl.x - b.x, pl.z - b.z) < 1.5;
          net.others.forEach((o) => { if (Math.hypot(o.x - b.x, o.z - b.z) < 1.5) near = true; });
          if (!near) continue;
          // Off to a perch between 4 and 10 tiles away, the nearest such if none fits.
          const far = perches.filter((q) => { const d = Math.hypot(q % W - b.x, ((q / W) | 0) - b.z); return d > 4 && d < 10 && !birds.some((o) => o.c === q); });
          const to = far.length ? far[(Math.random() * far.length) | 0] : perches[(Math.random() * perches.length) | 0];
          b.from = { x: b.x, z: b.z }; b.to = { x: to % W, z: (to / W) | 0 }; b.c = to; b.flying = 0.0001;
          b.g.rotation.x = 0; b.g.rotation.y = Math.atan2(b.to.x - b.x, b.to.z - b.z);
        } else {
          b.flying += dt / 1.8;
          const k = Math.min(1, b.flying), e = k * k * (3 - 2 * k);
          b.x = b.from.x + (b.to.x - b.from.x) * e; b.z = b.from.z + (b.to.z - b.from.z) * e;
          b.g.position.set(b.x, hedgeH + Math.sin(k * Math.PI) * 1.3, b.z);
          const flap = Math.sin(t * 28) * 0.9;
          b.wings[0].rotation.z = flap; b.wings[1].rotation.z = -flap;
          if (k >= 1) { b.flying = 0; b.g.position.y = hedgeH; }
        }
      }
    });
  }

  // Toon surface textures, drawn in greys and tinted by each material's colour. All of them tile.
  function rrect(g, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    g.beginPath(); g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }
  const grey = (v) => { v = Math.round(clamp(v, 0, 255)); return 'rgb(' + v + ',' + v + ',' + v + ')'; };
  function tileTex(draw) {
    const S = 128, cv = document.createElement('canvas');
    cv.width = cv.height = S;
    const g = cv.getContext('2d');
    // Draws a shape nine times so that whatever crosses an edge comes back in on the far side.
    const around = (x, y, fn) => { for (let dx = -S; dx <= S; dx += S) for (let dy = -S; dy <= S; dy += S) { g.save(); g.translate(x + dx, y + dy); fn(); g.restore(); } };
    draw(g, S, around);
    const t = new THREE.CanvasTexture(cv);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  }
  function makeTextures() {
    for (const k of Object.keys(themeTex)) themeTex[k].dispose();
    themeTex = {};
    const R = C.makeRng(C.mix(L.seed, 0x7e87, 5)), f = (a, b) => a + R.r() * (b - a);
    themeTex.grass = tileTex((g, S, around) => {
      g.fillStyle = grey(232); g.fillRect(0, 0, S, S);
      for (let i = 0; i < th.ground.patches; i++) {
        const r = f(14, 30), sq = f(0.5, 0.9), rot = f(0, 3), v = R.r() < 0.5 ? 246 : 219;
        around(f(0, S), f(0, S), () => { g.fillStyle = grey(v); g.beginPath(); g.ellipse(0, 0, r, r * sq, rot, 0, 7); g.fill(); });
      }
      g.lineCap = 'round'; g.lineWidth = 3;
      for (let i = 0; i < th.ground.tufts; i++) {
        const k = (th.ground.kind + R.r() * 0.3) % 1, v = R.r() < 0.7 ? 194 : 255, s = f(5, 9);
        around(f(0, S), f(0, S), () => {
          g.strokeStyle = g.fillStyle = grey(v);
          if (k < 0.45) { g.beginPath(); g.moveTo(-s * 0.6, -s); g.lineTo(0, 0); g.lineTo(0, -s * 1.3); g.moveTo(0, 0); g.lineTo(s * 0.6, -s); g.stroke(); }
          else if (k < 0.75) { for (let j = 0; j < 3; j++) { g.beginPath(); g.arc(Math.cos(j * 2.1) * s * 0.45, Math.sin(j * 2.1) * s * 0.45, s * 0.36, 0, 7); g.fill(); } }
          else { g.beginPath(); g.arc(0, -s * 0.2, s * 0.3, 0, 7); g.fill(); g.beginPath(); g.moveTo(-s, 0); g.quadraticCurveTo(0, -s * 0.8, s, 0); g.stroke(); }
        });
      }
    });
    themeTex.path = tileTex((g, S, around) => {
      const p = th.pave, n = p.n, cell = S / n, w = cell - p.gap * 2;
      g.fillStyle = grey(198); g.fillRect(0, 0, S, S);
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
        const v = f(232, 255), x = c * cell + (r % 2 ? p.bond * cell : 0) + p.gap + f(-1, 1) * p.jit * cell * 0.3, y = r * cell + p.gap + f(-1, 1) * p.jit * cell * 0.3;
        around(x, y, () => { g.fillStyle = grey(v); rrect(g, 0, 0, w, w, p.round * w * 0.45 + 2); g.fill(); });
      }
      for (let i = 0; i < 12; i++) { const r = f(1.5, 3); around(f(0, S), f(0, S), () => { g.fillStyle = grey(210); g.beginPath(); g.arc(0, 0, r, 0, 7); g.fill(); }); }
    });
    themeTex.hedge = tileTex((g, S, around) => {
      const b = th.bush, rows = b.rows, ls = S / rows;
      g.fillStyle = grey(212); g.fillRect(0, 0, S, S);
      g.lineWidth = 2.5; g.lineJoin = 'round';
      for (let r = 0; r < rows; r++) for (let c = 0; c < rows; c++) {
        const v = f(236, 255);
        around((c + (r % 2 ? 0.5 : 0)) * ls + f(-2, 2), r * ls + f(-2, 2), () => {
          g.fillStyle = grey(v); g.strokeStyle = grey(172);
          g.beginPath();
          if (b.leafRound > 0.5) g.arc(0, 0, ls * 0.56, 0, Math.PI);
          else { g.moveTo(-ls * 0.55, 0); g.lineTo(0, ls * 0.95); g.lineTo(ls * 0.55, 0); }
          g.closePath(); g.fill(); g.stroke();
        });
      }
    });
    themeTex.wall = tileTex((g, S, around) => {
      const rows = th.brick.rows, h = S / rows, w = S / 2;
      g.fillStyle = grey(200); g.fillRect(0, 0, S, S);
      for (let r = 0; r < rows; r++) for (let c = 0; c < 2; c++) {
        const v = f(234, 255);
        around(c * w + (r % 2 ? th.brick.bond * w : 0) + 3, r * h + 3, () => { g.fillStyle = grey(v); rrect(g, 0, 0, w - 6, h - 6, 5); g.fill(); });
      }
    });
    // The turntable's top: a ring, four slabs, and arrows showing which way it turns.
    {
      const S = 256, cv = document.createElement('canvas');
      cv.width = cv.height = S;
      const g = cv.getContext('2d'), c = S / 2;
      g.fillStyle = grey(236); g.fillRect(0, 0, S, S);
      for (let i = 0; i < 26; i++) { g.fillStyle = grey(f(218, 250)); g.beginPath(); g.arc(f(0, S), f(0, S), f(3, 9), 0, 7); g.fill(); }
      g.strokeStyle = grey(168); g.lineWidth = 9;
      g.beginPath(); g.arc(c, c, c - 8, 0, 7); g.stroke();
      g.lineWidth = 5;
      g.beginPath(); g.moveTo(c, 10); g.lineTo(c, S - 10); g.moveTo(10, c); g.lineTo(S - 10, c); g.stroke();
      g.beginPath(); g.arc(c, c, 16, 0, 7); g.fillStyle = grey(176); g.fill();
      g.strokeStyle = g.fillStyle = grey(188); g.lineWidth = 7; g.lineCap = 'round';
      for (let k = 0; k < 4; k++) {
        g.save(); g.translate(c, c); g.rotate(k * Math.PI / 2);
        g.beginPath(); g.arc(0, 0, c * 0.58, 0.35, 1.15); g.stroke();
        const ax = Math.cos(1.15) * c * 0.58, ay = Math.sin(1.15) * c * 0.58;
        g.translate(ax, ay); g.rotate(1.15 + Math.PI / 2);
        g.beginPath(); g.moveTo(12, 0); g.lineTo(-8, -11); g.lineTo(-8, 11); g.closePath(); g.fill();
        g.restore();
      }
      themeTex.spin = new THREE.CanvasTexture(cv);
    }
    themeTex.water = tileTex((g, S, around) => {
      g.fillStyle = grey(232); g.fillRect(0, 0, S, S);
      g.lineWidth = 3; g.lineCap = 'round';
      for (let i = 0; i < 9; i++) {
        const w = f(10, 24), v = R.r() < 0.6 ? 255 : 205;
        around(f(0, S), f(0, S), () => { g.strokeStyle = grey(v); g.beginPath(); g.moveTo(-w, 0); g.quadraticCurveTo(-w / 2, -5, 0, 0); g.quadraticCurveTo(w / 2, 5, w, 0); g.stroke(); });
      }
    });
  }

  // One mesh for a whole mass of hedge or wall tiles. Outer corners are rounded, exposed top edges
  // are bevelled, and the vertex colours darken towards the ground (ambient occlusion).
  function massGeometry(inAt, top, rad, bev, jit, R, roll) {
    // roll: how far the top rises and dips from place to place. It depends only on where a point is, so
    // neighbouring tiles still meet.
    const s1 = R.r() * 6.3, s2 = R.r() * 6.3;
    const ht = (x, z) => (roll ? top + roll * (Math.sin(x * 2.1 + s1) * Math.sin(z * 1.7 + s2) * 0.65 + Math.sin((x + z) * 3.3 + s1) * 0.35) : top);
    const pos = [], nor = [], uv = [], col = [], K = 3;
    const v = (x, y, z, nx, ny, nz, u, w, c) => { pos.push(x, y, z); nor.push(nx, ny, nz); uv.push(u, w); col.push(c, c, c); };
    const SIDE = { n: [0, -1], w: [-1, 0], s: [0, 1], e: [1, 0] };
    const CORNER = [[-1, -1, 'n', 'w'], [-1, 1, 'w', 's'], [1, 1, 's', 'e'], [1, -1, 'e', 'n']];   // anticlockwise seen from above
    for (let cy = 0; cy < L.H; cy++) for (let cx = 0; cx < L.W; cx++) {
      if (!inAt(cx, cy)) continue;
      const ex = { n: !inAt(cx, cy - 1), s: !inAt(cx, cy + 1), w: !inAt(cx - 1, cy), e: !inAt(cx + 1, cy) };
      const tint = 1 - (jit ? C.makeRng(C.mix(L.seed, cy * L.W + cx, 5)).r() * jit : 0);
      const ring = (ins) => {
        const out = [];
        for (const [sx, sz, a, b] of CORNER) {
          const ix = ex[sx < 0 ? 'w' : 'e'] ? ins : 0, iz = ex[sz < 0 ? 'n' : 's'] ? ins : 0;
          const px = cx + sx * (0.5 - ix), pz = cy + sz * (0.5 - iz), na = SIDE[a], nb = SIDE[b];
          if (ex[a] && ex[b]) {
            const r = Math.max(rad - ins, 0.02), ox = px - sx * r, oz = pz - sz * r, a0 = Math.atan2(na[1], na[0]);
            for (let k = 0; k <= K; k++) { const t = a0 - (k / K) * Math.PI / 2, nx = Math.cos(t), nz = Math.sin(t); out.push([ox + nx * r, oz + nz * r, nx, nz]); }
          } else for (let k = 0; k <= K; k++) { const n = k * 2 <= K ? na : nb; out.push([px, pz, n[0], n[1]]); }
        }
        return out;
      };
      const r0 = ring(0), r1 = ring(bev * 0.85), M = r0.length, y0 = -0.2, y1 = top - bev;
      const dark = 0.6 * tint, mid = 0.96 * tint, lite = tint;
      for (let i = 0; i < M; i++) {
        const j = (i + 1) % M, p = r0[i], q = r0[j], p1 = r1[i], q1 = r1[j];
        const straight = i % (K + 1) === K, hidden = straight && !ex[CORNER[(i / (K + 1)) | 0][3]];
        const up = p[0] + p[1], uq = q[0] + q[1], moved = p[0] !== q[0] || p[1] !== q[1];
        if (moved && !hidden) {
          const pe = ht(p[0], p[1]) - bev, qe = ht(q[0], q[1]) - bev;
          v(p[0], y0, p[1], p[2], 0, p[3], up, y0, dark); v(q[0], y0, q[1], q[2], 0, q[3], uq, y0, dark); v(q[0], qe, q[1], q[2], 0, q[3], uq, y1, mid);
          v(p[0], y0, p[1], p[2], 0, p[3], up, y0, dark); v(q[0], qe, q[1], q[2], 0, q[3], uq, y1, mid); v(p[0], pe, p[1], p[2], 0, p[3], up, y1, mid);
        }
        if (moved || p1[0] !== q1[0] || p1[1] !== q1[1]) {
          const pe = ht(p[0], p[1]) - bev, qe = ht(q[0], q[1]) - bev, pt = ht(p1[0], p1[1]), qt = ht(q1[0], q1[1]);
          v(p[0], pe, p[1], p[2] * 0.7, 0.7, p[3] * 0.7, up, y1, mid); v(q[0], qe, q[1], q[2] * 0.7, 0.7, q[3] * 0.7, uq, y1, mid); v(q1[0], qt, q1[1], q[2] * 0.7, 0.7, q[3] * 0.7, uq, top, lite);
          v(p[0], pe, p[1], p[2] * 0.7, 0.7, p[3] * 0.7, up, y1, mid); v(q1[0], qt, q1[1], q[2] * 0.7, 0.7, q[3] * 0.7, uq, top, lite); v(p1[0], pt, p1[1], p[2] * 0.7, 0.7, p[3] * 0.7, up, top, lite);
          v(cx, ht(cx, cy), cy, 0, 1, 0, cx, cy, lite); v(p1[0], pt, p1[1], 0, 1, 0, p1[0], p1[1], lite); v(q1[0], qt, q1[1], 0, 1, 0, q1[0], q1[1], lite);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    return geo;
  }

  // Which of the three paving shades a tile takes: broad drifts of one shade, not a checkerboard.
  function paveShade(x, y) {
    const a = (L.seed % 97) * 0.13, n = Math.sin(x * 0.83 + a) + Math.sin(y * 1.07 + a * 2.1) + Math.sin((x - y) * 0.47 + a * 3.3);
    return n < -0.7 ? 1 : n > 0.9 ? 2 : 0;
  }

  // Ground-level ambient occlusion: soft dark bands painted where the ground meets something tall.
  // Ambient occlusion is the painted ground shade plus the darkening at the foot of hedges and walls.
  let aoMesh = null;
  const aoMats = [];
  function applyAO() {
    if (aoMesh) aoMesh.visible = aoOn;
    for (const m of aoMats) if (m.vertexColors !== aoOn) { m.vertexColors = aoOn; m.needsUpdate = true; }
  }
  function aoLayer(shadows) {
    const S = 24, W = L.W, H = L.H, cv = document.createElement('canvas');
    cv.width = W * S; cv.height = H * S;
    const g = cv.getContext('2d'), d = S * 0.55, INK = 'rgba(16,30,22,';
    const tall = (x, y) => {
      if (x < 0 || y < 0 || x >= W || y >= H) return false;
      const c = y * W + x, t = L.cells[c];
      return t === T.WALL || (t === T.HEDGE && !lowCell.has(c));
    };
    const band = (x0, y0, x1, y1, rx, ry, rw, rh) => {
      const gr = g.createLinearGradient(x0, y0, x1, y1);
      gr.addColorStop(0, INK + '0.5)'); gr.addColorStop(1, INK + '0)');
      g.fillStyle = gr; g.fillRect(rx, ry, rw, rh);
    };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (tall(x, y)) continue;
      const px = x * S, py = y * S;
      if (tall(x, y - 1)) band(0, py, 0, py + d, px, py, S, d);
      if (tall(x, y + 1)) band(0, py + S, 0, py + S - d, px, py + S - d, S, d);
      if (tall(x - 1, y)) band(px, 0, px + d, 0, px, py, d, S);
      if (tall(x + 1, y)) band(px + S, 0, px + S - d, 0, px + S - d, py, d, S);
      for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        if (!tall(x + dx, y + dy) || tall(x + dx, y) || tall(x, y + dy)) continue;
        const qx = px + (dx > 0 ? S : 0), qy = py + (dy > 0 ? S : 0), gr = g.createRadialGradient(qx, qy, 0, qx, qy, d);
        gr.addColorStop(0, INK + '0.5)'); gr.addColorStop(1, INK + '0)');
        g.fillStyle = gr; g.fillRect(px + (dx > 0 ? S - d : 0), py + (dy > 0 ? S - d : 0), d, d);
      }
    }
    // Wear on the paving, so the tiles stop reading as a grid: grass creeping out from the foot of the hedges
    // and moss in patches. Painted before the shadows so that those fall over it.
    {
      const WR = C.makeRng(C.mix(L.seed, 0x3055, 9)), wf = (a, b) => a + WR.r() * (b - a);
      const gcol = new THREE.Color(th.grass), rgb = Math.round(gcol.r * 255) + ',' + Math.round(gcol.g * 255) + ',' + Math.round(gcol.b * 255);
      const dab = (qx, qy, r, a) => {
        const gr = g.createRadialGradient(qx, qy, 0, qx, qy, r);
        gr.addColorStop(0, 'rgba(' + rgb + ',' + a + ')'); gr.addColorStop(0.6, 'rgba(' + rgb + ',' + (a * 0.7) + ')'); gr.addColorStop(1, 'rgba(' + rgb + ',0)');
        g.fillStyle = gr; g.fillRect(qx - r, qy - r, r * 2, r * 2);
      };
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const c = y * W + x;
        if (L.cells[c] !== T.PATH) continue;
        const px = x * S, py = y * S;
        for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
          if (!tall(x + dx, y + dy) || L.cells[(y + dy) * W + x + dx] !== T.HEDGE) continue;
          for (let i = WR.int(1, 3); i > 0; i--) {
            const t = wf(0.05, 0.95), e = wf(0, 0.12);
            dab(px + (dx ? (dx > 0 ? 1 - e : e) : t) * S, py + (dy ? (dy > 0 ? 1 - e : e) : t) * S, wf(0.14, 0.3) * S, wf(0.35, 0.6));
          }
        }
        if (WR.r() < 0.22) dab(px + wf(0.1, 0.9) * S, py + wf(0.1, 0.9) * S, wf(0.1, 0.22) * S, wf(0.25, 0.5));
      }
    }
    // Cast shadows: everything tall throws its outline along the ground, away from the sun. They are drawn
    // solid on a sheet of their own and laid on in one go, so that overlapping shadows do not double up.
    {
      const sc = document.createElement('canvas');
      sc.width = cv.width; sc.height = cv.height;
      const q = sc.getContext('2d'), ox = th.shadow[0] * S, oy = th.shadow[1] * S;
      q.fillStyle = 'rgb(' + th.grade.shade[1] + ')';
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (!tall(x, y)) continue;
        const h = L.cells[y * W + x] === T.WALL ? WALL_H : hedgeH, sx = ox * h, sy = oy * h, x0 = x * S, y0 = y * S;
        // The square at its foot, the same square where the top's shadow falls, and the sweep between them.
        // Each piece is filled on its own: filled together, pieces wound opposite ways would cancel out.
        for (const [ax, ay, bx, by] of [[0, 0, S, 0], [S, 0, S, S], [S, S, 0, S], [0, S, 0, 0]]) {
          q.beginPath(); q.moveTo(x0 + ax, y0 + ay); q.lineTo(x0 + bx, y0 + by); q.lineTo(x0 + bx + sx, y0 + by + sy); q.lineTo(x0 + ax + sx, y0 + ay + sy); q.closePath(); q.fill();
        }
        q.fillRect(x0 + sx, y0 + sy, S, S);
      }
      // Trees and marvels: a round shadow thrown as far as they are tall, taken as about twice their width.
      for (const s of shadows) {
        const h = s.r * 2, steps = 6;
        for (let i = 0; i <= steps; i++) { q.beginPath(); q.arc((s.x + 0.5) * S + ox * h * i / steps, (s.z + 0.5) * S + oy * h * i / steps, s.r * S * (0.55 + 0.3 * i / steps), 0, 7); q.fill(); }
      }
      g.save();
      g.globalAlpha = th.grade.shade[0];
      if ('filter' in g) g.filter = 'blur(' + (S * 0.09).toFixed(1) + 'px)';
      g.drawImage(sc, 0, 0);
      g.restore();
    }
    for (const s of shadows) {
      const qx = (s.x + 0.5) * S, qy = (s.z + 0.5) * S, gr = g.createRadialGradient(qx, qy, 0, qx, qy, s.r * S);
      gr.addColorStop(0, INK + s.a + ')'); gr.addColorStop(0.65, INK + (s.a * 0.7) + ')'); gr.addColorStop(1, INK + '0)');
      g.fillStyle = gr; g.fillRect(qx - s.r * S, qy - s.r * S, s.r * S * 2, s.r * S * 2);
    }
    const tex = new THREE.CanvasTexture(cv);
    themeTex.ao = tex;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    m.rotation.x = -Math.PI / 2; m.position.set(W / 2 - 0.5, 0.034, H / 2 - 0.5); m.renderOrder = 1;
    world.add(m);
    aoMesh = m; applyAO();
  }

  // ---------- marvels ----------
  // Sights to stumble on. Each builder draws into a group at the middle of its site, shapes its
  // marvel from the theme and its own dice, and returns the soft shadow it casts: [radius, darkness].
  const mesh = (geo, material, x, y, z) => { const m = new THREE.Mesh(geo, material); m.position.set(x, y, z); return m; };
  const cyl = (rt, rb, h, color, x, y, z, seg, opts) => mesh(new THREE.CylinderGeometry(rt, rb, h, seg || 14), mat(color, opts), x, y, z);
  const ball = (r, color, x, y, z, sy, opts) => { const m = mesh(new THREE.SphereGeometry(r, 12, 9), mat(color, opts), x, y, z); if (sy) m.scale.y = sy; return m; };
  const lathe = (pts, color, x, y, z, opts) => mesh(new THREE.LatheGeometry(pts.map((p) => new THREE.Vector2(p[0], p[1])), 18), mat(color, opts), x, y, z);
  const cone = (r, h, color, x, y, z, seg) => mesh(new THREE.ConeGeometry(r, h, seg || 12), mat(color), x, y, z);
  const HEDGY = { tex: 'hedge', sway: BUSH }, WOODY = { sway: BUSH }, REEDY = { sway: 0.2 }, FLOWERY = { sway: BLOOM };
  const BIG = {
    tree(g, R, f) {
      const h = f(1.0, 1.8), tr = f(0.2, 0.32), col = R.r() < 0.4 ? th.acc[R.int(0, 2)] : th.leaf, n = R.int(4, 7), cr = f(0.6, 0.85);
      g.add(cyl(tr * 0.8, tr * 1.35, h, th.wood, 0, h / 2, 0, 9, WOODY));
      for (let i = 0; i < n; i++) {
        const a = i * 2.4 + f(0, 1), rr = i ? f(0.35, 0.7) : 0;
        g.add(ball(cr * (i ? f(0.65, 0.95) : 1.1), i % 2 ? shade(col, 0.9) : col, Math.cos(a) * rr, h + (i ? f(0, 0.45) : 0.5), Math.sin(a) * rr, f(0.75, 1), HEDGY));
      }
      if (R.r() < 0.55) {
        const fc = th.acc[R.int(0, 2)];
        for (let i = 0; i < 10; i++) { const a = f(0, 6.3), e = f(0.1, 1.2); g.add(ball(0.08, fc, Math.cos(a) * Math.cos(e) * cr * 1.3, h + 0.45 + Math.sin(e) * cr * 0.95, Math.sin(a) * Math.cos(e) * cr * 1.3, 1, WOODY)); }
      }
      return [1.7, 0.4];
    },
    fountain(g, R, f) {
      const tiers = R.int(1, 3);
      g.add(cyl(1.28, 1.34, 0.32, th.wall, 0, 0.16, 0, 20, { tex: 'wall' }));
      g.add(cyl(1.12, 1.12, 0.04, th.water, 0, 0.31, 0, 20, WATER));
      let y = 0.3, r = f(0.45, 0.6);
      for (let t = 0; t < tiers; t++) {
        const ch = f(0.3, 0.5);
        g.add(cyl(0.1, 0.14, ch, th.stone, 0, y + ch / 2, 0, 8)); y += ch;
        g.add(cyl(r, r * 0.5, 0.12, th.wall, 0, y + 0.06, 0, 14));
        g.add(cyl(r * 0.85, r * 0.85, 0.03, th.water, 0, y + 0.115, 0, 14, WATER)); y += 0.12; r *= 0.62;
      }
      g.add(ball(0.11, th.acc[R.int(0, 2)], 0, y + 0.1, 0));
      const drops = [], top = y + 0.15, water = shade(th.water, 1.25);
      for (let i = 0; i < 10; i++) { const d = ball(0.05, water, 0, 0, 0); g.add(d); drops.push(d); }
      tickers.push((now) => { drops.forEach((d, i) => { const p = (now / 1100 + i / 10) % 1, a = i * 2.4; d.position.set(Math.cos(a) * p * 0.95, top + p * 0.5 - p * p * (top + 0.2), Math.sin(a) * p * 0.95); }); });
      return [1.6, 0.3];
    },
    pond(g, R, f) {
      const sx = f(0.85, 1), sz = f(0.85, 1), n = R.int(9, 14), bloom = th.acc[R.int(0, 2)];
      const w = cyl(1.3, 1.3, 0.05, th.water, 0, 0.03, 0, 22, WATER); w.scale.set(sx, 1, sz); g.add(w);
      for (let i = 0; i < n; i++) {
        const a = i / n * 6.283 + f(-0.1, 0.1), s = mesh(new THREE.DodecahedronGeometry(f(0.14, 0.24), 0), mat(th.stone), Math.cos(a) * 1.3 * sx, 0.08, Math.sin(a) * 1.3 * sz);
        s.rotation.y = f(0, 3); g.add(s);
      }
      for (let i = R.int(3, 6); i > 0; i--) {
        const a = f(0, 6.3), r = f(0.1, 0.9), x = Math.cos(a) * r * sx, z = Math.sin(a) * r * sz;
        const pad = new THREE.Group(), ph = f(0, 6.3);
        pad.position.set(x, 0, z);
        pad.add(cyl(0.16, 0.16, 0.02, th.leaf, 0, 0.065, 0, 8));
        if (R.r() < 0.5) pad.add(ball(0.07, bloom, 0, 0.11, 0));
        g.add(pad);
        tickers.push((now) => { pad.position.y = Math.sin(now / 700 + ph) * 0.012; pad.rotation.y = Math.sin(now / 1900 + ph) * 0.3; });
      }
      for (let i = R.int(3, 7); i > 0; i--) {
        const a = f(0, 6.3), x = Math.cos(a) * 1.1 * sx, z = Math.sin(a) * 1.1 * sz, h = f(0.4, 0.8);
        g.add(box(0.04, h, 0.04, th.leaf, x, h / 2, z, REEDY)); g.add(box(0.07, 0.16, 0.07, th.wood, x, h, z, REEDY));
      }
      const duck = sprite('🦆', 0.5); g.add(duck);
      tickers.push((now) => { const a = now / 2600; duck.position.set(Math.cos(a) * 0.6 * sx, 0.3, Math.sin(a) * 0.6 * sz); });
      return [1.5, 0.16];
    },
    parterre(g, R, f) {
      const cols = [th.hedgeLight, th.acc[0], th.acc[1], th.acc[2]], Q = 3, s = 2.6 / (Q * 2), pat = [];
      for (let i = 0; i < Q * Q; i++) pat.push(R.int(0, 3));
      g.add(box(2.8, 0.1, 2.8, 0x5d4126, 0, 0.05, 0));
      for (let i = 0; i < Q * 2; i++) for (let j = 0; j < Q * 2; j++) {
        const qi = i < Q ? i : Q * 2 - 1 - i, qj = j < Q ? j : Q * 2 - 1 - j, k = pat[Math.min(qi, qj) * Q + Math.max(qi, qj)];
        const x = (i - Q + 0.5) * s, z = (j - Q + 0.5) * s;
        if (k === 0) g.add(box(s * 0.92, 0.26, s * 0.92, cols[0], x, 0.18, z, HEDGY));
        else g.add(ball(s * 0.4, cols[k], x, 0.2, z, 0.7, FLOWERY));
      }
      for (const [x, z, w, d] of [[0, -1.4, 2.9, 0.14], [0, 1.4, 2.9, 0.14], [-1.4, 0, 0.14, 2.9], [1.4, 0, 0.14, 2.9]]) g.add(box(w, 0.24, d, th.hedge, x, 0.17, z, HEDGY));
      g.add(cyl(0.14, 0.2, 0.5, th.wall, 0, 0.3, 0, 8)); g.add(ball(0.2, th.acc[R.int(0, 2)], 0, 0.68, 0));
      return [1.6, 0.18];
    },
    gazebo(g, R, f) {
      const n = R.int(5, 8), rh = f(0.6, 1.1), ph = f(1.1, 1.4), post = shade(th.wall, 1.12);
      g.add(cyl(1.3, 1.34, 0.14, th.wall, 0, 0.07, 0, n * 2, { tex: 'wall' }));
      for (let i = 0; i < n; i++) { const a = (i + 0.5) / n * 6.283; g.add(cyl(0.06, 0.06, ph, post, Math.cos(a) * 1.1, 0.14 + ph / 2, Math.sin(a) * 1.1, 8)); }
      g.add(cone(1.5, rh, th.acc[R.int(0, 2)], 0, 0.14 + ph + rh / 2, 0, n));
      g.add(ball(0.11, th.acc[R.int(0, 2)], 0, 0.2 + ph + rh, 0));
      g.add(cyl(0.3, 0.26, 0.36, th.wood, 0, 0.32, 0, 8));
      return [1.7, 0.34];
    },
    stones(g, R, f) {
      const n = R.int(5, 9), glow = th.acc[R.int(0, 2)];
      for (let i = 0; i < n; i++) {
        const a = i / n * 6.283 + f(-0.1, 0.1), h = f(0.7, 1.6);
        const s = box(f(0.3, 0.45), h, f(0.2, 0.28), shade(th.stone, f(0.9, 1.12)), Math.cos(a) * 1.05, h / 2, Math.sin(a) * 1.05);
        s.rotation.y = Math.PI / 2 - a; s.rotation.z = f(-0.08, 0.08); g.add(s);
      }
      g.add(cyl(0.4, 0.46, 0.3, th.stone, 0, 0.15, 0, 6));
      const gem = mesh(new THREE.OctahedronGeometry(0.22, 0), mat(0x000000, { emissive: glow }), 0, 0.75, 0); g.add(gem);
      tickers.push((now) => { gem.rotation.y = now / 900; gem.position.y = 0.75 + Math.sin(now / 600) * 0.08; });
      return [1.5, 0.26];
    },
    mushrooms(g, R, f) {
      const cap = th.acc[R.int(0, 2)], stem = 0xf3ead6;
      const one = (x, z, s) => {
        const h = f(0.7, 1.3) * s, r = f(0.7, 1.0) * s, sq = f(0.5, 0.8);
        g.add(cyl(0.16 * s, 0.24 * s, h, stem, x, h / 2, z, 10));
        const c = mesh(new THREE.SphereGeometry(r, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat(cap), x, h - 0.05, z); c.scale.y = sq; g.add(c);
        g.add(cyl(r * 0.98, r * 0.98, 0.04, shade(stem, 0.88), x, h - 0.06, z, 14));
        for (let k = 0; k < 5; k++) { const a = f(0, 6.28), e = f(0.5, 1.3); g.add(ball(0.1 * s, 0xffffff, x + Math.cos(a) * Math.cos(e) * r, h - 0.05 + Math.sin(e) * r * sq, z + Math.sin(a) * Math.cos(e) * r, 0.5)); }
      };
      one(0, 0, 1.1);
      for (let i = R.int(2, 4); i > 0; i--) { const a = i * 1.9 + f(0, 1), d = f(0.8, 1.1); one(Math.cos(a) * d, Math.sin(a) * d, f(0.35, 0.55)); }
      return [1.4, 0.32];
    },
    topiary(g, R, f) {
      const tiers = R.int(2, 4), pot = hsl(f(8, 28), 0.5, 0.5);
      g.add(cyl(0.5, 0.38, 0.4, pot, 0, 0.2, 0, 10));
      let y = 0.4, s = f(0.6, 0.75);
      for (let t = 0; t < tiers; t++) {
        const k = R.int(0, 2);
        if (k === 0) { g.add(ball(s, th.hedge, 0, y + s * 0.9, 0, 1, HEDGY)); y += s * 1.7; }
        else if (k === 1) { g.add(mesh(new THREE.ConeGeometry(s, s * 2, 10), mat(th.hedge, HEDGY), 0, y + s, 0)); y += s * 1.6; }
        else { const b = box(s * 1.5, s * 1.5, s * 1.5, th.hedge, 0, y + s * 0.75, 0, HEDGY); b.rotation.y = f(0, 1.5); g.add(b); y += s * 1.5; }
        if (t < tiers - 1) { g.add(cyl(0.06, 0.06, 0.2, th.wood, 0, y + 0.04, 0, 6, WOODY)); y += 0.1; }
        s *= f(0.6, 0.75);
      }
      for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { g.add(cyl(0.2, 0.15, 0.2, pot, x, 0.1, z, 8)); g.add(ball(0.28, th.hedgeLight, x, 0.42, z, 1, HEDGY)); }
      return [1.3, 0.3];
    },
    well(g, R, f) {
      const bloom = th.acc[R.int(0, 2)];
      g.add(cyl(0.75, 0.8, 0.6, th.wall, 0, 0.3, 0, 12, { tex: 'wall' }));
      g.add(cyl(0.6, 0.6, 0.02, shade(th.water, 0.55), 0, 0.56, 0, 12, WATER));
      for (const sx of [-1, 1]) g.add(box(0.1, 1.5, 0.1, th.wood, sx * 0.72, 0.75, 0));
      g.add(box(1.6, 0.08, 0.08, th.wood, 0, 1.3, 0));
      const roof = cone(1.15, f(0.5, 0.8), th.acc[R.int(0, 2)], 0, 1.8, 0, 4); roof.rotation.y = Math.PI / 4; g.add(roof);
      g.add(box(0.03, 0.5, 0.03, 0xd8cba8, 0.1, 1.05, 0)); g.add(cyl(0.13, 0.1, 0.2, th.wood, 0.1, 0.75, 0, 8));
      for (let i = 0; i < 8; i++) { const a = f(0, 6.3), d = f(0.95, 1.3); g.add(ball(0.08, bloom, Math.cos(a) * d, 0.1, Math.sin(a) * d, 1, FLOWERY)); }
      return [1.3, 0.3];
    },
  };
  // Small marvels stand where a single hedge post would have been.
  const SMALL = {
    sundial(g, R, f) {
      g.add(cyl(0.12, 0.2, 0.5, th.wall, 0, 0.3, 0, 8)); g.add(cyl(0.36, 0.2, 0.1, th.wall, 0, 0.6, 0, 12));
      if (R.r() < 0.5) {
        g.add(cyl(0.3, 0.3, 0.02, th.water, 0, 0.655, 0, 12, WATER));
        const b = sprite('🐦', 0.36); g.add(b);
        tickers.push((now) => { b.position.y = 0.92 + Math.abs(Math.sin(now / 300)) * 0.06; });
      } else { const gn = box(0.03, 0.22, 0.3, th.acc[0], 0, 0.76, 0); gn.rotation.x = 0.5; g.add(gn); }
    },
    lantern(g, R, f) {
      const h = f(1.0, 1.4);
      g.add(cyl(0.05, 0.08, h, 0x3d3a36, 0, 0.05 + h / 2, 0, 8));
      const lamp = mesh(new THREE.BoxGeometry(0.26, 0.3, 0.26), mat(0x000000, { emissive: 0xffe08a }), 0, h + 0.2, 0); g.add(lamp);
      const cap = cone(0.26, 0.2, th.acc[R.int(0, 2)], 0, h + 0.45, 0, 4); cap.rotation.y = Math.PI / 4; g.add(cap);
      tickers.push((now) => { lamp.scale.setScalar(1 + Math.sin(now / 230) * 0.05); });
    },
    hive(g, R, f) {
      g.add(box(0.8, 0.08, 0.5, th.wood, 0, 0.35, 0));
      for (const x of [-0.3, 0.3]) g.add(box(0.08, 0.3, 0.4, th.wood, x, 0.18, 0));
      for (const x of [-0.2, 0.2]) for (let k = 0; k < 4; k++) g.add(cyl(0.17 - k * 0.035, 0.19 - k * 0.035, 0.1, 0xe2b85a, x, 0.44 + k * 0.1, 0, 10));
      const bees = [0, 1, 2].map(() => { const b = sprite('🐝', 0.2); g.add(b); return b; });
      tickers.push((now) => { bees.forEach((b, i) => { const a = now / (500 + i * 130) + i * 2; b.position.set(Math.cos(a) * 0.5, 0.8 + Math.sin(a * 1.7) * 0.15, Math.sin(a) * 0.4); }); });
    },
  };
  // Decide which marvels this garden has: the big sites the generator left, plus a stream or small ones.
  // ---------- the stream ----------
  // A stream never stands alone: it rises at the pond marvel when the garden has one, and otherwise
  // comes in over one edge of the garden; either way it leaves over an edge and runs on into the woods.
  // It is scenery only. It follows the hedges (their tiles are lowered into a channel), bends where
  // that is easier, and crosses a path only straight on, between two hedges, under a bridge: so the
  // walkable maze stays exactly as the generator made it.
  let riverPlan = null;
  const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]];      // north, east, south, west
  const leftOf = (d) => [DIRS[d][1], -DIRS[d][0]];      // the left hand side when heading d
  function planStream(R, plan) {
    const W = L.W, H = L.H, OUTSIDE = 14;
    const kind = (c) => (c === L.cut ? T.HEDGE : L.cells[c]);   // a hedge cut later still counts, so the course never changes
    const taken = new Set([L.start, L.shearsCell, L.sillyCell].concat(L.keys.map((k) => k.c), L.tools.map((t) => t.c)));
    const hedgeOk = (c) => kind(c) === T.HEDGE && !L.fixtureAt[c] && !lowCell.has(c) && ![c - W, c + 1, c + W, c - 1].some((q) => L.gateAt[q]);
    const bridgeOk = (c) => kind(c) === T.PATH && !L.gateAt[c] && !L.fixtureAt[c] && !taken.has(c);
    const sideOf = (x, y) => (y === 0 ? 0 : x === W - 1 ? 1 : y === H - 1 ? 2 : x === 0 ? 3 : -1);
    const corner = (x, y) => (x === 0 || x === W - 1) && (y === 0 || y === H - 1);
    const pond = plan.big.find((b) => b.kind === 'pond');
    for (let attempt = 0; attempt < 6; attempt++) {
      // Soft hills of cost, so the cheapest course wanders instead of running dead straight.
      const GS = 4, gw = Math.ceil(W / GS) + 2, gh = Math.ceil(H / GS) + 2, grid = [];
      for (let i = 0; i < gw * gh; i++) grid.push(R.r());
      const noise = (x, y) => {
        const fx = x / GS, fy = y / GS, ix = fx | 0, iy = fy | 0, tx = fx - ix, ty = fy - iy, g = (a, b) => grid[b * gw + a];
        return (g(ix, iy) * (1 - tx) + g(ix + 1, iy) * tx) * (1 - ty) + (g(ix, iy + 1) * (1 - tx) + g(ix + 1, iy + 1) * tx) * ty;
      };
      // Where it starts: beside the pond's middle on any side, or at a random spot on a random edge.
      const sources = [];
      let fromSide = -1;
      if (pond) {
        for (let d = 0; d < 4; d++) sources.push({ c: pond.c + DIRS[d][0] + DIRS[d][1] * W, d, spill: true });
      } else {
        fromSide = R.int(0, 3);
        const cells = [];
        const span = fromSide % 2 ? H : W;
        for (let i = Math.ceil(span * 0.2); i < span * 0.8; i++) {   // well away from the corners
          const x = fromSide === 0 || fromSide === 2 ? i : fromSide === 1 ? W - 1 : 0, y = fromSide === 0 ? 0 : fromSide === 2 ? H - 1 : i;
          if (hedgeOk(y * W + x)) cells.push(y * W + x);
        }
        if (!cells.length) continue;
        sources.push({ c: R.pick(cells), d: (fromSide + 2) % 4, spill: false });
      }
      // Cheapest course over (tile, heading), by Dijkstra with a binary heap.
      const dist = new Float64Array(W * H * 4).fill(Infinity), from = new Int32Array(W * H * 4).fill(-1), heap = [];
      const push = (k, v) => {
        dist[k] = v; let i = heap.length; heap.push(k);
        while (i > 0) { const p = (i - 1) >> 1; if (dist[heap[p]] <= dist[heap[i]]) break; const t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p; }
      };
      const pop = () => {
        const top = heap[0], last = heap.pop();
        if (heap.length) {
          heap[0] = last;
          for (let i = 0; ;) {
            const a = i * 2 + 1, b = a + 1; let m = i;
            if (a < heap.length && dist[heap[a]] < dist[heap[m]]) m = a;
            if (b < heap.length && dist[heap[b]] < dist[heap[m]]) m = b;
            if (m === i) break;
            const t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m;
          }
        }
        return top;
      };
      const starts = new Map(sources.map((q) => [q.c, q]));
      for (const q of sources) push(q.c * 4 + q.d, 0);
      let goal = -1;
      const done = new Uint8Array(W * H * 4);
      while (heap.length) {
        const k = pop();
        if (done[k]) continue;
        done[k] = 1;
        const c = k >> 2, d = k & 3, x = c % W, y = (c / W) | 0, src = starts.get(c);
        if (sideOf(x, y) >= 0 && !src) { goal = k; break; }
        const overPath = !src && kind(c) === T.PATH;       // this tile is a bridge
        for (const nd of [d, (d + 1) % 4, (d + 3) % 4]) {
          if (nd !== d && (overPath || src)) continue;     // a bridge and the first tile run straight
          const nx = x + DIRS[nd][0], ny = y + DIRS[nd][1], n = ny * W + nx;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H || corner(nx, ny) || starts.has(n)) continue;
          const edge = sideOf(nx, ny);
          let cost = 1 + noise(nx, ny) * 5 + (nd !== d ? 0.4 : 0);
          if (edge >= 0) {
            // The outer hedge is crossed straight outward. A stream that came in over an edge leaves by the
            // far one, so it runs right through the garden.
            if (edge !== nd || (fromSide >= 0 && edge !== (fromSide + 2) % 4) || !hedgeOk(n)) continue;
          } else if (hedgeOk(n)) {
            // fine
          } else if (bridgeOk(n) && !overPath) cost += 6;
          else continue;
          const nk = n * 4 + nd;
          if (!done[nk] && dist[k] + cost < dist[nk]) { from[nk] = k; push(nk, dist[k] + cost); }
        }
      }
      if (goal < 0) continue;
      const course = [];
      for (let k = goal; k >= 0; k = from[k]) course.unshift({ c: k >> 2, din: k & 3 });
      // Long enough to be a stream, and never doubling back beside itself.
      if (course.length < (pond ? 3 : 8)) continue;
      const at = new Map(course.map((n, i) => [n.c, i]));
      if (course.some((n, i) => [n.c - W, n.c + 1, n.c + W, n.c - 1].some((q) => at.has(q) && Math.abs(at.get(q) - i) > 1))) continue;
      const nodes = course.map((n, i) => {
        const next = course[i + 1];
        return { c: n.c, x: n.c % W, z: (n.c / W) | 0, din: n.din, dout: next ? next.din : n.din, spill: i === 0 && !!pond, bridge: !(i === 0 && pond) && kind(n.c) === T.PATH, out: false };
      });
      const beyond = (n, sign, k) => ({ c: -1, x: n.x + DIRS[sign > 0 ? n.dout : n.din][0] * k * sign, z: n.z + DIRS[sign > 0 ? n.dout : n.din][1] * k * sign, din: sign > 0 ? n.dout : n.din, dout: sign > 0 ? n.dout : n.din, spill: false, bridge: false, out: true });
      const first = nodes[0], last = nodes[nodes.length - 1], all = [];
      if (!pond) for (let k = OUTSIDE; k >= 1; k--) all.push(beyond(first, -1, k));
      all.push(...nodes);
      for (let k = 1; k <= OUTSIDE; k++) all.push(beyond(last, 1, k));
      return { nodes: all, low: nodes.filter((n) => !n.spill && !n.bridge).map((n) => n.c), bridges: new Set(nodes.filter((n) => n.bridge).map((n) => n.c)) };
    }
    return null;
  }
  // Draws the stream: one ribbon of water whose texture runs along it (so the flow follows every bend),
  // the channel it lies in, rounded banks at the bends, and a plank bridge wherever a path crosses.
  function buildStream(rv, R, f) {
    const LVL = -0.15, OUT = -0.19, kerb = shade(th.stone, 1.05), bed = shade(th.stone, 0.8);
    const pebble = (x, y, z, r) => inst('pebble', () => new THREE.SphereGeometry(1, 8, 6), () => mat(th.stone), x, y, z, r, r * 0.6, r);
    // Cross-sections of the water, in order: left edge, right edge, height, distance along, and how far across each edge is.
    const secs = [];
    let s = 0;
    const flat = (px, pz, d, hw, y) => { const l = leftOf(d); secs.push([px + l[0] * hw, pz + l[1] * hw, px - l[0] * hw, pz - l[1] * hw, y, s, 0.5 - hw, 0.5 + hw]); };
    const tops = { pos: [], uv: [] }, stones = { pos: [], nor: [] };
    const tri = (o, a, b, c, n) => { o.pos.push(...a, ...b, ...c); if (o.nor) o.nor.push(...n, ...n, ...n); };
    rv.nodes.forEach((n, i) => {
      const d = DIRS[n.din], e = DIRS[n.dout], prev = rv.nodes[i - 1], next = rv.nodes[i + 1], l = leftOf(n.din);
      if (n.spill) {
        // The pond brims over: a shallow sheet down its rim and across the grass to the channel.
        s = 0;
        flat(n.x + d[0] * 0.05, n.z + d[1] * 0.05, n.din, 0.26, 0.112); s += 0.17;
        flat(n.x + d[0] * 0.22, n.z + d[1] * 0.22, n.din, 0.34, 0.03); s += 0.28;
        flat(n.x + d[0] * 0.5, n.z + d[1] * 0.5, n.din, 0.4, 0.03);
        for (const a of [0.2, 0.34, 0.47]) for (const sd of [-1, 1]) pebble(n.x + d[0] * a + l[0] * sd * (0.36 + a * 0.16), 0.03, n.z + d[1] * a + l[1] * sd * (0.36 + a * 0.16), f(0.05, 0.08));
        return;
      }
      if (i === 0) flat(n.x - d[0] * 0.5, n.z - d[1] * 0.5, n.din, n.out ? 0.43 : 0.49, n.out ? OUT : LVL);
      let len = 1;
      if (prev && prev.spill && n.din === n.dout) { s += 0.1; len = 0.9; flat(n.x - d[0] * 0.4, n.z - d[1] * 0.4, n.din, 0.49, LVL); }
      if (n.din === n.dout) {
        s += len;
        const inner = !n.out || (next && !next.out);
        flat(n.x + d[0] * 0.5, n.z + d[1] * 0.5, n.din, inner ? 0.49 : 0.43, inner ? LVL : OUT);
      } else {
        // A bend: a quarter ring about the tile's corner between the way in and the way out.
        const px = n.x - d[0] * 0.5 + e[0] * 0.5, pz = n.z - d[1] * 0.5 + e[1] * 0.5, lefty = l[0] === e[0] && l[1] === e[1], s0 = s, N = 8;
        const ray = (t) => [-e[0] * Math.cos(t) + d[0] * Math.sin(t), -e[1] * Math.cos(t) + d[1] * Math.sin(t)];
        for (let k = 1; k <= N; k++) {
          const t = k / N * Math.PI / 2, q = ray(t), a = [px + q[0] * 0.01, pz + q[1] * 0.01], b = [px + q[0] * 0.99, pz + q[1] * 0.99];
          s = s0 + t * 0.5;
          secs.push(lefty ? [a[0], a[1], b[0], b[1], LVL, s, 0.01, 0.99] : [b[0], b[1], a[0], a[1], LVL, s, 0.01, 0.99]);
        }
        // The outer bank: a stone kerb round the bend, a wall down to the water, and turf in the corner behind.
        for (let k = 0; k < N; k++) {
          const t0 = k / N * Math.PI / 2, t1 = (k + 1) / N * Math.PI / 2, q0 = ray(t0), q1 = ray(t1);
          const far = (t) => 1 / Math.max(Math.abs(Math.cos(t)), Math.abs(Math.sin(t)));
          const P = (q, r, y) => [px + q[0] * r, y, pz + q[1] * r];
          tri(stones, P(q0, 0.93, 0), P(q0, 1, 0), P(q1, 1, 0), [0, 1, 0]); tri(stones, P(q0, 0.93, 0), P(q1, 1, 0), P(q1, 0.93, 0), [0, 1, 0]);
          const nn = [-(q0[0] + q1[0]) / 2, 0, -(q0[1] + q1[1]) / 2];
          tri(stones, P(q0, 0.93, 0), P(q1, 0.93, 0), P(q1, 0.93, -0.2), nn); tri(stones, P(q0, 0.93, 0), P(q1, 0.93, -0.2), P(q0, 0.93, -0.2), nn);
          const turf = [P(q0, 1, 0), P(q0, far(t0), 0), P(q1, far(t1), 0), P(q1, 1, 0)];
          for (const [a, b, c] of [[0, 1, 2], [0, 2, 3]]) { tri(tops, turf[a], turf[b], turf[c]); for (const p of [turf[a], turf[b], turf[c]]) tops.uv.push(p[0] - n.x + 0.5, 0.5 - (p[2] - n.z)); }
        }
        world.add(cyl(0.07, 0.07, 0.2, kerb, px, -0.1, pz, 10));
      }
      if (n.out) {
        // Beyond the garden it runs on the open ground, with pebbles and reeds along it.
        for (const sd of [-1, 1]) {
          if (R.r() < 0.7) pebble(n.x + d[0] * f(-0.4, 0.4) + l[0] * sd * f(0.42, 0.52), OUT, n.z + d[1] * f(-0.4, 0.4) + l[1] * sd * f(0.42, 0.52), f(0.06, 0.13));
          if (R.r() < 0.3) { const rh = f(0.3, 0.6); inst('reed', () => new THREE.BoxGeometry(1, 1, 1), () => mat(th.leaf, REEDY), n.x + d[0] * f(-0.4, 0.4) + l[0] * sd * 0.47, rh / 2 + OUT, n.z + d[1] * f(-0.4, 0.4) + l[1] * sd * 0.47, 0.04, rh, 0.04); }
        }
        return;
      }
      sbox(1, 0.03, 1, bed, n.x, -0.195, n.z);
      if (n.din !== n.dout) return;
      const alongX = d[0] !== 0;
      for (const sd of [-1, 1]) sbox(alongX ? 1 : 0.07, 0.19, alongX ? 0.07 : 1, kerb, n.x + l[0] * sd * 0.465, -0.095, n.z + l[1] * sd * 0.465);
      if (n.bridge) {
        // Planks laid along the stream, on two beams from bank to bank, with a rail on each open side.
        // The deck stops at the kerbs and lies flush with them: laid over them, the two tops would flicker.
        for (let k = -2; k <= 2; k++) sbox(alongX ? 0.76 : 0.165, 0.05, alongX ? 0.165 : 0.76, shade(th.wood, k % 2 ? 1.25 : 1.1), n.x + l[0] * k * 0.172, -0.025, n.z + l[1] * k * 0.172);
        for (const sd of [-1, 1]) {
          const ox = d[0] * sd, oz = d[1] * sd, dark = shade(th.wood, 0.8);
          sbox(alongX ? 0.08 : 0.86, 0.07, alongX ? 0.86 : 0.08, dark, n.x + ox * 0.3, -0.085, n.z + oz * 0.3);
          for (const k of [-1, 0, 1]) sbox(0.07, 0.36, 0.07, dark, n.x + ox * 0.36 + l[0] * k * 0.44, 0.18, n.z + oz * 0.36 + l[1] * k * 0.44);
          sbox(alongX ? 0.06 : 0.96, 0.05, alongX ? 0.96 : 0.06, th.wood, n.x + ox * 0.36, 0.34, n.z + oz * 0.36);
          sbox(alongX ? 0.04 : 0.9, 0.04, alongX ? 0.9 : 0.04, th.wood, n.x + ox * 0.36, 0.19, n.z + oz * 0.36);
        }
        return;
      }
      if (R.r() < 0.6) pebble(n.x + f(-0.3, 0.3), LVL, n.z + f(-0.3, 0.3), f(0.09, 0.15));
      if (R.r() < 0.25) { const lx = n.x + f(-0.2, 0.2), lz = n.z + f(-0.2, 0.2); fpart(th.leaf, lx, LVL + 0.006, lz, 0.13, 0.008, 0.12, f(0, 3)); fpart(th.acc[0], lx, LVL + 0.03, lz, 0.045, 0.025, 0.045); fpart(0xf2c230, lx, LVL + 0.05, lz, 0.014, 0.012, 0.014); }
      if (R.r() < 0.3) { const rh = f(0.3, 0.55), sd = R.r() < 0.5 ? -0.36 : 0.36, run = f(-0.4, 0.4); inst('reed', () => new THREE.BoxGeometry(1, 1, 1), () => mat(th.leaf, REEDY), n.x + d[0] * run + l[0] * sd, rh / 2 + LVL, n.z + d[1] * run + l[1] * sd, 0.04, rh, 0.04); }
    });
    // The water: quads between one cross-section and the next. u counts tiles travelled, v goes bank to bank.
    const pos = [], uv = [], nor = [];
    for (let i = 0; i + 1 < secs.length; i++) {
      const a = secs[i], b = secs[i + 1];
      const A = [a[0], a[4], a[1], a[5], a[6]], B = [a[2], a[4], a[3], a[5], a[7]], C2 = [b[2], b[4], b[3], b[5], b[7]], D = [b[0], b[4], b[1], b[5], b[6]];
      for (const p of [A, B, C2, A, C2, D]) { pos.push(p[0], p[1], p[2]); uv.push(p[3], p[4]); nor.push(0, 1, 0); }
    }
    const geoOf = (p, n, u) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(n || p.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
      if (u) g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
      return g;
    };
    world.add(new THREE.Mesh(geoOf(pos, nor, uv), mat(th.water, { tex: 'water', water: true, flow: [1, 0], side: THREE.DoubleSide })));
    if (stones.pos.length) {
      world.add(new THREE.Mesh(geoOf(stones.pos, stones.nor), mat(kerb, { side: THREE.DoubleSide })));
      world.add(new THREE.Mesh(geoOf(tops.pos, null, tops.uv), mat(th.grass, { tex: 'grass', side: THREE.DoubleSide })));
    }
  }
  function planMarvels(R) {
    const W = L.W, H = L.H, plan = { big: [], small: [], stream: [], river: null };
    const bigKinds = R.shuffle(Object.keys(BIG));
    L.marvels.forEach((m, i) => plan.big.push({ kind: bigKinds[i], c: m.c }));
    const free = (c) => {
      const x = c % W, y = (c / W) | 0;
      return x > 0 && y > 0 && x < W - 1 && y < H - 1 && (L.cells[c] === T.HEDGE || c === L.cut) && !L.fixtureAt[c] && !lowCell.has(c) &&
        ![c - W, c + 1, c + W, c - 1].some((q) => L.gateAt[q]);
    };
    const want = R.shuffle(['stream', 'sundial', 'lantern', 'hive']).slice(0, Math.max(0, R.int(2, 3) - plan.big.length));
    for (let kind of want) {
      if (kind === 'stream') {
        const rv = planStream(R, plan);
        if (rv) {
          plan.river = rv; plan.stream = rv.low;
          plan.stream.forEach((c) => lowCell.add(c));
          continue;
        }
        kind = 'sundial';
      }
      const posts = [];
      for (let y = 2; y < H - 2; y += 2) for (let x = 2; x < W - 2; x += 2) {
        const c = y * W + x;
        if (free(c) && [c - W, c + 1, c + W, c - 1].filter((q) => L.cells[q] === T.PATH && q !== L.cut).length >= 3) posts.push(c);
      }
      if (!posts.length || plan.small.some((s) => s.kind === kind)) continue;
      const c = R.pick(posts);
      lowCell.add(c); plan.small.push({ kind, c });
    }
    return plan;
  }

  function buildWorld() {
    if (world) {
      for (const p of parts) world.remove(p.m);
      parts.length = 0;
      prints = null; feet.clear();
      scene.remove(world);
      world.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    }
    for (const k of Object.keys(matCache)) { matCache[k].dispose(); delete matCache[k]; }
    th = makeTheme(L.seed);
    hedgeH = th.bush.h;
    makeTextures(); applyTheme();
    toyKind = C.makeRng(C.mix(L.seed, 0x70f, 1)).int(0, TOYS.length - 1);
    world = new THREE.Group();
    scene.add(world);
    batches = new Map();
    statueMesh = []; fixtureMesh = []; pillarMesh = []; leverMesh = []; gateMesh = []; itemMesh = []; bedMesh = []; ivyMesh = []; anims.length = 0;
    tickers = []; lowCell = new Set(); spinMesh = new Map(); courtAt = new Set(L.courts || []);
    const R = C.makeRng(L.seed ^ 0x51ed), f = (a, b) => a + R.r() * (b - a);
    const plan = planMarvels(C.makeRng(C.mix(L.seed, 0x3a7e1, 2)));
    const W = L.W, H = L.H, shadows = [];
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(160, 160), mat(th.outer, { tex: 'grass' }));
    const guv = ground.geometry.attributes.uv;
    for (let i = 0; i < guv.count; i++) guv.setXY(i, guv.getX(i) * 160, guv.getY(i) * 160);
    ground.rotation.x = -Math.PI / 2; ground.position.set(W / 2, -0.21, H / 2);
    world.add(ground);
    const hedgeAt = (x, y) => x >= 0 && y >= 0 && x < W && y < H && L.cells[y * W + x] === T.HEDGE && !lowCell.has(y * W + x);
    const wallAt = (x, y) => x >= 0 && y >= 0 && x < W && y < H && L.cells[y * W + x] === T.WALL;
    for (let c = 0; c < L.cells.length; c++) {
      const x = cellX(c), y = cellY(c), t = L.cells[c];
      if (t === T.FLOOR || t === T.ROCK) {
        let r = L.roomOf[c];
        if (r < 0) r = L.rooms.findIndex((rm) => x >= rm.x0 && x < rm.x0 + rm.w && y >= rm.y0 && y < rm.y0 + rm.h);
        sbox(1, 0.2, 1, th.room[Math.max(0, r) % 3][(x + y) % 2], x, -0.1, y, 'grass');
        if (t === T.ROCK) {
          const m = new THREE.Mesh(new THREE.DodecahedronGeometry(0.4, 0), mat(th.stone));
          m.position.set(x, 0.24, y); m.scale.set(1, 0.75, 1); m.rotation.y = R.r() * 3;
          world.add(m);
          shadows.push({ x, z: y, r: 0.55, a: 0.3 });
        }
        if (L.flower[c]) {
          const hex = FLOWER_HEX[L.flower[c]];
          const patch = new THREE.Mesh(new THREE.PlaneGeometry(0.92, 0.92), new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.3, depthWrite: false }));
          patch.rotation.x = -Math.PI / 2; patch.position.set(x, 0.006, y);
          world.add(patch);
          // Seven or so flowers, kept apart, with tufts of leaves between them.
          const spots = [];
          for (let tries = 0; tries < 40 && spots.length < 8; tries++) {
            const fx = (R.r() - 0.5) * 0.76, fz = (R.r() - 0.5) * 0.76;
            if (spots.every((q) => Math.hypot(q[0] - fx, q[1] - fz) > 0.2)) spots.push([fx, fz]);
          }
          for (const [fx, fz] of spots) fixedFlower(L.flower[c], x + fx, y + fz, R);
          for (let i = 0; i < 5; i++) fpart(0x4f9a57, x + (R.r() - 0.5) * 0.8, 0.02, y + (R.r() - 0.5) * 0.8, 0.07, 0.012, 0.03, R.r() * 3);
        }
        if (L.pond[c]) {
          sbox(0.96, 0.05, 0.96, 0x6fb7d9, x, 0.0, y, 'water');
          // Lily pads, one in flower, and pebbles round the rim.
          for (let i = 0, n = 2 + ((R.r() * 2) | 0); i < n; i++) {
            const lx = x + f(-0.3, 0.3), lz = y + f(-0.3, 0.3), pr = f(0.08, 0.13);
            fpart(i % 2 ? 0x4f9a55 : 0x62ad5a, lx, 0.028, lz, pr, 0.008, pr * 0.9, f(0, 3));
            if (i === 0) { fpart(0xf6c9dc, lx, 0.05, lz, 0.045, 0.022, 0.045); fpart(0xfff3f8, lx, 0.062, lz, 0.028, 0.02, 0.028); fpart(0xf2c230, lx, 0.076, lz, 0.012, 0.01, 0.012); }
          }
          for (let i = 0; i < 7; i++) {
            const side = (R.r() * 4) | 0, along = f(-0.46, 0.46), pr = f(0.04, 0.07);
            inst('pebble', () => new THREE.SphereGeometry(1, 8, 6), () => mat(th.stone), x + (side === 0 ? -0.46 : side === 1 ? 0.46 : along), 0.02, y + (side === 2 ? -0.46 : side === 3 ? 0.46 : along), pr, pr * 0.6, pr);
          }
        }
        if (L.moss[c]) {
          // A dark slick patch, heaped with cushions of moss.
          sbox(0.92, 0.04, 0.92, 0x2f5a30, x, 0.0, y);
          for (let i = 0; i < 16; i++) {
            const pr = f(0.07, 0.17);
            fpart([0x355e33, 0x3f7a3a, 0x4c8c45, 0x2f6a35, 0x5a9a4a][(R.r() * 5) | 0], x + f(-0.37, 0.37), 0.02, y + f(-0.37, 0.37), pr, f(0.03, 0.055), pr * f(0.7, 1), f(0, 3));
          }
        }
        if (L.arrow[c] >= 0) {
          sbox(0.9, 0.04, 0.9, 0xe2a04a, x, 0.0, y);
          const ar = new THREE.Mesh(new THREE.PlaneGeometry(0.74, 0.74), new THREE.MeshBasicMaterial({ map: arrowTex(), transparent: true, depthWrite: false }));
          ar.rotation.x = -Math.PI / 2; ar.rotation.z = -L.arrow[c] * Math.PI / 2; ar.position.set(x, 0.04, y); ar.renderOrder = 2;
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
        if (!(plan.river && plan.river.bridges.has(c))) {
          sbox(1, 0.2, 1, th.path[paveShade(x, y)], x, -0.1, y, 'path');
          // A courtyard, where a hedge was cleared away: a few small blossoms underfoot.
          if (courtAt.has(c)) {
            const CR = C.makeRng(C.mix(L.seed, c, 91));
            for (let i = CR.int(2, 4); i > 0; i--) sball(0.06, th.acc[CR.int(0, 2)], x + (CR.r() - 0.5) * 0.8, 0.02, y + (CR.r() - 0.5) * 0.8, 0.6);
          }
        }
      } else if (t === T.MARVEL) {
        sbox(1, 0.2, 1, th.room[0][(x + y) % 2], x, -0.1, y, 'grass');
      } else if (t === T.HEDGE && lowCell.has(c)) {
        if (plan.stream.includes(c)) {
          // The stream: buildStream draws it.
        } else {
          sbox(1, 0.2, 1, th.grass, x, -0.1, y, 'grass');
          sbox(0.9, 0.1, 0.9, th.wall, x, 0.05, y, 'wall');
        }
      } else if (t === T.HEDGE) {
        if (L.fixtureAt[c]) continue;
        const b = th.bush, HR = C.makeRng(C.mix(L.seed, c, 77)), hf = (lo, hi) => lo + HR.r() * (hi - lo);
        if (b.lump && HR.r() < b.lump) inst('lump', () => new THREE.SphereGeometry(1, 10, 7), () => mat(th.hedgeLight, HEDGY), x + hf(-0.14, 0.14), hedgeH - 0.04, y + hf(-0.14, 0.14), b.lumpR, b.lumpR * 0.55, b.lumpR, hf(0, 3));
        if (b.bloom && HR.r() < b.bloom) {
          for (let i = HR.int(1, 3); i > 0; i--) sball(0.06, th.acc[b.bloomCol], x + hf(-0.38, 0.38), hedgeH + 0.02, y + hf(-0.38, 0.38), 1, BUSH);
          if (!hedgeAt(x, y + 1)) sball(0.06, th.acc[b.bloomCol], x + hf(-0.38, 0.38), hf(0.12, hedgeH - 0.1), y + 0.5, 1, BUSH);
        }
      }
    }
    const hedgeMat = mat(th.hedge, { tex: 'hedge', vertexColors: true, sway: BUSH, mass: true }), wallMat = mat(th.wall, { tex: 'wall', vertexColors: true });
    for (const m of [hedgeMat, wallMat]) if (!aoMats.includes(m)) aoMats.push(m);
    world.add(new THREE.Mesh(massGeometry(hedgeAt, hedgeH, th.bush.round, th.bush.bevel, th.bush.jitter, R, 0.05), hedgeMat));
    world.add(new THREE.Mesh(massGeometry(wallAt, WALL_H, 0.07, 0.05, 0, R), wallMat));
    L.rooms.forEach((room) => {
      if (room.plate >= 0) {
        sbox(0.72, 0.07, 0.72, 0xa58fd0, cellX(room.plate), 0.0, cellY(room.plate));
        sbox(0.5, 0.09, 0.5, PILLAR_HEX, cellX(room.plate), 0.0, cellY(room.plate));
      }
      for (const w of room.winches) {
        const ns = Math.abs(w.step) !== 1;
        for (const c of [w.stand].concat(w.line)) sbox(ns ? 0.08 : 1, 0.03, ns ? 1 : 0.08, 0x9a7446, cellX(c), 0.005, cellY(c));
      }
      room.beds.forEach(buildBed); room.ivies.forEach(buildIvy);
      if (room.spin) {
        const q = room.spin.cells, table = new THREE.Group();
        table.position.set(cellX(q[0]) + 0.5, 0, cellY(q[0]) + 0.5);
        table.add(new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.0, 0.05, 36), mat(shade(th.wall, 0.8))));
        const top = new THREE.Mesh(new THREE.CircleGeometry(1.0, 36), mat(th.wall, { tex: 'spin' }));
        top.rotation.x = -Math.PI / 2; top.position.y = 0.028; table.add(top);
        world.add(table);
        spinMesh.set(room.spin, table);
      }
    });
    riverPlan = plan.river;
    if (plan.river) buildStream(plan.river, R, f);
    const wet = plan.river ? plan.river.nodes.filter((n) => n.out) : [];
    // The woods outside the garden wall, in this theme's kind of tree. None grows in the stream.
    const fo = th.forest;
    // Deep above and below the garden, where the camera looks; a thin fringe at the left and right.
    // Trees are dropped at random but never closer than a set gap, so the woods fill evenly:
    // crowns brush and overlap a little, and no two trees stand in the same spot.
    const spots = [], GAP = 1.05 * fo.size;
    const plant = (side, want) => {
      const deep = side === 0 || side === 2;
      for (let made = 0, tries = 0; made < want && tries < want * 30; tries++) {
        const along = R.r(), out = 1.2 + R.r() * (deep ? 12 : 3);
        const x = side === 1 ? W - 1 + out : side === 3 ? -out : along * (W + 10) - 5;
        const z = side === 0 ? -out : side === 2 ? H - 1 + out : along * (H + 4) - 2;
        if (wet.some((n) => Math.abs(n.x - x) < 1.3 && Math.abs(n.z - z) < 1.3)) continue;
        if (spots.some((p) => Math.abs(p[0] - x) < GAP && Math.abs(p[1] - z) < GAP && Math.hypot(p[0] - x, p[1] - z) < GAP)) continue;
        spots.push([x, z]); made++;
      }
    };
    plant(0, 230); plant(2, 230); plant(1, 40); plant(3, 40);
    for (const [tx, tz] of spots) {
      const s = (0.8 + R.r() * 0.6) * fo.size;
      const trunk = fo.trunk * s, col = fo.bloom && R.r() < 0.4 ? th.acc[R.int(0, 2)] : R.r() < 0.5 ? th.leaf : th.hedge;
      inst('trunk', () => new THREE.BoxGeometry(1, 1, 1), () => mat(th.wood, WOODY), tx, trunk / 2 - 0.2, tz, 0.2 * s, trunk, 0.2 * s);
      for (let t = 0; t < fo.tiers; t++) {
        const k = 1 - t * 0.24, y = trunk - 0.2 + t * 0.5 * s;
        if (fo.round > 0.5) inst('crownS' + col, () => new THREE.SphereGeometry(1, 9, 7), () => mat(col, WOODY), tx, y + 0.5 * s * k, tz, 0.62 * s * k, 0.6 * s * k, 0.62 * s * k);
        else inst('crownC' + col, () => new THREE.ConeGeometry(1, 1, 7), () => mat(col, WOODY), tx, y + 0.6 * s * k, tz, 0.66 * s * k, 1.2 * s * k, 0.66 * s * k);
      }
    }
    flushBatches();
    for (const m of plan.big) {
      const g = new THREE.Group(), MR = C.makeRng(C.mix(L.seed, m.c, 11));
      g.position.set(cellX(m.c), 0, cellY(m.c));
      const sh = BIG[m.kind](g, MR, (a, b) => a + MR.r() * (b - a));
      shadows.push({ x: cellX(m.c), z: cellY(m.c), r: sh[0], a: sh[1] });
      world.add(g);
    }
    for (const m of plan.small) {
      const g = new THREE.Group(), MR = C.makeRng(C.mix(L.seed, m.c, 13));
      g.position.set(cellX(m.c), 0.05, cellY(m.c));
      SMALL[m.kind](g, MR, (a, b) => a + MR.r() * (b - a));
      shadows.push({ x: cellX(m.c), z: cellY(m.c), r: 0.75, a: 0.25 });
      world.add(g);
    }
    // Butterflies over the courtyards: a pair to a courtyard, a few courtyards to a garden. They fly at head
    // height and block nobody.
    {
      const BR = C.makeRng(C.mix(L.seed, 0xB077E, 5)), homes = [];
      for (const c of BR.shuffle(L.courts || [])) {
        if (homes.length >= 6) break;
        if (homes.some((h) => Math.abs(cellX(h) - cellX(c)) + Math.abs(cellY(h) - cellY(c)) < 5)) continue;
        homes.push(c);
      }
      buildPetals(homes);
      for (const c of homes) {
        const flies = [0, 1].map(() => { const b = sprite('🦋', 0.44); b.userData = { ph: BR.r() * 6.3, rate: 900 + BR.r() * 500, wide: 0.5 + BR.r() * 0.5 }; world.add(b); return b; });
        const hx = cellX(c), hz = cellY(c);
        tickers.push((now) => {
          for (const b of flies) {
            const u = b.userData, a = now / u.rate + u.ph;
            b.position.set(hx + Math.cos(a) * u.wide + Math.sin(a * 2.3) * 0.2, 0.55 + Math.sin(a * 3.1) * 0.18, hz + Math.sin(a * 1.3) * u.wide);
            b.scale.x = 0.44 * (0.3 + 0.7 * Math.abs(Math.sin(now / 70 + u.ph)));
          }
        });
      }
    }
    buildBirds();
    buildDrift();
    buildWeather();
    aoLayer(shadows);
    L.statues.forEach((_, s) => { const g = buildStatue(s); statueMesh.push(g); world.add(g); });
    L.fixtures.forEach((f2) => {
      const g = buildFixture(f2); fixtureMesh.push(g); world.add(g);
      if (f2.type === 'lever') leverMesh.push({ g, f: f2 });
    });
    L.gates.forEach((gt) => { const g = buildGate(gt); gateMesh.push(g); world.add(g); });
    items.forEach((it) => { const g = buildItem(it); itemMesh.push(g); world.add(g); });
    playerMesh = gardener(myColor());
    world.add(playerMesh);
    holdTool();
    ring = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.47, 28), new THREE.MeshBasicMaterial({ color: 0xfff1a8, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthTest: false }));
    ring.rotation.x = -Math.PI / 2; ring.renderOrder = 5;
    world.add(ring);
    signNear.f = null;
  }

  // ---------- state ----------
  // st.opened / st.bits are bit masks: key gates unlocked, gate levers pulled.
  // st.iloc[i] says where item i is: a tile, -2 in someone's hand (st.ihold[i] says whose), -1 used up.
  // Each garden remembers its own moves, so its bell can take them back one ring at a time.
  function undoRoom(a) {
    if (a.t === 'move' || a.t === 'pick') return L.statues[a.s].room;
    if (a.t === 'winch' || a.t === 'spin' || (a.t === 'lever' && a.f.kind === 'pillar')) return a.f.room;
    return a.t === 'tool' ? L.roomOf[a.c] : -1;
  }
  function pushUndo(a) {
    const r = undoRoom(a);
    if (!(r >= 0)) return;
    const list = roomUndo[r];
    list.push({ pos: L.rooms[r].slots.map((q) => st.pos[q]), lever: st.lever[r] });
    if (list.length > 300) list.shift();
  }
  function syncMeshes() {
    for (const a of anims) if (a.fx && a.done) a.done();   // a show in mid-air tidies up after itself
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
    items.forEach((it, i) => {
      const cell = st.iloc[i], m = itemMesh[i];
      m.visible = cell >= 0;
      if (cell >= 0) m.position.set(cellX(cell), 0, cellY(cell));
    });
    for (const bm of bedMesh) for (const v in bm.patches) bm.patches[v].visible = st.pos[bm.b.slot] === +v;
    for (const im of ivyMesh) drawIvy(im);
    holdTool();
    const mi = myItem();
    let bh = '<button type="button" class="empty" disabled aria-label="Empty hand"></button>';
    if (mi >= 0) {
      const it = items[mi], col = it.kind === 'tool' ? L.tools[it.ref].col : 0;
      bh = '<button type="button" class="on" style="background:' + (it.kind === 'key' ? KEY_CSS[it.ref] : it.kind === 'tool' ? TOOL_CSS[col] : '#fdf7e6') +
        '" aria-label="Holding ' + itemName(mi) + '. Hold down to put it down.">' + (it.kind === 'key' ? '🔑' : it.kind === 'tool' ? (col ? '💧' : '⛏️') : it.kind === 'shears' ? '✂️' : TOYS[toyKind].icon) + '</button>';
    }
    if ($('belt').innerHTML !== bh) $('belt').innerHTML = bh;
    // One bud per sign: a bare seed until the sign is found, a closed bud while its clue is false, a flower once true.
    let ph = '', found = 0, good = 0;
    L.clues.forEach((_, i) => {
      const f = L.fixtures.find((x) => x.type === 'sign' && x.clue === i), seen = f && readSigns.has(f.id);
      if (seen) found++;
      if (seen && truths[i]) good++;
      ph += '<i class="bud ' + (!seen ? 'u' : truths[i] ? 't' : 'f') + '"></i>';
    });
    const pe = $('progress');
    if (pe.innerHTML !== ph) pe.innerHTML = ph;
    // Fewest rows that fit in 62% of the screen (16px buds, 6px gaps, 22px padding), then even them out.
    const n = L.clues.length, vw = innerWidth || 1e4, fit = Math.max(1, Math.floor((vw * 0.62 - 16) / 22));
    const cols = String(Math.ceil(n / Math.ceil(n / fit)));
    if (pe.style.getPropertyValue('--cols') !== cols) pe.style.setProperty('--cols', cols);
    pe.classList.toggle('done', good === L.clues.length);
    pe.setAttribute('aria-label', found + ' of ' + L.clues.length + ' signs found, ' + good + ' true');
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
  function myCtx() { return { key: myKey(), pc: playerCell(), face: pl.face, held: st.held, item: myItem() }; }

  // A tap acts on the thing in front. With nothing there to do, it takes what lies underfoot.
  const PASSIVE = { locked: 1, barred: 1, bed: 1 };
  function probe(ctx) {
    ctx = ctx || myCtx();
    const a = probeFront(ctx), under = ctx.held < 0 ? itemAt(ctx.pc) : -1;
    if (under >= 0 && (!a || PASSIVE[a.t])) return { t: 'take', i: under, c: ctx.pc, label: ctx.item >= 0 ? 'Swap' : 'Take' };
    return a;
  }

  // What would Interact do right now, for this gardener?
  function probeFront(ctx) {
    const pc = ctx.pc, fc = pc + C.dirStep(L, ctx.face), it = ctx.item >= 0 ? items[ctx.item] : null;
    if (fc < 0 || fc >= L.cells.length) return null;
    if (ctx.held >= 0) {
      const res = C.act(L, st.pos, st.lever, { t: 'put', s: ctx.held, c: fc }, pc);
      return res ? { t: 'put', c: fc, res, label: 'Set down' } : null;
    }
    // A tool on anything but a bed works the ivy: a can grows a tip onto this tile, the hoe cuts a tip back.
    const toolCol = it && it.kind === 'tool' ? L.tools[it.ref].col : -1;
    const ivyWork = () => {
      if (toolCol < 0 || L.bedAt[fc] >= 0 || L.roomOf[fc] < 0) return null;
      const res = C.act(L, st.pos, st.lever, { t: 'tool', c: fc, col: toolCol }, pc);
      return res ? { t: 'tool', col: toolCol, res, c: fc, label: toolCol ? 'Water' : 'Hoe' } : null;
    };
    const s = C.occupant(st.pos, fc);
    if (s >= 0) {
      const grow = ivyWork();
      if (grow) return grow;
      if (C.wrapper(L, st.pos, s)) return { t: 'held', s, c: fc, label: 'Wrapped' };
      const mech = L.statues[s].mech;
      if (mech === 'carry') return { t: 'pick', s, c: fc, label: 'Pick up' };
      const res = C.act(L, st.pos, st.lever, { t: 'move', s, d: ctx.face }, pc);
      return { t: res ? 'move' : 'stuck', s, res, c: fc, label: C.MECH[mech].verb };
    }
    if (gateShut(fc)) {
      const g = L.gateAt[fc];
      if (g.kind === 'key') return it && it.kind === 'key' && it.ref === g.key ? { t: 'unlock', g, c: fc, label: 'Unlock' } : { t: 'locked', g, c: fc, label: 'Locked' };
      return { t: 'barred', g, c: fc, label: 'Barred' };
    }
    if (L.bedAt[fc] >= 0) {
      if (!it || it.kind !== 'tool') return { t: 'bed', c: fc, label: 'Flowerbed' };
      const col = L.tools[it.ref].col;
      const res = C.act(L, st.pos, st.lever, { t: 'tool', c: fc, col }, pc);
      return { t: res ? 'tool' : 'toolno', col, res, c: fc, label: col ? 'Water' : 'Hoe' };
    }
    const grow = ivyWork();
    if (grow) return grow;
    const f = L.fixtureAt[fc];
    if (!f) return it && it.kind === 'shears' && canCut(fc) ? { t: 'cut', c: fc, label: 'Cut' } : null;
    const a = { t: f.type, f, c: fc, label: { sign: 'Read', plaque: 'Read', lever: 'Pull', bell: 'Ring', winch: 'Crank', spin: 'Turn', oracle: 'Ask' }[f.type] };
    if (f.type === 'winch' || f.type === 'spin') a.res = C.act(L, st.pos, st.lever, { t: f.type, room: f.room, i: f.i }, pc);
    else if (f.type === 'lever' && f.kind === 'pillar') a.res = C.act(L, st.pos, st.lever, { t: 'lever', room: f.room });
    return a;
  }

  function animate(dur, fn, done) { anims.push({ t: 0, dur, fn, done }); }

  // ---------- what a thing does when it is used ----------
  // A show that changes nothing in the garden. If the garden is redrawn half way, it is put away at once.
  // Most shows play on while the gardener does the next thing. One that moves a statue about holds
  // the garden still until it is over (hold), so that the statue is not moved from under it.
  function show(dur, fn, done, hold) { anims.push({ t: 0, dur, fn, done, fx: true, hold: !!hold }); }
  const busy = () => anims.some((a) => !a.fx || a.hold);
  // Every show leaves its name here, newest last, so that a test can ask what was shown.
  const shown = [];
  const note = (k) => { shown.push(k); if (shown.length > 60) shown.shift(); };
  let heldDip = 0, slotTaught = false;
  const BAD_HEX = 0xff5a4a, HINT_HEX = 0xffffff, DUST_HEX = 0xd8ccb0, WATER_HEX = 0x6fc3ff, SOIL_HEX = 0x5d4126;
  // A block of light over one tile that blinks and fades: this is the thing in the way.
  function flashCell(c, hex, tall) {
    const top = topOf(c), h = tall ? Math.max(1, top + 0.15) : 0.07;
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.96, h, 0.96), new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0, depthWrite: false }));
    m.position.set(cellX(c), tall ? h / 2 : top + 0.07, cellY(c)); m.renderOrder = 15;
    world.add(m);
    show(0.5, (k) => { m.material.opacity = 0.6 * (1 - k) * (0.55 + 0.45 * Math.cos(k * Math.PI * 4)); }, () => { world.remove(m); m.geometry.dispose(); m.material.dispose(); });
  }
  const wiggle = (mesh) => { const bx = mesh.position.x; show(0.22, (k) => { mesh.position.x = bx + Math.sin(k * Math.PI * 4) * 0.04; }, () => { mesh.position.x = bx; }, true); };
  const hop = (mesh) => show(0.32, (k) => { mesh.position.y = Math.sin(k * Math.PI) * 0.28; }, () => { mesh.position.y = 0; }, true);
  const squeeze = (mesh) => show(0.4, (k) => { const s = 1 - Math.sin(k * Math.PI) * 0.1 * (0.6 + 0.4 * Math.cos(k * Math.PI * 6)); mesh.scale.set(s, 1, s); }, () => { mesh.scale.set(1, 1, 1); }, true);
  // Small things flung about: water drops, dust, clods of soil, leaves, a picture that floats up.
  function drops(c, off) {
    for (let i = 0; i < 9; i++) spawn('ball', WATER_HEX, cellX(c) + rnd(-0.3, 0.3), rnd(0.9, 1.4), cellY(c) + rnd(-0.3, 0.3), off ? rnd(-1.6, 1.6) : 0, off ? 1.2 : 0, off ? rnd(-1.6, 1.6) : 0, rnd(0.04, 0.07), off ? 0.7 : 0.5, 9);
  }
  function dust(c, n) {
    for (let i = 0; i < (n || 6); i++) spawn('ball', DUST_HEX, cellX(c) + rnd(-0.3, 0.3), topOf(c) + rnd(0.05, 0.2), cellY(c) + rnd(-0.3, 0.3), rnd(-0.4, 0.4), rnd(0.4, 0.9), rnd(-0.4, 0.4), rnd(0.07, 0.13), rnd(0.45, 0.7), 0);
  }
  function chips(c, hex, n, y) {
    for (let i = 0; i < n; i++) spawn('chip', hex, cellX(c) + rnd(-0.3, 0.3), (y || 0.15) + rnd(0, 0.3), cellY(c) + rnd(-0.3, 0.3), rnd(-1.4, 1.4), rnd(1.6, 3.2), rnd(-1.4, 1.4), rnd(0.06, 0.1), rnd(0.6, 0.9), 8);
  }
  const floatIcon = (icon, x, y, z) => spawn('emoji', icon, x, y, z, 0, 0.35, 0, 0.5, 1.2, 0);
  // A picture or a spark that flies in an arc from one place to another.
  function arc(obj, from, to, dur, lift, shrink) {
    world.add(obj);
    const s0 = obj.scale.x;
    show(dur, (k) => {
      obj.position.set(from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k + Math.sin(k * Math.PI) * lift, from[2] + (to[2] - from[2]) * k);
      if (shrink) { const s = s0 * (1 - 0.6 * k * k); obj.scale.set(s, s, obj.isSprite ? 1 : s); }
    }, () => { world.remove(obj); });
  }
  const iconOf = (i) => { const it = items[i]; return it.kind === 'key' ? '🔑' : it.kind === 'tool' ? (L.tools[it.ref].col ? '💧' : '⛏️') : it.kind === 'shears' ? '✂️' : TOYS[toyKind].icon; };
  const hand = () => [pl.x, 1.5, pl.z], ground = (c) => [cellX(c), 0.4, cellY(c)];
  function spark(from, to, hex) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), new THREE.MeshBasicMaterial({ color: hex, depthTest: false }));
    m.renderOrder = 20;
    arc(m, from, to, Math.min(1.4, 0.5 + Math.hypot(to[0] - from[0], to[2] - from[2]) * 0.05), 1.6, false);
  }
  // The bell swings on its hook; a ring of light runs out over the plot it has put back.
  function swingBell(f, big) {
    const b = fixtureMesh[f.id].userData.bell;
    if (b) show(big ? 0.9 : 0.35, (k) => { b.rotation.z = 0.12 + Math.sin(k * Math.PI * (big ? 4 : 2)) * (big ? 0.5 : 0.16) * (1 - k); }, () => { b.rotation.z = 0.12; });
  }
  function ringLight(r) {
    const room = L.rooms[r], W = L.W, a = room.y0 * W + room.x0, b = (room.y0 + room.h - 1) * W + room.x0 + room.w - 1;
    const m = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 56), new THREE.MeshBasicMaterial({ color: 0xfff0a8, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
    m.rotation.x = -Math.PI / 2; m.position.set((cellX(a) + cellX(b)) / 2, 0.14, (cellY(a) + cellY(b)) / 2); m.renderOrder = 15;
    world.add(m);
    const far = Math.hypot(room.w, room.h) / 2 + 0.6;
    show(0.8, (k) => { const s = 0.3 + (far - 0.3) * k * (2 - k); m.scale.set(s, s, 1); m.material.opacity = 0.85 * (1 - k * k); }, () => { world.remove(m); m.geometry.dispose(); m.material.dispose(); });
  }
  // The slot swells twice: hold it down to put the thing down.
  function nudgeSlot() {
    const el = $('belt');
    el.classList.remove('nudge'); void el.offsetWidth; el.classList.add('nudge');
    setTimeout(() => el.classList.remove('nudge'), 1400);
  }
  const bedAtCell = (c) => bedMesh.find((bm) => bm.b.c === c);
  // A winch or a turntable wheel goes round once when it works. When it cannot, it jerks and springs back.
  function turnWheel(f, works) {
    const g = fixtureMesh[f.id], w = g && g.userData.turn;
    if (!w) return;
    const ax = g.userData.axis, dir = ax === 'y' ? -1 : 1;
    const ease = (k) => k * k * (3 - 2 * k);
    if (works) show(0.7, (k) => { w.rotation[ax] = dir * ease(k) * Math.PI * 2; }, () => { w.rotation[ax] = 0; });
    else show(0.3, (k) => { w.rotation[ax] = dir * Math.sin(k * Math.PI) * Math.sin(k * Math.PI * 3) * 0.3; }, () => { w.rotation[ax] = 0; });
  }
  // A shut gate rattles in its posts when someone tries it.
  function rattleGate(gt) {
    const inner = gateMesh[gt.id].userData.inner;
    show(0.34, (k) => {
      const s = Math.sin(k * Math.PI * 7) * (1 - k);
      inner.position.x = s * 0.035; inner.position.z = -s * 0.035; inner.rotation.y = s * 0.05;
    }, () => { inner.position.x = inner.position.z = 0; inner.rotation.y = 0; });
  }
  // The crystal answers in shooting stars, one for each statue of its plot: bright green for a statue
  // that stands in its final place, grey for one that does not. Which star is whose it does not say.
  const STAR_HEX = { done: 0x3ff07a, todo: 0x7f868d };
  let lastStars = null;
  function shootStars(f, done, total) {
    const g = fixtureMesh[f.id], grp = new THREE.Group(), stars = [];
    grp.position.copy(g.position); grp.position.y += 0.42;
    world.add(grp);
    const turn = (f.cell % 7) * 0.9;
    for (let i = 0; i < total; i++) {
      // Green stars are dealt evenly round the ring, so that neither colour bunches up.
      const lit = Math.floor((i + 1) * done / total) > Math.floor(i * done / total), m = new THREE.MeshBasicMaterial({ color: lit ? STAR_HEX.done : STAR_HEX.todo, transparent: true, depthTest: false });
      const parts = [0.17, 0.135, 0.105, 0.08, 0.055, 0.035].map((r, j) => {
        const b = new THREE.Mesh(new THREE.SphereGeometry(r, 10, 8), m);
        b.visible = false; b.renderOrder = 20; b.userData.head = !j; grp.add(b); return b;
      });
      stars.push({ m, parts, a: turn + i / total * Math.PI * 2, wait: (i / total) * 0.35, lit });
    }
    lastStars = { done, total, n: stars.length, group: grp };
    const at = (s, k, p) => { p.set(Math.cos(s.a) * 1.7 * k, 0.1 + 2.3 * k - 1.6 * k * k, Math.sin(s.a) * 1.7 * k); };
    show(1.8, (k) => {
      for (const s of stars) {
        const u = Math.min(1, Math.max(0, (k * 1.8 - s.wait) / 1.35));
        s.m.opacity = u >= 1 ? 0 : 1 - u * u * u * u;
        s.parts.forEach((b, j) => { const uj = u - j * 0.05; b.visible = u > 0 && u < 1 && uj > 0; if (b.visible) at(s, uj, b.position); });
      }
    }, () => { world.remove(grp); stars.forEach((s) => { s.m.dispose(); s.parts.forEach((b) => b.geometry.dispose()); }); });
  }

  function readSign(f) {
    signNear.f = f; signNear.done = true;
    readSigns.add(f.id);
    const c = L.clues[f.clue];
    refresh();
    // Whether the clue holds right now is a small mark in the corner of the card, not a sentence.
    showDialog('', '<p class="clue marked">' + trail(c.text) + '</p><span class="mark ' + (truths[f.clue] ? 'yes' : 'no') + '" role="img" aria-label="' +
      (truths[f.clue] ? 'True right now' : 'Not true yet') + '">' + (truths[f.clue] ? '✓' : '✗') + '</span>', null, true);
  }
  // A sign opens by itself for a gardener who stands beside it for a second and a half.
  // One they have read before waits until they stand still, so it does not get in the way of work.
  const signNear = { f: null, t: 0, done: false };
  function signIcon(f, k) { const sp = fixtureMesh[f.id].userData.icon, b = (f.stone ? 0.46 : 0.5) * k; sp.scale.set(b, b, 1); }
  function watchSigns(dt, moving) {
    const pc = playerCell();
    let f = null;
    for (const d of [pl.face, 0, 1, 2, 3]) {
      const q = L.fixtureAt[pc + C.dirStep(L, d)];
      if (q && q.type === 'sign') { f = q; break; }
    }
    if (f !== signNear.f) {
      if (signNear.f) signIcon(signNear.f, 1);
      signNear.f = f; signNear.t = 0; signNear.done = false;
      return;
    }
    if (!f || signNear.done) return;
    if (!moving || !readSigns.has(f.id)) signNear.t += dt;
    signIcon(f, 1 + 0.45 * Math.min(1, signNear.t / 1.5));
    if (signNear.t >= 1.5) { signIcon(f, 1); readSign(f); }
  }

  function interact() {
    if (!L || $('veil').hidden === false) return;
    if (!$('dialog').hidden) { closeDialog(); return; }
    if (!$('notes').hidden) { $('notes').hidden = true; return; }
    if (won || busy() || net.pending) return;
    const ctx = myCtx(), a = probe(ctx);
    if (!a) { if (st.held >= 0) { note('noroom'); const fc = ctx.pc + C.dirStep(L, ctx.face); if (fc >= 0 && fc < L.cells.length) flashCell(fc, BAD_HEX, false); show(0.3, (k) => { heldDip = Math.sin(k * Math.PI) * 0.4; }, () => { heldDip = 0; }); } else if (ctx.item >= 0 && items[ctx.item].kind === 'toy') useToy(); return; }
    // Things that only concern this gardener: reading, asking, and moves that cannot happen.
    // None of them says a word: each one shows what happened, or what stands in the way.
    if (a.t === 'stuck') {
      note('stuck');
      wiggle(statueMesh[a.s]);
      const fc = st.pos[a.s] + C.dirStep(L, ctx.face);
      if (fc >= 0 && fc < L.cells.length) flashCell(fc, HINT_HEX, true);
    } else if (a.t === 'locked' || a.t === 'barred') {
      rattleGate(a.g);
    } else if (a.t === 'sign') {
      readSign(a.f);
    } else if (a.t === 'plaque') {
      // The lectern gives the plot's name and nothing more. The rest is for the gardener to find out.
      showDialog(L.rooms[a.f.room].name + ' Garden', '', null, true);
    } else if (a.t === 'oracle') {
      const S = L.rooms[a.f.room].statues, k = S.filter((q) => st.pos[q] === L.target[q]).length;
      shootStars(a.f, k, S.length);
    } else if (a.t === 'held') {
      note('held');
      squeeze(statueMesh[a.s]);
      chips(st.pos[a.s], IVY_HEX[C.wrapper(L, st.pos, a.s).name], 7, 0.5);
      if (L.toolCols.includes(0)) floatIcon('⛏️', cellX(st.pos[a.s]), 1.5, cellY(st.pos[a.s]));
    } else if (a.t === 'toolno') {
      const s = C.occupant(st.pos, a.c), bm = bedAtCell(a.c);
      if (s >= 0) { note('bed-statue'); wiggle(statueMesh[s]); }
      else if (!a.col) { note('bed-bare'); dust(a.c, 5); }
      else {
        note('bed-full'); drops(a.c, true);
        const g = bm && bm.patches[st.pos[bm.b.slot]];
        if (g) show(0.45, (k) => { g.rotation.z = Math.sin(k * Math.PI * 6) * 0.07 * (1 - k); }, () => { g.rotation.z = 0; });
      }
    } else if (a.t === 'bed') {
      note('bed-notool');
      floatIcon('💧', cellX(a.c) - 0.22, 0.9, cellY(a.c)); floatIcon('⛏️', cellX(a.c) + 0.22, 0.9, cellY(a.c));
    } else if ((a.t === 'winch' || a.t === 'spin') && !a.res) {
      note(a.t + '-no');
      turnWheel(a.f, false);
      if (a.t === 'spin') {
        const room = L.rooms[a.f.room], cells = room.spin.cells, posts = cells.filter((c) => room.pillars.some((p) => p.c === c));
        const empty = cells.every((c) => C.occupant(st.pos, c) < 0);
        for (const c of (empty || !posts.length ? cells : posts)) flashCell(c, HINT_HEX, !empty && posts.length > 0);
      }
    } else if (a.t === 'lever' && a.f.kind === 'pillar' && !a.res) {
      note('lever-no');
      const lv = leverMesh.find((x) => x.f === a.f), room = L.rooms[a.f.room];
      if (lv) lv.g.userData.arm.rotation.z += st.lever[a.f.room] ? 0.55 : -0.55;     // it strains; the frame loop springs it back
      for (const p of room.pillars) { const s = C.occupant(st.pos, p.c); if (s >= 0) hop(statueMesh[s]); }
    } else {
      // Everything else changes the garden. A guest asks the host to do it.
      if (a.t === 'winch' || a.t === 'spin') turnWheel(a.f, true);
      if (a.t === 'unlock') {
        note('unlock');
        const key = sprite('🔑', 0.5);
        arc(key, hand(), [cellX(a.g.c), 0.6, cellY(a.g.c)], 0.35, 0.5, true);
        chips(a.g.c, 0xf2c84b, 6, 0.5);
      } else if (a.t === 'lever' && a.f.kind === 'gate') {
        note('lever-gate');
        const from = [cellX(a.f.cell), topOf(a.f.cell) + 0.8, cellY(a.f.cell)];
        for (const g of L.gates) if (g.kind === 'lever' && g.lever === a.f.lever) spark(from, [cellX(g.c), 0.8, cellY(g.c)], LEVER_HEX[a.f.lever]);
      } else if (a.t === 'lever') {
        note('lever-pillar');
        for (const p of L.rooms[a.f.room].pillars) dust(p.c, 6);
      } else if (a.t === 'tool' && L.bedAt[a.c] < 0) {
        const s = C.occupant(st.pos, a.c), iv = L.rooms[L.roomOf[a.c]].ivies.find((x) => C.ivyPath(L, x, a.res.pos[x.slot]).includes(a.c) || C.ivyPath(L, x, st.pos[x.slot]).includes(a.c));
        const hex = iv ? IVY_HEX[iv.name] : 0x4f9a4a;
        if (a.col) { note('ivy-grow'); drops(a.c, false); chips(a.c, hex, 5, 0.1); }
        else { note('ivy-cut'); chips(a.c, hex, 12, 0.2); if (s >= 0) hop(statueMesh[s]); }
      } else if (a.t === 'tool') {
        const v = a.res.pos[L.bedAt[a.c]], bm = bedAtCell(a.c);
        if (a.col) {
          note('bed-water'); drops(a.c, false);
          const g = bm && bm.patches[v];
          if (g) show(0.45, (k) => { const e = 1 - Math.pow(1 - k, 3); g.scale.y = 0.35 + 0.65 * e + Math.sin(k * Math.PI) * 0.22; }, () => { g.scale.y = 1; });
        } else { note('bed-hoe'); chips(a.c, SOIL_HEX, 10, 0.1); }
      } else if (a.t === 'bell') {
        if (net.role !== 'guest' && !roomUndo[a.f.room].length) { note('bell-empty'); swingBell(a.f, false); return; }
        note('bell'); swingBell(a.f, true); ringLight(a.f.room);
      } else if (a.t === 'cut') {
        note('cut');
        floatIcon('✂️', cellX(a.c), hedgeH + 0.3, cellY(a.c));
      } else if (a.t === 'take') {
        note(ctx.item >= 0 ? 'swap' : 'take');
        arc(sprite(iconOf(a.i), 0.5), ground(a.c), hand(), 0.32, 0.7, true);
        if (ctx.item >= 0) arc(sprite(iconOf(ctx.item), 0.5), hand(), ground(a.c), 0.32, 0.7, false);
        if (!slotTaught) { slotTaught = true; setTimeout(nudgeSlot, 350); }
      }
      if (net.role === 'guest') { sendReq({ k: 'act', pc: ctx.pc, f: ctx.face }); return; }
      pushUndo(a);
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
      if (mine && a.t !== 'spin') apply(a.res, a.t === 'move' ? a.s : -1);
      else { const old = st.pos; st.pos = a.res.pos; st.lever = a.res.lever; moves++; tween(old); refresh(); }
    } else if (a.t === 'pick') {
      st.pos[a.s] = -1; setHeld(a.s);
      refresh();
    } else if (a.t === 'put') {
      const q = ctx.held;
      setHeld(-1); st.pos = a.res.pos; st.lever = a.res.lever; moves++;
      statueMesh[q].position.set(cellX(st.pos[q]), 0, cellY(st.pos[q]));
      refresh();
    } else if (a.t === 'cut') {
      if (ctx.item < 0 || items[ctx.item].kind !== 'shears' || !canCut(a.c)) return;
      st.iloc = st.iloc.slice(); st.iloc[ctx.item] = -1; delete st.ihold[ctx.item];
      applyCut(a.c);
    } else if (a.t === 'take') {
      if (st.iloc[a.i] !== a.c) return;
      const had = ctx.item;
      st.iloc = st.iloc.slice();
      st.iloc[a.i] = -2; st.ihold[a.i] = ctx.key;
      if (had >= 0) { st.iloc[had] = a.c; delete st.ihold[had]; }     // the old one is left where the new one lay
      refresh();
    } else if (a.t === 'drop') {
      if (ctx.item < 0 || !canLie(a.c) || itemAt(a.c) >= 0) return;
      st.iloc = st.iloc.slice();
      st.iloc[ctx.item] = a.c; delete st.ihold[ctx.item];
      refresh();
    } else if (a.t === 'unlock') {
      if (ctx.item >= 0) { st.iloc = st.iloc.slice(); st.iloc[ctx.item] = -1; delete st.ihold[ctx.item]; }   // the key stays in the lock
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
      const r = a.f.room, room = L.rooms[r], q = roomUndo[r].pop();
      if (!q) return;
      st.pos = st.pos.slice(); st.lever = st.lever.slice();
      room.slots.forEach((slot, i) => {
        if (q.pos[i] < 0) return;             // carried at the time: leave it where it is now
        if (slot < L.statues.length) { delete st.carry[slot]; if (st.held === slot) st.held = -1; }
        st.pos[slot] = q.pos[i];
      });
      st.lever[r] = q.lever;
      unstick();
      syncMeshes();
    }
  }

  // Slide every statue that changed tile from where it was in `old` to where it is now.
  function tween(old) {
    const list = [], arcs = [];
    L.statues.forEach((_, q) => {
      const from = old[q], to = st.pos[q];
      if (!(to >= 0)) return;
      const sp = L.rooms[L.statues[q].room].spin;
      if (from >= 0 && from !== to && sp && sp.cells.includes(from) && sp.cells.includes(to)) arcs.push({ mesh: statueMesh[q], sp, fx: cellX(from), fz: cellY(from), tx: cellX(to), tz: cellY(to) });
      else if (from >= 0 && from !== to) list.push([statueMesh[q], cellX(from), cellY(from), cellX(to), cellY(to)]);
      else statueMesh[q].position.set(cellX(to), 0, cellY(to));
    });
    if (list.length) animate(0.2, (k) => {
      const e = k * (2 - k);
      for (const m of list) m[0].position.set(m[1] + (m[3] - m[1]) * e, 0, m[2] + (m[4] - m[2]) * e);
    });
    if (arcs.length) {
      // Statues on a turntable ride round with it. The first one tells which way it turned.
      const tables = new Map();
      for (const a of arcs) {
        const cx = cellX(a.sp.cells[0]) + 0.5, cz = cellY(a.sp.cells[0]) + 0.5;
        a.cx = cx; a.cz = cz; a.dx = a.fx - cx; a.dz = a.fz - cz;
        if (!tables.has(a.sp)) tables.set(a.sp, Math.abs(cx - a.dz - a.tx) + Math.abs(cz + a.dx - a.tz) < 0.01 ? 1 : -1);
        a.dir = tables.get(a.sp);
      }
      const start = new Map();
      tables.forEach((dir, sp) => { const t = spinMesh.get(sp); if (t) start.set(sp, t.rotation.y); });
      animate(0.55, (k) => {
        const e = k * k * (3 - 2 * k);
        tables.forEach((dir, sp) => { const t = spinMesh.get(sp); if (t) t.rotation.y = start.get(sp) - dir * e * Math.PI / 2; });
        for (const a of arcs) {
          const ang = a.dir * e * Math.PI / 2, c = Math.cos(ang), sn = Math.sin(ang);
          a.mesh.position.set(a.cx + a.dx * c - a.dz * sn, 0, a.cz + a.dx * sn + a.dz * c);
        }
      }, () => { for (const a of arcs) a.mesh.position.set(a.tx, 0, a.tz); });
    }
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

  // A stand-in for the platform room with the calls the game uses: presence(patch) and onPeers(fn).
  // Star shaped: guests send their presence to the host, the host sends everyone the table of presences.
  //
  // It mends itself. Each page keeps its peer name for the life of the tab (sessionStorage), so a host
  // that reloads takes back the same name and its invite link still works, and a guest who comes back
  // is the same gardener to the host. A guest pings the host every 2 s and the host answers each ping
  // at once; a link that is quiet for 8 s is dropped and made again. The broker link (which new links
  // need) is retried as long as the page is open. Nothing is given up while the page is open: the game
  // decides when a lost host has been gone too long.
  //
  // room.linked is false while a guest has no working link to the host. room.left(peer) is true once a
  // peer said goodbye on purpose, so the host can let go of their things at once.
  const PING_MS = 2000, QUIET_MS = 8000, HOST_QUIET_MS = 20000;
  function sessionId(key) {
    let id = '';
    try { id = sessionStorage.getItem(key) || ''; } catch (e) { /* storage may be blocked */ }
    if (!/^rg[a-z0-9]{12,30}$/.test(id)) {
      id = 'rg';
      while (id.length < 22) id += Math.random().toString(36).slice(2);
      id = id.slice(0, 22);
      try { sessionStorage.setItem(key, id); } catch (e) { /* storage may be blocked */ }
    }
    return id;
  }
  function webRoom(hostId) {
    return new Promise((resolve, reject) => {
      if (typeof window.Peer !== 'function') { reject(new Error('no peer library')); return; }
      const hosting = !hostId, idKey = hosting ? 'rg.hostId' : 'rg.guestId';
      const mine = {}, table = {}, conns = new Map(), dirtyIds = new Set(), left = new Set();
      let myId = sessionId(idKey), peer = null, up = null, upAt = 0, upHeard = 0, upSent = 0;
      let handler = null, errFn = null, timer = 0, dead = false, ready = false, idTries = 0;
      let nextTry = 0, backoff = 500, linked = false, lastFail = '';
      const now = () => performance.now();
      const emit = () => {
        if (!handler || dead) return;
        handler({ peers: Object.keys(table).map((id) => ({ peer: id, sameTab: id === myId, isMe: id === myId, presence: table[id] })) });
      };
      const send = (c, msg) => { if (c && c.open) { try { c.send(msg); c.rgSent = now(); } catch (e) { /* the link is closing */ } } };
      // Host: send each guest the presences that changed since last time. Guest: send mine to the host.
      const flush = () => {
        timer = 0;
        if (dead) return;
        if (dirtyIds.has(myId)) table[myId] = Object.assign({}, mine);
        if (hosting && dirtyIds.size) {
          const set = {}, del = [];
          dirtyIds.forEach((id) => { if (table[id]) set[id] = table[id]; else del.push(id); });
          conns.forEach((c, id) => {
            if (!c.rgFull) return;
            const s = {};
            let any = del.length > 0;
            for (const k of Object.keys(set)) if (k !== id) { s[k] = set[k]; any = true; }
            if (any) send(c, { t: 'd', set: s, del });
          });
        } else if (!hosting && dirtyIds.has(myId) && up && up.open) { send(up, { t: 'p', presence: mine }); upSent = now(); }
        dirtyIds.clear();
        emit();
      };
      const touch = (id) => { dirtyIds.add(id || myId); if (!timer) timer = setTimeout(flush, 80); };
      const giveUp = (message) => {
        if (dead) return;
        dead = true;
        clearInterval(beat);
        try { if (peer) peer.destroy(); } catch (e) { /* already gone */ }
        if (!ready) reject(new Error(message)); else if (errFn) errFn({ code: 'upstream_error', message });
      };

      // --- the broker ---
      function newPeer() {
        if (dead) return;
        const p = new window.Peer(myId);
        peer = p;
        p.on('open', (id) => {
          if (p !== peer) return;
          myId = id; idTries = 0; backoff = 500; nextTry = 0;
          if (!table[myId]) table[myId] = Object.assign({}, mine);
          if (hosting && !ready) { ready = true; resolve(room); }
          tick();
        });
        p.on('connection', (c) => { if (p === peer) accept(c); });
        p.on('disconnected', () => { if (p === peer && !dead) nextTry = Math.min(nextTry, now() + 500); });
        p.on('close', () => { if (p === peer && !dead) setTimeout(() => { if (p === peer && !dead) newPeer(); }, 1000); });
        p.on('error', (e) => {
          if (p !== peer || dead) return;
          const type = (e && e.type) || 'error';
          lastFail = type;
          if (type === 'browser-incompatible') { giveUp(type); return; }
          if (type === 'unavailable-id') {
            // Usually this page's own name, still held for a while after a reload. Wait for it; in the end take a new one.
            idTries++;
            if (idTries > (hosting ? 40 : 6)) {
              try { sessionStorage.removeItem(idKey); } catch (err) { /* storage may be blocked */ }
              const old = myId;
              myId = sessionId(idKey);
              delete table[old];
            }
            try { p.destroy(); } catch (err) { /* already gone */ }
            peer = null;
            setTimeout(newPeer, 2000);
            return;
          }
          if (type === 'peer-unavailable' && !hosting) { dropUp(); }
          // Anything else (network, server, socket) is mended by tick().
        });
      }

      // --- host side ---
      function accept(c) {
        const old = conns.get(c.peer);
        if (!old && conns.size >= 7) { try { c.close(); } catch (e) { /* nothing to close */ } return; }
        if (old && old !== c) { try { old.close(); } catch (e) { /* already closed */ } }
        conns.set(c.peer, c);
        left.delete(c.peer);
        c.rgHeard = now(); c.rgSent = now();
        const drop = () => {
          if (conns.get(c.peer) !== c) return;
          conns.delete(c.peer); delete table[c.peer]; touch(c.peer);
        };
        c.on('open', () => {
          if (conns.get(c.peer) !== c) return;
          table[myId] = Object.assign({}, mine);
          c.rgFull = true; c.rgHeard = now();
          send(c, { t: 's', peers: table });
        });
        c.on('data', (d) => {
          if (conns.get(c.peer) !== c || !d) return;
          c.rgHeard = now();
          if (d.t === 'k') send(c, { t: 'k' });
          else if (d.t === 'p' && d.presence && typeof d.presence === 'object') { table[c.peer] = d.presence; touch(c.peer); }
          else if (d.t === 'bye') { left.add(c.peer); drop(); try { c.close(); } catch (e) { /* already closed */ } }
        });
        c.on('close', drop);
        c.on('error', drop);
      }

      // --- guest side ---
      function link() {
        dropUp(true);
        const c = peer.connect(hostId, { reliable: true, serialization: 'json' });
        up = c; upAt = now(); upHeard = now(); upSent = now();
        c.on('open', () => {
          if (up !== c) return;
          upHeard = now();
          send(c, { t: 'p', presence: mine }); upSent = now();
        });
        c.on('data', (d) => {
          if (up !== c || !d) return;
          upHeard = now();
          if (d.t === 's' && d.peers && typeof d.peers === 'object') {
            for (const k of Object.keys(table)) delete table[k];
            for (const id of Object.keys(d.peers).slice(0, 12)) if (d.peers[id] && typeof d.peers[id] === 'object') table[id] = d.peers[id];
            setLinked(true);
          } else if (d.t === 'd' && linked) {
            if (d.set && typeof d.set === 'object') for (const id of Object.keys(d.set).slice(0, 12)) if (d.set[id] && typeof d.set[id] === 'object' && id !== myId) table[id] = d.set[id];
            if (Array.isArray(d.del)) for (const id of d.del.slice(0, 12)) if (id !== myId && typeof id === 'string') delete table[id];
          } else if (d.t === 'bye') { left.add(hostId); delete table[hostId]; dropUp(); }
          else return;
          table[myId] = Object.assign({}, mine);
          emit();
        });
        c.on('close', () => { if (up === c) dropUp(); });
        c.on('error', () => { if (up === c) dropUp(); });
      }
      function dropUp(quiet) {
        const c = up;
        up = null;
        if (c) { try { c.close(); } catch (e) { /* already closed */ } }
        if (!quiet) { setLinked(false); nextTry = Math.max(nextTry, now() + backoff); backoff = Math.min(5000, backoff * 2); }
      }
      function setLinked(v) {
        if (linked === v) return;
        linked = v;
        if (v) { backoff = 500; if (!ready) { ready = true; resolve(room); } }
        emit();
      }

      // Runs every second, and at once when the page comes back to the front or online.
      function tick() {
        if (dead) return;
        const t = now();
        if (!peer) return;                       // a new one is on its way
        if (peer.destroyed) { peer = null; newPeer(); return; }
        if (peer.disconnected) {
          if (t >= nextTry) { nextTry = t + backoff; backoff = Math.min(5000, backoff * 2); try { peer.reconnect(); } catch (e) { /* tried again later */ } }
          if (hosting) return;
        }
        if (hosting) {
          conns.forEach((c) => { if (c.open && t - c.rgHeard > HOST_QUIET_MS) { try { c.close(); } catch (e) { /* already closed */ } } });
          return;
        }
        if (up && up.open) {
          if (t - upHeard > QUIET_MS) { dropUp(); return; }
          if (t - upSent > PING_MS) { send(up, { t: 'k' }); upSent = t; }
        } else if (up && t - upAt > 6000) dropUp();
        else if (!up && !peer.disconnected && peer.open && t >= nextTry) link();
      }
      const beat = setInterval(tick, 1000);
      const kick = () => { if (document.visibilityState !== 'hidden') { nextTry = 0; backoff = 500; tick(); } };
      document.addEventListener('visibilitychange', kick);
      window.addEventListener('online', kick);

      const room = {
        get id() { return myId; },
        get linked() { return hosting || linked; },
        left(id) { return left.has(id); },
        presence(patch) {
          for (const k of Object.keys(patch)) { if (patch[k] === null) delete mine[k]; else mine[k] = patch[k]; }
          touch();
          return Promise.resolve();
        },
        onPeers(fn, onErr) { handler = fn; errFn = onErr || null; touch(); return () => { handler = null; }; },
        // Leaving on purpose: send what is pending and say goodbye, then hang up.
        close() {
          if (dead) return;
          clearTimeout(timer); flush();
          if (hosting) conns.forEach((c) => send(c, { t: 'bye' })); else send(up, { t: 'bye' });
          dead = true;
          clearInterval(beat);
          document.removeEventListener('visibilitychange', kick);
          window.removeEventListener('online', kick);
          const p = peer;
          setTimeout(() => { try { if (p) p.destroy(); } catch (e) { /* already gone */ } }, 300);
        },
      };
      newPeer();
      // The first link has a while to work; after that the room mends itself.
      setTimeout(() => { if (!ready) giveUp(lastFail || (hosting ? 'timeout' : 'no direct connection')); }, hosting ? 90000 : 15000);
    });
  }
  function roomLost() { const was = net.role; net.room = null; if (was !== 'solo') leaveGame('The link to the other gardeners was lost.'); }
  function useRoom(room) { net.room = room; if (room.id) net.me = room.id; room.onPeers(onPeers, roomLost); }
  // The host is always the first colour and hands every guest another, so all screens agree.
  function colorOf(peer) {
    if (peer === (net.role === 'host' ? net.me : net.host)) return 0;
    if (net.colors[peer]) return net.colors[peer];
    let h = 0;
    for (let i = 0; i < peer.length; i++) h = (h * 31 + peer.charCodeAt(i)) >>> 0;
    return 1 + h % 7;
  }
  const myColor = () => (net.role === 'guest' && net.me ? colorOf(net.me) : 0);
  const CHANGES = { move: 1, pick: 1, put: 1, unlock: 1, lever: 1, winch: 1, spin: 1, bell: 1, tool: 1, take: 1, cut: 1 };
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
    net.status = net.role === 'host' ? 'Hosting · ' + n + (n === 1 ? ' gardener' : ' gardeners')
      : net.role === 'guest' ? (net.linkLost ? 'Shared garden · reconnecting to the host…' : 'Shared garden · ' + n + ' gardeners') : '';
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
      seed: L.id, p: L.plots, pos: Array.from(st.pos, (v) => (v === undefined ? null : v)), lv: st.lever, il: st.iloc, ih: Object.keys(st.ihold).map((k) => [Number(k), st.ihold[k]]),
      o: st.opened, b: st.bits, r: Array.from(readSigns), m: moves, c: Object.keys(st.carry).map((k) => [Number(k), st.carry[k]]), hh: st.held, cu: st.cut, cl: net.colors, ak: net.acks,
    };
    const js = JSON.stringify(g);
    if (js === net.lastJson) return;
    net.lastJson = js; g.q = ++net.seq;
    say({ h: 1, j: null, rq: null, rd: null, g });
    if (WEB) session.set('rg.hosting', { seed: L.id, p: L.plots, g });
  }
  function hostGame(quiet) {
    if (WEB && !net.room) {
      if (net.opening) return;
      net.opening = true;
      toast(quiet ? 'Opening your room again…' : 'Opening a room…');
      webRoom('').then((room) => { net.opening = false; useRoom(room); hostGame(quiet); })
        .catch(() => { net.opening = false; session.set('rg.hosting', null); toast('Could not open a room. Check your connection and try again.'); });
      return;
    }
    if (!net.room || !net.me) { toast('Playing together is not available in this view.'); return; }
    if (net.role === 'guest') return;
    if (net.role !== 'host') { net.role = 'host'; net.acks = {}; net.handled = {}; net.lastJson = ''; net.colors = {}; }
    publish(); updateMp();
    if (!quiet) showNotes('mp');
  }
  function hostTick() {
    if (!L || !$('veil').hidden) return;
    let changed = false;
    for (const p of net.peers) {
      const pr = p.presence;
      if (p.sameTab || !pr || pr.j !== net.me) continue;
      if (!net.colors[p.peer]) {
        const used = new Set(Object.keys(net.colors).map((k) => net.colors[k]));
        let i = 1;
        while (used.has(i) && i < 7) i++;
        net.colors[p.peer] = i; changed = true;
      }
      if (Array.isArray(pr.rd)) for (const id of pr.rd.slice(0, 60)) {
        if (Number.isInteger(id) && L.fixtures[id] && L.fixtures[id].type === 'sign' && !readSigns.has(id)) { readSigns.add(id); changed = true; }
      }
      if (Number.isFinite(pr.x) && Number.isFinite(pr.z)) {
        const c = Math.round(pr.z) * L.W + Math.round(pr.x);
        net.seen[p.peer] = c;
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
    if (!Number.isInteger(rq.pc) || rq.pc < 0 || rq.pc >= L.cells.length) return;
    const t = L.cells[rq.pc];
    if (t !== T.FLOOR && t !== T.PATH && t !== T.DOOR) return;
    let held = -1;
    for (const k of Object.keys(st.carry)) if (st.carry[k] === peer) held = Number(k);
    const ctx = { key: peer, pc: rq.pc, face: rq.f, held, item: heldItem(peer) };
    if (rq.k === 'drop') {
      const under = itemAt(rq.pc);
      if (ctx.item >= 0) exec(under >= 0 ? { t: 'take', i: under, c: rq.pc } : { t: 'drop', c: rq.pc }, ctx, false);
      return;
    }
    if (rq.k !== 'act' || ![0, 1, 2, 3].includes(rq.f)) return;
    const a = probe(ctx);
    if (!a || !CHANGES[a.t]) return;
    if ((a.t === 'winch' || a.t === 'spin' || (a.t === 'lever' && a.f.kind === 'pillar')) && !a.res) return;
    pushUndo(a);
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
    if (!h || !h.presence || h.presence.h !== 1 || !h.presence.g) {
      const r = net.room, said = h && h.presence && Object.keys(h.presence).length > 0;
      if ((r && r.left && r.left(net.host)) || (said && (!r || r.linked !== false))) { leaveGame('The host closed the shared garden. You carry on alone from here.'); return; }
      if (!net.hostGone) net.hostGone = performance.now();
      return;
    }
    net.hostGone = 0;
    const g = h.presence.g;
    if (!validSeed(g.seed) || !Array.isArray(g.pos) || net.loading) return;
    const gp = g.p >= 1 && g.p <= 4 ? g.p : 2;
    if (!L || L.id !== g.seed || L.plots !== gp) { net.loading = true; net.lastSeq = -1; startLevel(g.seed, gp); return; }
    if (g.ak && g.ak[net.me] === net.pending) net.pending = 0;
    if (g.q === net.lastSeq) return;
    net.lastSeq = g.q;
    applyShared(g);
  }
  // Take on the host's state. Everything in g came over the room, so it is checked before use.
  function applyShared(g) {
    const n = L.statues.length, old = st.pos, pos = [];
    for (let i = 0; i < g.pos.length && i < 48; i++) { const v = g.pos[i]; if (Number.isInteger(v) && v >= -1 && v < Math.max(L.cells.length, 1024)) pos[i] = v; }
    for (let q = 0; q < n; q++) if (pos[q] === undefined || pos[q] >= L.cells.length) return;
    for (const room of L.rooms) {
      for (const b of room.beds) { const v = pos[b.slot]; if (!(v >= 0 && v <= 6) && !(v > C.SPROUT && v <= C.SPROUT + 3)) return; }
      // An ivy's path must stay on its own plot's floor.
      for (const iv of room.ivies) {
        const v = pos[iv.slot];
        if (!(v >= 0 && C.ivyLen(v) <= 3) || C.ivyPath(L, iv, v).some((c) => L.roomOf[c] !== iv.room)) return;
      }
    }
    const il = items.map((it) => it.home), ih = {};
    if (Array.isArray(g.il)) for (let i = 0; i < items.length; i++) { const v = g.il[i]; if (Number.isInteger(v) && v >= -2 && v < L.cells.length) il[i] = v; }
    if (Array.isArray(g.ih)) for (const e of g.ih.slice(0, 16)) {
      if (Array.isArray(e) && Number.isInteger(e[0]) && e[0] >= 0 && e[0] < items.length && typeof e[1] === 'string' && il[e[0]] === -2) ih[e[0]] = e[1];
    }
    for (let i = 0; i < il.length; i++) if (il[i] === -2 && !ih[i]) il[i] = items[i].home;
    if (g.cl && typeof g.cl === 'object') {
      const m = {};
      for (const k of Object.keys(g.cl).slice(0, 12)) { const v = g.cl[k]; if (Number.isInteger(v) && v >= 1 && v < PLAYER_HEX.length) m[k] = v; }
      net.colors = m;
    }
    net.lastApplied = true;
    st.pos = pos; st.lever = L.lever0.map((_, r) => (g.lv && g.lv[r] ? 1 : 0));
    st.iloc = il; st.ihold = ih; st.opened = g.o | 0;
    if (Number.isInteger(g.cu) && g.cu >= 0 && g.cu < L.cells.length && st.cut < 0 && canCut(g.cu)) applyCut(g.cu); st.bits = g.b | 0; moves = g.m | 0;
    if (Array.isArray(g.r)) for (const id of g.r.slice(0, 60)) if (Number.isInteger(id) && L.fixtures[id] && L.fixtures[id].type === 'sign') readSigns.add(id);
    st.carry = {}; st.held = -1;
    if (Array.isArray(g.c)) for (const e of g.c.slice(0, 12)) {
      if (!Array.isArray(e) || !Number.isInteger(e[0]) || e[0] < 0 || e[0] >= n || typeof e[1] !== 'string' || pos[e[0]] >= 0) continue;
      st.carry[e[0]] = e[1];
      if (e[1] === net.me) st.held = e[0];
    }
    tween(old); unstick(); refresh();
  }
  function leaveGame(msg) {
    const was = net.role, meWas = net.me, hostWas = net.host;
    net.role = 'solo'; net.host = null; net.pending = 0; net.hostGone = 0; net.linkLost = 0; net.lastApplied = false; net.lastJson = '';
    if (WEB) session.set('rg.hosting', null);
    say({ h: null, g: null, j: null, rq: null, rd: null });
    if (WEB && net.room) {
      net.room.close(); net.room = null; net.me = null; net.peers = []; net.autoJoin = '';
      try { if (joinId) history.replaceState(null, '', location.pathname + location.hash); } catch (e) { /* history may be unavailable */ }
    }
    if (L && st) {
      for (const k of Object.keys(st.carry)) if (!isBot(st.carry[k])) delete st.carry[k];
      dropOrphans((q) => st.carry[q] !== undefined);
      // Whoever is no longer here lets go of what they held. A guest who leaves lets go too; a host keeps theirs.
      for (const k of Object.keys(st.ihold)) {
        const i = Number(k), who = st.ihold[k], mine = who === (was === 'guest' ? meWas : 'host');
        if ((mine && was !== 'guest') || isBot(who)) continue;
        const o = net.others.get(who === 'host' ? hostWas : who);
        putDown(i, mine ? playerCell() : o ? Math.round(o.z) * L.W + Math.round(o.x) : L.start);
      }
      refresh();
    }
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
      '<li>Your device runs the garden. Keep this page open. If you leave, the others carry on alone.</li></ul>', 'Back to the garden');
    $('dialogBack').hidden = false;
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
    if (net.role === 'guest') {
      // While the link is down the room keeps trying; the garden waits, for two minutes at most.
      const down = net.room && net.room.linked === false;
      if (down && !net.linkLost) { net.linkLost = now; toast('Lost the link to the host. Reconnecting…'); updateMp(); }
      else if (!down && net.linkLost) { net.linkLost = 0; toast('Back with the host.'); updateMp(); }
      if (down && now - net.linkLost > 120000) { leaveGame('The host could not be reached for two minutes. You carry on alone from here.'); return; }
      if (!down && net.hostGone && now - net.hostGone > 6000) { leaveGame('The host has left. You carry on alone from here.'); return; }
    }
    const live = new Set();
    for (const p of gamePeers()) {
      const pr = p.presence;
      if (!Number.isFinite(pr.x) || !Number.isFinite(pr.z)) continue;
      live.add(p.peer);
      const tx = Math.max(0, Math.min(L.W - 1, pr.x)), tz = Math.max(0, Math.min(L.H - 1, pr.z));
      let o = net.others.get(p.peer);
      if (!o) { o = { g: null, x: tx, z: tz, a: 0, walk: 0, fxN: pr.fx && Number.isInteger(pr.fx.n) ? pr.fx.n : 0 }; net.others.set(p.peer, o); }
      if (!o.g || o.g.parent !== world) {
        o.g = gardener(colorOf(p.peer)); world.add(o.g);
        o.x = tx; o.z = tz;
      }
      paint(o.g, colorOf(p.peer));
      setHand(o.g, handKeyOf(heldItem(net.role === 'guest' && p.peer === net.host ? 'host' : p.peer)));
      const moving = Math.abs(tx - o.x) + Math.abs(tz - o.z) > 0.03, k = Math.min(1, dt * 10);
      o.x += (tx - o.x) * k; o.z += (tz - o.z) * k;
      let d = (Number.isFinite(pr.a) ? pr.a : 0) - o.a;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      o.a += d * k; o.walk += dt * 9;
      o.g.position.set(o.x, 0, o.z);
      pose(o.g, o.a, o.walk, moving, dt, now);
      // A toy they just used. The counter was noted when they first appeared, so nothing replays on joining.
      const e = pr.fx;
      if (e && Number.isInteger(e.n) && o.fxN !== e.n) {
        o.fxN = e.n;
        playFx({ g: o.g, x: o.x, z: o.z, a: o.a }, typeof e.v === 'string' ? e.v : '');
      }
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
      // A guest who has been gone a few seconds lets go of the statue and the item they held.
      const holders = new Set(Object.keys(st.carry).map((k) => st.carry[k]).concat(Object.keys(st.ihold).map((k) => st.ihold[k])));
      holders.delete('host');
      let lost = false, dropped = false;
      holders.forEach((peer) => {
        if (isBot(peer)) return;
        if (here.has(peer)) { delete net.gone[peer]; return; }
        if (!net.gone[peer]) { net.gone[peer] = now; return; }
        const said = net.room && net.room.left && net.room.left(peer);
        if (!said && now - net.gone[peer] < (WEB ? 30000 : 4000)) return;
        delete net.gone[peer];
        for (const k of Object.keys(st.carry)) if (st.carry[k] === peer) { delete st.carry[k]; lost = true; }
        for (const k of Object.keys(st.ihold)) if (st.ihold[k] === peer) { putDown(Number(k), net.seen[peer]); dropped = true; }
      });
      if (lost) dropOrphans((q) => st.carry[q] !== undefined);
      if (dropped) refresh();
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
      startLevel(store.get('rg.cur', 0) || randomSeed(), store.get('rg.curp', 0));
    };
    const attempt = (n) => {
      $('veilText').textContent = 'Joining the shared garden…' + (n > 1 ? ' (try ' + n + ' of 4)' : '');
      webRoom(joinId).then((room) => {
        useRoom(room);
        setTimeout(() => alone('The host was found but sent no garden. Ask them to keep the game open on their screen.'), 15000);
      }).catch((e) => {
        if (n < 4) { setTimeout(() => attempt(n + 1), 1200); return; }
        const t = e && e.message;
        alone(t === 'peer-unavailable' ? 'The host could not be found. Their page may be closed or asleep, or the code is from an older session.'
          : t === 'no peer library' ? 'The connection library did not load. Check your internet connection.'
          : 'The two devices could not reach each other (' + (t || 'unknown') + '). Being on the same Wi-Fi usually fixes this.');
      });
    };
    attempt(1);
  }

  // ---------- AI gardeners (dev tools) ----------
  // Extra gardeners run by this device, for trying things out. They act through the same rules as a
  // guest would: one statue in the arms, one item in the hand. Three kinds:
  //   still   stands where it was put
  //   wander  walks to random places it can reach
  //   solve   works through the garden: fetches keys, pulls levers, and plays each plot's solution
  let bots = [], botSeq = 0;
  const isBot = (key) => typeof key === 'string' && key.slice(0, 3) === 'bot';
  const botCell = (b) => Math.round(b.z) * L.W + Math.round(b.x);
  const dirTo = (from, to) => ({ [-L.W]: 0, 1: 1, [L.W]: 2, [-1]: 3 })[to - from];
  function carriedBy(key) { for (const k of Object.keys(st.carry)) if (st.carry[k] === key) return Number(k); return -1; }
  function spawnBot(kind) {
    if (!L) return;
    if (net.role === 'guest') { toast('Only the host can add AI gardeners.'); return; }
    const used = new Set(bots.map((b) => b.col));
    let col = 1;
    while (used.has(col) && col < PLAYER_HEX.length - 1) col++;
    bots.push({ key: 'bot' + (++botSeq), kind, col, x: pl.x, z: pl.z, a: pl.ang, walk: 0, g: null, job: null, cool: 0.6, room: 0, step: 0, fresh: true, fails: 0, done: false });
    toast(kind === 'solve' ? 'A solver joins the garden.' : kind === 'wander' ? 'A wanderer joins the garden.' : 'A gardener stands and watches.');
  }
  function clearBots() {
    for (const b of bots) {
      if (b.g && b.g.parent) b.g.parent.remove(b.g);
      for (const k of Object.keys(st.carry)) if (st.carry[k] === b.key) delete st.carry[k];
      const i = heldItem(b.key);
      if (i >= 0) putDown(i, botCell(b));
    }
    bots = [];
    dropOrphans();
    refresh();
  }

  // Where could a gardener walk, with these gates open and these levers pulled?
  function botWalkable(cell, opened, bits, carrying) {
    const t = L.cells[cell];
    if (t === T.FLOOR) return !C.raised(L, st.lever, cell) && C.occupant(st.pos, cell) < 0;
    if (t !== T.PATH && t !== T.DOOR) return false;
    if (carrying && t === T.PATH) return false;
    const gate = L.gateAt[cell];
    return !gate || C.gateOpen(gate, opened, bits);
  }
  // Flood from a tile. prev[c] is the tile c was reached from, or -1 where the flood did not get.
  function botFlood(from, opened, bits, carrying) {
    const prev = new Int32Array(L.cells.length).fill(-1), queue = [from];
    prev[from] = from;
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i];
      for (const q of [p - L.W, p + 1, p + L.W, p - 1]) {
        if (q < 0 || q >= prev.length || prev[q] >= 0 || !botWalkable(q, opened, bits, carrying)) continue;
        prev[q] = p; queue.push(q);
      }
    }
    return prev;
  }
  function pathFrom(prev, to) {
    const path = [];
    for (let c = to; prev[c] !== c; c = prev[c]) path.push(c);
    return path.reverse();
  }
  const besideIn = (prev, cell) => [cell - L.W, cell + 1, cell + L.W, cell - 1].find((q) => q >= 0 && q < prev.length && prev[q] >= 0);

  // Find the next thing to do so that the bot ends up on one of `stands`, holding item `need` (or -1 for any).
  // Searches over lever pulls, keys fetched one at a time, and gates unlocked. Returns one step:
  //   { path, stand, target, expect }  walk there, face target, tap, expecting that kind of action
  //   { path, stand, take: i }         walk there and take item i
  //   { path, stand, arrive: true }    the goal tile itself
  function botPlan(bot, stands, need) {
    const from = botCell(bot), carrying = carriedBy(bot.key) >= 0;
    const loc0 = items.map((it, i) => (st.iloc[i] === -2 ? (st.ihold[i] === bot.key ? -2 : -1) : st.iloc[i]));
    const wanted = items.map((it, i) => it.kind === 'key' || i === need);
    const levers = L.fixtures.filter((f) => f.type === 'lever' && f.kind === 'gate');
    const root = { pc: from, bits: st.bits, opened: st.opened, loc: loc0, parent: null, prim: null };
    const queue = [root], seen = new Set();
    for (let n = 0; n < queue.length && n < 1500; n++) {
      const s = queue[n], prev = botFlood(s.pc, s.opened, s.bits, carrying);
      let min = 0;
      while (prev[min] < 0) min++;
      const key = s.bits + '|' + s.opened + '|' + min + '|' + s.loc.join();
      if (seen.has(key)) continue;
      seen.add(key);
      const held = s.loc.indexOf(-2), hit = stands.find((q) => prev[q] >= 0);
      if (hit !== undefined && (need < 0 || held === need)) {
        if (s === root) return { path: pathFrom(prev, hit), stand: hit, arrive: true };
        let first = s;
        while (first.parent !== root) first = first.parent;
        return first.prim;
      }
      if (carrying) continue;                // no errands with a statue in the arms
      const isRoot = s === root, child = (pc, bits, opened, loc, prim) => queue.push({ pc, bits, opened, loc, parent: s, prim: isRoot ? prim : null });
      for (const f of levers) {
        const at = besideIn(prev, f.cell);
        if (at !== undefined) child(at, s.bits ^ (1 << f.lever), s.opened, s.loc, isRoot && { path: pathFrom(prev, at), stand: at, target: f.cell, expect: 'lever' });
      }
      s.loc.forEach((cell, i) => {
        if (!wanted[i] || cell < 0 || prev[cell] < 0) return;
        const loc = s.loc.slice();
        if (held >= 0) loc[held] = cell;
        loc[i] = -2;
        child(cell, s.bits, s.opened, loc, isRoot && { path: pathFrom(prev, cell), stand: cell, take: i });
      });
      if (held >= 0 && items[held].kind === 'key') {
        const gate = L.gates[L.keys[items[held].ref].gate], at = (s.opened >> gate.id) & 1 ? undefined : besideIn(prev, gate.c);
        if (at !== undefined) { const loc = s.loc.slice(); loc[held] = -1; child(at, s.bits, s.opened | (1 << gate.id), loc, isRoot && { path: pathFrom(prev, at), stand: at, target: gate.c, expect: 'unlock' }); }
      }
    }
    return null;
  }

  // How each plot (its statues and its pillar lever) should look before each step of its stored solution,
  // replayed once per garden.
  let planSnaps = null, planSnapsOf = null;
  function snapsOf(r) {
    if (planSnapsOf !== L) {
      planSnapsOf = L; planSnaps = [];
      let pos = C.startPos(L), lever = L.lever0.slice();
      L.solution.forEach((moves, rr) => {
        const take = () => L.rooms[rr].slots.map((q) => pos[q]).join() + '|' + lever[rr];
        const list = [take()];
        for (const m of moves) {
          const res = C.act(L, pos, lever, m.t === 'carry' ? { t: 'put', s: m.s, c: m.c } : m, m.n);
          if (!res) break;
          pos = res.pos; lever = res.lever; list.push(take());
        }
        planSnaps[rr] = list;
      });
    }
    return planSnaps[r];
  }
  const roomSolved = (r) => L.rooms[r].slots.every((q) => st.pos[q] === L.target[q]);

  // What the solver wants to do next: { stands, target, expect, need } or null when there is nothing left.
  // The solver never stops: once every plot is solved it keeps watching, and goes back to any plot
  // someone has disturbed. A plot that no longer looks the way its solution expects is rung back to
  // its start with the bell and solved again (the bell often puts a single stray move right by itself).
  function solverGoal(bot) {
    for (let guard = 0; guard < 4 * L.rooms.length + 4; guard++) {
      if (carriedBy(bot.key) < 0 && (bot.room >= L.rooms.length || (bot.step === 0 && roomSolved(bot.room)))) {
        const next = L.rooms.findIndex((_, r) => !roomSolved(r));
        if (next < 0) { bot.room = L.rooms.length; return null; }
        if (next !== bot.room) { bot.room = next; bot.step = 0; bot.fresh = true; }
      }
      const r = bot.room, room = L.rooms[r], plan = L.solution[r];
      if (bot.step === 0 && carriedBy(bot.key) < 0 && roomSolved(r)) continue;
      // Someone else moved things. If the plot now looks like some step of the solution (a player or
      // another solver helping), carry on from there; if not, start the plot over.
      if (carriedBy(bot.key) < 0) {
        const now = room.slots.map((q) => st.pos[q]).join() + '|' + st.lever[r], snaps = snapsOf(r);
        if (now !== snaps[bot.step] || bot.fresh) {
          const k = snaps.lastIndexOf(now);
          if (k >= 0) { bot.step = k; bot.fresh = false; } else { bot.step = 0; bot.fresh = true; }
        }
      }
      if (bot.fresh) {
        // The stored solution starts from the plot as it first was. Ring the bell until it is.
        if (!roomUndo[r].length) { bot.fresh = false; bot.step = 0; }
        else {
          const bell = L.fixtures.find((f) => f.type === 'bell' && f.room === r);
          return { stands: [bell.cell - L.W, bell.cell + 1, bell.cell + L.W, bell.cell - 1].filter((q) => L.cells[q] === T.FLOOR), target: bell.cell, expect: 'bell', need: -1 };
        }
      }
      const m = plan[bot.step];
      if (!m) { bot.step = 0; bot.fresh = true; if (roomSolved(r)) continue; bot.fails++; return null; }
      if (m.t === 'move') return { stands: [m.n], target: m.n + C.dirStep(L, m.d), expect: 'move', need: -1 };
      if (m.t === 'carry') {
        if (st.carry[m.s] === bot.key) return { stands: [m.n], target: m.c, expect: 'put', need: -1, keep: false };
        const p = st.pos[m.s];
        if (!(p >= 0)) return null;
        return { stands: [p - L.W, p + 1, p + L.W, p - 1].filter((q) => L.cells[q] === T.FLOOR), target: p, expect: 'pick', need: -1, keep: true };
      }
      if (m.t === 'tool') return { stands: [m.n], target: m.c, expect: 'tool', need: items.findIndex((it) => it.kind === 'tool' && L.tools[it.ref].col === m.col) };
      if (m.t === 'winch' || m.t === 'spin') {
        const f = L.fixtures.find((x) => x.type === m.t && x.room === r && (m.i === undefined || x.i === m.i));
        return { stands: [m.n], target: f.cell, expect: m.t, need: -1 };
      }
      const f = L.fixtures.find((x) => x.type === 'lever' && x.kind === 'pillar' && x.room === r);
      return { stands: [f.cell - L.W, f.cell + 1, f.cell + L.W, f.cell - 1].filter((q) => L.cells[q] === T.PATH), target: f.cell, expect: 'lever', need: -1 };
    }
    return null;
  }

  function botThink(bot) {
    if (bot.kind === 'still' || won) return;
    if (bot.kind === 'wander') {
      const prev = botFlood(botCell(bot), st.opened, st.bits, false), open = [];
      for (let q = 0; q < prev.length; q++) if (prev[q] >= 0) open.push(q);
      bot.job = { path: pathFrom(prev, open[Math.floor(Math.random() * open.length)]), then: null };
      bot.cool = rnd(0.4, 2);
      return;
    }
    if (bot.fails > 8) { bot.fails = 0; bot.cool = 5; return; }
    const goal = solverGoal(bot);
    if (!goal) { bot.done = bot.room >= L.rooms.length; bot.cool = 1; return; }
    const step = botPlan(bot, goal.stands, goal.need);
    if (!step) { bot.cool = 1.2; bot.fails++; return; }       // no way just now: someone may hold what is needed
    bot.job = { path: step.path, then: step.arrive ? { stand: step.stand, target: goal.target, expect: goal.expect, final: goal } : step };
  }

  // The bot has arrived. Do the tap it came for, by the same rules as a guest's request.
  function botAct(bot, job) {
    const pc = botCell(bot), ctx = { key: bot.key, pc, face: 0, held: carriedBy(bot.key), item: heldItem(bot.key) };
    let ok = false;
    if (job.take !== undefined) {
      ok = st.iloc[job.take] === pc;
      if (ok) exec({ t: 'take', i: job.take, c: pc }, ctx, false);
    } else {
      ctx.face = dirTo(pc, job.target);
      const a = ctx.face === undefined ? null : probe(ctx);
      const needsResult = !!a && (a.t === 'winch' || a.t === 'spin' || (a.t === 'lever' && a.f.kind === 'pillar'));
      ok = !!a && a.t === job.expect && !!CHANGES[a.t] && !(needsResult && !a.res);
      if (ok && a.t === 'bell' && !roomUndo[a.f.room].length) ok = false;
      if (ok) { bot.a = [Math.PI, Math.PI / 2, 0, -Math.PI / 2][ctx.face]; pushUndo(a); exec(a, ctx, false); }
    }
    if (bot.kind !== 'solve') return;
    if (!ok) { bot.fails++; if (job.final) bot.fresh = carriedBy(bot.key) < 0; bot.cool = 0.8; return; }
    bot.fails = 0;
    if (job.final && job.final.expect !== 'bell' && !job.final.keep) bot.step++;
  }

  function botFrame(dt, now) {
    for (const bot of bots) {
      if (!bot.g || bot.g.parent !== world) { bot.g = gardener(bot.col); world.add(bot.g); }
      let moving = false;
      const job = bot.job;
      if (job && job.path.length) {
        const next = job.path[0];
        if (!botWalkable(next, st.opened, st.bits, carriedBy(bot.key) >= 0)) { bot.job = null; bot.cool = 0.5; }   // the way shut: think again
        else {
          const tx = cellX(next), tz = cellY(next), dx = tx - bot.x, dz = tz - bot.z, d = Math.hypot(dx, dz), stepLen = 3.1 * dt;
          if (d <= stepLen) { bot.x = tx; bot.z = tz; job.path.shift(); }
          else { bot.x += dx / d * stepLen; bot.z += dz / d * stepLen; }
          if (d > 1e-3) { let turn = Math.atan2(dx, dz) - bot.a; while (turn > Math.PI) turn -= 2 * Math.PI; while (turn < -Math.PI) turn += 2 * Math.PI; bot.a += turn * Math.min(1, dt * 12); }
          bot.walk += dt * 9; moving = true;
        }
      } else if (job) {
        if (!busy()) { bot.job = null; bot.cool = Math.max(bot.cool, 0.45); if (job.then) botAct(bot, job.then); }
      } else if ((bot.cool -= dt) <= 0 && !busy()) {
        bot.cool = 0.3;
        // A statue pushed onto the bot's tile, or a pillar risen under it: step off first.
        if (!botWalkable(botCell(bot), st.opened, st.bits, false)) {
          const out = [1, -1, L.W, -L.W].map((s) => botCell(bot) + s).find((q) => botWalkable(q, st.opened, st.bits, false));
          if (out !== undefined) { bot.x = cellX(out); bot.z = cellY(out); }
        }
        botThink(bot);
      }
      bot.g.position.set(bot.x, 0, bot.z);
      paint(bot.g, bot.col);
      setHand(bot.g, handKeyOf(heldItem(bot.key)));
      pose(bot.g, bot.a, bot.walk, moving, dt, now);
      const q = carriedBy(bot.key);
      if (q >= 0) statueMesh[q].position.set(bot.x, 1.0, bot.z);
    }
  }

  // ---------- panels ----------
  // A card without a button ends in three dots: there is more, and a touch goes on.
  const trail = (s) => s.replace(/[.!?…\s]+$/, '') + '...';
  function showDialog(title, html, button, light) {
    $('dialogTitle').textContent = title;
    $('dialogTitle').hidden = !title;
    $('dialogBody').innerHTML = html;
    $('dialogBtn').textContent = button || 'Close';
    $('dialogBtn').hidden = !!light;
    dialogLight = !!light;
    $('dialog').classList.toggle('light', dialogLight);
    $('dialogBack').hidden = true;
    $('dialogStay').hidden = true;
    // The tap that opened this card must not also press a button that appears under the finger.
    const card = $('dialog');
    card.style.pointerEvents = 'none';
    clearTimeout(dialogGuard);
    dialogGuard = setTimeout(() => { card.style.pointerEvents = ''; }, 450);
    card.hidden = false;
  }
  let dialogAction = null, dialogGuard = 0, dialogLight = false;
  // The touch or key that puts a card away may start a walk, but it must not count as a tap on the
  // thing in front of the gardener: that would open the same sign again.
  let closedByPointer = null, closedByKey = false;
  const dropLight = () => { if (!dialogLight || $('dialog').hidden) return false; closeDialog(); return true; };
  window.addEventListener('pointerdown', (e) => { closedByPointer = dropLight() ? e.pointerId : null; }, true);
  window.addEventListener('keydown', (e) => { closedByKey = !e.repeat && !['Shift', 'Control', 'Alt', 'Meta'].includes(e.key) && dropLight(); }, true);
  function closeDialog() {
    $('dialog').hidden = true;
    const fn = dialogAction; dialogAction = null;
    if (fn) fn();
  }
  // The journal is a small menu with a page behind each entry. The signs have their own window,
  // opened from the progress buds.
  function showNotes(view) {
    view = view || 'menu';
    let h = '', title = 'Garden #' + L.id + ' · ' + plotWord(L.plots);
    if (view === 'signs') {
      title = 'Signs you have found';
      const got = L.fixtures.filter((f) => f.type === 'sign' && readSigns.has(f.id));
      if (!got.length) h += '<p class="dim">None yet. Signs stand on the hedges all over the grounds.</p>';
      else {
        h += '<ul class="cluelist">';
        for (const f of got) {
          const c = L.clues[f.clue];
          h += '<li class="' + (truths[f.clue] ? 'yes' : 'no') + '"><span>' + (truths[f.clue] ? '✓' : '·') + '</span>' +
            '<div>' + c.text + '</div></li>';
        }
        h += '</ul>';
      }
      const unread = L.clues.length - got.length;
      if (unread) h += '<p class="dim">' + unread + (unread === 1 ? ' sign' : ' signs') + ' still hidden.</p>';
      h += '<p class="dim">Statue moves made: ' + moves + '.</p>';
    } else if (view === 'mp') {
      title = 'Play together';
      if (net.status) h += '<p class="clue">' + net.status + '</p>';
      h += '<div class="mprow">';
      if (!WEB) h += '<p class="dim">To bring a friend in with nothing but a QR code, both of you play on the web: <span class="link">https://nvmsocool.github.io/riddle-gardens/</span></p>';
      if (!net.room && !WEB) h += '<p class="dim">This view cannot reach the live room, so playing together is off here.</p>';
      else if (net.role === 'host') {
        h += '<p class="dim">Your garden is open. Send the link, or show the code to someone beside you. Keep this page open while they play.</p>' +
          '<p class="dim link" id="roomLink">' + inviteUrl() + '</p>' +
          '<button class="primary" type="button" data-mp="copy">Copy room link</button>' +
          '<button class="primary" type="button" data-mp="invite">Show QR code</button>' +
          '<button class="quiet" type="button" data-mp="leave">Stop hosting</button>';
      }
      else if (net.role === 'guest') h += '<button class="quiet" type="button" data-mp="leave">Leave the shared garden</button>';
      else {
        for (const p of openGames()) h += '<button class="primary" type="button" data-mp="join" data-peer="' + String(p.peer).replace(/[^a-z0-9-]/gi, '') + '">Join Garden #' + p.presence.g.seed + '</button>';
        h += '<button class="primary" type="button" data-mp="host">Host multiplayer</button>';
      }
      h += '</div>';
    } else if (view === 'garden') {
      title = 'This garden';
      h += '<p class="clue">' + L.typeName + '</p><p class="dim">Seed <b class="seed">' + L.id + '</b> with ' + plotWord(L.plots) + ' grows this exact garden for anyone who enters it.</p>';
    } else if (view === 'dev') {
      title = 'Dev tools';
      h += '<p class="dim">AI gardeners appear where you stand. ' + bots.length + ' in the garden now.</p><div class="mprow">' +
        '<button class="primary" type="button" data-dev="solve">Spawn a solver</button>' +
        '<button class="primary" type="button" data-dev="wander">Spawn a wanderer</button>' +
        '<button class="primary" type="button" data-dev="still">Spawn one that stands still</button>' +
        '<button class="quiet" type="button" data-dev="clear">Remove all AI gardeners</button></div>';
    } else if (view === 'settings') {
      title = 'Settings';
    } else {
      const item = (v, name, note) => '<button class="menuitem" type="button" data-view="' + v + '"><b>' + name + '</b><small>' + note + '</small></button>';
      h += '<div class="menu">' +
        item('mp', 'Play together', net.status || 'Host multiplayer') +
        item('garden', 'This garden', 'Seed ' + L.id + ' · go to a seed · new garden') +
        item('settings', 'Settings', plotWord(plotsPref()) + ' per garden · look and effects') +
        item('dev', 'Dev tools', 'Spawn AI gardeners') + '</div>';
    }
    $('notesBody').innerHTML = h;
    $('secGarden').hidden = view !== 'garden';
    $('secSettings').hidden = view !== 'settings';
    $('notesBack').hidden = view === 'menu' || view === 'signs';
    $('seedInput').value = L.id;
    markToggles();
    markPlots();
    $('notesTitle').textContent = title;
    $('notes').scrollTop = 0;
    $('notes').hidden = false;
  }
  function showWin() {
    const guest = net.role === 'guest';
    dialogAction = guest ? null : () => startLevel(randomSeed());
    showDialog('The gardens are in harmony',
      '<p class="clue">Every sign is true. You solved <b>' + L.typeName + '</b> in ' + moves + ' moves.</p>' +
      '<p class="dim">' + (guest ? 'The host picks the next garden.' : 'Share seed ' + L.id + ' with ' + plotWord(L.plots) + ' to let someone else try this garden.') + '</p>', guest ? 'Close' : 'New random garden');
    // The host or a lone gardener may also linger in the solved garden; the journal offers a new one later.
    $('dialogStay').hidden = guest;
  }
  let toastTimer = 0;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
  }

  // A saying for the garden gate, put together from the seed: a sentence shape, then words to fill it.
  function zenSaying(seed) {
    const R = C.makeRng(C.mix(C.mix(seed, 0x2e11, 9), Math.imul(seed, 0x9E3779B1), seed >>> 3));
    for (let i = 0; i < 4; i++) R.r();
    const one = (list, not) => { let w = R.pick(list); for (let i = 0; i < 6 && w === not; i++) w = R.pick(list); return w; };
    const N = ['stone', 'hedge', 'gate', 'key', 'moss', 'pond', 'seed', 'bell', 'path', 'sign', 'root', 'lantern', 'shadow', 'wind', 'statue', 'leaf', 'well', 'stream'];
    const AB = ['patience', 'stillness', 'the answer', 'the way', 'silence', 'harmony', 'the question', 'nothing at all', 'its own place'];
    const V = ['waits', 'listens', 'opens', 'grows', 'turns', 'rests', 'returns', 'bends', 'stays'];
    const VB = ['hurry', 'argue', 'wander', 'ask', 'boast', 'cling', 'explain itself', 'count the hours'];
    const ADJ = ['quiet', 'crooked', 'patient', 'hidden', 'small', 'old', 'unmoved', 'wandering', 'heavy'];
    const DO = ['Move', 'Turn', 'Carry', 'Water', 'Follow', 'Watch'], SIT = ['sit with', 'look at', 'thank', 'forget', 'walk around'];
    const n = one(N), n2 = one(N, n), ab = one(AB), v = one(V), v2 = one(V, v), adj = one(ADJ), adj2 = one(ADJ, adj);
    const shapes = [
      () => 'The ' + n + ' does not ' + one(VB) + '. It ' + v + '.',
      () => adj + ' ' + n + ', ' + adj2 + ' ' + n2 + ': both find ' + ab + '.',
      () => one(DO) + ' the ' + n + ' once. Then ' + one(SIT) + ' it twice.',
      () => 'Where the ' + n + ' ' + v + ', ' + ab + ' ' + v2 + '.',
      () => 'The gardener who chases the ' + n + ' and the ' + n2 + ' moves neither.',
      () => 'Ask the ' + n + ' nothing, and it will show you ' + ab + '.',
      () => 'Even the ' + adj + ' ' + n + ' ' + v + ' when the ' + n2 + ' ' + v2 + '.',
      () => 'To find ' + ab + ', first lose the ' + n + '.',
      () => 'The ' + n + ' was here before the ' + n2 + '. It is in no hurry.',
      () => 'One ' + adj + ' step moves the ' + n + ' further than ten ' + adj2 + ' ones.',
    ];
    const t = R.pick(shapes)();
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  // ---------- level flow ----------
  // Gardens grow in a worker made from core.js's own script tag, so a slow seed (some take seconds)
  // does not freeze the page, its animations or the links to other gardeners. Where a worker cannot
  // start, the garden grows here instead. Only the latest request counts.
  let grower = null, growerBroken = false, growing = null, growSeq = 0;
  function grow(seedId, plots) {
    const id = ++growSeq;
    if (growing) { growing.reject(); growing = null; if (grower) { grower.terminate(); grower = null; } }
    return new Promise((resolve, reject) => {
      const here = () => setTimeout(() => { if (id === growSeq) resolve(C.generate(seedId, plots)); else reject(); }, 40);
      if (!grower && !growerBroken) {
        try {
          const src = $('coreSrc').textContent + '\nself.onmessage = (e) => { let L = null; try { L = Core.generate(e.data.seed, e.data.plots); } catch (err) { L = null; } self.postMessage({ id: e.data.id, L }); };';
          grower = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
        } catch (e) { growerBroken = true; grower = null; }
      }
      if (!grower) { here(); return; }
      growing = { id, resolve, reject };
      grower.onmessage = (e) => { const g = growing; if (!g || e.data.id !== g.id) return; growing = null; g.resolve(e.data.L); };
      grower.onerror = (e) => {
        if (e && e.preventDefault) e.preventDefault();
        const g = growing;
        growing = null; growerBroken = true;
        try { grower.terminate(); } catch (err) { /* already gone */ }
        grower = null;
        if (g) setTimeout(() => { if (g.id === growSeq) g.resolve(C.generate(seedId, plots)); else g.reject(); }, 40);
      };
      grower.postMessage({ id, seed: seedId, plots });
    });
  }
  function startLevel(seedId, plots) {
    plots = plots >= 1 && plots <= 4 ? plots : plotsPref();
    $('veil').hidden = false;
    $('veilText').textContent = 'Growing garden #' + seedId + ' with ' + plotWord(plots) + '…';
    $('dialog').hidden = true; $('notes').hidden = true;
    grow(seedId, plots).then((made) => {
      net.loading = false;
      if (!made && net.role === 'guest') leaveGame('That garden would not grow here.');
      if (!made) { $('veilText').textContent = 'Seed ' + seedId + ' would not grow. Tap for another.'; $('veil').onclick = () => { $('veil').onclick = null; startLevel(randomSeed()); }; return; }
      L = made;
      store.set('rg.cur', seedId); store.set('rg.curp', plots);
      if (net.role !== 'guest') store.set('rg.plots', plots);
      try { if (hashSeed() !== seedId || hashPlots() !== plots) location.hash = 'garden-' + seedId + '-' + plots; } catch (e) { /* hash may be unavailable */ }
      items = listItems();
      st = { pos: C.startPos(L), lever: L.lever0.slice(), held: -1, carry: {}, opened: 0, bits: 0, cut: -1, iloc: items.map((it) => it.home), ihold: {} };
      pl.kx = pl.kz = pl.slow = pl.dizzy = 0;
      net.lastApplied = false;
      for (const b of bots) if (b.g && b.g.parent) b.g.parent.remove(b.g);
      bots = [];
      roomUndo = L.rooms.map(() => []); moves = 0; readSigns = new Set(); won = false;
      pl.x = cellX(L.start); pl.z = cellY(L.start); pl.face = 0; pl.ang = Math.PI;
      buildWorld();
      syncMeshes();
      resize();
      camX = pl.x; camZ = pl.z;
      $('veil').hidden = true;
      if (net.role === 'guest') { toast('You joined Garden #' + seedId + '.'); syncFromHost(); return; }
      if (resume && resume.seed === seedId && resume.p === plots) {
        const g = resume.g;
        resume = null;
        if (g && Array.isArray(g.pos)) {
          applyShared(g);
          if (Number.isInteger(g.hh) && g.hh >= 0 && st.pos[g.hh] === -1 && st.carry[g.hh] === undefined) { st.held = g.hh; refresh(); }
        }
        hostGame(true);
        return;
      }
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
      showDialog('Garden #' + seedId, '<p class="saying">' + trail(zenSaying(seedId)) + '</p>', null, true);
    }, () => { /* a newer garden was asked for */ });
  }

  // ---------- input ----------
  const keys = {};
  const stick = { id: null, ox: 0, oy: 0, x: 0, y: 0, t0: 0, far: 0 };
  const view = $('view');
  view.addEventListener('pointerdown', (e) => {
    if (stick.id !== null) return;
    stick.id = e.pointerId; stick.ox = e.clientX; stick.oy = e.clientY; stick.x = stick.y = 0;
    stick.t0 = performance.now(); stick.far = 0;
    try { view.setPointerCapture(e.pointerId); } catch (err) { /* older browsers */ }
    const el = $('stick');
    el.style.left = e.clientX + 'px'; el.style.top = e.clientY + 'px'; el.hidden = false;
    $('knob').style.transform = 'translate(-50%,-50%)';
  });
  view.addEventListener('pointermove', (e) => {
    if (e.pointerId !== stick.id) return;
    let dx = e.clientX - stick.ox, dy = e.clientY - stick.oy;
    const len = Math.hypot(dx, dy), max = 46;
    if (len > stick.far) stick.far = len;
    if (len > max) { dx *= max / len; dy *= max / len; }
    stick.x = dx / max; stick.y = dy / max;
    $('knob').style.transform = 'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px))';
  });
  const endStick = (e) => {
    if (e.pointerId !== stick.id) return;
    stick.id = null; stick.x = stick.y = 0; $('stick').hidden = true;
    const closed = closedByPointer === e.pointerId;
    if (closed) closedByPointer = null;
    if (e.type === 'pointerup' && !closed && stick.far < 12 && performance.now() - stick.t0 < 320) interact();
  };
  view.addEventListener('pointerup', endStick);
  view.addEventListener('pointercancel', endStick);
  // The slot: hold it down for half a second to put the item down. A quick tap makes the slot swell, as a hint.
  let slotTimer = 0, slotAt = 0;
  const slotUp = () => {
    if (!slotTimer) return;
    clearTimeout(slotTimer); slotTimer = 0;
    const b = $('belt').firstChild;
    if (b) b.classList.remove('press');
    if (performance.now() - slotAt < 350) nudgeSlot();
  };
  $('belt').addEventListener('pointerdown', (e) => {
    const b = e.target.closest('button.on');
    if (!b || !L || won) return;
    e.preventDefault();
    slotAt = performance.now();
    b.classList.add('press');
    clearTimeout(slotTimer);
    slotTimer = setTimeout(() => { slotTimer = 0; b.classList.remove('press'); dropItem(); }, 500);
  });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) $('belt').addEventListener(ev, slotUp);
  $('belt').addEventListener('contextmenu', (e) => e.preventDefault());
  // The bell button: a way out for a gardener stuck inside a plot. It rings the plot's bell from
  // wherever they stand, then sets them down at the plot's gate.
  function plotHere() {
    const pc = myCtx().pc;
    return L && L.cells[pc] === T.FLOOR && L.roomOf[pc] >= 0 ? L.roomOf[pc] : -1;
  }
  function ringFromAfar() {
    const r = plotHere();
    if (!L || r < 0 || won || busy() || net.pending || !$('veil').hidden) return;
    const f = L.fixtures.find((x) => x.type === 'bell' && x.room === r), door = L.rooms[r].doorCell;
    if (net.role !== 'guest' && !roomUndo[r].length) { note('bell-empty'); swingBell(f, false); return; }
    if (net.role === 'guest') {
      // The host checks a request against a tile beside the bell, so ask from there.
      const stand = [f.cell - L.W, f.cell + 1, f.cell + L.W, f.cell - 1].find((q) => L.cells[q] === T.FLOOR);
      if (stand === undefined) return;
      sendReq({ k: 'act', pc: stand, f: dirTo(stand, f.cell) });
    } else exec({ t: 'bell', f }, myCtx(), true);
    pl.x = cellX(door); pl.z = cellY(door);
    note('bell'); swingBell(f, true); ringLight(r);
  }
  $('ring').addEventListener('click', ringFromAfar);
  $('book').addEventListener('click', () => { if ($('notes').hidden) showNotes(); else $('notes').hidden = true; });
  $('notesClose').addEventListener('click', () => { $('notes').hidden = true; });
  $('notesBack').addEventListener('click', () => showNotes('menu'));
  $('progress').addEventListener('click', () => { if (L) showNotes('signs'); });
  $('dialogBtn').addEventListener('click', closeDialog);
  $('dialogStay').addEventListener('click', () => {
    $('dialog').hidden = true; dialogAction = null;
    toast('Stay as long as you like. The journal has a new garden when you are ready.');
  });
  $('dialogBack').addEventListener('click', () => { $('dialog').hidden = true; dialogAction = null; showNotes('mp'); });
  $('notesBody').addEventListener('click', (e) => {
    const dv = e.target.closest('button[data-dev]');
    if (dv) { $('notes').hidden = true; if (dv.dataset.dev === 'clear') clearBots(); else spawnBot(dv.dataset.dev); return; }
    const v = e.target.closest('button[data-view]');
    if (v) { showNotes(v.dataset.view); return; }
    const b = e.target.closest('button[data-mp]');
    if (!b) return;
    if (b.dataset.mp === 'copy') {
      const url = inviteUrl(), done = () => toast('Room link copied.');
      const pick = () => { const r = document.createRange(); r.selectNodeContents($('roomLink')); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); toast('Link selected. Copy it from here.'); };
      try { navigator.clipboard.writeText(url).then(done, pick); } catch (err) { pick(); }
      return;
    }
    $('notes').hidden = true;
    if (b.dataset.mp === 'host') hostGame();
    else if (b.dataset.mp === 'invite') showInvite();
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
    if (L && v === L.id && L.plots === plotsPref()) { $('notes').hidden = true; return; }
    startLevel(v);
  });
  // Look and effects: each switch is kept on this device.
  const TOGGLES = {
    blur: { label: 'Tilt-shift blur', get: () => blurOn, set: (v) => { blurOn = v; } },
    ao: { label: 'Ambient occlusion', get: () => aoOn, set: (v) => { aoOn = v; applyAO(); } },
    parts: { label: 'Seeds, leaves and dust', get: () => partsOn, set: (v) => { partsOn = v; if (drift) drift.mesh.visible = v; if (weather) weather.mesh.visible = v; } },
    wind: { label: 'Wind', get: () => windOn, set: (v) => { windOn = v; if (th) applyWind(); } },
  };
  function markToggles() {
    for (const b of document.querySelectorAll('#toggles button[data-tog]')) {
      const t = TOGGLES[b.dataset.tog], on = t.get();
      b.setAttribute('aria-pressed', String(on));
      b.querySelector('b').textContent = on ? 'On' : 'Off';
    }
  }
  $('toggles').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tog]');
    if (!b) return;
    const k = b.dataset.tog, t = TOGGLES[k], v = !t.get();
    t.set(v); store.set('rg.' + k, v); markToggles();
  });
  window.addEventListener('hashchange', () => {
    const h = hashSeed(), p = hashPlots() || plotsPref();
    if (h && (!L || h !== L.id || p !== L.plots) && net.role !== 'guest') startLevel(h, p);
  });
  // Plots per garden: the setting is kept, and the current seed regrows with the new count.
  function markPlots() {
    for (const b of document.querySelectorAll('#plots button')) b.setAttribute('aria-pressed', String(Number(b.dataset.plots) === plotsPref()));
  }
  $('plots').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-plots]');
    if (!b) return;
    if (net.role === 'guest') { toast('Only the host can change the garden.'); return; }
    const n = Number(b.dataset.plots);
    store.set('rg.plots', n); markPlots();
    if (L && L.plots !== n) startLevel(L.id, n);
  });
  window.addEventListener('keydown', (e) => {
    if (e.target && e.target.tagName === 'INPUT') return;
    keys[e.key.toLowerCase()] = true;
    if (e.key === ' ' || e.key === 'Enter' || e.key.toLowerCase() === 'e') { e.preventDefault(); if (!e.repeat && !closedByKey) interact(); }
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

  // Turning into an opening a little early or a little late would stop the gardener dead against the corner
  // of the hedge. When a push straight along one axis gets nowhere and there is an opening that way within
  // TURN_REACH tiles up or down the other axis, the gardener is walked along to it and so makes the turn.
  const TURN_REACH = 0.7;
  let turnHelp = null;
  function roundCorner(vx, vy, from) {
    const ax = Math.abs(vx), ay = Math.abs(vy), alongX = ax > 2 * ay;
    if (!alongX && !(ay > 2 * ax)) return;
    const dir = Math.sign(alongX ? vx : vy), want = (alongX ? ax : ay) * from.step;
    const got = ((alongX ? pl.x - from.x : pl.z - from.z)) * dir;
    if (got > want * 0.3) return;
    const along = Math.round(alongX ? pl.x : pl.z), across = alongX ? pl.z : pl.x;
    const open = (a, b) => (alongX ? !solid(a, b) : !solid(b, a));
    let best = 0;
    for (const lane of [Math.floor(across), Math.ceil(across)]) {
      const d = lane - across;
      if (Math.abs(d) < 0.01 || Math.abs(d) > TURN_REACH || (best && Math.abs(d) >= Math.abs(best))) continue;
      if (open(along, lane) && open(along + dir, lane)) best = d;
    }
    if (!best) return;
    const move = Math.sign(best) * Math.min(Math.abs(best), want);
    if (alongX) pl.z += move; else pl.x += move;
    resolve();
  }

  // ---------- camera ----------
  let camX = 0, camZ = 0, camDist = 16, camAhead = 0.4;
  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    if (!w || !h) return;   // a hidden tab can report no size
    renderer.setSize(w, h, false);
    const buf = renderer.getDrawingBufferSize(new THREE.Vector2());
    if (target) target.dispose();
    target = renderer.capabilities.isWebGL2 ? new THREE.WebGLMultisampleRenderTarget(buf.x, buf.y, { stencilBuffer: true }) : new THREE.WebGLRenderTarget(buf.x, buf.y, { stencilBuffer: true });
    postMat.uniforms.px.value.set(1 / buf.x, 1 / buf.y);
    postMat.uniforms.maxR.value = 4.5 * (buf.y / h) * Math.max(1, Math.min(w, h) / 420);
    cam.aspect = w / h;
    const vHalf = Math.tan((cam.fov / 2) * Math.PI / 180), hHalf = vHalf * cam.aspect;
    camDist = Math.min(34, Math.max(4.6 / hHalf, 5.6 / vHalf));
    cam.near = camDist * 0.3; cam.far = camDist * 6;
    camAhead = cam.aspect < 0.8 ? 1.4 : 0.4;   // on a tall screen, keep the player above the thumb controls
    cam.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  window.addEventListener('resize', () => { if (L && st) refresh(); });

  // ---------- frame loop ----------
  let last = 0;
  // A device that cannot keep up draws fewer pixels: after about two seconds' worth of slow frames
  // (under ~40 a second) the pixel ratio steps down a quarter, but never below 1. Long pauses
  // (a hidden tab, a garden being built) do not count.
  let slowMs = 0;
  function pace(ms) {
    if (!(ms > 0) || ms > 250 || document.hidden) return;
    if (ms > 25) slowMs += ms; else slowMs = Math.max(0, slowMs - ms * 0.5);
    if (slowMs < 2000) return;
    slowMs = 0;
    const r = renderer.getPixelRatio();
    if (r <= 1) return;
    renderer.setPixelRatio(Math.max(1, r - 0.25));
    resize();
  }
  function frame(now) {
    requestAnimationFrame(frame);
    if (last && L && $('veil').hidden) pace(now - last);
    const dt = Math.min(0.05, (now - last) / 1000 || 0);
    last = now;
    if (!L) return;
    const frozen = !$('dialog').hidden || !$('notes').hidden || !$('veil').hidden;
    let [vx, vy] = frozen ? [0, 0] : inputVec();
    if (pl.dizzy > 0) {
      // Tickled: the legs go where they like.
      pl.dizzy -= dt;
      const r = Math.sin(now / 170) * 1.3, c = Math.cos(r), sn = Math.sin(r), ox = vx;
      vx = ox * c - vy * sn; vy = ox * sn + vy * c;
    }
    if (pl.slow > 0) pl.slow -= dt;
    if (vx || vy) {
      if (!$('hint').hidden) $('hint').hidden = true;
      const speed = pl.slow > 0 ? 1.2 : 3.5;
      turnHelp = { x: pl.x, z: pl.z, step: speed * dt };
      pl.x += vx * speed * dt; pl.z += vy * speed * dt;
      const ax = Math.abs(vx), ay = Math.abs(vy);
      const horiz = pl.face === 1 || pl.face === 3;
      if (ax > ay * (horiz ? 0.8 : 1.25)) pl.face = vx > 0 ? 1 : 3;
      else pl.face = vy > 0 ? 2 : 0;
      const want = Math.atan2(vx, vy);
      let d = want - pl.ang;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      pl.ang += d * Math.min(1, dt * 14);
      pl.walk += dt * 9;
    }
    if (pl.kx || pl.kz) {
      // Knocked back by a toy.
      pl.x += pl.kx * dt; pl.z += pl.kz * dt;
      const k = Math.pow(0.004, dt);
      pl.kx *= k; pl.kz *= k;
      if (Math.abs(pl.kx) + Math.abs(pl.kz) < 0.05) pl.kx = pl.kz = 0;
    }
    // Gardeners are solid to each other. Each screen moves only its own gardener, half the overlap.
    const bump = (o) => {
      const dx = pl.x - o.x, dz = pl.z - o.z, d = Math.hypot(dx, dz);
      if (d >= 0.44) return;
      if (d < 1e-4) { pl.x += 0.02; return; }
      pl.x += dx / d * (0.44 - d) * 0.5; pl.z += dz / d * (0.44 - d) * 0.5;
    };
    net.others.forEach(bump);
    bots.forEach(bump);
    resolve(); resolve();
    if (turnHelp) { roundCorner(vx, vy, turnHelp); turnHelp = null; }
    if (!frozen && !won) watchSigns(dt, !!(vx || vy));
    paint(playerMesh, myColor());
    playerMesh.position.set(pl.x, 0, pl.z);
    pose(playerMesh, pl.ang, pl.walk, !!(vx || vy), dt, now);
    if (st.held >= 0) statueMesh[st.held].position.set(pl.x, 1.0 - heldDip, pl.z);
    netFrame(now, dt);
    botFrame(dt, now);
    stepParts(dt);
    stepAllFeet();
    wind.time.value = now / 1000; wind.near.value.set(pl.x, pl.z);
    stepDrift(dt, now); stepWeather(dt, now);
    for (const t of tickers) t(now);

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
    itemMesh.forEach((m, i) => {
      m.userData.inner.rotation.y = now / 650 + i;
      m.userData.inner.position.y = m.userData.base + Math.sin(now / 420 + i) * 0.06;
    });

    const ringOff = frozen || won || plotHere() < 0;
    if ($('ring').hidden !== ringOff) $('ring').hidden = ringOff;
    const a = frozen || won ? null : probe();
    const btn = $('act');
    const mine = myItem(), toy = !a && !frozen && !won && mine >= 0 && items[mine].kind === 'toy' && st.held < 0;
    // A thing in the world that can be used shows a ring under it and no word. A word floats only
    // over the gardener: for a toy in hand, which has no ring, and while a shared garden answers.
    const label = net.pending ? '…' : toy ? TOYS[toyKind].verb : '';
    if (btn.textContent !== label) btn.textContent = label;
    btn.hidden = !label || frozen;
    if (!btn.hidden) {
      if (a) labelAt.set(cellX(a.c), topOf(a.c) + 1.5, cellY(a.c)); else labelAt.set(pl.x, 1.7, pl.z);
      labelAt.project(cam);
      btn.style.left = ((labelAt.x * 0.5 + 0.5) * window.innerWidth).toFixed(1) + 'px';
      btn.style.top = Math.max(40, (0.5 - labelAt.y * 0.5) * window.innerHeight).toFixed(1) + 'px';
    }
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
    if (!blurOn || !target) { renderer.render(scene, cam); return; }
    renderer.setRenderTarget(target); renderer.render(scene, cam);
    focusPoint.set(pl.x, 0, pl.z).project(cam);
    postMat.uniforms.focus.value = focusPoint.y * 0.5 + 0.5;
    postMat.uniforms.tDiffuse.value = target.texture;
    renderer.setRenderTarget(null); renderer.render(postScene, postCam);
  }

  // Hold the screen upright where the browser allows it (an installed app, or full screen).
  try { if (screen.orientation && screen.orientation.lock) screen.orientation.lock('portrait').catch(() => {}); } catch (e) { /* not supported here */ }
  resize();
  requestAnimationFrame(frame);
  // A host that reloads its page opens the same room again with the garden as it was.
  let resume = WEB && !joinId ? session.get('rg.hosting') : null;
  if (resume && !(validSeed(resume.seed) && resume.p >= 1 && resume.p <= 4)) resume = null;
  if (!joinId) {
    if (resume) startLevel(resume.seed, resume.p);
    else if (hashSeed()) startLevel(hashSeed(), hashPlots());
    else if (store.get('rg.cur', 0)) startLevel(store.get('rg.cur', 0), store.get('rg.curp', 0));
    else startLevel(randomSeed());
  }
  window.addEventListener('load', resize);
  // Debug handle for automated checks.
  window.__rg = { readSign, shown, nudgeSlot, busy, get stars() { return lastStars; }, get fixtureMesh() { return fixtureMesh; }, get gateMesh() { return gateMesh; }, get ring() { return ring; }, get truths() { return truths; }, renderer, scene, get prints() { return prints ? { n: prints.n, mesh: prints.mesh } : { n: 0 }; }, feet, stepFeet, get level() { return L; }, get state() { return st; }, refresh, get theme() { return th; }, pl, interact, startLevel, probe, dropItem, net, onPeers, hostGame, joinGame, leaveGame, useToy, playFx, cam, spawnBot, clearBots, get bots() { return bots; }, get birds() { return birds; }, palettes: PALETTES.map((p) => p.name), moods: Object.keys(MOODS), get river() { return riverPlan; },
    get items() { return items; },
    // For tests: put an item straight into this gardener's hand.
    give(kind, ref) {
      const i = items.findIndex((it) => it.kind === kind && (ref === undefined || it.ref === ref)), had = myItem();
      if (i < 0 || i === had) return;
      if (had >= 0) putDown(had, items[had].home);
      st.iloc = st.iloc.slice(); st.iloc[i] = -2; st.ihold[i] = myKey();
      refresh();
    } };
})();
