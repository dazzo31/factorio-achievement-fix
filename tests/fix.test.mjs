import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ZipArchive } from 'archiver';
import pako from 'pako';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const fixScript = path.join(repoRoot, 'fix.mjs');

const PF_PAT = Buffer.from([
  0x50, 0x46, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00,
]);

function makeLevelDat({ flag = 1, tick = 12345n, includePf = true } = {}) {
  const buf = Buffer.alloc(64, 0);
  if (includePf) {
    const pfPos = 40;
    PF_PAT.copy(buf, pfPos);
    buf[pfPos - 27] = flag;
    buf.writeBigUInt64LE(tick, pfPos - 24);
  }
  return Buffer.from(pako.deflate(buf));
}

async function createSyntheticSave(dir, name, entries) {
  const zipPath = path.join(dir, `${name}.zip`);
  await new Promise((resolve, reject) => {
    const output = fs.createWriteStream(zipPath);
    const archive = new ZipArchive();
    output.on('close', resolve);
    archive.on('error', reject);
    archive.pipe(output);
    for (const [entryName, content] of Object.entries(entries)) {
      archive.append(content, { name: entryName });
    }
    archive.finalize();
  });
  return zipPath;
}

function runFix(args, cwd) {
  return spawnSync(process.execPath, [fixScript, ...args], {
    cwd,
    encoding: 'utf8',
  });
}

test('--check reports disabled achievements without creating a fixed zip', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'faf-test-'));
  try {
    const zipPath = await createSyntheticSave(tmp, 'dirty', {
      'dirty/level.dat0': makeLevelDat({ flag: 1, tick: 99999n }),
    });
    const beforeBytes = fs.readFileSync(zipPath);

    const res = runFix([zipPath, '--check'], tmp);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /achievements ARE disabled/);
    assert.equal(fs.existsSync(path.join(tmp, 'dirty-fixed.zip')), false);
    assert.deepEqual(fs.readFileSync(zipPath), beforeBytes);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('patches dirty save to clean -fixed.zip and leaves original untouched', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'faf-test-'));
  try {
    const zipPath = await createSyntheticSave(tmp, 'mysave', {
      'mysave/level.dat0': makeLevelDat({ flag: 1, tick: 424242n }),
    });
    const originalBytes = fs.readFileSync(zipPath);

    const fixRes = runFix([zipPath], tmp);
    assert.equal(fixRes.status, 0, fixRes.stderr);
    assert.match(fixRes.stdout, /Patched level\.dat0: flag -> 0, tick -> never/);

    const fixedZip = path.join(tmp, 'mysave-fixed.zip');
    assert.equal(fs.existsSync(fixedZip), true);
    assert.deepEqual(fs.readFileSync(zipPath), originalBytes);

    const checkRes = runFix([fixedZip, '--check'], tmp);
    assert.equal(checkRes.status, 0, checkRes.stderr);
    assert.match(checkRes.stdout, /Save is already clean/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('already-clean save exits 0 without creating -fixed.zip', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'faf-test-'));
  try {
    const zipPath = await createSyntheticSave(tmp, 'clean', {
      'clean/level.dat0': makeLevelDat({ flag: 0, tick: 0xffffffffffffffffn }),
    });

    const res = runFix([zipPath], tmp);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Save is already clean/);
    assert.equal(fs.existsSync(path.join(tmp, 'clean-fixed.zip')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('rejects unexpected flag value and cleans up temp directory', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'faf-test-'));
  try {
    const zipPath = await createSyntheticSave(tmp, 'badflag', {
      'badflag/level.dat0': makeLevelDat({ flag: 2, tick: 123n }),
    });

    const res = runFix([zipPath], tmp);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /unexpected flag value 2/);
    assert.equal(fs.existsSync(path.join(tmp, 'temp', 'badflag-fixed')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('rejects Zip Slip path traversal entries without writing outside workDir', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'faf-test-'));
  try {
    const placeholder = 'xx/yy/escaped.txt';
    const traversal = '../../escaped.txt';
    const zipPath = await createSyntheticSave(tmp, 'evil', {
      [placeholder]: Buffer.from('pwned'),
      'evil/level.dat0': makeLevelDat({ flag: 1, tick: 1n }),
    });
    // Rewrite the equal-length placeholder in local & central directory headers
    // so the archive genuinely contains a ../ path traversal entry.
    const rawZip = fs.readFileSync(zipPath);
    const patchedZip = Buffer.from(rawZip.toString('latin1').replaceAll(placeholder, traversal), 'latin1');
    fs.writeFileSync(zipPath, patchedZip);

    const res = runFix([zipPath, '--check'], tmp);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /path traversal rejected|invalid relative path/i);
    assert.equal(fs.existsSync(path.join(tmp, 'escaped.txt')), false);
    assert.equal(fs.existsSync(path.join(tmp, 'temp', 'evil-fixed')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('exits nonzero with usage message when no arguments are passed', () => {
  const res = runFix([], repoRoot);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /usage: node fix\.mjs/);
});
