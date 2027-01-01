// The whole way with the real package: pack, install, update, refuse, uninstall. Needs the built program.
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

const home = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'live stt '));
after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
const folder = path.join(home, 'Programs', 'Проба & co');
const links = path.join(home, 'links');
fs.mkdirSync(links);

// The package as npm makes and installs it, not the folder it is made from.
const quiet = { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', shell: true };
// A list in npm up to 11, an object by the name of the package in npm 12.
const [packed] = Object.values(JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', `"${home}"`], { ...quiet, cwd: __dirname })));
const place = path.join(home, 'package');
fs.mkdirSync(place);
execFileSync('npm', ['install', '--offline', '--no-audit', '--no-fund', '--prefix', `"${place}"`, `"${path.join(home, packed.filename)}"`], { ...quiet, cwd: place });
const run = (...args) => {
  const done = spawnSync(process.execPath, [path.join(place, 'node_modules', 'pikov-live-stt', 'cli.js'), ...args, '--folder', folder], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, LOCALAPPDATA: home, LIVE_STT_HOME: path.join(home, 'data'), LIVE_STT_SHORTCUTS: links },
  });
  return { code: done.status, text: done.stdout + done.stderr };
};
const program = path.join(folder, 'pikov-live-stt.exe');
const link = path.join(links, 'Pikov LiveSTT.lnk');
// The shortcut keeps its target as UTF-16 as well.
const pointsTo = (file) => fs.readFileSync(link).includes(Buffer.from(file, 'utf16le'));

test('the package has its command and nothing extra', () => {
  const said = execFileSync(`"${path.join(place, 'node_modules', '.bin', 'pikov-live-stt.cmd')}"`, ['--version'], quiet);
  assert.equal(said.trim(), packed.version);
  const made = fs.readdirSync(path.join(__dirname, '..', 'desktop', 'engine')).filter((name) => /^(?!test_).*\.py$/.test(name));
  const inside = packed.files.map((file) => file.path).filter((name) => name.startsWith('app/engine/'));
  assert.deepEqual(inside.sort(), made.map((name) => `app/engine/${name}`).sort());
  const source = path.join(__dirname, '..', 'chrome-extension');
  const extension = packed.files.map((file) => file.path).filter((name) => name.startsWith('app/chrome-extension/')).map((name) => name.slice(21));
  // A new file that git does not know is left out of a clean checkout, so the list comes from git.
  const known = execFileSync('git', ['ls-files'], { ...quiet, cwd: source }).trim().split('\n');
  assert.deepEqual(extension.sort(), known.filter((name) => !/^(test\/|README\.md$)/.test(name)).sort());
  const top = new Set(packed.files.map((file) => file.path.split('/')[0]));
  assert.deepEqual([...top].sort(), ['LICENSE', 'README.md', 'README.ru.md', 'app', 'cli.js', 'package.json', 'shortcuts.ps1']);
});

test('nothing is installed yet', () => {
  for (const command of ['start', 'check']) assert.match(run(command).text, /not installed/);
  assert.equal(run('check').code, 1);
});

test('installs the program with a shortcut to it', () => {
  const done = run('--no-parts');
  assert.equal(done.code, 0, done.text);
  for (const name of ['pikov-live-stt.exe', 'setup.ps1', 'engine/live.py', 'engine/transcribe_meeting.py', 'engine/local_model.py', 'chrome-extension/manifest.json', 'chrome-extension/icons/icon128.png']) {
    assert.ok(fs.existsSync(path.join(folder, name)), name);
  }
  assert.ok(!fs.readdirSync(path.join(folder, 'engine')).some((name) => name.startsWith('test_')));
  assert.ok(pointsTo(program));
});

