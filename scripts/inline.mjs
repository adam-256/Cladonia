// Fold the `--mode single` build into one self-contained HTML file
// (script and styles inline, no manifest or service worker), for hosting
// inside sandboxed viewers that serve a single page.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = new URL('../dist-single/', import.meta.url).pathname;
let html = readFileSync(join(dir, 'index.html'), 'utf8');
const assets = readdirSync(join(dir, 'assets'));

html = html.replace(/<link rel="manifest"[^>]*>\n?/, '');
html = html.replace(/<link rel="(icon|apple-touch-icon)"[^>]*>\n?/g, '');
html = html.replace(/<script type="module" crossorigin src="\.\/assets\/([^"]+)"><\/script>/, (_, f) => {
  const js = readFileSync(join(dir, 'assets', f), 'utf8').replace(/<\/script/gi, '<\\/script');
  return `<script type="module">${js}</script>`;
});
html = html.replace(/<link rel="stylesheet" crossorigin href="\.\/assets\/([^"]+)">/, (_, f) => `<style>${readFileSync(join(dir, 'assets', f), 'utf8')}</style>`);
if (/src="\.\/assets|href="\.\/assets/.test(html)) throw new Error('an asset was not inlined');
writeFileSync(join(dir, 'genius-loci.html'), html);
console.log(`dist-single/genius-loci.html · ${(html.length / 1024).toFixed(0)} kB · from ${assets.join(', ')}`);
