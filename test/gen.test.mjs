// Generates many levels, replays each stored solution through the world rules,
// and reports timing and variety. Run: node test/gen.test.mjs [count]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const C = require('../src/core.js');

const count = Number(process.argv[2] || 40);
let worst = 0, total = 0, fails = 0, withTools = 0, withIvy = 0, ivyKindSum = 0;
// Clues over whole gardens, by plot count: about plants alone, or about statues alone (clues about both are left out).
const split = [0, 1, 2, 3, 4].map(() => ({ plant: 0, statue: 0, levels: 0 }));
// Kinds of clue that are either true of an arrangement or not (no number to fill in), and so are often not true.
const YESNO = ['adj', 'diag', 'row', 'col', 'sees', 'mirror', 'bare', 'wall', 'rock', 'spread', 'apart', 'group', 'ivyrock', 'wrap', 'ivynear'];
const yesno = { spoken: 0, held: 0 };
let courtTiles = 0;
const tally = {}, tally2 = {}, gad = {}, ct = {}, marvelTally = {};
// Clues in plots with flowerbeds: about the beds alone, or about statues (clues about both are left out).
const bedMix = { bed: 0, statue: 0, types: new Set() };

function ascii(L) {
  const rows = [];
  for (let y = 0; y < L.H; y++) {
    let s = '';
    for (let x = 0; x < L.W; x++) {
      const c = y * L.W + x, t = L.cells[c];
      const st = L.statues.findIndex((q) => q.start === c);
      const f = L.fixtureAt[c];
      if (f) s += { sign: f.cross ? 'X' : 's', plaque: 'p', bell: 'b', lever: f.kind === 'gate' ? 'L' : 'P' }[f.type] || '?';
      else if (L.gateAt[c]) s += L.gateAt[c].kind === 'key' ? 'K' : (L.gateAt[c].open0 ? 'g' : 'G');
      else if (L.keyAt[c]) s += 'k';
      else if (L.toolAt[c]) s += 'T';
      else if (c === L.shearsCell) s += '%';
      else if (c === L.start) s += '*';
      else if (st >= 0) s += L.statues[st].mech[0].toUpperCase();
      else if (L.pillarAt[c]) s += 'o';
      else if (t === C.T.ROCK) s += '@';
      else if (L.bedAt[c] >= 0) s += 'B';
      else if (L.rooms.some((rm) => rm.ivies.some((iv) => iv.root === c))) s += 'I';
      else if (L.pond[c]) s += '~';
      else if (L.moss[c]) s += 'm';
      else if (L.arrow[c] >= 0) s += '^>v<'[L.arrow[c]];
      else if (L.rooms.some((rm) => rm.plate === c)) s += '=';
      else if (t === C.T.FLOOR) s += L.flower[c] ? String(L.flower[c]) : '.';
      else if (t === C.T.DOOR) s += '_';
      else if (t === C.T.PATH) s += ' ';
      else if (t === C.T.MARVEL) s += 'M';
      else s += '#';
    }
    rows.push(s);
  }
  return rows.join('\n');
}