test('an update replaces the program and leaves what is not its own', () => {
  fs.writeFileSync(path.join(folder, 'engine', 'gone.py'), '');
  fs.mkdirSync(path.join(folder, 'meetings'));
  fs.writeFileSync(path.join(folder, 'meetings', 'sound.wav'), 'x');
  fs.writeFileSync(path.join(folder, 'setup.ps1'), 'old');
  fs.mkdirSync(path.join(folder, 'docs'));
  for (const name of ['windows-program.md', 'mine.txt']) fs.writeFileSync(path.join(folder, 'docs', name), 'x');
  fs.mkdirSync(path.join(folder, '.pikov-live-stt-update-cut', 'old'), { recursive: true });
  fs.writeFileSync(path.join(folder, '.pikov-live-stt-update-notes.txt'), 'x');
  assert.equal(run('--no-parts').code, 0);
  assert.ok(!fs.existsSync(path.join(folder, 'engine', 'gone.py')));
  assert.deepEqual(fs.readdirSync(path.join(folder, 'docs')), ['mine.txt']);
  assert.ok(fs.statSync(path.join(folder, 'setup.ps1')).size > 1000);
  assert.deepEqual(fs.readdirSync(folder).sort(),
    ['.pikov-live-stt-update-notes.txt', 'LICENSE.txt', 'chrome-extension', 'docs', 'engine', 'icon.ico', 'meetings', 'pikov-live-stt.exe', 'setup.ps1', 'version.txt']);
});

test('a program that is open is not touched', async () => {
  const open = spawn(program, ['--no-window', '0'], { env: { ...process.env, LIVE_STT_HOME: path.join(home, 'data') }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise((resolve, reject) => { open.stdout.once('data', resolve); open.once('exit', () => reject(new Error('it did not start'))); });
    for (const command of [['--no-parts'], ['uninstall']]) {
      const done = run(...command);
      assert.equal(done.code, 1, done.text);
      assert.match(done.text, /is open\. .*choose Exit/);
      assert.ok(fs.existsSync(program) && fs.existsSync(link));
    }
  } finally {
    await new Promise((resolve) => { open.once('exit', resolve); open.kill(); });
  }
});

test('without an answer nothing is downloaded', () => {
  const done = run();
  assert.equal(done.code, 0, done.text);
  assert.match(done.text, /\[missing\]/);
  assert.match(done.text, /can record already.*--folder ".*Проба & co"/);
  for (const data of [path.join(home, 'data'), path.join(home, 'Pikov LiveSTT')]) assert.ok(!fs.existsSync(path.join(data, 'engine-data')));
  assert.equal(run('check').code, 2);
});

test('settings that cannot be read are an error, not a missing part', () => {
  const settings = path.join(home, 'data', 'settings.json');
  const before = fs.existsSync(settings) && fs.readFileSync(settings);
  fs.writeFileSync(settings, '{ broken');
  const done = run();
  if (before) fs.writeFileSync(settings, before);
  else fs.rmSync(settings);
  assert.equal(done.code, 1, done.text);
  assert.match(done.text, /check did not finish/);
});

test('uninstall leaves the meetings and the shortcuts of another copy', () => {
  const other = spawnSync(process.execPath, [path.join(place, 'node_modules', 'pikov-live-stt', 'cli.js'), 'uninstall', '--folder', path.join(home, 'nowhere')],
    { encoding: 'utf8', env: { ...process.env, LOCALAPPDATA: home, LIVE_STT_SHORTCUTS: links } });
  assert.match(other.stdout, /not installed/);
  assert.ok(fs.existsSync(link));
  const done = run('uninstall');
  assert.equal(done.code, 0, done.text);
  assert.ok(!fs.existsSync(link));
  assert.deepEqual(fs.readdirSync(folder).sort(), ['.pikov-live-stt-update-notes.txt', 'docs', 'meetings']);
  assert.match(done.text, /does not belong to the program: .*meetings/);
  assert.ok(fs.existsSync(path.join(home, 'data')));
  assert.match(done.text, /meetings and settings stay/);
  fs.rmSync(folder, { recursive: true });
});

test('a folder with other files is refused', () => {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'letter.txt'), 'x');
  const done = run('--no-parts');
  assert.equal(done.code, 1);
  assert.match(done.text, /holds other files/);
  assert.deepEqual(fs.readdirSync(folder), ['letter.txt']);
});

test('a wrong option says what is possible', () => {
  const done = run('--yse');
  assert.equal(done.code, 1);
  assert.match(done.text, /Unknown option: --yse[\s\S]*uninstall/);
});
