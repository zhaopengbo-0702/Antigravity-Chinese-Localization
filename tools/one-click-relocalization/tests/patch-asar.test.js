'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const PATCHER = path.join(ROOT, 'scripts', 'Patch-AntigravityAsar.js');
const TARGETS = [
  'dist/preload.js',
  'dist/ideInstall/wizardPreload.js',
];
const TRANSLATIONS = [
  ['Check a BigQuery table for anomalies', '检查 BigQuery 数据表中的异常'],
  ['Build a dashboard from my sheet', '根据我的电子表格构建仪表板'],
  ['Analyze user trends and retention cohorts', '分析用户趋势和留存群组'],
];
const EXPLICIT_TRANSLATIONS = [
  ['Open the pod bay doors', '打开舱门'],
  ['Quoted "value" and \\ path', '含“引号”与路径的值'],
];

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function makeHeaderArchive(header, payload = Buffer.alloc(0)) {
  const headerJson = Buffer.from(JSON.stringify(header), 'utf8');
  const padding = (4 - (headerJson.length % 4)) % 4;
  const headerBuffer = Buffer.alloc(16 + headerJson.length + padding);
  headerBuffer.writeUInt32LE(4, 0);
  headerBuffer.writeUInt32LE(8 + headerJson.length + padding, 4);
  headerBuffer.writeUInt32LE(4 + headerJson.length + padding, 8);
  headerBuffer.writeUInt32LE(headerJson.length, 12);
  headerJson.copy(headerBuffer, 16);
  return Buffer.concat([headerBuffer, payload]);
}

function makeArchive(entries, blockSize = 7) {
  const header = { files: {} };
  const payload = [];
  let offset = 0;

  for (const [relativePath, value] of entries) {
    const bytes = Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(value, 'utf8');
    const segments = relativePath.split('/');
    let node = header;
    for (const segment of segments.slice(0, -1)) {
      node.files[segment] ||= { files: {} };
      node = node.files[segment];
    }
    node.files[segments.at(-1)] = {
      size: bytes.length,
      offset: String(offset),
      // Deliberately stale values: the patcher must rebuild every packed file's integrity.
      integrity: {
        algorithm: 'SHA256',
        hash: '0'.repeat(64),
        blockSize,
        blocks: ['stale'],
      },
    };
    payload.push(bytes);
    offset += bytes.length;
  }

  return makeHeaderArchive(header, Buffer.concat(payload));
}

function parseArchive(bytes) {
  assert.ok(bytes.length >= 16, 'archive must contain an ASAR header');
  const jsonSize = bytes.readUInt32LE(12);
  const padding = (4 - (jsonSize % 4)) % 4;
  const payloadOffset = 16 + jsonSize + padding;
  assert.ok(payloadOffset <= bytes.length, 'ASAR header must fit inside the archive');
  const header = JSON.parse(bytes.subarray(16, 16 + jsonSize).toString('utf8'));

  function get(relativePath) {
    let node = header;
    for (const segment of relativePath.split('/')) {
      node = node.files[segment];
    }
    const start = payloadOffset + Number(node.offset);
    return {
      metadata: node,
      bytes: Buffer.from(bytes.subarray(start, start + Number(node.size))),
    };
  }

  function packedFiles() {
    const files = [];
    function walk(node, prefix = '') {
      for (const [name, info] of Object.entries(node.files || {})) {
        const relativePath = prefix ? `${prefix}/${name}` : name;
        if (info.files) walk(info, relativePath);
        else if (!info.unpacked && !info.link) files.push([relativePath, info]);
      }
    }
    walk(header);
    return files;
  }

  return { header, payloadOffset, get, packedFiles };
}

function source(label = 'fixture') {
  return [
    "'use strict';",
    `const fixtureName = ${JSON.stringify(label)};`,
    'const dictionary = {',
    '    "Existing entry": "已有词条",',
    '};',
    'module.exports = { fixtureName, dictionary };',
    '',
  ].join('\n');
}

function fixtureEntries(overrides = {}) {
  const values = {
    'package.json': JSON.stringify({ name: 'antigravity-fixture', version: '2.40.0' }),
    'dist/preload.js': source('preload'),
    'dist/ideInstall/wizardPreload.js': source('wizard'),
    'dist/untouched.js': "module.exports = 'must remain byte-identical';\n",
    'assets/empty.bin': Buffer.alloc(0),
    ...overrides,
  };
  return Object.entries(values);
}

