const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

function readJson(file) {
  const text = fs.readFileSync(path.join(root, file), 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(text);
}

function fail(message) {
  console.error(`Version check: ${message}`);
  process.exit(1);
}

const pkg = readJson('package.json');
const lock = readJson('package-lock.json');

if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) {
  fail(`package.json version must be x.y.z, found "${pkg.version}"`);
}

const lockRoot = lock.packages && lock.packages[''];
if (lock.version !== pkg.version || !lockRoot || lockRoot.version !== pkg.version) {
  fail(
    `package-lock.json is out of sync with package.json (${pkg.version}). Run "npm install --package-lock-only".`
  );
}

console.log(`Version ${pkg.version} is consistent.`);
