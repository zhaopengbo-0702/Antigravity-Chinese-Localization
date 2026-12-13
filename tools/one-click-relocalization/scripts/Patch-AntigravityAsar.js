'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
const MAX_HEADER_BYTES = 16 * 1024 * 1024;
const MAX_PACKED_FILES = 100000;
const MAX_TREE_DEPTH = 64;
const MAX_BLOCK_SIZE = 16 * 1024 * 1024;

const inputPath = process.argv[2] ? path.resolve(process.argv[2]) : null;
const outputPath = process.argv[3] ? path.resolve(process.argv[3]) : null;
const translationsPath = process.argv[4]
  ? path.resolve(process.argv[4])
  : path.join(__dirname, 'translations.zh-CN.json');

if (!inputPath || !outputPath) {
  console.error('Usage: node Patch-AntigravityAsar.js <input.asar> <output.asar> [translations.json]');
  process.exit(2);
}
if (process.platform === 'win32'
  ? inputPath.toLowerCase() === outputPath.toLowerCase()
  : inputPath === outputPath) {
  throw new Error('Input and output ASAR paths must be different.');
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function assertRegularUnlinkedFile(filename, label) {
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`${label} must be a regular, non-symbolic-link file.`);
  }
  return stat;
}

const inputStat = assertRegularUnlinkedFile(inputPath, 'Input ASAR');
if (inputStat.size > MAX_ARCHIVE_BYTES) {
  throw new Error(`Input ASAR exceeds the ${MAX_ARCHIVE_BYTES}-byte safety limit.`);
}
if (fs.existsSync(outputPath)) {
  throw new Error('Output ASAR already exists; refusing to overwrite it.');
}
const inputParent = fs.realpathSync.native(path.dirname(inputPath));
const outputParent = fs.realpathSync.native(path.dirname(outputPath));
const tempRoot = fs.realpathSync.native(os.tmpdir());
const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value;
if (normalize(inputParent) !== normalize(outputParent)) {
  throw new Error('Input and output ASAR files must use the same verified temporary directory.');
}
if (!isInside(normalize(tempRoot), normalize(outputParent))) {
  throw new Error('ASAR patch output is restricted to the operating-system temporary directory.');
}

const TARGETS = new Set([
  'dist/preload.js',
  'dist/ideInstall/wizardPreload.js',
]);

function loadTranslations(filename) {
  const stat = assertRegularUnlinkedFile(filename, 'Translation file');
  if (stat.size > 1024 * 1024) throw new Error('Translation file exceeds the 1 MiB safety limit.');
  const parsed = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('Translation file must contain a non-empty JSON array.');
  }
  const seen = new Set();
  return parsed.map((entry, index) => {
    if (!entry || typeof entry.source !== 'string' || typeof entry.target !== 'string'
        || entry.source.length === 0 || entry.target.length === 0) {
      throw new Error(`Invalid translation at index ${index}.`);
    }
    if (seen.has(entry.source)) {
      throw new Error(`Duplicate translation source: ${entry.source}`);
    }
    seen.add(entry.source);
    return [entry.source, entry.target];
  });
}

const translations = loadTranslations(translationsPath);

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function buildIntegrity(buffer, prior) {
  const priorBlockSize = Number(prior?.blockSize);
  const blockSize = Number.isSafeInteger(priorBlockSize)
    && priorBlockSize > 0
    && priorBlockSize <= MAX_BLOCK_SIZE
    ? priorBlockSize
    : 4 * 1024 * 1024;
  const blocks = [];
  for (let offset = 0; offset < buffer.length; offset += blockSize) {
    blocks.push(sha256(buffer.subarray(offset, Math.min(buffer.length, offset + blockSize))));
  }
  if (blocks.length === 0) blocks.push(sha256(Buffer.alloc(0)));
  return {
    algorithm: 'SHA256',
    hash: sha256(buffer),
    blockSize,
    blocks,
  };
}

function patchDictionary(source, relPath) {
  const marker = 'const dictionary = {';
  const markerIndex = source.indexOf(marker);
  if (markerIndex < 0) {
    throw new Error(`Localization dictionary marker was not found in ${relPath}.`);
  }
  if (source.indexOf(marker, markerIndex + marker.length) >= 0) {
    throw new Error(`Multiple localization dictionary markers were found in ${relPath}.`);
  }

  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const missing = translations.filter(([english]) => !source.includes(`${JSON.stringify(english)}:`));
  if (missing.length === 0) return { source, added: 0 };

  const lines = missing.map(([english, chinese]) => `    ${JSON.stringify(english)}: ${JSON.stringify(chinese)},`);
  const replacement = marker + newline + lines.join(newline);
  const patched = source.slice(0, markerIndex) + replacement + source.slice(markerIndex + marker.length);

  for (const [english, chinese] of translations) {
    if (!patched.includes(`${JSON.stringify(english)}: ${JSON.stringify(chinese)}`)) {
      throw new Error(`Failed to add translation for ${english} in ${relPath}.`);
    }
  }
  return { source: patched, added: missing.length };
}