function workspace(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-patch-asar-test-'));
  t.after(() => {
    const resolved = path.resolve(directory);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.match(path.basename(resolved), /^antigravity-patch-asar-test-/);
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  return directory;
}

function writeTranslations(filePath, translations) {
  fs.writeFileSync(filePath, JSON.stringify(
    translations.map(([sourceText, target]) => ({ source: sourceText, target })),
    null,
    2,
  ));
}

function runPatcher(input, output, translationsPath) {
  assert.ok(fs.existsSync(PATCHER), `missing patcher under test: ${PATCHER}`);
  const args = [PATCHER, input, output];
  if (translationsPath !== undefined) args.push(translationsPath);
  return spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true,
  });
}

function assertRejected(result, label) {
  assert.equal(result.error, undefined, `${label}: patcher process should start`);
  assert.notEqual(result.status, 0, `${label}: malformed input must be rejected`);
}

function assertNoOutputArtifacts(output, label) {
  assert.equal(fs.existsSync(output), false, `${label}: final output must not be created`);
  assert.equal(fs.existsSync(`${output}.writing`), false, `${label}: temporary output must be cleaned`);
}

test('patches both preload targets, preserves unrelated bytes, and rebuilds valid ASAR metadata', t => {
  const directory = workspace(t);
  const input = path.join(directory, 'input.asar');
  const output = path.join(directory, 'output.asar');
  const translationsPath = path.join(directory, 'translations.json');
  const inputBytes = makeArchive(fixtureEntries());
  fs.writeFileSync(input, inputBytes);
  writeTranslations(translationsPath, EXPLICIT_TRANSLATIONS);

  const result = runPatcher(input, output, translationsPath);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout.trim());
  const outputBytes = fs.readFileSync(output);

  assert.equal(report.ok, true);
  assert.equal(report.input, path.resolve(input));
  assert.equal(report.output, path.resolve(output));
  assert.equal(report.packedFileCount, fixtureEntries().length);
  assert.deepEqual(report.patchedTargets, Object.fromEntries(TARGETS.map(name => [name, EXPLICIT_TRANSLATIONS.length])));
  assert.equal(report.sha256, sha256(outputBytes));
  assert.equal(report.bytes, outputBytes.length);
  assert.deepEqual(fs.readFileSync(input), inputBytes, 'input archive must remain byte-identical');

  const before = parseArchive(inputBytes);
  const after = parseArchive(outputBytes);
  for (const target of TARGETS) {
    const code = after.get(target).bytes.toString('utf8');
    new vm.Script(code, { filename: target });
    for (const [english, chinese] of EXPLICIT_TRANSLATIONS) {
      const pair = `    ${JSON.stringify(english)}: ${JSON.stringify(chinese)},`;
      assert.equal(code.split(pair).length - 1, 1, `${target} must contain exactly one ${english} translation`);
    }
  }
  assert.deepEqual(
    after.get('dist/untouched.js').bytes,
    before.get('dist/untouched.js').bytes,
    'unrelated file payload must remain byte-identical',
  );
  assert.deepEqual(after.get('assets/empty.bin').bytes, Buffer.alloc(0));

  let expectedOffset = 0;
  for (const [relativePath, metadata] of after.packedFiles()) {
    const fileBytes = after.get(relativePath).bytes;
    assert.equal(Number(metadata.offset), expectedOffset, `${relativePath} must use a contiguous offset`);
    assert.equal(Number(metadata.size), fileBytes.length, `${relativePath} size must match its payload`);
    assert.equal(metadata.integrity.algorithm, 'SHA256');
    assert.equal(metadata.integrity.hash, sha256(fileBytes), `${relativePath} integrity hash must be rebuilt`);
    assert.equal(metadata.integrity.blockSize, 7, `${relativePath} must preserve a valid prior block size`);
    const expectedBlocks = [];
    for (let offset = 0; offset < fileBytes.length; offset += 7) {
      expectedBlocks.push(sha256(fileBytes.subarray(offset, Math.min(fileBytes.length, offset + 7))));
    }
    if (expectedBlocks.length === 0) expectedBlocks.push(sha256(Buffer.alloc(0)));
    assert.deepEqual(metadata.integrity.blocks, expectedBlocks, `${relativePath} block hashes must match`);
    expectedOffset += fileBytes.length;
  }
  assert.equal(after.payloadOffset + expectedOffset, outputBytes.length, 'archive must not contain trailing payload bytes');
});

