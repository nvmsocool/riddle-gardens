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
  '<link rel="manifest" href="manifest.webmanifest">' +
  '<meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes">' +
  '<style>body{margin:0}[hidden]{display:none!important}</style>' +
  '<script src="https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js"></script></head><body>' + page + '</body></html>');
// docs/ is what GitHub Pages serves: https://nvmsocool.github.io/riddle-gardens/
mkdirSync(join(root, 'docs'), { recursive: true });
writeFileSync(join(root, 'docs/index.html'), read('dist/index.html'));
// Installed to a phone's home screen, the game opens without browser bars and stays upright.
const icon = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#86b871"/>' +
  [[256, 150], [362, 256], [256, 362], [150, 256]].map(([x, y]) => '<circle cx="' + x + '" cy="' + y + '" r="86" fill="#b4553c"/>').join('') +
  '<circle cx="256" cy="256" r="70" fill="#f2b84b"/></svg>');
const manifest = JSON.stringify({
  name: 'Riddle Gardens', short_name: 'Riddle Gardens', start_url: '.', scope: '.', display: 'standalone', orientation: 'portrait',
  background_color: '#86b871', theme_color: '#86b871',
  icons: [{ src: icon, sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
}, null, 2);
for (const dir of ['dist', 'docs']) writeFileSync(join(root, dir, 'manifest.webmanifest'), manifest);
console.log('built dist/index.html', (page.length / 1024).toFixed(0) + ' KB');
