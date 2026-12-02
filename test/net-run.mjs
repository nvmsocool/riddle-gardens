// Runs dist/net-harness.html in headless Chrome and prints the results. Needs playwright-core
// (point PW at its folder if it is not installed here) and a Chrome (CHROME, else the usual install).
//   node build.mjs && node test/net-build.mjs && node test/net-run.mjs [test,test]
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW ? join(process.env.PW, 'node_modules/playwright-core') : 'playwright-core');
const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const server = createServer(async (req, res) => {
  const name = normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^[\\/]+/, '') || 'index.html';
  let body = null;
  try { body = await readFile(join(dist, name)); } catch (e) { /* not there */ }
  if (body) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(body); } else { res.writeHead(404); res.end(); }
}).listen(0);
const port = server.address().port;
const browser = await chromium.launch({
  executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2 });
page.on('pageerror', (e) => console.log('page error:', e.message));
await page.goto(`http://localhost:${port}/net-harness.html#${process.argv[2] || ''}`);
let shown = 0;
for (let done = false; !done;) {
  done = await page.evaluate(() => !!window.__results);
  const lines = await page.$$eval('#log > div', (ds) => ds.map((d) => d.textContent));
  for (; shown < lines.length; shown++) console.log(lines[shown]);
  if (!done) await new Promise((r) => setTimeout(r, 500));
}
const results = await page.evaluate(() => window.__results);
await browser.close(); server.close();
process.exitCode = results.every((r) => r.ok) ? 0 : 1;
