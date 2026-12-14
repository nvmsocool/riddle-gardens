// Riddle Gardens core: world rules, plot solver, maze and gate solver, level generator.
// Runs in Node (tests) and in the browser (global `Core`). No DOM access here.
(function (root) {
  'use strict';

  const T = { VOID: 0, FLOOR: 1, WALL: 2, ROCK: 3, DOOR: 4, PATH: 5, HEDGE: 6, MARVEL: 7 };
  // Work allowance for one build attempt, counted in solver steps (not time, so every device agrees).
  const WORK_CAP = Number((typeof process !== 'undefined' && process.env && process.env.RG_WORK) || 300000);
  const BUST = { bust: true };
  let work = 0;
  function spend(k) { work += k; if (work > WORK_CAP) throw BUST; }
  const STATE_CAP = 5000;    // plot solver gives up on plots with more states than this

  const ANIMALS = [
    { e: '🦉', n: 'Owl' }, { e: '🦊', n: 'Fox' }, { e: '🐸', n: 'Frog' }, { e: '🐇', n: 'Hare' },
    { e: '🐻', n: 'Bear' }, { e: '🐢', n: 'Turtle' }, { e: '🐌', n: 'Snail' }, { e: '🦆', n: 'Duck' },
    { e: '🐱', n: 'Cat' }, { e: '🦔', n: 'Hedgehog' }, { e: '🐿️', n: 'Squirrel' }, { e: '🐭', n: 'Mouse' },
    { e: '🦡', n: 'Badger' }, { e: '🐞', n: 'Ladybird' },
  ];
  const PLOT_NAMES = ['Rose', 'Fern', 'Willow', 'Clover', 'Maple', 'Hazel', 'Thistle', 'Juniper'];
  const KEY_NAMES = ['red', 'blue', 'green'];
  const LEVER_NAMES = ['teal', 'pink'];
  // Flower colours 1-3 grow on tiles and from one can; 4-6 only bloom in a bed watered with two different cans.
  const FLOWERS = [null, 'red poppies', 'bluebells', 'yellow buttercups', 'purple asters', 'orange marigolds', 'green zinnias'];
  const COLOUR_NAMES = [null, 'red', 'blue', 'yellow', 'purple', 'orange', 'green'];
  const MECH = {
    slide: { material: 'Glass', verb: 'Nudge', rule: 'Glass statues glide. Nudge one and it slides until something stops it.' },
    push: { material: 'Stone', verb: 'Push', rule: 'Stone statues are heavy. A push moves one a single step.' },
    leap: { material: 'Spring', verb: 'Tap', rule: 'Spring statues hop. Tap one and it jumps exactly two steps, over anything except a wall.' },
    carry: { material: 'Wooden', verb: 'Pick up', rule: 'Wooden statues are light. Pick one up and set it down on any free tile of its garden.' },
    twin: { material: 'Brass', verb: 'Push', rule: 'Brass statues come as a pair. Push one a single step and its twin steps the opposite way, if it can.' },
  };
  // Things a plot can hold besides statues. The text is what the garden's tablet says.
  const GADGET = {
    moss: { name: 'Moss', rule: 'A gliding glass statue stops dead on a patch of dark moss.' },
    pond: { name: 'Ponds', rule: 'No statue can stand in a pond. You can wade through, and a spring statue can hop across.' },
    arrow: { name: 'Arrows', rule: 'A statue that lands on an arrow tile is nudged one more step the way it points. A gliding glass statue turns there and keeps gliding.' },
    winch: { name: 'Winch', rule: 'The winch on the wall hauls every statue on its rope line one step towards itself.' },
    spin: { name: 'Turntable', rule: 'The crank on the wall turns the round stone table a quarter turn clockwise, statues and all.' },
    plate: { name: 'Plate', rule: 'While a statue rests on the purple plate, every purple pillar here is flipped: raised ones sink, sunk ones rise.' },
    ivy: { name: 'Ivy', rule: 'Ivy grows from its root one tile each time you water the tile beside its tip, with any watering can, so you steer where it goes. It never branches, and never crosses another ivy, a rock, a pond, a pillar, a bed or the plate. No statue can be moved onto ivy. Water the tile of a statue beside the tip and the ivy wraps that statue: it is held fast, and that ivy grows no further. The hoe cuts an ivy back one tile from its tip, which frees a wrapped statue.' },
    bed: { name: 'Flowerbeds', rule: 'Dark soil beds are yours to tend with tools found among the hedges. Water a bare bed and sprouts come up; water the sprouts and they bloom. Two waterings of one colour bloom in that colour; red and blue make purple, red and yellow orange, blue and yellow green. Blooms stand tall: no statue can enter a bed in bloom, and nothing sees past one. A hoe clears a bed. You cannot tend a bed while a statue stands on it.' },
  };
  const TOOL_NAMES = ['hoe', 'red watering can', 'blue watering can', 'yellow watering can'];
  const BED_SLOT = 16;       // flowerbed colours live in the same state array as statue tiles, from this index up
  const IVY_SLOT = 32;       // then each ivy's growth, two slots per plot
  const IVY_MAX = 3;         // tiles an ivy can grow from its root
  const IVY_NAMES = ['red', 'blue', 'gold', 'white', 'copper', 'silver', 'violet', 'pale'];
  // Clue types. pair: two statues. single: one statue. room: one garden. rooms: two gardens.
  // cross: may link two gardens. xonly: only across gardens. num: needs numbered statues.
  const CLUE_TYPES = {
    adj: { pair: true }, diag: { pair: true }, col: { pair: true }, west: { pair: true, ordered: true },
    sees: { pair: true }, dist: { pair: true }, mirror: { pair: true },
    row: { pair: true }, north: { pair: true, cross: true, ordered: true },
    samecolor: { pair: true, cross: true },
    on: { single: true }, bare: { single: true }, wall: { single: true }, rock: { single: true },
    sight: { single: true }, range: { single: true },
    ownrow: { single: true, num: true }, owncol: { single: true, num: true },
    count: { room: true }, rowcount: { room: true }, colcount: { room: true }, near8: { room: true },
    spread: { room: true }, apart: { room: true }, group: { room: true },
    flsum: { room: true, num: true }, wallsum: { room: true, num: true },
    tallnorth: { room: true, num: true }, tallwest: { room: true, num: true },
    morefl: { rooms: true, cross: true }, sumfl: { rooms: true, cross: true, num: true },
    // Flowerbed clues. pure: about the beds alone, no statue in it.
    bedcount: { room: true, bed: true, pure: true }, bedrow: { room: true, bed: true, pure: true },
    bloom: { room: true, bed: true, pure: true }, bedkinds: { room: true, bed: true, pure: true },
    bedmatch: { room: true, bed: true, pure: true }, bedmore: { rooms: true, cross: true, bed: true, pure: true },
    // Plant clues that link two gardens: blooms against blooms, bloom colours, and an ivy against another garden's blooms.
    bedeven: { rooms: true, cross: true, bed: true, pure: true }, bedshare: { rooms: true, cross: true, bed: true, pure: true },
    ivybeds: { rooms: true, cross: true, bed: true, pure: true },
    blended: { room: true, bed: true, pure: true }, sprouts: { room: true, bed: true, pure: true },
    bedhue: { room: true, bed: true, pure: true },
    onbed: { room: true, bed: true }, bednear: { single: true, bed: true }, bloomsee: { single: true, bed: true },
    // Ivy clues. They count with the bed clues as clues about plants.
    ivylen: { ivy: true, bed: true, pure: true }, ivyturn: { ivy: true, bed: true, pure: true },
    ivyrow: { ivy: true, bed: true, pure: true }, ivyrock: { ivy: true, bed: true, pure: true },
    ivylonger: { ivy: true, bed: true, pure: true }, ivybloom: { ivy: true, bed: true, pure: true }, ivytip: { ivy: true, bed: true, pure: true },
    ivystart: { ivy: true, bed: true, pure: true }, ivyflower: { ivy: true, bed: true, pure: true },
    wrap: { ivy: true, bed: true }, wrapcount: { ivy: true, bed: true }, ivynear: { ivy: true, bed: true },
  };
  const IVY_PURE = ['ivylen', 'ivyturn', 'ivyrow', 'ivyrock', 'ivylonger', 'ivybloom', 'ivytip', 'ivystart', 'ivyflower'];
  const BED_PURE = ['bedcount', 'bedrow', 'bloom', 'bedkinds', 'bedmatch', 'blended', 'sprouts', 'bedhue'];
  // Statue clues that count rows or lines from a wall; a level holds at most one per two plots.
  const ROW_COUNTING = ['rowcount', 'colcount', 'ownrow', 'owncol'];
  // Plant clues that count rows or lines from a wall: the same limit, counted apart from the statue ones.
  const PLANT_ROW_COUNTING = ['bedrow', 'ivyrow', 'ivytip'];
  const CROSS_TYPES = ['north', 'samecolor', 'morefl', 'sumfl'];
  const ORD = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th'];

  // ---------- random ----------
  function makeRng(seed) {
    let a = (seed >>> 0) || 1;
    const r = function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
      r,
      int: (lo, hi) => lo + Math.floor(r() * (hi - lo + 1)),
      pick: (arr) => arr[Math.floor(r() * arr.length)],
      shuffle: (arr) => {
        const o = arr.slice();
        for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const t = o[i]; o[i] = o[j]; o[j] = t; }
        return o;
      },
      weighted: (items, weights) => {
        let sum = 0; for (const w of weights) sum += w;
        let x = r() * sum;
        for (let i = 0; i < items.length; i++) { x -= weights[i]; if (x <= 0) return items[i]; }
        return items[items.length - 1];
      },
    };
  }
  function mix(a, b, c) {
    let h = (a | 0) ^ 0x9E3779B9;
    h = Math.imul(h ^ (b | 0), 0x85EBCA6B); h ^= h >>> 13;
    h = Math.imul(h ^ (c | 0), 0xC2B2AE35); h ^= h >>> 16;
    return h >>> 0;
  }

  // ---------- world rules (shared by the game and the solvers) ----------
  function occupant(pos, c) {
    for (let i = 0, n = pos.length < BED_SLOT ? pos.length : BED_SLOT; i < n; i++) if (pos[i] === c) return i;
    return -1;
  }
  function raised(L, lever, c) {
    const p = L.pillarAt[c];
    return !!p && lever[p.room] === p.upWhen;
  }
  // A flowerbed's state: 0 bare, 1-6 in bloom (a flower colour), SPROUT + 1-3 sprouts from one watering.
  const SPROUT = 8;
  const isBloom = (v) => v >= 1 && v <= 6;
  function blend(a, b) { return a === b ? a : a + b === 3 ? 4 : a + b === 4 ? 5 : 6; }
  // Does bloom colour v have colour col (1-3) in it? Purple holds red and blue, and so on.
  function hasHue(v, col) { return v === col || (v === 4 && col !== 3) || (v === 5 && col !== 2) || (v === 6 && col !== 1); }
  function bloomAt(L, pos, c) { const b = L.bedAt[c]; return b >= 0 && isBloom(pos[b]); }
  // Ivy: pos[slot] = tiles grown * 256 + the direction of each step, 2 bits apiece, from the root out.
  function ivyLen(v) { return v >> 8; }
  function ivyPath(L, iv, v) {
    const out = [];
    let c = iv.root;
    for (let i = 0, n = v >> 8; i < n; i++) { c += dirStep(L, (v >> (2 * i)) & 3); out.push(c); }
    return out;
  }
  function ivyTip(L, iv, v) { const p = ivyPath(L, iv, v); return p.length ? p[p.length - 1] : iv.root; }
  // Is cell c covered by ivy (a root or a grown tile)?
  function ivyOn(L, pos, c) {
    const r = L.roomOf[c];
    if (r < 0) return false;
    for (const iv of L.rooms[r].ivies) if (iv.root === c || ivyPath(L, iv, pos[iv.slot]).includes(c)) return true;
    return false;
  }
  // The ivy wrapping statue s, or null. A wrapped statue sits on the tip of a grown ivy.
  function wrapper(L, pos, s) {
    const p = pos[s];
    if (p < 0) return null;
    for (const iv of L.rooms[L.statues[s].room].ivies) if (ivyLen(pos[iv.slot]) && ivyTip(L, iv, pos[iv.slot]) === p) return iv;
    return null;
  }
  // May ivy grow onto cell c? Plain floor only; a statue there gets wrapped.
  function ivySoil(L, pos, lever, c, room) {
    const rm = L.rooms[room];
    return L.cells[c] === T.FLOOR && L.roomOf[c] === room && !L.pond[c] && !L.pillarAt[c] && L.bedAt[c] < 0 &&
      c !== rm.plate && !(rm.spin && rm.spin.cells.includes(c)) && !ivyOn(L, pos, c);
  }
  // May a statue belonging to `room` rest on cell c? A bed in bloom is too tall to enter, and ivy holds the ground.
  function statueFree(L, pos, lever, c, room) {
    return L.cells[c] === T.FLOOR && L.roomOf[c] === room && !L.pond[c] && !raised(L, lever, c) && occupant(pos, c) < 0 && !bloomAt(L, pos, c) &&
      !(L.rooms[room].ivies.length && ivyOn(L, pos, c));
  }
  // Flower colour on cell c: fixed for most tiles, part of the state for flowerbeds (sprouts are no flower yet).
  function flowerAt(L, pos, c) { const b = L.bedAt[c]; return b >= 0 ? (isBloom(pos[b]) ? pos[b] : 0) : L.flower[c]; }
  // The state a garden starts in: statue tiles, then flowerbed colours.
  function startPos(L) {
    const pos = L.statues.map((st) => st.start);
    for (const room of L.rooms) { for (const b of room.beds) pos[b.slot] = b.start; for (const iv of room.ivies) pos[iv.slot] = 0; }
    return pos;
  }
  function dirStep(L, d) { return d === 0 ? -L.W : d === 1 ? 1 : d === 2 ? L.W : -1; }
  // Arrow tiles nudge a statue that has just landed on cell c. `stand` is the player's tile.
  function land(L, pos, lever, room, c, stand) {
    for (let k = 0; k < 6 && L.arrow[c] >= 0; k++) {
      const n = c + dirStep(L, L.arrow[c]);
      if (n === stand || !statueFree(L, pos, lever, n, room)) break;
      c = n;
    }
    return c;
  }
  // A glass statue glides from p in direction d: stops on moss, turns on arrows. -1 if it would never stop.
  function glide(L, pos, lever, room, p, d, stand, trail) {
    let c = p, dir = d;
    for (let k = 0; k < 80; k++) {
      const n = c + dirStep(L, dir);
      if (n === stand || !statueFree(L, pos, lever, n, room)) return c;
      c = n;
      if (L.moss[c]) return c;
      if (L.arrow[c] >= 0 && L.arrow[c] !== dir) { dir = L.arrow[c]; trail.push(c); }
    }
    return -1;
  }
  // Every change the player can make to a plot goes through here, for the game and the solver alike.
  // a: {t:'move',s,d} push statue s in direction d (0 N, 1 E, 2 S, 3 W) | {t:'put',s,c} set a carried
  // statue down | {t:'winch',room,i} | {t:'spin',room} | {t:'lever',room} | {t:'tool',c,col} tend the
  // flowerbed on cell c with a watering can (col 1-3) or the hoe (col 0). `stand` is the player's tile.
  // Returns {pos, lever, trail} or null when nothing can happen.
  function act(L, pos, lever, a, stand) {
    const np = pos.slice();
    let room, trail = null;
    if (stand === undefined) stand = -1;
    if (a.t === 'move') {
      const st = L.statues[a.s], p = pos[a.s], dc = dirStep(L, a.d);
      if (p < 0) return null;
      room = st.room;
      const ivied = L.rooms[room].ivies.length > 0;
      if (ivied && wrapper(L, pos, a.s)) return null;
      np[a.s] = -1;
      let dest = -1;
      if (st.mech === 'slide') { trail = [p]; dest = glide(L, np, lever, room, p, a.d, stand, trail); }
      else if (st.mech === 'push' || st.mech === 'twin') {
        if (p + dc !== stand && statueFree(L, np, lever, p + dc, room)) dest = land(L, np, lever, room, p + dc, stand);
      } else if (st.mech === 'leap') {
        const mid = L.cells[p + dc];
        if ((mid === T.FLOOR || mid === T.ROCK) && p + 2 * dc !== stand && statueFree(L, np, lever, p + 2 * dc, room)) dest = land(L, np, lever, room, p + 2 * dc, stand);
      }
      if (dest < 0 || dest === p) return null;
      np[a.s] = dest;
      if (trail) trail.push(dest);
      if (st.mech === 'twin') {
        const m = st.twin, q = np[m];
        if (q >= 0 && !(ivied && wrapper(L, pos, m))) {
          np[m] = -1;
          const t = q - dc;
          np[m] = t !== stand && statueFree(L, np, lever, t, room) ? land(L, np, lever, room, t, stand) : q;
        }
      }
    } else if (a.t === 'put') {
      room = L.statues[a.s].room;
      np[a.s] = -1;
      if (a.c === stand || !statueFree(L, np, lever, a.c, room)) return null;
      np[a.s] = land(L, np, lever, room, a.c, stand);
    } else if (a.t === 'winch') {
      room = a.room;
      const w = L.rooms[room].winches[a.i];
      let moved = false;
      for (const c of w.line) {
        const s = occupant(np, c), t = c + w.step;
        if (s < 0 || t === w.stand || t === stand || wrapper(L, pos, s)) continue;
        np[s] = -1;
        np[s] = statueFree(L, np, lever, t, room) ? land(L, np, lever, room, t, stand) : c;
        if (np[s] !== c) moved = true;
      }
      if (!moved) return null;
    } else if (a.t === 'spin') {
      room = a.room;
      const cells = L.rooms[room].spin.cells, who = cells.map((c) => occupant(pos, c));
      if (who.every((s) => s < 0)) return null;
      who.forEach((s, i) => { if (s >= 0) np[s] = cells[(i + 1) % 4]; });
    } else if (a.t === 'tool' && L.bedAt[a.c] < 0) {
      // Ivy: a can grows the ivy whose tip is beside this tile onto it; the hoe cuts back the ivy ending here.
      const r = L.roomOf[a.c];
      if (r < 0 || stand === a.c) return null;
      if (a.col === 0) {
        const iv = L.rooms[r].ivies.find((x) => ivyLen(pos[x.slot]) && ivyTip(L, x, pos[x.slot]) === a.c);
        if (!iv) return null;
        const n = ivyLen(pos[iv.slot]) - 1;
        np[iv.slot] = (n << 8) | (pos[iv.slot] & ((1 << (2 * n)) - 1));
        return { pos: np, lever, trail: null };
      }
      if (!ivySoil(L, pos, lever, a.c, r)) return null;
      for (const iv of L.rooms[r].ivies) {
        const v = pos[iv.slot], n = ivyLen(v), tip = ivyTip(L, iv, v);
        if (n >= IVY_MAX || (n && occupant(pos, tip) >= 0)) continue;
        const d = [-L.W, 1, L.W, -1].indexOf(a.c - tip);
        if (d < 0) continue;
        np[iv.slot] = ((n + 1) << 8) | (v & 255) | (d << (2 * n));
        return { pos: np, lever, trail: null };
      }
      return null;
    } else if (a.t === 'tool') {
      const b = L.bedAt[a.c];
      if (stand === a.c || occupant(pos, a.c) >= 0) return null;
      const v = pos[b];
      if (a.col === 0) { if (v === 0) return null; np[b] = 0; }
      else if (v === 0) np[b] = SPROUT + a.col;
      else if (v > SPROUT) np[b] = blend(v - SPROUT, a.col);
      else return null;
      return { pos: np, lever, trail: null };
    } else if (a.t === 'lever') {
      if (!L.rooms[a.room].lever || leverJammed(L, pos, lever, a.room)) return null;
      const nl = lever.slice();
      nl[a.room] = 1 - nl[a.room];
      return { pos: np, lever: nl, trail: null };
    } else return null;
    // A statue resting on the plate flips the pillars. The change may not lift a statue or the player.
    const rm = L.rooms[room];
    let nl = lever;
    if (rm.plate >= 0 && !a.inert) {
      const bit = L.lever0[room] ^ (occupant(np, rm.plate) >= 0 ? 1 : 0);
      if (bit !== lever[room]) {
        nl = lever.slice(); nl[room] = bit;
        if (stand >= 0 && raised(L, nl, stand)) return null;
        for (const s of rm.statues) if (np[s] >= 0 && raised(L, nl, np[s])) return null;
      }
    }
    return { pos: np, lever: nl, trail };
  }
  // Would pulling the pillar lever of `room` be jammed by a statue standing on a pillar about to rise?
  function leverJammed(L, pos, lever, room) {
    const nb = 1 - lever[room];
    return L.rooms[room].pillars.some((pl) => pl.upWhen === nb && occupant(pos, pl.c) >= 0);
  }
  // Gates: a key gate stays open once unlocked; a lever gate flips each time its lever is pulled.
  // `opened` and `bits` are bit masks (gate ids, gate-lever ids).
  function gateOpen(g, opened, bits) {
    return g.kind === 'key' ? ((opened >> g.id) & 1) === 1 : ((g.open0 ? 1 : 0) ^ ((bits >> g.lever) & 1)) === 1;
  }

  // ---------- clues ----------
  function clueStatues(c) { return c.a === undefined ? [] : c.b === undefined ? [c.a] : [c.a, c.b]; }
  function flowerCount(L, pos, room) {
    let k = 0;
    for (const s of L.rooms[room].statues) if (pos[s] >= 0 && flowerAt(L, pos, pos[s])) k++;
    return k;
  }
  function flowerSum(L, pos, room) {
    let k = 0;
    for (const s of L.rooms[room].statues) if (pos[s] >= 0 && flowerAt(L, pos, pos[s])) k += L.statues[s].num;
    return k;
  }
  function byWall(L, p) { return [p - L.W, p + 1, p + L.W, p - 1].some((q) => L.cells[q] === T.WALL || L.cells[q] === T.DOOR); }
  // What statue a has in view along its row and line: other statues, blooms (tall, so the view ends
  // there too), and empty tiles before a blocker.
  function look(L, pos, a) {
    const p = pos[a], room = L.statues[a].room;
    let seen = 0, open = 0, blooms = 0;
    for (let d = 0; d < 4; d++) {
      const dc = dirStep(L, d);
      for (let q = p + dc; L.cells[q] === T.FLOOR && L.roomOf[q] === room; q += dc) {
        if (occupant(pos, q) >= 0) { seen++; break; }
        if (bloomAt(L, pos, q)) { blooms++; break; }
        open++;
      }
    }
    return { seen, open, blooms };
  }
  // Clues about the flowerbeds alone. A statue in hand does not change them.
  // Every state a bed can be in, for clues that name one.
  const BED_STATES = [0, 1, 2, 3, 4, 5, 6, SPROUT + 1, SPROUT + 2, SPROUT + 3];
  function bloomCount(L, pos, r) { return L.rooms[r].beds.filter((b) => isBloom(pos[b.slot])).length; }
  function bedMatches(L, pos, r, b) {
    const W = L.W, col = pos[b.slot];
    return isBloom(col) && [b.c - W, b.c + 1, b.c + W, b.c - 1].some((q) => L.roomOf[q] === r && flowerAt(L, pos, q) === col);
  }
  function bloomSet(L, pos, r) { return new Set(L.rooms[r].beds.map((b) => pos[b.slot]).filter(isBloom)); }
  function bedKinds(L, pos, r) { return bloomSet(L, pos, r).size; }
  function ivyOf(L, slot) { return L.rooms[(slot - IVY_SLOT) >> 1].ivies[(slot - IVY_SLOT) & 1]; }
  function ivyTurns(v) { let k = 0; for (let i = 1; i < ivyLen(v); i++) if (((v >> (2 * i)) & 3) !== ((v >> (2 * i - 2)) & 3)) k++; return k; }
  const beside = (L, c, fn) => [c - L.W, c + 1, c + L.W, c - 1].some(fn);
  function evalIvyClue(L, pos, c) {
    const iv = ivyOf(L, c.iv), v = pos[c.iv], path = ivyPath(L, iv, v), rm = L.rooms[iv.room];
    switch (c.t) {
      case 'ivylen': return ivyLen(v) === c.k;
      case 'ivyturn': return ivyLen(v) >= 2 && ivyTurns(v) === c.k;
      case 'ivyrow': return path.some((q) => (c.axis ? q % L.W - rm.x0 : ((q / L.W) | 0) - rm.y0) === c.row);
      case 'ivytip': { const q = ivyTip(L, iv, v); return ivyLen(v) > 0 && (c.axis ? q % L.W - rm.x0 : ((q / L.W) | 0) - rm.y0) === c.row; }
      case 'ivystart': return ivyLen(v) > 0 && (v & 3) === c.d;
      case 'ivyflower': return path.filter((q) => L.flower[q]).length === c.k;
      case 'ivyrock': return path.some((q) => beside(L, q, (n) => L.cells[n] === T.ROCK));
      case 'ivylonger': return ivyLen(v) > ivyLen(pos[c.iv2]);
      case 'ivybeds': return Math.sign(ivyLen(v) - bloomCount(L, pos, c.r2)) === c.k;
      case 'ivybloom': return path.some((q) => beside(L, q, (n) => bloomAt(L, pos, n)));
    }
    return false;
  }
  function evalBedClue(L, pos, c) {
    if (c.iv !== undefined) return evalIvyClue(L, pos, c);
    if (c.t === 'bedmore') return bloomCount(L, pos, c.r1) > bloomCount(L, pos, c.r2);
    if (c.t === 'bedeven') return bloomCount(L, pos, c.r1) === bloomCount(L, pos, c.r2);
    if (c.t === 'bedshare') {
      // Both gardens must hold a bloom, so "no colour in both" is never true for want of flowers.
      const a = bloomSet(L, pos, c.r1), b = bloomSet(L, pos, c.r2);
      return a.size > 0 && b.size > 0 && [...a].some((v) => b.has(v)) === !!c.k;
    }
    const W = L.W, room = L.rooms[c.room], vals = room.beds.map((b) => pos[b.slot]);
    switch (c.t) {
      case 'bedcount': return vals.filter((v) => v === c.col).length === c.k;
      case 'bedrow': return room.beds.some((b) => (c.axis ? b.c % W - room.x0 : ((b.c / W) | 0) - room.y0) === c.row && pos[b.slot] === c.col);
      case 'bloom': return bloomCount(L, pos, c.room) === c.k;
      case 'bedkinds': return bedKinds(L, pos, c.room) === c.k;
      case 'bedmatch': return room.beds.filter((b) => bedMatches(L, pos, c.room, b)).length === c.k;
      case 'blended': return vals.filter((v) => v >= 4 && v <= 6).length === c.k;
      case 'sprouts': return vals.filter((v) => v > SPROUT).length === c.k;
      case 'bedhue': return vals.some(isBloom) && vals.every((v) => !isBloom(v) || hasHue(v, c.col));
    }
    return false;
  }
  // How a clue names a bed state: "lies bare", "grows purple asters", "holds red sprouts".
  function bedPhrase(v, many) {
    if (v === 0) return many ? 'lie bare' : 'lies bare';
    if (v > SPROUT) return (many ? 'hold ' : 'holds ') + COLOUR_NAMES[v - SPROUT] + ' sprouts';
    return (many ? 'grow ' : 'grows ') + FLOWERS[v];
  }
  // Clues about a whole garden.
  function evalRoomClue(L, pos, c) {
    const W = L.W, room = L.rooms[c.room], S = room.statues;
    for (const s of S) if (pos[s] < 0) return false;
    const X = (s) => pos[s] % W - room.x0, Y = (s) => ((pos[s] / W) | 0) - room.y0;
    const pairs = (fn) => { for (let i = 0; i < S.length; i++) for (let j = i + 1; j < S.length; j++) if (!fn(S[i], S[j])) return false; return true; };
    switch (c.t) {
      case 'count': return flowerCount(L, pos, c.room) === c.k;
      case 'flsum': return flowerSum(L, pos, c.room) === c.k;
      case 'wallsum': { let k = 0; for (const s of S) if (byWall(L, pos[s])) k += L.statues[s].num; return k === c.k; }
      case 'rowcount': return S.filter((s) => Y(s) === c.row).length === c.k;
      case 'colcount': return S.filter((s) => X(s) === c.row).length === c.k;
      case 'near8': {
        const cx = c.cell % W - room.x0, cy = ((c.cell / W) | 0) - room.y0;
        return S.filter((s) => Math.abs(X(s) - cx) <= 1 && Math.abs(Y(s) - cy) <= 1).length === c.k;
      }
      case 'onbed': return S.filter((s) => L.bedAt[pos[s]] >= 0).length === c.k;
      case 'wrapcount': return S.filter((s) => wrapper(L, pos, s)).length === c.k;
      case 'spread': return pairs((a, b) => X(a) !== X(b) && Y(a) !== Y(b));
      case 'apart': return pairs((a, b) => Math.abs(X(a) - X(b)) > 1 || Math.abs(Y(a) - Y(b)) > 1);
      case 'tallnorth': return pairs((a, b) => (L.statues[a].num > L.statues[b].num ? Y(a) < Y(b) : Y(b) < Y(a)));
      case 'tallwest': return pairs((a, b) => (L.statues[a].num > L.statues[b].num ? X(a) < X(b) : X(b) < X(a)));
      case 'group': {
        const got = [S[0]];
        for (let i = 0; i < got.length; i++) for (const s of S) {
          if (!got.includes(s) && Math.abs(X(s) - X(got[i])) + Math.abs(Y(s) - Y(got[i])) === 1) got.push(s);
        }
        return got.length === S.length;
      }
    }
    return false;
  }
  function evalClue(L, pos, c) {
    const W = L.W;
    if (CLUE_TYPES[c.t].pure) return evalBedClue(L, pos, c);
    if (c.a === undefined && c.r1 === undefined) return evalRoomClue(L, pos, c);
    if (c.a !== undefined && pos[c.a] < 0) return false;
    if (c.b !== undefined && pos[c.b] < 0) return false;
    const pa = pos[c.a], pb = pos[c.b];
    const ax = pa % W, ay = (pa / W) | 0, bx = pb % W, by = (pb / W) | 0;
    const ra = c.a !== undefined ? L.rooms[L.statues[c.a].room] : null, rb = c.b !== undefined ? L.rooms[L.statues[c.b].room] : null;
    switch (c.t) {
      case 'mirror': return (ax - ra.x0) + (bx - ra.x0) === ra.w - 1 && (ay - ra.y0) + (by - ra.y0) === ra.h - 1;
      case 'sight': return look(L, pos, c.a).seen === c.k;
      case 'range': return look(L, pos, c.a).open === c.k;
      case 'bloomsee': return look(L, pos, c.a).blooms === c.k;
      case 'ownrow': return ay - ra.y0 + 1 === L.statues[c.a].num;
      case 'owncol': return ax - ra.x0 + 1 === L.statues[c.a].num;
      case 'sumfl': return flowerSum(L, pos, c.r1) > flowerSum(L, pos, c.r2);
      case 'adj': return Math.abs(ax - bx) + Math.abs(ay - by) === 1;
      case 'diag': return Math.abs(ax - bx) === 1 && Math.abs(ay - by) === 1;
      // Rows are measured from each statue's own north wall, so they compare across gardens.
      case 'row': return ay - L.rooms[L.statues[c.a].room].y0 === by - L.rooms[L.statues[c.b].room].y0;
      case 'north': return ay - L.rooms[L.statues[c.a].room].y0 < by - L.rooms[L.statues[c.b].room].y0;
      case 'col': return ax === bx;
      case 'west': return ax < bx;
      case 'dist': return Math.abs(ax - bx) + Math.abs(ay - by) === c.k;
      case 'sees': {
        if (ax !== bx && ay !== by) return false;
        const step = ax === bx ? (by > ay ? W : -W) : (bx > ax ? 1 : -1);
        let q = pa + step, n = 0;
        while (q !== pb) { if (L.cells[q] !== T.FLOOR || occupant(pos, q) >= 0 || bloomAt(L, pos, q)) return false; q += step; n++; }
        return n >= 1;
      }
      case 'on': return flowerAt(L, pos, pa) === c.col;
      case 'bare': return flowerAt(L, pos, pa) === 0;
      case 'samecolor': return flowerAt(L, pos, pa) !== 0 && flowerAt(L, pos, pa) === flowerAt(L, pos, pb);
      case 'bednear': return [pa - W, pa + 1, pa + W, pa - 1].some((q) => L.bedAt[q] >= 0 && pos[L.bedAt[q]] === c.col);
      case 'wrap': return wrapper(L, pos, c.a) === ivyOf(L, c.iv);
      case 'ivynear': {
        const iv = ivyOf(L, c.iv), cells = [iv.root].concat(ivyPath(L, iv, pos[c.iv]));
        return wrapper(L, pos, c.a) !== iv && beside(L, pa, (n) => cells.includes(n));
      }
      case 'wall': return byWall(L, pa);
      case 'rock': return [pa - W, pa + 1, pa + W, pa - 1].some((q) => L.cells[q] === T.ROCK);
      case 'morefl': return flowerCount(L, pos, c.r1) > flowerCount(L, pos, c.r2);
    }
    return false;
  }
  function statueLabel(L, s) {
    const st = L.statues[s];
    return st.emoji + ' ' + st.name;
  }
  function clueText(L, c) {
    // A sign names a garden only where the reader could not tell which one it means. Every animal
    // and every ivy colour is found once on the grounds, so a clue about one of those needs no name.
    // A clue about a whole garden needs one, unless it speaks of plants that only one garden has.
    const A = c.a !== undefined ? statueLabel(L, c.a) : '';
    const B = c.b !== undefined ? statueLabel(L, c.b) : '';
    const bedRooms = L.rooms.filter((x) => x.beds.length).length, ivyRooms = L.rooms.filter((x) => x.ivies.length).length;
    const named = c.room !== undefined && c.a === undefined && L.rooms.length > 1 &&
      !(CLUE_TYPES[c.t].bed && bedRooms === 1) && !(c.t === 'wrapcount' && ivyRooms === 1);
    const G = named ? 'the ' + L.rooms[c.room].name + ' Garden' : '';
    const inG = named ? ' in ' + G : '', ofG = named ? ' of ' + G : '';
    const lead = (s) => (named ? 'In ' + G + ', ' + s : s[0].toUpperCase() + s.slice(1));
    const pair = L.rooms.length === 2;
    const IV = c.iv !== undefined ? ivyOf(L, c.iv).name + ' ivy' : '';
    const many = (k, one, more) => (k === 0 ? 'No statue ' + one : 'Exactly ' + k + (k === 1 ? ' statue ' + one : ' statues ' + more));
    switch (c.t) {
      case 'mirror': return A + ' and ' + B + ' stand exactly opposite each other across the middle of their garden.';
      case 'sight': return A + (c.k === 0 ? ' has no other statue in view' : ' has exactly ' + c.k + (c.k === 1 ? ' other statue' : ' other statues') + ' in view') + ' along its row and its line, before anything blocks the way.';
      case 'range': return 'Looking north, east, south and west, ' + A + ' has exactly ' + c.k + (c.k === 1 ? ' empty tile' : ' empty tiles') + ' in view before a wall, rock' + (L.rooms[c.room].beds.length ? ', bloom' : '') + ' or statue blocks the way.';
      case 'ownrow': return A + ' stands in the row that matches its number, counting from the north wall.';
      case 'owncol': return A + ' stands in the line that matches its number, counting from the west wall.';
      case 'rowcount': return many(c.k, 'stands', 'stand') + ' in the ' + ORD[c.row] + ' row from the north wall' + ofG + '.';
      case 'colcount': return many(c.k, 'stands', 'stand') + ' in the ' + ORD[c.row] + ' line from the west wall' + ofG + '.';
      case 'near8': return many(c.k, 'stands', 'stand') + ' on the 8 tiles around this rock.';
      case 'bedcount': return (c.k === 0 ? 'No flowerbed' : 'Exactly ' + c.k + (c.k === 1 ? ' flowerbed' : ' flowerbeds')) + inG + ' ' + bedPhrase(c.col, c.k > 1) + '.';
      case 'bedrow': return 'A flowerbed in the ' + ORD[c.row] + (c.axis ? ' line from the west wall' : ' row from the north wall') + ofG + ' ' + bedPhrase(c.col) + '.';
      case 'bloom': return (c.k === 0 ? 'No flowerbed' + inG + ' is' : 'Exactly ' + c.k + (c.k === 1 ? ' flowerbed' + inG + ' is' : ' flowerbeds' + inG + ' are')) + ' in bloom.';
      case 'bedkinds': return 'The flowerbeds' + ofG + ' bloom in exactly ' + ['no', 'one colour', 'two colours', 'three colours', 'four colours'][c.k] + '.';
      case 'blended': return (c.k === 0 ? 'No bloom' + inG + ' is' : 'Exactly ' + c.k + (c.k === 1 ? ' bloom' + inG + ' is' : ' blooms' + inG + ' are')) + ' a blend of two colours.';
      case 'sprouts': return (c.k === 0 ? 'No flowerbed' + inG + ' is' : 'Exactly ' + c.k + (c.k === 1 ? ' flowerbed' + inG + ' is' : ' flowerbeds' + inG + ' are')) + ' left in sprouts.';
      case 'bedhue': return 'Every bloom' + inG + ' has ' + COLOUR_NAMES[c.col] + ' in it, and there is at least one.';
      case 'bloomsee': return 'Looking north, east, south and west, ' + A + (c.k === 0 ? ' sees no bloom.' : ' sees exactly ' + c.k + (c.k === 1 ? ' bloom.' : ' blooms.'));
      case 'bedmatch': return (c.k === 0 ? 'No flowerbed' + inG + ' grows' : 'Exactly ' + c.k + (c.k === 1 ? ' flowerbed' + inG + ' grows' : ' flowerbeds' + inG + ' each grow')) +
        ' the same flower as a tile right beside it.';
      case 'bedeven': return pair ? 'The two gardens have the same number of flowerbeds in bloom.' : 'The ' + L.rooms[c.r1].name + ' Garden and the ' + L.rooms[c.r2].name + ' Garden have the same number of flowerbeds in bloom.';
      case 'bedshare': return pair ? (c.k ? 'Some flower colour blooms in a flowerbed of both gardens.' : 'Both gardens have flowerbeds in bloom, but no flower colour blooms in both.') : (c.k ? 'Some flower colour blooms in a flowerbed of both the ' : 'Both have flowerbeds in bloom, but no flower colour blooms in both the ') + L.rooms[c.r1].name + ' Garden and the ' + L.rooms[c.r2].name + ' Garden.';
      case 'bedmore': return 'More flowerbeds are in bloom in the ' + L.rooms[c.r1].name + ' Garden than in the ' + L.rooms[c.r2].name + ' Garden.';
      case 'onbed': return many(c.k, 'stands', 'stand') + ' on a flowerbed' + inG + '.';
      case 'bednear': return 'A flowerbed right beside ' + A + ' ' + bedPhrase(c.col) + '.';
      case 'ivylen': return c.k === 0 ? 'The ' + IV + ' has not grown at all.' : 'The ' + IV + ' has grown exactly ' + c.k + (c.k === 1 ? ' tile' : ' tiles') + ' from its root.';
      case 'ivyturn': return c.k === 0 ? 'The ' + IV + ' grows in a straight line, at least two tiles long.' : 'The ' + IV + ' turns exactly ' + (c.k === 1 ? 'once.' : c.k === 2 ? 'twice.' : c.k + ' times.');
      case 'ivyrow': return 'The ' + IV + ' reaches into the ' + ORD[c.row] + (c.axis ? ' line from the west wall' : ' row from the north wall') + ' of its garden.';
      case 'ivytip': return 'The tip of the ' + IV + ' lies in the ' + ORD[c.row] + (c.axis ? ' line from the west wall' : ' row from the north wall') + ' of its garden.';
      case 'ivystart': return 'From its root, the ' + IV + ' first grows ' + ['north', 'east', 'south', 'west'][c.d] + '.';
      case 'ivyflower': return c.k === 0 ? 'The ' + IV + ' covers no flowers.' : 'The ' + IV + ' covers exactly ' + c.k + (c.k === 1 ? ' tile' : ' tiles') + ' of flowers.';
      case 'ivyrock': return 'The ' + IV + ' grows right beside a rock.';
      case 'ivylonger': return 'The ' + IV + ' has grown longer than the ' + ivyOf(L, c.iv2).name + ' ivy.';
      case 'ivybeds': return 'The ' + IV + ' has grown over ' + (c.k > 0 ? 'more tiles than' : c.k < 0 ? 'fewer tiles than' : 'exactly as many tiles as') + (bedRooms === 1 ? ' there are flowerbeds in bloom.' : ' the ' + L.rooms[c.r2].name + ' Garden has flowerbeds in bloom.');
      case 'ivybloom': return 'The ' + IV + ' grows right beside a flowerbed in bloom.';
      case 'wrap': return 'The ' + IV + ' wraps ' + A + '.';
      case 'wrapcount': return c.k === 0 ? 'No statue' + inG + ' is wrapped in ivy.' : 'Exactly ' + c.k + (c.k === 1 ? ' statue' + inG + ' is' : ' statues' + inG + ' are') + ' wrapped in ivy.';
      case 'ivynear': return A + ' stands right beside the ' + IV + ', but is not wrapped by it.';
      case 'spread': return lead('no two statues share a row or a north-to-south line.');
      case 'apart': return lead('no two statues touch, not even corner to corner.');
      case 'group': return lead('the statues all stand together, each side by side with another, in one group.');
      case 'flsum': return 'The numbers of the statues standing among flowers' + inG + ' add up to ' + c.k + '.';
      case 'wallsum': return 'The numbers of the statues standing against a wall' + ofG + ' add up to ' + c.k + '.';
      case 'tallnorth': return lead('the higher a statue\'s number, the further north it stands. No two share a row.');
      case 'tallwest': return lead('the higher a statue\'s number, the further west it stands. No two share a line.');
      case 'sumfl': return 'The numbers of statues among flowers add up to more in the ' + L.rooms[c.r1].name + ' Garden than in the ' + L.rooms[c.r2].name + ' Garden.';
      case 'adj': return A + ' stands right beside ' + B + ', side by side.';
      case 'diag': return A + ' and ' + B + ' touch corner to corner.';
      case 'row': return A + ' and ' + B + ' stand in the same west-to-east row.';
      case 'col': return A + ' and ' + B + ' stand in the same north-to-south line.';
      case 'north': return c.cross ? A + ' stands closer to its north wall than ' + B + ' does to its own.' : A + ' stands further north than ' + B + '.';
      case 'west': return A + ' stands further west than ' + B + '.';
      case 'dist': return A + ' and ' + B + ' are exactly ' + c.k + ' steps apart.';
      case 'sees': return A + ' and ' + B + ' face each other along a straight line, with a gap and nothing between them.';
      case 'on': return A + ' stands among the ' + FLOWERS[c.col] + '.';
      case 'bare': return A + ' stands on a tile where no flowers grow.';
      case 'samecolor': return A + ' and ' + B + ' stand among flowers of the same colour.';
      case 'wall': return A + ' stands against a garden wall.';
      case 'rock': return A + ' stands right beside a rock.';
      case 'count': {
        return c.k === 0 ? 'No statue' + inG + ' stands among flowers.'
          : 'Exactly ' + c.k + (c.k === 1 ? ' statue' : ' statues') + inG + (c.k === 1 ? ' stands' : ' stand') + ' among flowers.';
      }
      case 'morefl': return 'More statues stand among flowers in the ' + L.rooms[c.r1].name + ' Garden than in the ' + L.rooms[c.r2].name + ' Garden.';
    }
    return '';
  }

  // ---------- plot solver ----------
  function flood(L, pos, lever, room, seed, stamp, gen) {
    const W = L.W, door = L.rooms[room].doorCell, stack = [seed];
    // Statue tiles are marked -gen first, so the walk below needs no search for who stands where.
    for (const s of L.rooms[room].statues) if (pos[s] >= 0) stamp[pos[s]] = -gen;
    stamp[seed] = gen;
    let hasDoor = false, min = seed;
    while (stack.length) {
      const c = stack.pop();
      if (c === door) hasDoor = true;
      if (c < min) min = c;
      for (let d = 0; d < 4; d++) {
        const n = c + (d === 0 ? -W : d === 1 ? 1 : d === 2 ? W : -1);
        if (stamp[n] === gen || stamp[n] === -gen) continue;
        if (n === door || (L.cells[n] === T.FLOOR && L.roomOf[n] === room && !raised(L, lever, n))) {
          stamp[n] = gen; stack.push(n);
        }
      }
    }
    return { hasDoor, min };
  }

  // Breadth-first search over everything the player can do to one plot.
  // Returns every statue arrangement the plot can be brought into, or null if too large.
  // `off` switches gadgets off ({lever, plate, winch, spin, tools}), to test whether they matter.
  function solveRoom(L, r, off) {
    off = off || {};
    const room = L.rooms[r], S = room.statues, SL = room.slots, W = L.W, N = L.W * L.H;
    const DC = [-W, 1, W, -1];
    const lever = L.lever0.slice();
    const stampA = new Int32Array(N), stampB = new Int32Array(N), stampC = new Int32Array(N);
    let gen = 0;
    const states = [], seen = new Map();
    function add(pos, bit, seedCell, depth, parent, move) {
      const keep = lever[r]; lever[r] = bit;
      const f = flood(L, pos, lever, r, seedCell, stampC, ++gen);
      lever[r] = keep;
      let key = '';
      for (const i of SL) key += pos[i] + ',';
      const full = key + bit + '|' + (f.hasDoor ? 'D' : f.min);
      if (seen.has(full)) return;
      seen.set(full, states.length);
      states.push({ pos, bit, seed: f.hasDoor ? room.doorCell : f.min, D: f.hasDoor, depth, parent, move, akey: key });
    }
    add(startPos(L), L.lever0[r], room.doorCell, 0, -1, null);
    for (let i = 0; i < states.length; i++) {
      if (states.length > STATE_CAP) return null;
      spend(8);
      const s = states[i], pos = s.pos;
      lever[r] = s.bit;
      const g = ++gen;
      flood(L, pos, lever, r, s.seed, stampA, g);
      for (const si of S) {
        const p = pos[si];
        if (L.statues[si].mech === 'carry') {
          if (room.ivies.length && wrapper(L, pos, si)) continue;
          if (stampA[p - W] !== g && stampA[p + 1] !== g && stampA[p + W] !== g && stampA[p - 1] !== g) continue;
          const np = pos.slice(); np[si] = -1;
          const g2 = ++gen;
          flood(L, np, lever, r, p, stampB, g2);
          for (const c of room.cellList) {
            if (c === p || !statueFree(L, np, lever, c, r)) continue;
            for (let d = 0; d < 4; d++) {
              const n = c + DC[d];
              if (stampB[n] !== g2) continue;
              const res = act(L, np, lever, { t: 'put', s: si, c, inert: off.plate }, n);
              if (res) add(res.pos, res.lever[r], n, s.depth + 1, i, { t: 'carry', s: si, c, n });
            }
          }
        } else {
          for (let d = 0; d < 4; d++) {
            const q = p - DC[d];
            if (stampA[q] !== g) continue;
            const res = act(L, pos, lever, { t: 'move', s: si, d, inert: off.plate }, q);
            if (res) add(res.pos, res.lever[r], q, s.depth + 1, i, { t: 'move', s: si, d, n: q });
          }
        }
      }
      if (!off.winch) {
        for (let wi = 0; wi < room.winches.length; wi++) {
          const w = room.winches[wi];
          if (stampA[w.stand] !== g) continue;
          const res = act(L, pos, lever, { t: 'winch', room: r, i: wi, inert: off.plate }, w.stand);
          if (res) add(res.pos, res.lever[r], w.stand, s.depth + 1, i, { t: 'winch', room: r, i: wi, n: w.stand });
        }
      }
      if (room.spin && !off.spin && stampA[room.spin.stand] === g) {
        const res = act(L, pos, lever, { t: 'spin', room: r, inert: off.plate }, room.spin.stand);
        if (res) add(res.pos, res.lever[r], room.spin.stand, s.depth + 1, i, { t: 'spin', room: r, n: room.spin.stand });
      }
      // Tools: the player stands on any tile beside the bed that can be walked to.
      if (!off.tools) {
        for (const b of room.beds) {
          let q = -1;
          for (let d = 0; d < 4 && q < 0; d++) if (stampA[b.c + DC[d]] === g) q = b.c + DC[d];
          if (q < 0) continue;
          for (const col of L.toolCols) {
            const res = act(L, pos, lever, { t: 'tool', c: b.c, col }, q);
            if (res) add(res.pos, s.bit, q, s.depth + 1, i, { t: 'tool', c: b.c, col, n: q });
          }
        }
        // Ivy: water a tile beside a tip (any can does the same), or cut a tip back with the hoe.
        const can = L.toolCols.find((c) => c > 0), hoe = L.toolCols.includes(0);
        for (const iv of room.ivies) {
          const v = pos[iv.slot], tip = ivyTip(L, iv, v), targets = [];
          if (can !== undefined) for (let d = 0; d < 4; d++) targets.push([tip + DC[d], can]);
          if (hoe && ivyLen(v)) targets.push([tip, 0]);
          for (const [c, col] of targets) {
            let q = -1;
            for (let d = 0; d < 4 && q < 0; d++) if (stampA[c + DC[d]] === g) q = c + DC[d];
            if (q < 0) continue;
            const res = act(L, pos, lever, { t: 'tool', c, col }, q);
            if (res) add(res.pos, s.bit, q, s.depth + 1, i, { t: 'tool', c, col, n: q });
          }
        }
      }
      if (room.lever && !off.lever && s.D && !leverJammed(L, pos, lever, r)) {
        add(pos, 1 - s.bit, room.doorCell, s.depth + 1, i, { t: 'lever', room: r });
      }
    }
    // Collapse states to distinct arrangements. dD = fewest moves that leave the player free to walk out.
    const byKey = new Map(), arrs = [];
    for (let i = 0; i < states.length; i++) {
      const s = states[i];
      let a = byKey.get(s.akey);
      if (!a) { a = { key: s.akey, arr: SL.map((k) => s.pos[k]), dD: -1, sD: -1 }; byKey.set(s.akey, a); arrs.push(a); }
      if (s.D && a.dD < 0) { a.dD = s.depth; a.sD = i; }
    }
    return { states, arrs, byKey };
  }
  function pathTo(sol, idx) {
    const out = [];
    for (let i = idx; i >= 0 && sol.states[i].move; i = sol.states[i].parent) out.push(sol.states[i].move);
    return out.reverse();
  }

  // ---------- maze ----------
  // Lattice maze: corridor nodes sit on odd coordinates, hedges between them. Plots are walled
  // rectangles dropped onto the lattice first; the maze grows around them.
  function buildWorld(R, plan) {
    const n = plan.rooms.length;
    const W = plan.W, H = plan.H, N = W * H;
    const L = {
      W, H, cells: new Uint8Array(N).fill(T.HEDGE), roomOf: new Int8Array(N).fill(-1), flower: new Uint8Array(N),
      pillarAt: new Array(N).fill(null), fixtureAt: new Array(N).fill(null),
      gateAt: new Array(N).fill(null), keyAt: new Array(N).fill(null),
      pond: new Uint8Array(N), moss: new Uint8Array(N), arrow: new Int8Array(N).fill(-1),
      bedAt: new Int8Array(N).fill(-1), toolAt: new Array(N).fill(null), tools: [], toolCols: [],
      rooms: [], statues: [], lever0: [], fixtures: [], clues: [], gates: [], keys: [], gateLevers: 0,
      marvels: [], sillyCell: -1,
    };
    const names = R.shuffle(PLOT_NAMES);
    const rects = [];
    for (let r = 0; r < n; r++) {
      const w = plan.rooms[r].w, h = plan.rooms[r].h;
      let placed = null;
      for (let tries = 0; tries < 300 && !placed; tries++) {
        const ox = 2 * R.int(1, (W - w - 4) / 2), oy = 2 * R.int(1, (H - h - 4) / 2);
        if (rects.some((q) => ox < q.ox + q.w + 3 && q.ox < ox + w + 3 && oy < q.oy + q.h + 3 && q.oy < oy + h + 3)) continue;
        placed = { ox, oy, w, h };
      }
      if (!placed) return null;
      rects.push(placed);
      const cellList = [];
      for (let y = placed.oy; y <= placed.oy + h + 1; y++) for (let x = placed.ox; x <= placed.ox + w + 1; x++) {
        const c = y * W + x, edge = x === placed.ox || y === placed.oy || x === placed.ox + w + 1 || y === placed.oy + h + 1;
        L.cells[c] = edge ? T.WALL : T.FLOOR;
        if (!edge) { L.roomOf[c] = r; cellList.push(c); }
      }
      L.rooms.push({
        x0: placed.ox + 1, y0: placed.oy + 1, w, h, name: names[r], cellList, statues: [], pillars: [], lever: false,
        winches: [], spin: null, plate: -1, gadgets: [], beds: [], ivies: [], slots: [],
        doorCell: 0, frontCell: 0, outCell: 0,
      });
      L.lever0.push(0);
    }
    // Marvel sites: a solid 3x3 block for a great tree, fountain and the like, with a walk all round it.
    // A site that finds no room is simply left out.
    for (let m = 0; m < plan.marvels; m++) {
      for (let tries = 0; tries < 80; tries++) {
        const ox = 2 * R.int(1, (W - 5) / 2), oy = 2 * R.int(1, (H - 7) / 2);
        if (rects.some((q) => ox < q.ox + q.w + 3 && q.ox < ox + 4 && oy < q.oy + q.h + 3 && q.oy < oy + 4)) continue;
        rects.push({ ox, oy, w: 1, h: 1 });
        for (let y = oy; y <= oy + 2; y++) for (let x = ox; x <= ox + 2; x++) L.cells[y * W + x] = T.MARVEL;
        L.marvels.push({ c: (oy + 1) * W + ox + 1 });
        break;
      }
    }
    // Carve corridors with a randomised depth-first walk.
    let sx = (W >> 1) | 1, sy = H - 2;
    L.start = sy * W + sx;
    if (L.cells[L.start] !== T.HEDGE) return null;
    const stack = [L.start];
    L.cells[L.start] = T.PATH;
    while (stack.length) {
      const c = stack[stack.length - 1], x = c % W, y = (c / W) | 0;
      const opts = [];
      for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
        const nx = x + 2 * dx, ny = y + 2 * dy;
        if (nx < 1 || ny < 1 || nx > W - 2 || ny > H - 2) continue;
        if (L.cells[ny * W + nx] !== T.HEDGE || L.cells[(y + dy) * W + x + dx] !== T.HEDGE) continue;
        opts.push([dx, dy]);
      }
      if (!opts.length) { stack.pop(); continue; }
      const [dx, dy] = R.pick(opts);
      L.cells[(y + dy) * W + x + dx] = T.PATH;
      const nc = (y + 2 * dy) * W + x + 2 * dx;
      L.cells[nc] = T.PATH; stack.push(nc);
    }
    // Many extra openings turn the tree into an open garden with loops rather than a tight maze.
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      if ((x + y) % 2 === 0 || L.cells[y * W + x] !== T.HEDGE) continue;
      const a = x % 2 === 0 ? y * W + x - 1 : (y - 1) * W + x, b = x % 2 === 0 ? y * W + x + 1 : (y + 1) * W + x;
      if (L.cells[a] === T.PATH && L.cells[b] === T.PATH && R.r() < 0.3) L.cells[y * W + x] = T.PATH;
    }
    // Lone hedge pillars left standing in the open mostly go, making small lawns.
    for (let y = 2; y < H - 2; y += 2) for (let x = 2; x < W - 2; x += 2) {
      const c = y * W + x;
      if (L.cells[c] === T.HEDGE && [c - W, c + 1, c + W, c - 1].every((q) => L.cells[q] === T.PATH) && R.r() < 0.7) L.cells[c] = T.PATH;
    }
    for (const mv of L.marvels) {
      const cx = mv.c % W, cy = (mv.c / W) | 0;
      for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) {
        if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) === 2 && L.cells[y * W + x] === T.HEDGE) L.cells[y * W + x] = T.PATH;
      }
    }
    // One door per plot, onto a corridor node.
    for (const room of L.rooms) {
      const opts = [];
      for (let x = room.x0; x < room.x0 + room.w; x += 2) {
        opts.push([(room.y0 - 1) * W + x, W]); opts.push([(room.y0 + room.h) * W + x, -W]);
      }
      for (let y = room.y0; y < room.y0 + room.h; y += 2) {
        opts.push([y * W + room.x0 - 1, 1]); opts.push([y * W + room.x0 + room.w, -1]);
      }
      const ok = opts.filter(([c, inward]) => L.cells[c - inward] === T.PATH);
      if (!ok.length) return null;
      const [c, inward] = R.pick(ok);
      L.cells[c] = T.DOOR;
      room.doorCell = c; room.frontCell = c + inward; room.outCell = c - inward;
    }
    return L;
  }

  function clearRoom(L, r) {
    const room = L.rooms[r];
    for (const c of room.cellList) { L.cells[c] = T.FLOOR; L.flower[c] = 0; L.pillarAt[c] = null; L.pond[c] = 0; L.moss[c] = 0; L.arrow[c] = -1; L.bedAt[c] = -1; }
    L.statues.length = room.statues.length ? room.statues[0] : L.statues.length;
    room.statues = []; room.pillars = []; room.winches = []; room.spin = null; room.plate = -1; room.gadgets = []; room.beds = []; room.ivies = []; room.slots = [];
  }

  function fillRoom(R, L, r, plan) {
    const room = L.rooms[r], W = L.W, front = room.frontCell, area = room.w * room.h, G = plan.gadgets;
    const DC = [-W, 1, W, -1];
    let free = R.shuffle(room.cellList.filter((c) => c !== front));
    const take = (k) => free.splice(0, k);
    const drop = (c) => { const i = free.indexOf(c); if (i >= 0) free.splice(i, 1); };
    const soft = [];   // special tiles a statue may still start on
    if (G.spin) {
      const opts = [];
      for (const c of room.cellList) { const q = [c, c + 1, c + W + 1, c + W]; if (q.every((x) => free.includes(x))) opts.push(q); }
      if (!opts.length) return false;
      const q = R.pick(opts);
      q.forEach((c) => { drop(c); soft.push(c); });
      room.spin = { cells: q, stand: -1, cell: -1 };
    }
    for (const c of take(R.int(1, area >= 25 ? (G.spin ? 3 : 4) : 2))) L.cells[c] = T.ROCK;
    if (G.pond) for (const c of take(R.int(1, 3))) L.pond[c] = 1;
    if (G.bed) {
      // With a hoe about, beds may start in flower; with cans alone they start bare.
      const hoe = plan.tools.includes(0), cans = plan.tools.some((t) => t > 0);
      take(G.bed).forEach((c, i) => {
        const b = { c, slot: BED_SLOT + r * 4 + i, start: !hoe ? 0 : R.pick(BED_STATES.slice(cans ? 0 : 1)) };
        room.beds.push(b); L.bedAt[c] = b.slot; soft.push(c);
      });
      if (!room.beds.length) return false;
    }
    if (G.ivy) {
      // Each root needs room to grow: two or more open tiles beside it.
      for (let i = 0; i < G.ivy; i++) {
        const c = free.find((x) => DC.filter((d) => free.includes(x + d)).length >= 2);
        if (c === undefined) return false;
        drop(c);
        room.ivies.push({ root: c, slot: IVY_SLOT + r * 2 + i, room: r, name: IVY_NAMES[r * 2 + i] });
      }
    }
    const colours = R.shuffle([1, 2, 3]).slice(0, R.int(2, 3));
    const flowerPool = R.shuffle(free.concat([front]));
    let fi = 0;
    for (const col of colours) for (let k = R.int(2, 4); k > 0 && fi < flowerPool.length; k--) L.flower[flowerPool[fi++]] = col;
    const pillars = plan.lever || G.plate;
    room.lever = !!plan.lever;
    L.lever0[r] = pillars ? R.int(0, 1) : 0;
    if (pillars) {
      const spots = free.filter((c) => !L.flower[c]);
      const cnt = Math.min(spots.length, R.int(1, 2));
      for (let k = 0; k < cnt; k++) {
        const c = spots[k], pl = { c, room: r, upWhen: cnt === 2 ? k : R.int(0, 1) };
        room.pillars.push(pl); L.pillarAt[c] = pl;
        free.splice(free.indexOf(c), 1);
      }
      if (!cnt) return false;
    }
    if (G.plate) {
      const c = free.find((x) => !L.flower[x]);
      if (c === undefined) return false;
      room.plate = c; drop(c);
    }
    if (G.moss) for (const c of take(R.int(2, 4))) { L.moss[c] = 1; L.flower[c] = 0; soft.push(c); }
    if (G.arrow) for (const c of take(R.int(2, 3))) { L.arrow[c] = R.int(0, 3); L.flower[c] = 0; }
    // Winch and turntable crank hang on the wall; the player works them from the tile in front.
    const walls = [];
    for (const c of room.cellList) {
      if (L.cells[c] !== T.FLOOR || L.pillarAt[c] || L.pond[c] || c === room.plate || (room.spin && room.spin.cells.includes(c))) continue;
      for (const dc of DC) if (L.cells[c + dc] === T.WALL) walls.push({ cell: c + dc, stand: c, step: dc });
    }
    const wl = R.shuffle(walls), used = [];
    if (G.winch) {
      const w = wl.find((o) => { let n = 0; for (let q = o.stand - o.step; L.roomOf[q] === r; q -= o.step) if (L.cells[q] === T.FLOOR) n++; return n >= 2; });
      if (!w) return false;
      const line = [];
      for (let q = w.stand - w.step; L.roomOf[q] === r; q -= w.step) line.push(q);
      room.winches.push({ cell: w.cell, stand: w.stand, step: w.step, line }); used.push(w.cell);
    }
    if (G.spin) {
      const w = wl.find((o) => !used.includes(o.cell));
      if (!w) return false;
      room.spin.stand = w.stand; room.spin.cell = w.cell;
    }
    room.gadgets = Object.keys(G).filter((k) => G[k]);
    const stands = room.winches.map((w) => w.stand).concat(room.spin ? [room.spin.stand] : []);
    const starts = R.shuffle(free.concat(soft)).filter((c) => !stands.includes(c));
    if (starts.length < plan.mechs.length + 3) return false;
    plan.mechs.forEach((mech, k) => {
      const idx = L.statues.length, an = plan.animals[k];
      L.statues.push({ id: idx, room: r, mech, emoji: an.e, name: an.n, num: plan.nums[k], twin: -1, start: starts[k] });
      room.statues.push(idx);
    });
    const tw = room.statues.filter((s) => L.statues[s].mech === 'twin');
    if (tw.length === 2) { L.statues[tw[0]].twin = tw[1]; L.statues[tw[1]].twin = tw[0]; }
    room.slots = room.statues.concat(room.beds.map((b) => b.slot), room.ivies.map((iv) => iv.slot));
    return true;
  }

  function allTrueClues(L, pos, lang) {
    const out = [], n = L.statues.length;
    const push = (c) => {
      const ss = clueStatues(c);
      if (c.r1 !== undefined) { c.cross = true; c.rooms = [c.r1, c.r2]; }
      else if (!ss.length) { c.cross = false; c.rooms = [c.room]; }
      else {
        const ra = L.statues[ss[0]].room, rb = ss.length > 1 ? L.statues[ss[1]].room : ra;
        c.cross = ra !== rb; c.room = ra; c.rooms = c.cross ? [ra, rb] : [ra];
      }
      if (evalClue(L, pos, c)) out.push(c);
    };
    const W = L.W;
    // Bed states this garden's tools (or its beds' starting states) can show.
    const cans = L.toolCols.filter((c) => c > 0), starts = L.rooms.flatMap((rm) => rm.beds.map((b) => b.start));
    const bedStates = BED_STATES.filter((v) => v === 0 || starts.includes(v) ||
      (v > SPROUT ? cans.includes(v - SPROUT) : v <= 3 ? cans.includes(v) : cans.some((a) => cans.some((b) => blend(a, b) === v))));
    for (const t of lang) {
      const def = CLUE_TYPES[t];
      if (def.ivy) {
        const all = L.rooms.flatMap((rm) => rm.ivies);
        for (const iv of all) {
          const v = pos[iv.slot], rm = L.rooms[iv.room], r = iv.room, iv0 = iv.slot;
          if (t === 'ivylen') push({ t, room: r, iv: iv0, k: ivyLen(v) });
          else if (t === 'ivyturn') { if (ivyLen(v) >= 2) push({ t, room: r, iv: iv0, k: ivyTurns(v) }); }
          else if (t === 'ivyrow') {
            const rx = iv.root % W - rm.x0, ry = ((iv.root / W) | 0) - rm.y0;
            const rows = new Set(), lines = new Set();
            for (const q of ivyPath(L, iv, v)) {
              const x = q % W - rm.x0, y = ((q / W) | 0) - rm.y0;
              if (y !== ry) rows.add(y);
              if (x !== rx) lines.add(x);
            }
            for (const y of rows) push({ t, room: r, iv: iv0, axis: 0, row: y });
            for (const x of lines) push({ t, room: r, iv: iv0, axis: 1, row: x });
          } else if (t === 'ivytip') {
            if (ivyLen(v)) { const q = ivyTip(L, iv, v); push({ t, room: r, iv: iv0, axis: 0, row: ((q / W) | 0) - rm.y0 }); push({ t, room: r, iv: iv0, axis: 1, row: q % W - rm.x0 }); }
          } else if (t === 'ivystart') { if (ivyLen(v)) push({ t, room: r, iv: iv0, d: v & 3 }); }
          else if (t === 'ivyflower') push({ t, room: r, iv: iv0, k: ivyPath(L, iv, v).filter((q) => L.flower[q]).length });
          else if (t === 'ivyrock' || (t === 'ivybloom' && rm.beds.length)) push({ t, room: r, iv: iv0 });
          else if (t === 'ivylonger') {
            for (const o of all) {
              if (o === iv) continue;
              if (o.room === r) push({ t, room: r, iv: iv0, iv2: o.slot });
              else push({ t, r1: r, r2: o.room, iv: iv0, iv2: o.slot });
            }
          } else if (t === 'wrap' || t === 'ivynear') { for (const a of rm.statues) push({ t, a, iv: iv0 }); }
        }
        if (t === 'wrapcount') L.rooms.forEach((rm, r) => { if (rm.ivies.length) push({ t, room: r, k: rm.statues.filter((s) => wrapper(L, pos, s)).length }); });
        continue;
      }
      if (def.pair) {
        for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
          if (a === b || (!def.ordered && a > b)) continue;
          const same = L.statues[a].room === L.statues[b].room;
          if (same ? def.xonly : !def.cross) continue;
          if (t === 'dist') { for (let k = 2; k <= 4; k++) push({ t, a, b, k }); } else push({ t, a, b });
        }
      } else if (def.single) {
        for (let a = 0; a < n; a++) {
          if (t === 'on') { for (let col = 1; col <= 3; col++) push({ t, a, col }); }
          else if (t === 'bednear') { if (L.rooms[L.statues[a].room].beds.length) for (const col of bedStates) push({ t, a, col }); }
          else if (t === 'bloomsee') {
            const rm = L.rooms[L.statues[a].room];
            if (rm.beds.length && !rm.pillars.length) push({ t, a, k: look(L, pos, a).blooms });
          }
          else if (t === 'sight' || t === 'range') {
            // Pillars rise and sink, so sight lines are only used in gardens without them.
            if (L.rooms[L.statues[a].room].pillars.length) continue;
            const v = look(L, pos, a);
            push({ t, a, k: t === 'sight' ? v.seen : v.open });
          } else push({ t, a });
        }
      } else if (def.room) {
        for (let r = 0; r < L.rooms.length; r++) {
          const room = L.rooms[r], S = room.statues;
          if (CLUE_TYPES[t].bed) {
            if (!room.beds.length) continue;
            if (t === 'onbed') push({ t, room: r, k: S.filter((s) => L.bedAt[pos[s]] >= 0).length });
            else if (t === 'bedcount') { for (const col of bedStates) push({ t, room: r, col, k: room.beds.filter((b) => pos[b.slot] === col).length }); }
            else if (t === 'bloom') push({ t, room: r, k: bloomCount(L, pos, r) });
            else if (t === 'bedkinds') { if (room.beds.length > 1) { const k = bedKinds(L, pos, r); if (k) push({ t, room: r, k }); } }
            else if (t === 'blended') push({ t, room: r, k: room.beds.filter((b) => pos[b.slot] >= 4 && pos[b.slot] <= 6).length });
            else if (t === 'sprouts') push({ t, room: r, k: room.beds.filter((b) => pos[b.slot] > SPROUT).length });
            else if (t === 'bedhue') { for (let col = 1; col <= 3; col++) push({ t, room: r, col }); }
            else if (t === 'bedmatch') {
              // Only where some bed has a flower tile or another bed beside it, so the answer is not always none.
              const near = room.beds.some((b) => [b.c - W, b.c + 1, b.c + W, b.c - 1].some((q) => L.roomOf[q] === r && (L.flower[q] || L.bedAt[q] >= 0)));
              if (near) push({ t, room: r, k: room.beds.filter((b) => bedMatches(L, pos, r, b)).length });
            } else for (const b of room.beds) {
              push({ t, room: r, axis: 0, row: ((b.c / W) | 0) - room.y0, col: pos[b.slot] });
              push({ t, room: r, axis: 1, row: b.c % W - room.x0, col: pos[b.slot] });
            }
          } else if (t === 'count') push({ t, room: r, k: flowerCount(L, pos, r) });
          else if (t === 'flsum') { const k = flowerSum(L, pos, r); if (k) push({ t, room: r, k }); }
          else if (t === 'wallsum') { let k = 0; for (const s of S) if (byWall(L, pos[s])) k += L.statues[s].num; if (k) push({ t, room: r, k }); }
          else if (t === 'rowcount') { for (let row = 0; row < room.h; row++) push({ t, room: r, row, k: S.filter((s) => ((pos[s] / W) | 0) - room.y0 === row).length }); }
          else if (t === 'colcount') { for (let row = 0; row < room.w; row++) push({ t, room: r, row, k: S.filter((s) => pos[s] % W - room.x0 === row).length }); }
          else if (t === 'near8') {
            for (const c of room.cellList) {
              if (L.cells[c] !== T.ROCK) continue;
              if (![c - W, c + 1, c + W, c - 1].some((q) => L.cells[q] === T.FLOOR && !L.pillarAt[q])) continue;
              const cx = c % W, cy = (c / W) | 0;
              push({ t, room: r, cell: c, k: S.filter((s) => Math.abs(pos[s] % W - cx) <= 1 && Math.abs(((pos[s] / W) | 0) - cy) <= 1).length });
            }
          } else push({ t, room: r });
        }
      } else if (def.rooms) {
        for (let r1 = 0; r1 < L.rooms.length; r1++) for (let r2 = 0; r2 < L.rooms.length; r2++) {
          if (r1 === r2) continue;
          const beds1 = L.rooms[r1].beds.length, beds2 = L.rooms[r2].beds.length;
          if (t === 'ivybeds') { if (beds2) for (const iv of L.rooms[r1].ivies) for (const k of [-1, 0, 1]) push({ t, r1, r2, iv: iv.slot, k }); continue; }
          if (CLUE_TYPES[t].bed && !(beds1 && beds2)) continue;
          // The two-way ones are written once, not once from each side.
          if ((t === 'bedeven' || t === 'bedshare') && r1 > r2) continue;
          if (t === 'bedshare') { push({ t, r1, r2, k: 1 }); push({ t, r1, r2, k: 0 }); } else push({ t, r1, r2 });
        }
      }
    }
    return out;
  }

  // How many reachable arrangements of the whole level satisfy `clues`? Stops counting at `limit`.
  function countSolutions(L, RD, clues, target, limit) {
    const n = L.rooms.length, pos = target.slice(), V = [];
    let prod = 1;
    for (let r = 0; r < n; r++) {
      const loc = clues.filter((c) => !c.cross && c.room === r), S = L.rooms[r].slots, out = [];
      spend(RD[r].arrs.length);
      for (const a of RD[r].arrs) {
        for (let j = 0; j < S.length; j++) pos[S[j]] = a.arr[j];
        if (loc.every((c) => evalClue(L, pos, c))) out.push(a.arr);
      }
      for (const s of S) pos[s] = target[s];
      V.push(out); prod *= out.length;
    }
    if (prod > 60000) return { count: Infinity, V };
    const cross = clues.filter((c) => c.cross);
    let count = 0;
    (function rec(r) {
      if (count >= limit) return;
      if (r === n) { spend(1); if (cross.every((c) => evalClue(L, pos, c))) count++; return; }
      const S = L.rooms[r].slots;
      for (const a of V[r]) {
        for (let j = 0; j < S.length; j++) pos[S[j]] = a[j];
        rec(r + 1);
        if (count >= limit) break;
      }
    })(0);
    return { count, V };
  }

  // Pick a small clue set that pins down exactly one reachable arrangement of the whole level,
  // while leaving single plots ambiguous so the cross-garden clues do real work.
  function chooseClues(R, L, RD, target, lang, maxClues) {
    const n = L.rooms.length, cands = allTrueClues(L, target, lang);
    const chosen = [], usedTypes = new Set(), pos = target.slice();
    // Favour clue types this garden has not used yet, so one kind of sign does not take over.
    const tw = (t) => { let k = 0; for (const c of chosen) if (c.t === t) k++; return 3 / ((1 + k) * (1 + k) * (1 + k)); };
    // Statue clues that count rows or lines from a wall tire quickly: one per two plots at most.
    const rowCap = Math.ceil(n / 2), capped = (c) => [ROW_COUNTING, PLANT_ROW_COUNTING].some((set) => set.includes(c.t) && chosen.filter((x) => set.includes(x.t)).length >= rowCap);
    // Lean towards as many clues about the plants alone as about the statues, counted over the whole garden:
    // one plot may hold more of one kind as long as the garden comes out even.
    // kind: +1 about statues, -1 about plants alone, 0 about both.
    const kindOf = (t) => (!CLUE_TYPES[t].bed ? 1 : CLUE_TYPES[t].pure ? -1 : 0);
    const balance = () => { let bal = 0; for (const x of chosen) bal += kindOf(x.t); return bal; };
    // No one kind of clue should be said more often than that either. This is a wish, not a rule: a kind said
    // that often already is passed over while any other clue still helps.
    const worn = (c) => chosen.filter((x) => x.t === c.t).length >= rowCap;
    const lean = (c) => {
      const k = kindOf(c.t);
      return k ? Math.min(6, Math.max(1 / 6, Math.pow(2.2, -k * balance()))) : 1;
    };
    // A kind with many true clues to offer (one per bed state, per pair of statues) would be drawn that many times
    // as often as a kind with one. Each weight is shared out over the offers of its kind, so kinds draw evenly.
    const even = (opts, ws) => {
      const per = {};
      for (const c of opts) per[c.t] = (per[c.t] || 0) + 1;
      return ws.map((w, i) => w / per[opts[i].t]);
    };
    const sat = (r, arr, c) => {
      const S = L.rooms[r].slots;
      for (let j = 0; j < S.length; j++) pos[S[j]] = arr[j];
      const ok = evalClue(L, pos, c);
      for (const s of S) pos[s] = target[s];
      return ok;
    };
    for (let r = 0; r < n; r++) {
      let V = RD[r].arrs.map((a) => a.arr);
      const K = R.int(2, 4), mine = cands.filter((c) => !c.cross && c.room === r);
      for (let guard = 0; guard < 6 && V.length > K; guard++) {
        const opts = [], ws = [];
        for (const c of mine) {
          if (chosen.includes(c) || capped(c) || worn(c)) continue;
          let v = 0;
          for (const a of V) if (sat(r, a, c)) v++;
          if (v >= V.length || v < 2) continue;
          opts.push(c);
          // Strong statue clues are favoured. Bed clues favour the gentle ones that leave more open, since the
          // beds hold far fewer arrangements than the statues and strong bed clues would settle them in one go.
          const strong = (v <= V.length * 0.6 ? 2 : 1) * (v <= K ? 2 : 1);
          ws.push(tw(c.t) * lean(c) * (kindOf(c.t) === -1 ? 4 / strong : strong));
        }
        if (!opts.length) break;
        const c = R.weighted(opts, even(opts, ws));
        chosen.push(c); usedTypes.add(c.t);
        V = V.filter((a) => sat(r, a, c));
      }
      if (V.length > 30) return null;
    }
    for (let guard = 0; guard < 12; guard++) {
      const now = countSolutions(L, RD, chosen, target, 2000).count;
      if (now === 1) break;
      const opts = [], ws = [];
      // Cross-garden clues go first. Nearly all of them are about statues, so once there is one,
      // plant-only clues go first too while the garden holds no more plant clues than statue clues.
      const bal = balance();
      const crossed = chosen.some((x) => x.cross);
      const first = (c) => c.cross || (kindOf(c.t) === -1 && (bal > 0 || (bal === 0 && crossed)));
      for (const pass of [0, 1, 2]) {
        for (const c of cands) {
          if ((worn(c) ? 2 : first(c) ? 0 : 1) !== pass || chosen.includes(c) || capped(c)) continue;
          const v = countSolutions(L, RD, chosen.concat([c]), target, 2000).count;
          if (v >= now) continue;
          opts.push(c);
          ws.push(((now - v) / now + 0.25) * tw(c.t) * lean(c));
        }
        if (opts.length) break;
      }
      if (!opts.length) return null;
      const c = R.weighted(opts, even(opts, ws));
      chosen.push(c); usedTypes.add(c.t);
    }
    if (countSolutions(L, RD, chosen, target, 2).count !== 1) return null;
    // Drop what is not needed, trying first the kind of clue the garden holds too many of,
    // and among those a clue whose kind is said more than once.
    const order = R.shuffle(chosen), tried = new Set();
    for (;;) {
      const bal = balance(), said = {};
      for (const x of chosen) said[x.t] = (said[x.t] || 0) + 1;
      const c = order.slice().sort((a, b) => kindOf(b.t) * Math.sign(bal) - kindOf(a.t) * Math.sign(bal) || (said[b.t] || 0) - (said[a.t] || 0)).find((x) => !tried.has(x));
      if (!c) break;
      tried.add(c);
      const rest = chosen.filter((x) => x !== c);
      if (countSolutions(L, RD, rest, target, 2).count === 1) chosen.splice(chosen.indexOf(c), 1);
    }
    // Every garden keeps at least one clue about its plants alone.
    if ((n > 1 && !chosen.some((c) => c.cross)) || chosen.length > maxClues || !chosen.some((c) => kindOf(c.t) === -1)) return null;
    return chosen;
  }

  // "Ghost" placements: arrangements that satisfy every clue but cannot be reached.
  // If a plot has ghosts, its movement rules are needed to find the answer.
  function ghostCount(L, RD, clues, target, r) {
    const room = L.rooms[r], S = room.statues, pos = target.slice();
    const cells = room.cellList.filter((c) => L.cells[c] === T.FLOOR);
    const mine = clues.filter((c) => c.rooms.includes(r));
    let ghosts = 0;
    (function rec(j) {
      if (j === S.length) {
        if (!mine.every((c) => evalClue(L, pos, c))) return;
        let key = '';
        for (const s of room.slots) key += pos[s] + ',';
        if (!RD[r].byKey.has(key)) ghosts++;
        return;
      }
      for (const c of cells) {
        let used = false;
        for (let k = 0; k < j; k++) if (pos[S[k]] === c) used = true;
        if (used) continue;
        pos[S[j]] = c; rec(j + 1);
      }
    })(0);
    return ghosts;
  }

  // ---------- gates, keys, levers, signs ----------
  // Walks the maze through every combination of lever pulls the player can reach.
  // ok when: some reachable gate setting joins every plot door and pillar lever (so the statue
  // puzzle can be finished), and every sign, key and lever can be reached at some point.
  function navSolve(L) {
    const W = L.W, stamp = new Int32Array(W * L.H);
    let gen = 0;
    const near = (cell, g) => stamp[cell - W] === g || stamp[cell + 1] === g || stamp[cell + W] === g || stamp[cell - 1] === g;
    function expand(s) {
      for (;;) {
        const g = ++gen, stack = [s.seed];
        stamp[s.seed] = g; s.min = s.seed;
        while (stack.length) {
          const c = stack.pop();
          if (c < s.min) s.min = c;
          for (const n of [c - W, c + 1, c + W, c - 1]) {
            if (stamp[n] === g) continue;
            const t = L.cells[n];
            if (t !== T.PATH && t !== T.DOOR) continue;
            const gt = L.gateAt[n];
            if (gt && !gateOpen(gt, s.opened, s.bits)) continue;
            stamp[n] = g; stack.push(n);
          }
        }
        let grew = false;
        for (const k of L.keys) {
          if (stamp[k.c] === g) s.held |= 1 << k.id;
          if (((s.held >> k.id) & 1) && !((s.opened >> k.gate) & 1) && near(L.gates[k.gate].c, g)) { s.opened |= 1 << k.gate; grew = true; }
        }
        if (!grew) return g;
      }
    }
    const seen = new Set(), queue = [];
    const push = (bits, opened, held, seed, depth) => {
      const s = { bits, opened, held, seed, depth, min: 0 };
      expand(s);
      const key = s.bits + '|' + s.opened + '|' + s.held + '|' + s.min;
      if (seen.has(key)) return;
      seen.add(key); queue.push(s);
    };
    push(0, 0, 0, L.start, 0);
    const need = L.fixtures.filter((f) => (f.type === 'sign' && !f.stone) || f.type === 'lever');
    const found = new Set();
    let goal = -1, heldAll = 0, toolsAll = 0;
    for (let i = 0; i < queue.length && i < 4000; i++) {
      const s = queue[i], g = expand(s);
      heldAll |= s.held;
      for (const t of L.tools) if (stamp[t.c] === g) toolsAll |= 1 << t.id;
      for (const f of need) if (near(f.cell, g)) found.add(f.id);
      if (goal < 0 && L.rooms.every((rm) => stamp[rm.doorCell] === g) &&
        L.fixtures.every((f) => f.type !== 'lever' || f.kind !== 'pillar' || near(f.cell, g))) goal = s.depth;
      const pulls = L.fixtures.filter((f) => f.type === 'lever' && f.kind === 'gate' && near(f.cell, g));
      // After a pull the gardener stands beside the lever, which may now be cut off from where they came in.
      const next = [];
      for (const f of pulls) for (const at of [f.cell - W, f.cell + 1, f.cell + W, f.cell - 1]) if (stamp[at] === g) next.push([s.bits ^ (1 << f.lever), at]);
      for (const [bits, at] of next) push(bits, s.opened, s.held, at, s.depth + 1);
    }
    const ok = goal >= 0 && found.size === need.length && heldAll === (1 << L.keys.length) - 1 && toolsAll === (1 << L.tools.length) - 1;
    return { ok, pulls: goal, states: queue.length };
  }

  // Splits the corridors into a handful of zones and seals every way between two zones with a hedge,
  // except the few that get a gate. A shut gate therefore really keeps the gardener out of what lies
  // behind it. Changes L.cells; returns the gate tiles, or null when the split came out badly.
  function zoneMaze(R, L) {
    const W = L.W, H = L.H, N = W * H, STEP = [-W, 1, W, -1];
    const isNode = (c) => (c % W) % 2 === 1 && ((c / W) | 0) % 2 === 1;
    const nodes = [];
    for (let c = 0; c < N; c++) if (L.cells[c] === T.PATH && isNode(c)) nodes.push(c);
    const next = (c) => STEP.filter((d) => L.cells[c + d] === T.PATH && L.cells[c + 2 * d] === T.PATH).map((d) => c + 2 * d);
    const K = R.int(4, 6), seeds = [L.start], dist = new Int32Array(N);
    while (seeds.length < K) {
      dist.fill(-1);
      const queue = seeds.slice();
      for (const c of queue) dist[c] = 0;
      for (let i = 0; i < queue.length; i++) for (const n of next(queue[i])) if (dist[n] < 0) { dist[n] = dist[queue[i]] + 1; queue.push(n); }
      const far = queue.slice(-4).filter((c) => dist[c] > 2);
      if (!far.length) return null;
      seeds.push(R.pick(far));
    }
    const zone = new Int8Array(N).fill(-1), size = new Array(K).fill(0), queue = seeds.slice();
    seeds.forEach((c, i) => { zone[c] = i; });
    for (let i = 0; i < queue.length; i++) {
      size[zone[queue[i]]]++;
      for (const n of next(queue[i])) if (zone[n] < 0) { zone[n] = zone[queue[i]]; queue.push(n); }
    }
    if (size.some((n) => n < 5) || queue.length < nodes.length) return null;
    // A lawn tile that touches two zones would be a way round the gates.
    for (let y = 2; y < H - 2; y += 2) for (let x = 2; x < W - 2; x += 2) {
      const c = y * W + x;
      if (L.cells[c] !== T.PATH) continue;
      const zs = [c - W - 1, c - W + 1, c + W - 1, c + W + 1].map((q) => zone[q]).filter((z) => z >= 0);
      if (zs.some((z) => z !== zs[0])) L.cells[c] = T.HEDGE;
    }
    const cross = new Map();
    for (let c = 0; c < N; c++) {
      if (L.cells[c] !== T.PATH || isNode(c)) continue;
      const horiz = (c % W) % 2 === 0, a = zone[horiz ? c - 1 : c - W], b = zone[horiz ? c + 1 : c + W];
      if (a < 0 || b < 0 || a === b) continue;
      const key = Math.min(a, b) * 8 + Math.max(a, b);
      if (!cross.has(key)) cross.set(key, []);
      cross.get(key).push(c);
    }
    // One gate on every link of a random spanning tree of the zones, then a few more for loops.
    const gates = [], linked = new Set([0]), spare = [];
    const pairs = R.shuffle(Array.from(cross.keys()));
    for (let grew = true; grew;) {
      grew = false;
      for (const key of pairs) {
        const a = (key / 8) | 0, b = key % 8;
        if (linked.has(a) === linked.has(b)) continue;
        linked.add(a); linked.add(b);
        const list = R.shuffle(cross.get(key));
        gates.push(list[0]);
        cross.set(key, list.slice(1));
        grew = true;
      }
    }
    if (linked.size < K) return null;
    for (const key of pairs) { const list = cross.get(key); if (list.length) spare.push(R.pick(list)); }
    for (const c of R.shuffle(spare).slice(0, R.int(1, 2))) gates.push(c);
    cross.forEach((list) => { for (const c of list) if (!gates.includes(c)) L.cells[c] = T.HEDGE; });
    L.zone = zone; L.zones = K;
    return gates;
  }

  // Small clumps of hedge that stand free in the corridors, touching neither the outer hedge, a plot nor any other
  // hedge, wall nothing off: the gardener just walks round them. Most are cleared away, which leaves open
  // courtyards. A clump stays if the corridors round it belong to two zones or hold a gate, so that no
  // gate can be walked round. Changes L.cells; returns the tiles cleared.
  function openCourts(R, L, gates) {
    const W = L.W, H = L.H, N = W * H, seen = new Uint8Array(N), out = [];
    const AROUND = [-W - 1, -W, -W + 1, -1, 1, W - 1, W, W + 1];
    for (let c0 = 0; c0 < N; c0++) {
      if (L.cells[c0] !== T.HEDGE || seen[c0]) continue;
      const clump = [c0], zones = new Set();
      let free = true;
      seen[c0] = 1;
      for (let i = 0; i < clump.length; i++) {
        const c = clump[i], x = c % W, y = (c / W) | 0;
        if (x === 0 || y === 0 || x === W - 1 || y === H - 1) { free = false; continue; }
        for (const d of AROUND) {
          const q = c + d, t = L.cells[q];
          if (t === T.HEDGE) { if (!seen[q]) { seen[q] = 1; clump.push(q); } }
          else if (t !== T.PATH || gates.includes(q)) free = false;
          else if (L.zone[q] >= 0) zones.add(L.zone[q]);
        }
      }
      if (!free || clump.length > 5 || zones.size > 1 || R.r() > 0.55) continue;
      for (const c of clump) { L.cells[c] = T.PATH; out.push(c); }
    }
    return out;
  }

  // The corridor tile that takes the most gate-work to reach (lever pulls plus gates unlocked),
  // and among those the one with the longest walk from the start. The shears lie there.
  function hardestCell(L) {
    const W = L.W, N = W * L.H, stamp = new Int32Array(N), effort = new Int32Array(N).fill(-1), walk = new Int32Array(N).fill(-1);
    let gen = 0;
    const bitsIn = (m) => { let n = 0; for (; m; m &= m - 1) n++; return n; };
    const near = (cell, g) => stamp[cell - W] === g || stamp[cell + 1] === g || stamp[cell + W] === g || stamp[cell - 1] === g;
    const open = (n) => L.cells[n] === T.PATH || L.cells[n] === T.DOOR;
    function expand(s) {
      for (;;) {
        const g = ++gen, stack = [L.start];
        stamp[L.start] = g; s.min = L.start;
        while (stack.length) {
          const p = stack.pop();
          if (p < s.min) s.min = p;
          for (const n of [p - W, p + 1, p + W, p - 1]) {
            if (stamp[n] === g || !open(n)) continue;
            const gt = L.gateAt[n];
            if (gt && !gateOpen(gt, s.opened, s.bits)) continue;
            stamp[n] = g; stack.push(n);
          }
        }
        let grew = false;
        for (const k of L.keys) {
          if (stamp[k.c] === g) s.held |= 1 << k.id;
          if (((s.held >> k.id) & 1) && !((s.opened >> k.gate) & 1) && near(L.gates[k.gate].c, g)) { s.opened |= 1 << k.gate; grew = true; }
        }
        if (!grew) return g;
      }
    }
    const seen = new Set(), queue = [];
    const push = (bits, opened, held, depth) => {
      const s = { bits, opened, held, depth, min: 0 };
      expand(s);
      const key = s.bits + '|' + s.opened + '|' + s.held + '|' + s.min;
      if (seen.has(key)) return;
      seen.add(key); queue.push(s);
    };
    push(0, 0, 0, 0);
    for (let i = 0; i < queue.length && i < 4000; i++) {
      const s = queue[i], g = expand(s), e = s.depth + bitsIn(s.opened);
      for (let q = 0; q < N; q++) if (stamp[q] === g && (effort[q] < 0 || e < effort[q])) effort[q] = e;
      for (const f of L.fixtures) if (f.type === 'lever' && f.kind === 'gate' && near(f.cell, g)) push(s.bits ^ (1 << f.lever), s.opened, s.held, s.depth + 1);
    }
    const line = [L.start];
    walk[L.start] = 0;
    for (let i = 0; i < line.length; i++) for (const n of [line[i] - W, line[i] + 1, line[i] + W, line[i] - 1]) if (open(n) && walk[n] < 0) { walk[n] = walk[line[i]] + 1; line.push(n); }
    let best = -1, bestCost = -1;
    for (let q = 0; q < N; q++) {
      if (L.cells[q] !== T.PATH || effort[q] < 0 || L.gateAt[q] || L.keyAt[q] || L.toolAt[q] || q === L.sillyCell || q === L.start) continue;
      const cost = effort[q] * 1000 + walk[q];
      if (cost > bestCost) { bestCost = cost; best = q; }
    }
    return best;
  }

  // Can every locked gate be opened by a gardener who carries only one key at a time?
  // Searches over: lever settings, gates unlocked, where each key lies, which one is in hand.
  function oneSlotSolve(L) {
    const W = L.W, stamp = new Int32Array(W * L.H);
    let gen = 0, all = 0;
    for (const g of L.gates) if (g.kind === 'key') all |= 1 << g.id;
    if (!all) return true;
    const levers = L.fixtures.filter((f) => f.type === 'lever' && f.kind === 'gate');
    const flood = (from, opened, bits) => {
      const g = ++gen, stack = [from];
      let min = from;
      stamp[from] = g;
      while (stack.length) {
        const p = stack.pop();
        if (p < min) min = p;
        for (const n of [p - W, p + 1, p + W, p - 1]) {
          if (stamp[n] === g) continue;
          const t = L.cells[n];
          if (t !== T.PATH && t !== T.DOOR) continue;
          const gt = L.gateAt[n];
          if (gt && !gateOpen(gt, opened, bits)) continue;
          stamp[n] = g; stack.push(n);
        }
      }
      return min;
    };
    const beside = (cell, g) => [cell - W, cell + 1, cell + W, cell - 1].find((q) => stamp[q] === g);
    const seen = new Set(), queue = [];
    const push = (pc, bits, opened, loc) => {
      const min = flood(pc, opened, bits), key = bits + '|' + opened + '|' + min + '|' + loc.join();
      if (seen.has(key)) return;
      seen.add(key); queue.push({ pc: min, bits, opened, loc });
    };
    push(L.start, 0, 0, L.keys.map((k) => k.c));
    for (let i = 0; i < queue.length && i < 20000; i++) {
      const s = queue[i];
      if (s.opened === all) return true;
      flood(s.pc, s.opened, s.bits);
      const g = gen, held = s.loc.indexOf(-2), next = [];
      for (const f of levers) { const at = beside(f.cell, g); if (at !== undefined) next.push([at, s.bits ^ (1 << f.lever), s.opened, s.loc]); }
      s.loc.forEach((cell, k) => {
        if (cell < 0 || stamp[cell] !== g) return;
        const loc = s.loc.slice();
        if (held >= 0) loc[held] = cell;       // the one in hand is left where the new one lay
        loc[k] = -2;
        next.push([cell, s.bits, s.opened, loc]);
      });
      if (held >= 0) {
        const gate = L.gates[L.keys[held].gate], at = beside(gate.c, g);
        if (at !== undefined) { const loc = s.loc.slice(); loc[held] = -1; next.push([at, s.bits, s.opened | (1 << gate.id), loc]); }
      }
      for (const n of next) push(n[0], n[1], n[2], n[3]);
    }
    return false;
  }

  function placeMaze(R, L) {
    const W = L.W, H = L.H, N = W * H;
    const isNode = (c) => (c % W) % 2 === 1 && ((c / W) | 0) % 2 === 1;
    const cells0 = L.cells.slice();
    const signCount = L.clues.length, pillarRooms = L.rooms.map((rm, r) => (rm.lever ? r : -1)).filter((r) => r >= 0);
    // Plaque and bell sit on each plot's wall, read from inside.
    const base = [];
    for (let r = 0; r < L.rooms.length; r++) {
      const room = L.rooms[r], spots = [];
      for (const c of room.cellList) {
        if (L.cells[c] !== T.FLOOR || L.pillarAt[c]) continue;
        for (const q of [c - W, c + 1, c + W, c - 1]) if (L.cells[q] === T.WALL && !spots.includes(q)) spots.push(q);
      }
      const taken = room.winches.map((w) => w.cell).concat(room.spin ? [room.spin.cell] : []);
      const near = R.shuffle(spots.filter((q) => !taken.includes(q))).sort((a, b) => dist(a, room.doorCell) - dist(b, room.doorCell));
      if (near.length < 3) return false;
      base.push({ type: 'plaque', room: r, cell: near[0] }, { type: 'bell', room: r, cell: near[1] });
      if (L.oracle) base.push({ type: 'oracle', room: r, cell: near[2] });
      room.winches.forEach((w, i) => base.push({ type: 'winch', room: r, i, cell: w.cell }));
      if (room.spin) base.push({ type: 'spin', room: r, cell: room.spin.cell });
    }
    function dist(a, b) { return Math.abs(a % W - b % W) + Math.abs(((a / W) | 0) - ((b / W) | 0)); }

    for (let attempt = 0; attempt < 120; attempt++) {
      L.cells.set(cells0);
      const zoneGates = zoneMaze(R, L);
      if (!zoneGates) continue;
      L.courts = openCourts(R, L, zoneGates);
      const nodes = [], posts = [];
      for (let c = 0; c < N; c++) {
        const t = L.cells[c];
        if (t === T.PATH) { if (isNode(c)) nodes.push(c); }
        else if (t === T.HEDGE) {
          const x = c % W, y = (c / W) | 0;
          if (x === 0 || y === 0 || x === W - 1 || y === H - 1 || (x + y) % 2 === 1) {
            if ([c - W, c + 1, c + W, c - 1].some((q) => q >= 0 && q < N && L.cells[q] === T.PATH && isNode(q))) posts.push(c);
          }
        }
      }
      L.fixtures = []; L.fixtureAt.fill(null); L.gates = []; L.gateAt.fill(null); L.keys = []; L.keyAt.fill(null);
      L.tools = []; L.toolAt.fill(null);
      const put = (f) => { f.id = L.fixtures.length; L.fixtures.push(f); L.fixtureAt[f.cell] = f; };
      base.forEach((f) => put(Object.assign({}, f)));
      // Gates: one on every plot door, the rest on the only ways between zones.
      const gateCells = L.rooms.map((rm) => rm.doorCell).concat(zoneGates);
      const nKeys = R.int(1, Math.min(3, gateCells.length - 2));
      const nLev = R.int(1, 2);
      const order = R.shuffle(gateCells.map((_, i) => i));
      gateCells.forEach((c, i) => {
        const rank = order.indexOf(i), isDoor = i < L.rooms.length;
        const g = { id: i, c, door: isDoor };
        if (rank < nKeys) { g.kind = 'key'; g.key = rank; }
        else { g.kind = 'lever'; g.lever = (rank - nKeys) % nLev; g.open0 = isDoor ? false : R.r() < 0.45; }
        L.gates.push(g); L.gateAt[c] = g;
      });
      L.gateLevers = nLev;
      // Spread signs and levers over hedge posts, far apart from each other.
      const chosen = [];
      const farPost = () => {
        let best = -1, bestD = -1;
        for (let k = 0; k < 14; k++) {
          const c = R.pick(posts);
          if (chosen.includes(c)) continue;
          let d = 99;
          for (const o of chosen) d = Math.min(d, dist(c, o));
          if (d > bestD) { bestD = d; best = c; }
        }
        if (best >= 0) chosen.push(best);
        return best;
      };
      let bad = false;
      for (let j = 0; j < nLev && !bad; j++) { const c = farPost(); if (c < 0) bad = true; else put({ type: 'lever', kind: 'gate', lever: j, cell: c }); }
      for (const r of pillarRooms) { const c = farPost(); if (c < 0) bad = true; else put({ type: 'lever', kind: 'pillar', room: r, cell: c }); }
      for (let i = 0; i < signCount && !bad; i++) {
        // A clue about a rock is carved on that rock, inside the plot.
        if (L.clues[i].t === 'near8') { put({ type: 'sign', clue: i, cross: false, cell: L.clues[i].cell, stone: true }); continue; }
        const c = farPost();
        if (c < 0) bad = true; else put({ type: 'sign', clue: i, cross: L.clues[i].cross, cell: c });
      }
      if (bad) continue;
      // Keys lie at the ends of blind alleys where possible.
      const ends = R.shuffle(nodes.filter((c) => c !== L.start && [c - W, c + 1, c + W, c - 1].filter((q) => L.cells[q] === T.PATH).length === 1));
      const others = R.shuffle(nodes.filter((c) => c !== L.start && !ends.includes(c)));
      const keySpots = ends.concat(others);
      for (let k = 0; k < nKeys; k++) {
        const key = { id: k, c: keySpots[k], gate: L.gates.find((g) => g.kind === 'key' && g.key === k).id };
        L.keys.push(key); L.keyAt[key.c] = key;
      }
      // Garden tools lie about the hedges too.
      L.toolCols.forEach((col, i) => {
        const t = { id: i, col, c: keySpots[nKeys + i] };
        L.tools.push(t); L.toolAt[t.c] = t;
      });
      if (L.tools.some((t) => t.c === undefined)) continue;
      // One silly toy lies somewhere too. It plays no part in the puzzle.
      const toy = keySpots[nKeys + L.tools.length];
      L.sillyCell = toy === undefined ? -1 : toy;
      const nav = navSolve(L);
      if (!nav.ok || nav.pulls < 1 || !oneSlotSolve(L)) continue;
      L.nav = nav;
      return true;
    }
    L.cells.set(cells0);
    return false;
  }

  // ---------- level plan ----------
  // R2 is a second random stream, for the tools, plants and marvels.
  // Map size before growth, by plot count.
  const BASE_SIZE = { 1: [21, 19], 2: [25, 21], 3: [29, 23], 4: [33, 25] };
  // Inner plot sizes (odd, so doors and walls line up with the maze grid). Weights favour the middle sizes.
  const PLOT_SIZES = [[3, 5, 1], [5, 3, 1], [5, 5, 4], [7, 3, 1.5], [3, 7, 1], [7, 5, 3], [5, 7, 3], [7, 7, 3], [9, 5, 2], [5, 9, 1.5], [9, 7, 2], [7, 9, 1.5], [9, 9, 1.5]];
  function levelPlan(R, R2, nRooms) {
    const mechs = R.shuffle(['slide', 'push', 'leap', 'carry', 'twin']).slice(0, R.int(1, 3));
    if (mechs.length === 1 && mechs[0] === 'carry') mechs.push(R.pick(['slide', 'push', 'leap']));
    const solid = mechs.filter((m) => m !== 'carry');
    const plain = solid.filter((m) => m !== 'twin');
    const animals = R.shuffle(ANIMALS);
    let ai = 0;
    const leverRoom = R.r() < 0.4 ? R.int(0, nRooms - 1) : -1;
    // This seed's gadgets: each goes into one or two plots, at most two per plot.
    const gl = R.shuffle(['moss', 'pond', 'arrow', 'winch', 'spin', 'plate']).filter((g) => g !== 'moss' || mechs.includes('slide'))
      .slice(0, R.weighted([0, 1, 2, 3], [1, 3, 3, 2]));
    const gadgets = [];
    for (let r = 0; r < nRooms; r++) gadgets.push({});
    for (const g of gl) {
      const fit = R.shuffle(gadgets.map((_, r) => r)).filter((r) => Object.keys(gadgets[r]).length < 2 && !(g === 'plate' && r === leverRoom));
      fit.slice(0, R.r() < 0.4 ? 2 : 1).forEach((r) => { gadgets[r][g] = true; });
    }
    const numbers = R.r() < 0.5, oracle = R.r() < 0.3;
    const tools = [];
    {
      // Every garden has tools and plants, in enough plots for plant clues to make up half of all its clues.
      const kind = R2.weighted(['both', 'cans', 'hoe'], [6, 3, 1.5]);
      if (kind !== 'hoe') for (const col of R2.shuffle([1, 2, 3]).slice(0, R2.int(1, 2))) tools.push(col);
      if (kind !== 'cans') tools.push(0);
  // Plants go in every plot, or in all but one of three or four: fewer than that and statue clues take over.
      const PLANT_PLOTS = nRooms < 3 || R2.r() < 0.5 ? nRooms : nRooms - 1;
      // They go first to the plots with the fewest other gadgets, to keep those plots solvable.
      const few = R2.shuffle(gadgets.map((_, r) => r)).sort((a, b) => Object.keys(gadgets[a]).length - Object.keys(gadgets[b]).length);
      // Plants: flowerbeds, ivy (which needs a can to grow), or both, turn about in different plots.
      const plant = kind === 'hoe' ? 'beds' : R2.weighted(['beds', 'ivy', 'both'], [2, 1.5, 1.5]);
      const kinds = few.slice(0, PLANT_PLOTS).map((_, i) => (plant !== 'both' ? plant : i % 2 ? 'ivy' : 'beds'));
      if (plant === 'both') R2.shuffle(kinds).forEach((k, i) => { kinds[i] = k; });
      few.slice(0, kinds.length).forEach((r, i) => { if (kinds[i] === 'beds') gadgets[r].bed = R2.weighted([2, 3], [4, 1]); else gadgets[r].ivy = 1; });
    }
    const marvels = R2.int(1, 2);
    const rooms = [];
    for (let r = 0; r < nRooms; r++) {
      const cnt = gadgets[r].ivy || gadgets[r].bed ? 2 : R.int(2, 3);   // plants multiply the ways a plot can be, so plant plots keep two statues
      const uniform = R.r() < 0.45 ? R.pick(mechs) : null;
      let ms = [];
      for (let k = 0; k < cnt; k++) ms.push(uniform || R.pick(mechs));
      let carried = false;
      ms = ms.map((m) => { if (m !== 'carry') return m; if (carried) return R.pick(solid); carried = true; return m; });
      if (!ms.some((m) => m !== 'carry')) ms[0] = R.pick(solid);
      rooms.push({
        mechs: ms, animals: animals.slice(ai, ai + cnt), lever: r === leverRoom,
        gadgets: gadgets[r], nums: R.shuffle([1, 2, 3, 4, 5]).slice(0, cnt), tools,
      });
      ai += cnt;
    }
    // Every promised movement rule must show up somewhere.
    mechs.forEach((m, i) => {
      if (rooms.some((rm) => rm.mechs.includes(m))) return;
      const rm = rooms[i % nRooms];
      const k = m === 'carry' ? rm.mechs.length - 1 : 0;
      if (m === 'carry' && rm.mechs.includes('carry')) return;
      rm.mechs[k] = m;
      if (!rm.mechs.some((x) => x !== 'carry')) rm.mechs[0] = R.pick(solid);
    });
    // Brass statues only work as exactly one pair; plate and plant gardens hold no wooden statue.
    for (const rm of rooms) {
      const fill = () => (plain.length ? R.pick(plain) : 'push');
      const tw = rm.mechs.filter((m) => m === 'twin').length;
      if (tw === 1 && rm.mechs.length === 2 && rm.mechs.includes('carry')) rm.mechs = ['twin', 'twin'];
      else if (tw === 1) rm.mechs[rm.mechs.findIndex((m) => m !== 'twin' && m !== 'carry')] = 'twin';
      else if (tw === 3) rm.mechs[2] = fill();
      if (rm.gadgets.plate || rm.gadgets.ivy || rm.gadgets.bed) rm.mechs = rm.mechs.map((m) => (m === 'carry' ? fill() : m));
    }
    // Plot sizes, once the statues are settled. A carried statue can be set down anywhere, and three
    // statues roam a big plot in too many ways to solve quickly, so those plots stay smaller.
    for (const rm of rooms) {
      const most = rm.mechs.includes('carry') || rm.gadgets.ivy ? 25 : rm.mechs.length > 2 || rm.gadgets.bed ? 35 : 81;
      const fit = PLOT_SIZES.filter((p) => p[0] * p[1] <= most);
      const size = R.weighted(fit, fit.map((p) => p[2]));
      rm.w = size[0]; rm.h = size[1];
    }
    const ok = (t) => (numbers || !CLUE_TYPES[t].num) && !CLUE_TYPES[t].bed;
    const local = R.shuffle(Object.keys(CLUE_TYPES).filter((t) => !CROSS_TYPES.includes(t) && ok(t)));
    const lang = R.shuffle(CROSS_TYPES.filter(ok)).slice(0, 2).concat(local.slice(0, R.int(7, 8)));
    {
      // Each garden with beds speaks 4 or 5 of the bed-only clue kinds, so bed puzzles differ too; ivy likewise.
      if (gadgets.some((g) => g.bed)) {
        // One kind that names exact bed states is always among them, or the beds could not be pinned down.
        const exact = R.pick(['bedcount', 'bedrow']);
        lang.push(exact, ...R.shuffle(BED_PURE.filter((t) => t !== exact)).slice(0, R.int(3, 4)), 'bedmore', 'bedeven', 'bedshare', ...R.shuffle(['bednear', 'onbed', 'bloomsee']).slice(0, 2));
      }
      if (gadgets.some((g) => g.ivy)) {
        // No plot holds both ivy and flowerbeds, and one ivy at most, so some ivy kinds have nothing to say here.
        const ivyPlots = gadgets.filter((g) => g.ivy).length;
        const can = IVY_PURE.filter((t) => t !== 'ivybloom' && (t !== 'ivylonger' || ivyPlots > 1));
        lang.push(...R.shuffle(can).slice(0, R.int(4, 5)), ...R.shuffle(['wrap', 'wrapcount', 'ivynear']).slice(0, 2), 'ivybeds');
      }
    }
    // Map: from the base size up to double, each way, in odd numbers. Big plots push the minimum up.
    const base = BASE_SIZE[nRooms];
    let needW = 0, needH = 0;
    for (const rm of rooms) { needW += rm.w + 5; needH = Math.max(needH, rm.h + 7); }
    const lo = (b, need) => Math.max(b, Math.min(need, 2 * b));
    const odd = (v) => v | 1;
    const minW = lo(base[0], Math.ceil(needW / Math.min(nRooms, 2)) + 4), minH = lo(base[1], needH + (nRooms > 2 ? needH - 4 : 0));
    const W = odd(R.int(minW, 2 * base[0] - 1)), H = odd(R.int(minH, 2 * base[1] - 1));
    return { nRooms, rooms, lang, numbers, oracle, tools, marvels, W, H, minDepth: R.int(5, 8), maxClues: nRooms > 3 ? 15 : 12 };
  }

  const MECH_ADJ = { slide: 'Gliding', push: 'Heavy', leap: 'Hopping', carry: 'Light-fingered', twin: 'Twinned' };
  const TYPE_NOUN = { north: 'Compass', samecolor: 'Bouquets', morefl: 'Tally', sumfl: 'Sums', bedmore: 'Blooms', bedeven: 'Blooms', bedshare: 'Posies', ivybeds: 'Vines', ivylonger: 'Vines' };

  function tryBuild(seed, plots) {
    work = 0;
    try { return tryBuild1(seed, plots || 2); } catch (e) { if (e === BUST) return null; throw e; }
  }
  function tryBuild1(seed, plots) {
    const R = makeRng(seed), plan = levelPlan(R, makeRng(mix(seed, 0x700150, 7)), plots);
    const L = buildWorld(R, plan);
    if (!L) return null;
    L.numbers = plan.numbers; L.oracle = plan.oracle; L.toolCols = plan.tools; L.lang = plan.lang;
    const RD = [];
    for (let r = 0; r < plan.nRooms; r++) {
      let ok = false;
      for (let attempt = 0; attempt < 25 && !ok; attempt++) {
        clearRoom(L, r);
        if (!fillRoom(R, L, r, plan.rooms[r])) continue;
        const sol = solveRoom(L, r);
        if (!sol) continue;
        const startKey = sol.states[0].akey;
        let pool = sol.arrs.filter((a) => a.dD >= 2 && a.key !== startKey);
        // Pillars must matter: the answer cannot be reached with the lever or plate out of use.
        // Winch and turntable should matter too, where that leaves enough answers to pick from.
        const room = L.rooms[r];
        const offs = [];
        if (room.lever) offs.push({ off: { lever: true }, hard: true });
        if (room.plate >= 0) offs.push({ off: { plate: true }, hard: true });
        if (room.beds.length || room.ivies.length) offs.push({ off: { tools: true }, hard: true });
        if (room.winches.length) offs.push({ off: { winch: true } });
        if (room.spin) offs.push({ off: { spin: true } });
        for (const o of offs) {
          const without = solveRoom(L, r, o.off);
          if (!without) continue;
          const kept = pool.filter((a) => !without.byKey.has(a.key));
          if (o.hard || kept.length >= 4) pool = kept;
        }
        // Flowerbeds must end up changed: an answer that leaves every bed as it began would not need tending.
        if (room.beds.length && !room.ivies.length) pool = pool.filter((a) => room.beds.some((b) => a.arr[room.slots.indexOf(b.slot)] !== b.start));
        if (pool.length < 4) continue;
        pool.sort((a, b) => b.dD - a.dD);
        sol.pool = pool.slice(0, Math.max(3, Math.ceil(pool.length * 0.4)));
        RD[r] = sol; ok = true;
      }
      if (!ok) return null;
    }
    // Many kinds of clue are true in few arrangements (two statues corner to corner, all of them apart), so an
    // answer picked blindly seldom lets them be said. Each plot's answer is picked leaning towards the arrangements
    // in which more such kinds hold. A kind counts for more the fewer of the plot's arrangements it holds in, and
    // for nothing where it holds in all of them (a count is always true of some number).
    for (let r = 0; r < plan.nRooms; r++) {
      const some = R.shuffle(RD[r].pool).slice(0, 120), pos = startPos(L), S = L.rooms[r].slots;
      const held = some.map((a) => {
        S.forEach((s, j) => { pos[s] = a.arr[j]; });
        return new Set(allTrueClues(L, pos, plan.lang).filter((c) => !c.cross && c.room === r).map((c) => c.t));
      });
      const share = {};
      for (const set of held) for (const t of set) share[t] = (share[t] || 0) + 1 / some.length;
      RD[r].some = some;
      RD[r].lean = held.map((set) => { let v = 0; for (const t of set) v += 1 - share[t]; return Math.pow(0.25 + v, 8); });
    }
    for (let attempt = 0; attempt < 8; attempt++) {
      const target = startPos(L), picks = [];
      let depth = 0;
      for (let r = 0; r < plan.nRooms; r++) {
        const a = R.weighted(RD[r].some, RD[r].lean);
        picks.push(a); depth += a.dD;
        L.rooms[r].slots.forEach((s, j) => { target[s] = a.arr[j]; });
      }
      if (depth < plan.minDepth) continue;
      const clues = chooseClues(R, L, RD, target, plan.lang, plan.maxClues);
      if (!clues) continue;
      const ghosts = L.rooms.map((_, r) => ghostCount(L, RD, clues, target, r));
      if (!ghosts.some((g) => g > 0)) continue;
      L.clues = clues;
      if (!placeMaze(R, L)) continue;
      L.shearsCell = hardestCell(L);
      clues.forEach((c) => { c.text = clueText(L, c); });
      const mechs = Array.from(new Set(L.statues.map((s) => s.mech))).sort();
      const types = Array.from(new Set(clues.map((c) => c.t))).sort();
      const hasLever = L.rooms.some((rm) => rm.lever);
      const firstCross = (clues.find((c) => c.cross) || { t: '' }).t;
      const gadgets = Object.keys(GADGET).filter((g) => L.rooms.some((rm) => rm.gadgets.includes(g)));
      const extras = (hasLever ? ['Pillars'] : []).concat(gadgets.map((g) => GADGET[g].name));
      L.seed = seed; L.target = target;
      L.solution = picks.map((a, r) => pathTo(RD[r], a.sD));
      L.mechs = mechs; L.gadgets = gadgets;
      L.fingerprint = mechs.join('+') + '|' + types.join(',') + (hasLever ? '|pillars' : '') + (gadgets.length ? '|' + gadgets.join('+') : '') + (L.numbers ? '|num' : '') + (L.toolCols.length ? '|tools' + L.toolCols.join('') : '');
      L.typeName = mechs.map((m) => MECH_ADJ[m]).join(' & ') + ' ' + (TYPE_NOUN[firstCross] || 'Riddles') + (extras.length ? ' with ' + extras.join(', ') : '');
      L.stats = {
        work, depth, ghosts, clues: clues.length, cross: clues.filter((c) => c.cross).length,
        reachable: RD.map((d) => d.arrs.length),
        ambiguous: countSolutions(L, RD, clues, target, 2).V.map((v) => v.length),
        gates: L.gates.length, keys: L.keys.length, gateLevers: L.gateLevers, pulls: L.nav.pulls, navStates: L.nav.states, zones: L.zones, marvels: L.marvels.length,
      };
      return L;
    }
    return null;
  }

  // One seed number always grows the same garden, on any device. Rules, layout and clues all come from it.
  // The player picks how many plots (1-4); seed and plot count together name one garden.
  function generate(seedId, plots) {
    plots = Math.max(1, Math.min(4, plots | 0 || 2));
    for (let attempt = 0; attempt < 4000; attempt++) {
      const L = tryBuild(mix(seedId, 0x5eed + plots, attempt), plots);
      if (L) { L.id = seedId; L.plots = plots; return L; }
    }
    return null;
  }

  const Core = {
    T, MECH, GADGET, FLOWERS, COLOUR_NAMES, SPROUT, isBloom, bloomAt, wrapper, ivyPath, ivyLen, ANIMALS, CLUE_TYPES, ROW_COUNTING, PLANT_ROW_COUNTING, KEY_NAMES, LEVER_NAMES, TOOL_NAMES, flowerAt, startPos,
    makeRng, occupant, raised, statueFree, act, leverJammed, gateOpen, dirStep,
    evalClue, allTrueClues, clueText, statueLabel, solveRoom, navSolve, oneSlotSolve, generate, tryBuild, mix,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
  else root.Core = Core;
})(typeof self !== 'undefined' ? self : this);
