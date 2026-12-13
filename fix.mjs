#!/usr/bin/env node
// factorio-achievement-fix
//
// Re-enables achievements in a Factorio 2.0.x save after console commands were used.
//
// How it works:
//   A Factorio save zip contains the map serialized as level.dat0..N chunks
//   (each individually zlib-compressed, the stream split at 1 MB boundaries).
//   Near the end of the stream there is a player-flags structure marked by the
//   bytes "PF" (0x50 0x46) followed by a fixed header. Relative to that marker:
//     - PF-27: 1 byte  -> "console command used" flag (0 = clean, 1 = disabled)
//     - PF-24: u64 LE  -> tick of the last command (ff*8 = never)
//   This tool finds the structure, sets flag=0 and tick=ff*8, recompresses the
//   chunk and writes a new save "<name>-fixed.zip". The original is untouched.
//
//   The location was determined empirically by diffing two minimal saves (one
//   clean, one identical except for a single /c command) — see README.
//
// Usage:
//   node fix.mjs <SaveName>            (save in the default Factorio saves folder)
//   node fix.mjs <path\to\save.zip>    (explicit path)
//   node fix.mjs <SaveName> --check    (inspect only, change nothing)

import fs from 'fs';
import path from 'path';
import yauzl from 'yauzl';
import { ZipArchive } from 'archiver';
import pako from 'pako';

const args = process.argv.slice(2).filter((a) => a !== '--check');
const checkOnly = process.argv.includes('--check');
const target = args[0];

if (!target) {
  console.error('usage: node fix.mjs <SaveName | path\\to\\save.zip> [--check]');
  process.exit(1);
}

// Resolve source zip
let srcZip;
if (target.toLowerCase().endsWith('.zip') && fs.existsSync(target)) {
  srcZip = path.resolve(target);
} else {
  const savesPath = path.join(process.env.APPDATA || '', 'Factorio', 'saves');
  srcZip = path.join(savesPath, target.endsWith('.zip') ? target : `${target}.zip`);
}
if (!fs.existsSync(srcZip)) {
  console.error(`[-] Save not found: ${srcZip}`);
  process.exit(1);
}
const saveName = path.basename(srcZip, '.zip');
const fixedName = `${saveName}-fixed`;
const dstZip = path.join(path.dirname(srcZip), `${fixedName}.zip`);
const workDir = path.join(process.cwd(), 'temp', fixedName.replace(/[^\w.-]/g, '_'));

// "PF" marker + fixed header of the player-flags structure
const PF_PAT = Buffer.from([
  0x50, 0x46, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00,
]);
const FLAG_OFFSET = -27; // relative to PF marker
const TICK_OFFSET = -24;

function extractZip(zipPath, destDir) {
  const destRoot = path.resolve(destDir);
  const destPrefix = destRoot.endsWith(path.sep) ? destRoot : destRoot + path.sep;
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', (entry) => {
        const outPath = path.resolve(destRoot, entry.fileName);
        if (outPath !== destRoot && !outPath.startsWith(destPrefix)) {
          zip.close();
          return reject(new Error(`Unsafe zip entry path (path traversal rejected): ${entry.fileName}`));
        }
        if (entry.fileName.endsWith('/')) {
          fs.mkdirSync(outPath, { recursive: true });
          return zip.readEntry();
        }
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        const stored = entry.compressionMethod === 0;
        // Read raw entry bytes and inflate manually — the yauzl decompress
        // stream can stall on recent Node versions.
        zip.openReadStream(entry, stored ? {} : { decompress: false }, (e, rs) => {
          if (e) return reject(e);
          const parts = [];
          rs.on('data', (c) => parts.push(c));
          rs.on('end', () => {
            const raw = Buffer.concat(parts);
            fs.writeFileSync(outPath, stored ? raw : Buffer.from(pako.inflateRaw(raw)));
            zip.readEntry();
          });
          rs.on('error', reject);
        });
      });
      zip.readEntry();
    });
  });
}

