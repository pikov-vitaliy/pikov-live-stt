// Collects the built program and its engine into app/. Runs before npm pack and npm publish.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const app = path.join(__dirname, 'app');
const program = process.env.LIVE_STT_PROGRAM ||
  path.join(process.env.CARGO_TARGET_DIR || path.join(root, 'desktop', 'target'), 'release', 'pikov-live-stt.exe');

const { version } = require('./package.json');
const cargo = fs.readFileSync(path.join(root, 'desktop', 'Cargo.toml'), 'utf8').match(/^version = "(.+)"/m)[1];
if (cargo !== version) throw new Error(`The package is ${version}, the program is ${cargo}.`);
const bytes = fs.readFileSync(program);
// build.rs writes the version into the program, so an old build cannot get in.
if (!bytes.includes(Buffer.from(`ProductVersion\0${version}\0`, 'utf16le')) &&
    !bytes.includes(Buffer.from(`ProductVersion\0\0${version}\0`, 'utf16le'))) {
  throw new Error(`${program} is not version ${version}. Build it with cargo build --release.`);
}

fs.rmSync(app, { recursive: true, force: true });
fs.mkdirSync(path.join(app, 'engine'), { recursive: true });
fs.writeFileSync(path.join(app, 'pikov-live-stt.exe'), bytes);
const engine = path.join(root, 'desktop', 'engine');
for (const name of fs.readdirSync(engine)) {
  if (name.endsWith('.py') && !name.startsWith('test_')) fs.copyFileSync(path.join(engine, name), path.join(app, 'engine', name));
}
// The Chrome extension, without its tests and its readme.
const extension = path.join(root, 'chrome-extension');
const { version: paired } = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'), 'utf8'));
if (paired !== version) throw new Error(`The package is ${version}, the extension is ${paired}.`);
fs.cpSync(extension, path.join(app, 'chrome-extension'), {
  recursive: true,
  filter: (from) => !['test', 'README.md'].includes(path.relative(extension, from)),
});
for (const [from, to] of [
  ['desktop/setup.ps1', 'setup.ps1'],
  ['desktop/icon.ico', 'icon.ico'],
  ['LICENSE', 'LICENSE.txt'],
]) {
  fs.mkdirSync(path.dirname(path.join(app, to)), { recursive: true });
  fs.copyFileSync(path.join(root, from), path.join(app, to));
}
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(__dirname, 'LICENSE'));
fs.writeFileSync(path.join(app, 'version.txt'), version);
console.error(`app/: version ${version}, ${fs.readdirSync(path.join(app, 'engine')).length} engine files`);