for (let n = 1; n <= count; n++) {
  const t0 = performance.now();
  const plots = Number(process.env.PLOTS) || ((n - 1) % 4) + 1;
  const L = C.generate(n * 7919, plots);
  const ms = performance.now() - t0;
  total += ms; worst = Math.max(worst, ms);
  if (!L) { fails++; console.log('level', n, 'FAILED to generate'); continue; }
  const again = C.generate(n * 7919, plots);
  if (again.fingerprint !== L.fingerprint || again.target.join() !== L.target.join() || again.clues.map((c) => c.text).join() !== L.clues.map((c) => c.text).join()) { fails++; console.log('seed', n * 7919, 'NOT deterministic'); }
  tally[L.fingerprint] = (tally[L.fingerprint] || 0) + 1;

  let pos = C.startPos(L), lever = L.lever0.slice();
  let bad = '';
  L.solution.forEach((moves) => {
    for (const m of moves) {
      const a = m.t === 'carry' ? { t: 'put', s: m.s, c: m.c } : m;
      const res = C.act(L, pos, lever, a, m.n);
      if (!res) { bad = 'illegal ' + m.t; break; }
      pos = res.pos; lever = res.lever;
      for (const k of moves) tally2[k.t] = (tally2[k.t] || 0);
      tally2[m.t] = (tally2[m.t] || 0) + 1;
    }
  });
  for (const g of L.gadgets) gad[g] = (gad[g] || 0) + 1;
  for (const c of L.clues) ct[c.t] = (ct[c.t] || 0) + 1;
  for (const s of L.statues) if (s.mech === 'twin' && s.twin < 0) bad = bad || 'lone twin';
  if (!bad && pos.join() !== L.target.join()) bad = 'solution misses target';
  if (!bad && !L.clues.every((c) => C.evalClue(L, pos, c))) bad = 'clues false at target';
  if (!bad && L.clues.every((c) => C.evalClue(L, C.startPos(L), c))) bad = 'solved at start';
  // Clues that count rows or lines from a wall: at most one per two plots, for statues and for plants apart.
  if (!bad && L.clues.filter((c) => C.ROW_COUNTING.includes(c.t)).length > Math.ceil(L.rooms.length / 2)) bad = 'too many row-counting clues';
  if (!bad && L.clues.filter((c) => C.PLANT_ROW_COUNTING.includes(c.t)).length > Math.ceil(L.rooms.length / 2)) bad = 'too many plant row-counting clues';
  // Statues are no longer compared by how far they stand from their own gardens' walls.
  if (!bad && L.clues.some((c) => c.t === 'colx' || (c.t === 'row' && c.cross))) bad = 'wall-distance clue across gardens';
  // Every garden has tools, plants and a clue about the plants alone.
  if (!bad && !L.toolCols.length) bad = 'no tools';
  if (!bad && !L.clues.some((c) => C.CLUE_TYPES[c.t].pure)) bad = 'no plant-only clue';
  // A sign names a garden only where the reader could not tell which one is meant: never in a
  // garden of one plot, never beside an animal's name, always on a clue about all the statues of
  // one plot among several.
  const WHOLE = ['count', 'rowcount', 'colcount', 'spread', 'apart', 'group', 'flsum', 'wallsum', 'tallnorth', 'tallwest'];
  for (const c of L.clues) {
    if (bad) break;
    const says = L.rooms.filter((r) => c.text.includes(r.name + ' Garden')).length;
    if (L.rooms.length === 1 && / Garden\b/.test(c.text)) bad = 'one plot, yet a sign names it: ' + c.text;
    else if (/\(\w+\)/.test(c.text)) bad = 'a garden name in brackets: ' + c.text;
    else if (c.a !== undefined && says) bad = 'a garden named beside an animal: ' + c.text;
    else if (L.rooms.length > 1 && WHOLE.includes(c.t) && (says !== 1 || !c.text.includes(L.rooms[c.room].name + ' Garden'))) bad = 'cannot tell which garden: ' + c.text;
  }
  for (const c of L.clues) { const d = C.CLUE_TYPES[c.t]; if (d.pure) split[plots].plant++; else if (!d.bed) split[plots].statue++; }
  split[plots].levels++;
  // Of the yes-or-no kinds this garden speaks, how many hold somewhere in its answer?
  {
    const held = new Set(C.allTrueClues(L, L.target, L.lang).filter((c) => !c.cross).map((c) => c.t));
    for (const t of YESNO) if (L.lang.includes(t)) { yesno.spoken++; if (held.has(t)) yesno.held++; }
  }
  if (!bad && L.toolCols.length) {
    withTools++;
    const beds = L.rooms.flatMap((rm) => rm.beds), ivies = L.rooms.flatMap((rm) => rm.ivies);
    if (!beds.length && !ivies.length) bad = 'tools but no flowerbed or ivy';
    else if (L.rooms.some((rm) => rm.beds.length && !rm.ivies.length && rm.beds.every((b) => L.target[b.slot] === b.start))) bad = 'flowerbeds never tended';
    // Ivy may end cut back to nothing (grown for a while as a wall a statue stops against), but must be used.
    else if (L.rooms.some((rm, r) => rm.ivies.length && !L.solution[r].some((m) => m.t === 'tool'))) bad = 'ivy never used';
    else if (ivies.length && !L.toolCols.some((c) => c > 0)) bad = 'ivy but no watering can';
    else if (L.tools.length !== L.toolCols.length) bad = 'tool not placed';
    if (ivies.length) { withIvy++; ivyKindSum += new Set(L.clues.filter((c) => C.CLUE_TYPES[c.t].ivy && C.CLUE_TYPES[c.t].pure).map((c) => c.t)).size; }
    for (const c of L.clues) {
      if (!c.rooms.some((r) => L.rooms[r].beds.length || L.rooms[r].ivies.length)) continue;
      const d = C.CLUE_TYPES[c.t];
      if (d.pure) { bedMix.bed++; bedMix.types.add(c.t); } else if (!d.bed) bedMix.statue++;
    }
  }
  // Courtyards: hedge clumps cleared from the corridors. Each tile is open ground with nothing standing on it.
  if (!bad && !L.courts) bad = 'no list of courtyard tiles';
  if (!bad && L.courts.some((c) => L.cells[c] !== C.T.PATH || L.gateAt[c] || L.fixtureAt[c])) bad = 'courtyard tile is not open ground';
  if (L.courts) courtTiles += L.courts.length;
  if (!bad && !C.navSolve(L).ok) bad = 'maze cannot be opened';
  if (!bad && !C.oneSlotSolve(L)) bad = 'gates cannot be opened one key at a time';
  if (!bad && !(L.shearsCell >= 0 && L.cells[L.shearsCell] === C.T.PATH)) bad = 'no place for the shears';
  if (!bad && L.gates.filter((g) => g.door).some((g) => C.gateOpen(g, 0, 0))) bad = 'plot not gated';
  // With every gate shut, the corridors must fall apart into exactly the zones the generator made.
  if (!bad) {
    const seen = new Uint8Array(L.cells.length);
    let parts = 0;
    for (let c0 = 0; c0 < L.cells.length; c0++) {
      if (L.cells[c0] !== C.T.PATH || L.gateAt[c0] || seen[c0]) continue;
      parts++;
      const stack = [c0]; seen[c0] = 1;
      while (stack.length) {
        const c = stack.pop();
        for (const q of [c - L.W, c + 1, c + L.W, c - 1]) if (L.cells[q] === C.T.PATH && !L.gateAt[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    if (parts !== L.stats.zones) bad = 'gates leak: ' + parts + ' corridor parts for ' + L.stats.zones + ' zones';
    marvelTally[L.marvels.length] = (marvelTally[L.marvels.length] || 0) + 1;
  }
  if (bad) { fails++; console.log('level', n, 'BAD:', bad); }

  if (n <= 4 || n === count) {
    console.log(`\n== Seed ${L.id}: ${L.typeName}  [${L.fingerprint}]  ${ms.toFixed(0)} ms`);
    console.log(ascii(L));
    console.log('stats', JSON.stringify(L.stats));
    for (const c of L.clues) console.log(c.cross ? ' X' : ' s', c.text);
  }
}
// Plots with flowerbeds or ivy should hold plant-only clues of several kinds.
// Checked only on a sample big enough to say so (about 50 gardens with plants: run with 120 or more).
const share = bedMix.bed / Math.max(1, bedMix.bed + bedMix.statue);
const ivyKinds = [...bedMix.types].filter((t) => C.CLUE_TYPES[t].ivy).length, ivyPer = ivyKindSum / Math.max(1, withIvy);
console.log(`plant plots: ${bedMix.bed} plant-only clues, ${bedMix.statue} statue clues (plant share ${share.toFixed(2)}), kinds ${[...bedMix.types].sort().join(',')}; gardens with ivy ${withIvy}, ivy-only kinds per ivy garden ${ivyPer.toFixed(2)}`);
// Over whole gardens, clues about plants alone and clues about statues alone should come out about even,
// at every plot count. Checked on 20 gardens or more of a size (run with 120 or more). The band is wider
// on fewer than 200 clues, where the share of a sound generator still wanders by 0.05 or so.
for (let p = 1; p <= 4; p++) {
  const s = split[p], sh = s.plant / Math.max(1, s.plant + s.statue);
  console.log(`${p} plots: ${s.plant} plant-only clues, ${s.statue} statue clues, plant share ${sh.toFixed(2)} over ${s.levels} gardens`);
  const slack = s.plant + s.statue < 200 ? 0.12 : 0.08;
  if (s.levels >= 20 && Math.abs(sh - 0.5) > slack) { fails++; console.log('BAD: plant share', sh.toFixed(2), 'in gardens of', p, 'plots'); }
}
if (withTools >= 40) {
  if (bedMix.types.size - ivyKinds < 5) { fails++; console.log('BAD: only', bedMix.types.size - ivyKinds, 'kinds of bed-only clue'); }
  if (withIvy < 5 || ivyKinds < 4 || ivyPer < 1.1) { fails++; console.log('BAD: ivy in', withIvy, 'gardens with', ivyKinds, 'kinds of ivy-only clue,', ivyPer.toFixed(2), 'per garden'); }
}
// Plant clues that link two gardens should all turn up in a sample this size.
if (split[2].levels + split[3].levels + split[4].levels >= 90) for (const t of ['bedmore', 'bedeven', 'bedshare', 'ivybeds']) if (!ct[t]) { fails++; console.log('BAD: no', t, 'clue in', count, 'gardens'); }
// A statue's view of the blooms is a clue too (it once never came up, for want of a rule to check it by).
if (count >= 90 && !ct.bloomsee) { fails++; console.log('BAD: no bloomsee clue in', count, 'gardens'); }
// How unevenly the kinds are said (Gini: 0 all alike, 1 one kind only). Printed to watch, not checked.
{
  const v = Object.values(ct), all = v.reduce((a, b) => a + b, 0);
  let g = 0; for (const a of v) for (const b of v) g += Math.abs(a - b);
  console.log('clue kinds', v.length, 'unevenness', (g / (2 * v.length * all)).toFixed(3));
}
// Each plot's answer is picked leaning towards arrangements in which the seldom-true kinds hold, so most of the
// yes-or-no kinds a garden speaks should hold in its answer (about 0.75 over 120 gardens; about 0.64 when answers are picked blindly).
// Checked on mixed runs only: a garden of one plot gives a kind one place to hold, not up to four.
{
  const sh = yesno.held / Math.max(1, yesno.spoken);
  console.log('yes-or-no kinds true in the answer:', yesno.held, 'of', yesno.spoken, '(' + sh.toFixed(2) + ')');
  if (count >= 90 && !process.env.PLOTS && sh < 0.7) { fails++; console.log('BAD: only', sh.toFixed(2), 'of the yes-or-no kinds a garden speaks hold in its answer'); }
}
console.log('courtyard tiles per garden', (courtTiles / count).toFixed(1));
if (count >= 20 && courtTiles < count * 5) { fails++; console.log('BAD: only', courtTiles, 'courtyard tiles in', count, 'gardens'); }
const distinct = Object.keys(tally).length;
console.log(`\n${count} levels, ${fails} failures, ${distinct} distinct types`);
console.log('solution moves', JSON.stringify(tally2));
console.log('gadgets', JSON.stringify(gad), 'gardens with tools', withTools);
console.log('clue types', JSON.stringify(ct));
console.log('marvel sites per garden', JSON.stringify(marvelTally));
console.log(`avg ${(total / count).toFixed(0)} ms, worst ${worst.toFixed(0)} ms`);
process.exit(fails ? 1 : 0);