function tryInflate(buf) {
  try { return { data: Buffer.from(pako.inflate(buf)), type: 'zlib' }; } catch (e) { /* not zlib */ }
  try { return { data: Buffer.from(pako.inflateRaw(buf)), type: 'raw' }; } catch (e) { /* not raw deflate */ }
  return { data: Buffer.from(buf), type: 'none' };
}

function recompress(data, type) {
  if (type === 'zlib') return Buffer.from(pako.deflate(data));
  if (type === 'raw') return Buffer.from(pako.deflateRaw(data));
  return data;
}

// Returns true if a chunk was patched, false if the save is already clean.
function patchSave(innerDir) {
  const chunkFiles = fs.readdirSync(innerDir)
    .filter((n) => /^level\.dat\d+$/.test(n))
    .sort((a, b) => parseInt(a.slice(9), 10) - parseInt(b.slice(9), 10));
  console.log(`[+] ${chunkFiles.length} level.dat chunks`);
  if (chunkFiles.length === 0) throw new Error('no level.dat chunks found — is this a Factorio save?');

  // The structure sits near the end of the stream — scan chunks from the last backwards.
  for (let c = chunkFiles.length - 1; c >= 0; c--) {
    const file = chunkFiles[c];
    const input = fs.readFileSync(path.join(innerDir, file));
    const { data, type } = tryInflate(input);
    const pf = data.indexOf(PF_PAT);
    if (pf === -1) continue;
    if (pf + FLAG_OFFSET < 0) {
      throw new Error(`PF marker found at offset ${pf} in ${file} — structure spans a chunk boundary; please open an issue`);
    }
    const flagPos = pf + FLAG_OFFSET;
    const tickPos = pf + TICK_OFFSET;
    const flag = data[flagPos];
    const tick = data.readBigUInt64LE(tickPos);
    console.log(`[+] ${file}: PF structure at inflated offset ${pf} (${type})`);
    console.log(`    command-used flag = ${flag}, last-command tick = ${tick === 0xffffffffffffffffn ? 'never' : tick}`);

    if (flag === 0 && tick === 0xffffffffffffffffn) {
      console.log('[+] Save is already clean — achievements are not disabled. Nothing to do.');
      return false;
    }
    if (flag !== 1) {
      throw new Error(`unexpected flag value ${flag} (expected 0 or 1) — save format may have changed; aborting`);
    }
    if (checkOnly) {
      console.log('[i] --check: achievements ARE disabled in this save. Run without --check to fix.');
      return false;
    }

    data[flagPos] = 0x00;
    data.fill(0xff, tickPos, tickPos + 8);
    fs.writeFileSync(path.join(innerDir, file), recompress(data, type));
    console.log(`[+] Patched ${file}: flag -> 0, tick -> never`);
    return true;
  }
  throw new Error('PF structure not found in any chunk — save format may have changed; please open an issue');
}

function zipUp(innerDir) {
  if (fs.existsSync(dstZip)) fs.rmSync(dstZip);
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(dstZip);
    const archive = new ZipArchive();
    output.on('close', () => {
      console.log(`[+] Wrote ${dstZip} (${fs.statSync(dstZip).size} bytes)`);
      resolve();
    });
    archive.on('error', reject);
    archive.pipe(output);
    // Map the folder to the new save name without renaming on disk
    // (renaming a freshly extracted folder can hit EBUSY on Windows).
    archive.directory(innerDir, fixedName);
    archive.finalize();
  });
}

fs.rmSync(workDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });
try {
  console.log(`[+] Extracting ${srcZip} ...`);
  await extractZip(srcZip, workDir);

  const inner = fs.readdirSync(workDir).filter((n) => fs.statSync(path.join(workDir, n)).isDirectory());
  if (inner.length !== 1) throw new Error(`expected 1 folder inside the save zip, got: ${inner.join(', ')}`);
  const innerDir = path.join(workDir, inner[0]);

  if (patchSave(innerDir)) {
    await zipUp(innerDir);
    console.log(`[+] Done. Load "${fixedName}" in Factorio and enjoy your achievements!`);
  }
} finally {
  fs.rmSync(workDir, { recursive: true, force: true });
}
