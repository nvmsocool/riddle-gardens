// Inlines src/core.js and src/game.js into src/page.html -> dist/index.html: the game as a full
// document, for local preview and for hosting on the open web. Outside Claude the page plays together peer to peer, so it also loads PeerJS.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf8');
const page = read('src/page.html')
  .replace('/*__CORE__*/', () => read('src/core.js'))
  .replace('/*__GAME__*/', () => read('src/game.js'));
mkdirSync(join(root, 'dist'), { recursive: true });
// The Claude artifact is no longer the game, only a signpost to the web page.
writeFileSync(join(root, 'dist/riddle-gardens.html'), read('src/artifact.html'));
writeFileSync(join(root, 'dist/index.html'),
  '<!doctype html><html><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  '<meta name="theme-color" content="#86b871">' +
  '<style>body{margin:0}[hidden]{display:none!important}</style>' +
  '<script src="https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js"></script></head><body>' + page + '</body></html>');
// docs/ is what GitHub Pages serves: https://nvmsocool.github.io/riddle-gardens/
mkdirSync(join(root, 'docs'), { recursive: true });
writeFileSync(join(root, 'docs/index.html'), read('dist/index.html'));
console.log('built dist/index.html', (page.length / 1024).toFixed(0) + ' KB');
