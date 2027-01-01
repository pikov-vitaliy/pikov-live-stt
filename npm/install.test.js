// The whole way with the real package: pack, install, update, refuse, uninstall. Needs the built program.
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'live stt '));
after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
const folder = path.join(home, 'Programs', 'Проба & co');
const links = path.join(home, 'links');
fs.mkdirSync(links);

execFileSync(process.execPath, [path.join(__dirname, 'prepack.js')], { stdio: 'ignore' });
const run = (...args) => {
  const done = spawnSync(process.execPath, [path.join(__dirname, 'cli.js'), ...args, '--folder', folder], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, LOCALAPPDATA: home, LIVE_STT_HOME: path.join(home, 'data'), LIVE_STT_SHORTCUTS: links },
  });
  return { code: done.status, text: done.stdout + done.stderr };
};
const program = path.join(folder, 'pikov-live-stt.exe');
const link = path.join(links, 'Pikov LiveSTT.lnk');
// The shortcut keeps its target as UTF-16 as well.
const pointsTo = (file) => fs.readFileSync(link).includes(Buffer.from(file, 'utf16le'));

test('nothing is installed yet', () => {
  for (const command of ['start', 'check']) assert.match(run(command).text, /not installed/);
  assert.equal(run('check').code, 1);
});

test('installs the program with a shortcut to it', () => {
  const done = run('--no-parts');
  assert.equal(done.code, 0, done.text);
  for (const name of ['pikov-live-stt.exe', 'setup.ps1', 'engine/live.py', 'engine/transcribe_meeting.py', 'docs/windows-program.md']) {
    assert.ok(fs.existsSync(path.join(folder, name)), name);
  }
  assert.ok(!fs.readdirSync(path.join(folder, 'engine')).some((name) => name.startsWith('test_')));
  assert.ok(pointsTo(program));
});

test('an update replaces everything and keeps nothing of the old version', () => {
  fs.writeFileSync(path.join(folder, 'engine', 'gone.py'), '');
  assert.equal(run('--no-parts').code, 0);
  assert.ok(!fs.existsSync(path.join(folder, 'engine', 'gone.py')));
  assert.deepEqual(fs.readdirSync(path.dirname(folder)), [path.basename(folder)]);
});

test('a program that is open is not touched', async () => {
  const open = spawn(program, ['--no-window', '0'], { env: { ...process.env, LIVE_STT_HOME: path.join(home, 'data') }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise((resolve, reject) => { open.stdout.once('data', resolve); open.once('exit', () => reject(new Error('it did not start'))); });
    for (const command of [['--no-parts'], ['uninstall']]) {
      const done = run(...command);
      assert.equal(done.code, 1, done.text);
      assert.match(done.text, /is open\. Close it/);
      assert.ok(fs.existsSync(program) && fs.existsSync(link));
    }
  } finally {
    await new Promise((resolve) => { open.once('exit', resolve); open.kill(); });
  }
});

test('without an answer nothing is downloaded', () => {
  const done = run();
  // On a computer that has everything there is nothing to ask, and the program would start.
  assert.equal(done.code, 0, done.text);
  assert.match(done.text, /\[missing\]/);
  assert.match(done.text, /can record already/);
  assert.ok(!fs.existsSync(path.join(home, 'data', 'engine-data')));
});

test('uninstall leaves the meetings', () => {
  const done = run('uninstall');
  assert.equal(done.code, 0, done.text);
  assert.ok(!fs.existsSync(folder) && !fs.existsSync(link));
  assert.ok(fs.existsSync(path.join(home, 'data')));
  assert.match(done.text, /meetings and settings stay/);
  assert.match(run('uninstall').text, /not installed/);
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
