// Builds tray-maker.html: one self-contained page (code, 3D viewer and geometry engine inside) that opens by double-click.
// Needs: npm install   (or point TRAY_NODE_MODULES at a node_modules folder that has esbuild, manifold-3d and three)
// Run:   node build.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
const here = path.dirname(url.fileURLToPath(import.meta.url));
const mods = process.env.TRAY_NODE_MODULES || path.join(here, 'node_modules');
const esbuild = createRequire(path.join(mods, '..', 'x.js'))('esbuild');
const out = await esbuild.build({
  entryPoints: [path.join(here, 'src', 'app.js')], bundle: true, format: 'esm', target: 'es2020', minify: true, write: false,
  loader: { '.wasm': 'binary' }, nodePaths: [mods], external: ['node:module'], legalComments: 'none', logLevel: 'warning',
});
const code = out.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const html = fs.readFileSync(path.join(here, 'src', 'index.html'), 'utf8').replace('/*BUNDLE*/', () => code);
fs.writeFileSync(path.join(here, 'tray-maker.html'), html);
console.log('tray-maker.html', (html.length / 1024).toFixed(0) + ' KB');
