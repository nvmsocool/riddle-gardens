# Riddle Gardens

A cozy 3D puzzle game where every garden is a new kind of logic puzzle. Each seed number grows one
garden: its movement rules, gadgets, tools, clue types, hedge maze and gates all come from the seed.

Play: https://nvmsocool.github.io/riddle-gardens/

## Playing together

Open the notebook, choose **Invite players with a QR code**, and let friends scan it. The link puts
them in your garden. Your browser hosts the game and the others connect to it directly (WebRTC,
introduced by the public PeerJS broker).

## Working on it

- `src/core.js`: rules, solvers and the level generator. No DOM.
- `src/game.js`: rendering (three.js), input, shared play.
- `node build.mjs` builds `dist/` and `docs/index.html` (the page GitHub Pages serves).
- `node test/gen.test.mjs 100` generates gardens and replays their stored solutions.
- `node serve.mjs` serves `dist/` on port 8791.
- `node test/net-build.mjs && node test/net-run.mjs` runs the shared-play and performance tests in
  headless Chrome (needs `playwright-core`; set `PW` to the folder it is installed in). Two iframes of
  the game talk over `test/fake-peer.js`, a stand-in for PeerJS that can drop, stall or cut links.

## Connection repair

Each tab keeps its peer name for as long as it is open, so a host that reloads opens the same room
again, with the garden as it was, and the invite link keeps working. Guests ping the host every two
seconds; a link that is quiet for eight seconds is replaced. A guest whose link is down waits up to
two minutes, and keeps hold of what they carry for 30 seconds. When the host stops on purpose, the
guests go on alone at once.
