// Builds the network test pages into dist/: net-test.html is the game with test/fake-peer.js in place
// of PeerJS, and net-harness.html runs the tests in two iframes of it. Run `node build.mjs` first, then
// this, then open http://localhost:8791/net-harness.html (served by `node serve.mjs`).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const game = read('dist/index.html');
const tag = /<script src="https:\/\/unpkg\.com\/peerjs@[^"]+"><\/script>/;
if (!tag.test(game)) throw new Error('PeerJS script tag not found in dist/index.html');
writeFileSync(join(root, 'dist/net-test.html'), game.replace(tag, () => '<script>' + read('test/fake-peer.js') + '</script>'));
writeFileSync(join(root, 'dist/net-harness.html'), read('test/net-harness.html'));
console.log('built dist/net-test.html and dist/net-harness.html');