const archive = fs.readFileSync(inputPath);
if (archive.length < 16) throw new Error('Input ASAR is too small.');

const jsonSize = archive.readUInt32LE(12);
if (jsonSize === 0 || jsonSize > MAX_HEADER_BYTES) {
  throw new Error('Input ASAR header size is outside the accepted safety range.');
}
const padding = (4 - (jsonSize % 4)) % 4;
const baseOffset = 16 + jsonSize + padding;
if (baseOffset > archive.length) throw new Error('Input ASAR header is invalid.');

let header;
try {
  header = JSON.parse(archive.subarray(16, 16 + jsonSize).toString('utf8'));
} catch (error) {
  throw new Error(`Input ASAR header JSON is invalid: ${error.message}`);
}

let nextOffset = 0;
const dataChunks = [];
const patchedTargets = new Map();
let packedFileCount = 0;

function walk(tree, prefix = '', depth = 0) {
  if (depth > MAX_TREE_DEPTH) throw new Error('Input ASAR directory tree is too deeply nested.');
  for (const [name, info] of Object.entries(tree.files || {})) {
    const relPath = prefix ? `${prefix}/${name}` : name;
    if (info.files) {
      walk(info, relPath, depth + 1);
      continue;
    }
    if (info.unpacked || info.link) continue;
    const numericOffset = Number(info.offset);
    const numericSize = Number(info.size);
    if (!Number.isSafeInteger(numericOffset) || numericOffset < 0
        || !Number.isSafeInteger(numericSize) || numericSize < 0) {
      throw new Error(`Invalid packed-file metadata for ${relPath}.`);
    }

    const oldStart = baseOffset + numericOffset;
    const oldEnd = oldStart + numericSize;
    if (!Number.isSafeInteger(oldStart) || !Number.isSafeInteger(oldEnd)
        || oldStart < baseOffset || oldEnd > archive.length) {
      throw new Error(`Packed-file range is outside the archive for ${relPath}.`);
    }

    let buffer = Buffer.from(archive.subarray(oldStart, oldEnd));
    if (TARGETS.has(relPath)) {
      const result = patchDictionary(buffer.toString('utf8'), relPath);
      buffer = Buffer.from(result.source, 'utf8');
      patchedTargets.set(relPath, result.added);
    }

    info.size = buffer.length;
    info.offset = String(nextOffset);
    info.integrity = buildIntegrity(buffer, info.integrity);
    nextOffset += buffer.length;
    if (!Number.isSafeInteger(nextOffset) || nextOffset > MAX_ARCHIVE_BYTES) {
      throw new Error('Patched ASAR exceeds the configured size limit.');
    }
    dataChunks.push(buffer);
    packedFileCount += 1;
    if (packedFileCount > MAX_PACKED_FILES) {
      throw new Error('Input ASAR contains too many packed files.');
    }
  }
}

walk(header);

for (const target of TARGETS) {
  if (!patchedTargets.has(target)) {
    throw new Error(`Required localization target was not found in the ASAR: ${target}`);
  }
}

const headerJson = Buffer.from(JSON.stringify(header), 'utf8');
const outputPadding = (4 - (headerJson.length % 4)) % 4;
const alignedHeaderSize = headerJson.length + outputPadding;
const headerBuffer = Buffer.alloc(16 + alignedHeaderSize);
headerBuffer.writeUInt32LE(4, 0);
headerBuffer.writeUInt32LE(8 + alignedHeaderSize, 4);
headerBuffer.writeUInt32LE(4 + alignedHeaderSize, 8);
headerBuffer.writeUInt32LE(headerJson.length, 12);
headerJson.copy(headerBuffer, 16);

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
const temporaryOutput = outputPath + '.writing';
if (fs.existsSync(temporaryOutput)) {
  throw new Error('Temporary output already exists; refusing to overwrite it.');
}
try {
  const fd = fs.openSync(temporaryOutput, 'wx');
  try {
    fs.writeSync(fd, headerBuffer);
    for (const chunk of dataChunks) fs.writeSync(fd, chunk);
  } finally {
    fs.closeSync(fd);
  }
  const stagedOutput = fs.readFileSync(temporaryOutput);
  if (stagedOutput.length > MAX_ARCHIVE_BYTES) {
    throw new Error('Output ASAR exceeds the configured size limit.');
  }
  for (const [, chinese] of translations) {
    if (!stagedOutput.includes(Buffer.from(chinese, 'utf8'))) {
      throw new Error(`Output ASAR verification failed for translation: ${chinese}`);
    }
  }
  fs.renameSync(temporaryOutput, outputPath);
} catch (error) {
  try { if (fs.existsSync(temporaryOutput)) fs.unlinkSync(temporaryOutput); } catch {}
  throw error;
}

const output = fs.readFileSync(outputPath);

console.log(JSON.stringify({
  ok: true,
  input: inputPath,
  output: outputPath,
  translations: translationsPath,
  packedFileCount,
  patchedTargets: Object.fromEntries(patchedTargets),
  sha256: sha256(output),
  bytes: output.length,
}, null, 2));
