'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const suites = fs.readdirSync(__dirname, { withFileTypes: true })
  .filter(entry => entry.isFile() && entry.name.endsWith('.test.js'))
  .map(entry => path.join(__dirname, entry.name))
  .sort();

if (suites.length === 0) {
  console.error('No test suites were found.');
  process.exit(1);
}

console.log(`Running ${suites.length} test suite(s): ${suites.map(file => path.basename(file)).join(', ')}`);
const result = spawnSync(process.execPath, ['--test', ...suites], {
  cwd: path.resolve(__dirname, '..'),
  stdio: 'inherit',
  windowsHide: true,
});

if (result.error) {
  console.error(result.error.stack || result.error.message);
  process.exit(1);
}
if (result.signal) {
  console.error(`Test runner terminated by signal ${result.signal}.`);
  process.exit(1);
}
process.exit(result.status ?? 1);
