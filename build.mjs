import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { deflateRawSync } from 'node:zlib';

/**
 * node build.mjs          Workbench build, in place in smartfill/ (used by the tests and "Load unpacked").
 *                        __SF_DEV__ = true: Gemini may be pointed at a local test server.
 * node build.mjs --dev   Same, unminified with inline source maps.
 * node build.mjs --dist  Also writes a clean release folder, dist/smartfill/, for the Chrome Web Store:
 *                        __SF_DEV__ = false, no sources, notes, test pages, keys or source maps, and a
 *                        manifest whose connect-src allows only Google's API and the chat link port.
 *                        Plus dist/smartfill-<version>.zip, the file to upload (manifest.json at its root).
 */
const entries = [
  ['smartfill/src/content.ts', 'content.js'],
  ['smartfill/src/bridge.ts', 'bridge.js'],
  ['smartfill/src/background.ts', 'background.js'],
  ['smartfill/src/panel.ts', 'panel.js'],
];
const STATIC_FILES = [
  'sidepanel.html',
  'popup.html',
  'panel.css',
  'icons/icon16.png',
  'icons/icon32.png',
  'icons/icon48.png',
  'icons/icon128.png',
];
const LINK_PORT = 47321; // keep in step with DEFAULT_LINK_PORT in smartfill/src/chatlink.ts

const dev = process.argv.includes('--dev');
const dist = process.argv.includes('--dist');
const t0 = performance.now();

async function bundle(outDir, isDev) {
  await Promise.all(
    entries.map(([entry, out]) =>
      build({
        entryPoints: [resolve(entry)],
        outfile: resolve(outDir, out),
        bundle: true,
        format: 'iife',
        target: 'chrome120',
        minify: !(isDev && dev),
        sourcemap: isDev && dev ? 'inline' : false,
        legalComments: 'none',
        define: { __SF_DEV__: isDev ? 'true' : 'false' },
      })
    )
  );
}

await bundle('smartfill', true);
const sizes = entries
  .map(([, out]) => `${out}: ${(statSync(resolve('smartfill', out)).size / 1024).toFixed(1)}KB`)
  .join(', ');
console.log(`Built in ${(performance.now() - t0).toFixed(0)}ms (${sizes})`);

if (dist) {
  const outDir = resolve('dist/smartfill');
  rmSync(resolve('dist'), { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  await bundle(outDir, false);
  mkdirSync(resolve(outDir, 'icons'), { recursive: true });
  for (const f of STATIC_FILES) copyFileSync(resolve('smartfill', f), resolve(outDir, f));
  const manifest = JSON.parse(readFileSync(resolve('smartfill/manifest.json'), 'utf8'));
  delete manifest.key; // a dev-only key (to match the store id locally) must not ship; the store signs the package
  manifest.content_security_policy = {
    extension_pages:
      "script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; " +
      `connect-src 'self' https://generativelanguage.googleapis.com http://127.0.0.1:${LINK_PORT}`,
  };
  writeFileSync(resolve(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const zipName = `smartfill-${manifest.version}.zip`;
  writeFileSync(resolve('dist', zipName), zipDir(outDir));
  console.log(`Release: dist/smartfill/ and dist/${zipName} (upload the zip to the Chrome Web Store)`);
}

/* ---------- a small, dependency-free zip writer (deflate, fixed timestamps for repeatable builds) ---------- */

function crc32(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    let c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? listFiles(join(dir, e.name)) : [join(dir, e.name)]))
    .sort();
}

function zipDir(dir) {
  const DOS_TIME = 0;
  const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01
  const parts = [];
  const central = [];
  let offset = 0;
  const files = listFiles(dir);
  for (const file of files) {
    const name = Buffer.from(relative(dir, file).split(sep).join('/'), 'utf8');
    const data = readFileSync(file);
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, packed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4); // version made by
    entry.writeUInt16LE(20, 6); // version needed
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(DOS_TIME, 12);
    entry.writeUInt16LE(DOS_DATE, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42); // the rest (extra, comment, disk, attributes) stays 0
    central.push(entry, name);
    offset += local.length + name.length + packed.length;
  }
  const dirBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dirBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dirBuf, end]);
}