test('running the patcher twice is byte-idempotent and reports zero newly added entries', t => {
  const directory = workspace(t);
  const input = path.join(directory, 'input.asar');
  const once = path.join(directory, 'once.asar');
  const twice = path.join(directory, 'twice.asar');
  const translationsPath = path.join(directory, 'translations.json');
  fs.writeFileSync(input, makeArchive(fixtureEntries()));
  writeTranslations(translationsPath, EXPLICIT_TRANSLATIONS);

  const first = runPatcher(input, once, translationsPath);
  assert.equal(first.status, 0, first.stderr);
  const second = runPatcher(once, twice, translationsPath);
  assert.equal(second.status, 0, second.stderr);

  const report = JSON.parse(second.stdout.trim());
  assert.deepEqual(report.patchedTargets, Object.fromEntries(TARGETS.map(name => [name, 0])));
  assert.deepEqual(fs.readFileSync(twice), fs.readFileSync(once));
});

test('uses scripts/translations.zh-CN.json when the optional translations argument is omitted', t => {
  const directory = workspace(t);
  const input = path.join(directory, 'input.asar');
  const output = path.join(directory, 'output.asar');
  fs.writeFileSync(input, makeArchive(fixtureEntries()));

  const result = runPatcher(input, output);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout.trim());
  assert.deepEqual(report.patchedTargets, Object.fromEntries(TARGETS.map(name => [name, TRANSLATIONS.length])));

  const archive = parseArchive(fs.readFileSync(output));
  for (const target of TARGETS) {
    const code = archive.get(target).bytes.toString('utf8');
    for (const [english, chinese] of TRANSLATIONS) {
      assert.ok(
        code.includes(`${JSON.stringify(english)}: ${JSON.stringify(chinese)}`),
        `${target} must include the default JSON translation for ${english}`,
      );
    }
    for (const [english] of EXPLICIT_TRANSLATIONS) {
      assert.equal(code.includes(`${JSON.stringify(english)}:`), false, 'explicit fixture entries must not leak into defaults');
    }
  }
});

test('rejects a missing target or duplicate dictionary marker without leaving output', async t => {
  const cases = [
    {
      name: 'missing wizard target',
      entries: fixtureEntries({ 'dist/ideInstall/wizardPreload.js': undefined })
        .filter(([, value]) => value !== undefined),
      error: /Required localization target was not found/,
    },
    {
      name: 'duplicate marker',
      entries: fixtureEntries({
        'dist/preload.js': `${source('first')}\nconst dictionary = {\n};\n`,
      }),
      error: /Multiple localization dictionary markers/,
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, subtest => {
      const directory = workspace(subtest);
      const input = path.join(directory, 'input.asar');
      const output = path.join(directory, 'output.asar');
      fs.writeFileSync(input, makeArchive(scenario.entries));
      const before = fs.readFileSync(input);

      const result = runPatcher(input, output);
      assertRejected(result, scenario.name);
      assert.match(result.stderr, scenario.error);
      assert.deepEqual(fs.readFileSync(input), before);
      assertNoOutputArtifacts(output, scenario.name);
    });
  }
});

test('rejects truncated headers and packed-file ranges outside the archive', async t => {
  const cases = [
    {
      name: 'archive smaller than the fixed header',
      bytes: Buffer.alloc(15),
      error: /Input ASAR is too small/,
    },
    {
      name: 'declared JSON header extends past EOF',
      bytes: (() => {
        const bytes = Buffer.alloc(16);
        bytes.writeUInt32LE(4096, 12);
        return bytes;
      })(),
      error: /Input ASAR header is invalid/,
    },
    {
      name: 'packed file range extends past EOF',
      bytes: makeHeaderArchive({
        files: {
          dist: {
            files: {
              'preload.js': { offset: '0', size: 9999 },
            },
          },
        },
      }, Buffer.from('short', 'utf8')),
      error: /Packed-file range is outside the archive/,
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, subtest => {
      const directory = workspace(subtest);
      const input = path.join(directory, 'input.asar');
      const output = path.join(directory, 'output.asar');
      fs.writeFileSync(input, scenario.bytes);
      const result = runPatcher(input, output);
      assertRejected(result, scenario.name);
      assert.match(result.stderr, scenario.error);
      assertNoOutputArtifacts(output, scenario.name);
    });
  }
});

test('refuses an identical input/output path and preserves the original archive', t => {
  const directory = workspace(t);
  const archivePath = path.join(directory, 'same.asar');
  const original = makeArchive(fixtureEntries());
  fs.writeFileSync(archivePath, original);

  const result = runPatcher(archivePath, archivePath);
  assertRejected(result, 'identical paths');
  assert.match(result.stderr, /Input and output ASAR paths must be different/);
  assert.deepEqual(fs.readFileSync(archivePath), original);
  assert.equal(fs.existsSync(`${archivePath}.writing`), false);
});
