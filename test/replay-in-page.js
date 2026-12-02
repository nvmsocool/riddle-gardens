// Paste into the page (or run through a browser driver) to replay a garden's stored solution
// through the real Interact button logic. Resolves to a short report string.
// Usage: await replayGarden(seed)
window.replayGarden = async function (seed) {
  const rg = window.__rg, wait = (ms) => new Promise((r) => setTimeout(r, ms));
  rg.startLevel(seed);
  await wait(2500);
  document.getElementById('dialog').hidden = true;
  const L = rg.level, W = L.W, log = [];
  rg.state.tools = (1 << L.tools.length) - 1;   // the replay checks the plots, not the walk to fetch tools
  const faceOf = (from, to) => ({ [-W]: 0, 1: 1, [W]: 2, [-1]: 3 })[to - from];
  const at = (cell, toward) => { rg.pl.x = cell % W; rg.pl.z = (cell / W) | 0; rg.pl.face = faceOf(cell, toward); };
  const press = async (label) => {
    await wait(60);
    document.getElementById('dialog').hidden = true;   // a sign the gardener stood beside may have opened by itself
    const p = rg.probe();
    if (!p) { log.push('no action for ' + label); return false; }
    rg.interact();
    await wait(1300);
    return true;
  };
  for (const moves of L.solution) {
    for (const m of moves) {
      if (m.t === 'move') { at(m.n, m.n + [-W, 1, W, -1][m.d]); await press('move'); }
      else if (m.t === 'carry') {
        const p = rg.state.pos[m.s];
        const side = [p - W, p + 1, p + W, p - 1].find((q) => L.cells[q] === 1 && rg.state.pos.indexOf(q) < 0 && !Core.raised(L, rg.state.lever, q)) || L.rooms[L.statues[m.s].room].doorCell;
        at(side, p); await press('pick');
        at(m.n, m.c); await press('put');
      } else if (m.t === 'tool') {
        const id = L.tools.find((t) => t.col === m.col).id;
        if (rg.state.tool !== id) rg.selectTool(id);
        at(m.n, m.c); await press('tool');
      } else if (m.t === 'winch' || m.t === 'spin') {
        const f = L.fixtures.find((x) => x.type === m.t && x.room === m.room);
        at(m.n, f.cell); await press(m.t);
      } else if (m.t === 'lever') {
        const f = L.fixtures.find((x) => x.type === 'lever' && x.kind === 'pillar' && x.room === m.room);
        const side = [f.cell - W, f.cell + 1, f.cell + W, f.cell - 1].find((q) => L.cells[q] === 5);
        at(side, f.cell); await press('lever');
      }
    }
  }
  await wait(1200);
  const ok = rg.state.pos.join() === L.target.join();
  const won = !document.getElementById('dialog').hidden && /harmony/.test(document.getElementById('dialogTitle').textContent);
  return 'seed ' + seed + ' [' + L.typeName + '] target ' + (ok ? 'reached' : 'MISSED') + ', win screen ' + (won ? 'shown' : 'MISSING') + (log.length ? ' | ' + log.join('; ') : '');
};
