#!/usr/bin/env node
// npx pikov-live-stt: puts the program into the user's folder, makes shortcuts, gets the models.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline/promises');

const { version } = require('./package.json');
const HELP = `Pikov LiveSTT ${version}: record meetings and transcribe them on this computer.

  npx pikov-live-stt              install or update, then start
  npx pikov-live-stt check        say what is installed and what is missing
  npx pikov-live-stt start        start the program
  npx pikov-live-stt uninstall    remove the program and its shortcuts; meetings stay

  --yes           do not ask before downloading
  --no-parts      only the program, without Python environments and models
  --folder PATH   where to put the program instead of %LOCALAPPDATA%\\Programs\\Pikov LiveSTT`;

class Problem extends Error {}

function powershell(script, args, options = {}) {
  // By its full path: a file of the same name in the current folder must not start instead.
  const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const found = spawnSync(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
    { encoding: 'utf8', windowsHide: true, cwd: path.dirname(script), ...options });
  if (found.error) throw new Problem(`Windows PowerShell did not start: ${found.error.message}`);
  return found;
}

function shortcuts(...args) {
  const done = powershell(path.join(__dirname, 'shortcuts.ps1'), args);
  if (done.status) throw new Problem(`The shortcuts could not be changed: ${done.stderr.trim().split('\n')[0]}`);
  return done.stdout.split(/\r?\n/).filter(Boolean);
}

// Windows does not open a running program for writing.
function mustBeClosed(folder) {
  const program = path.join(folder, 'pikov-live-stt.exe');
  if (!fs.existsSync(program)) return;
  try {
    fs.closeSync(fs.openSync(program, 'r+'));
  } catch (error) {
    if (error.code !== 'EBUSY') throw new Problem(`The program cannot be replaced: ${error.message}`);
    throw new Problem('Pikov LiveSTT is open. Right-click its icon near the clock and choose Exit (in version 1.0.0 close the window), then run the command again; nothing was changed.');
  }
}

// Node before 24 copies nothing, without an error, when a path has letters like these: Проба.
function copyAll(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const [source, target] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isDirectory()) copyAll(source, target);
    else fs.copyFileSync(source, target);
  }
}

const APP = path.join(__dirname, 'app');
// The program goes last: an update that was cut off is finished by running the command again.
const ours = () => fs.readdirSync(APP).sort((a, b) => a.endsWith('.exe') - b.endsWith('.exe'));
const UPDATE = '.pikov-live-stt-update-';

// The new version is complete before the old one is touched, and only files that
// belong to the program are replaced: the folder may hold something else as well.
function copyProgram(folder) {
  const there = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  const known = there.includes('pikov-live-stt.exe') || (there.includes('version.txt') && there.includes('setup.ps1'));
  if (there.length && !known) {
    throw new Problem(`${folder} holds other files. Choose another place with --folder.`);
  }
  mustBeClosed(folder);
  fs.mkdirSync(folder, { recursive: true });
  const update = fs.mkdtempSync(path.join(folder, UPDATE));
  const [next, old] = [path.join(update, 'new'), path.join(update, 'old')];
  try {
    copyAll(APP, next);
  } catch (error) {
    remove(update);
    throw new Problem(`The new version could not be copied, nothing was changed: ${error.message}`);
  }
  fs.mkdirSync(old);
  const undo = [];
  try {
    for (const name of ours()) {
      const place = path.join(folder, name);
      if (fs.existsSync(place)) {
        fs.renameSync(place, path.join(old, name));
        undo.unshift([path.join(old, name), place]);
      }
      fs.renameSync(path.join(next, name), place);
      undo.unshift([place, path.join(next, name)]);
    }
  } catch (error) {
    for (const [from, to] of undo) fs.renameSync(from, to);
    throw error;
  }
  noGuide(folder);
  // Also what an interrupted update left.
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const rest = path.join(folder, entry.name);
    if (entry.isDirectory() && entry.name.startsWith(UPDATE) && fs.readdirSync(rest).every((name) => ['new', 'old'].includes(name))) remove(rest);
  }
}

// Up to 1.1.0 the guide was a file; now it is the Help of the program. Other files in docs are the user's.
function noGuide(folder) {
  const docs = path.join(folder, 'docs');
  if (!fs.existsSync(docs)) return;
  remove(path.join(docs, 'windows-program.md'));
  if (!fs.readdirSync(docs).length) fs.rmdirSync(docs);
}

function remove(target) {
  fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

async function agreed(question, options) {
  if (options.yes) return true;
  if (!process.stdin.isTTY) return false;
  const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await ask.question(`${question} [Y/n] `)).trim().toLowerCase();
  ask.close();
  return ['', 'y', 'yes', 'д', 'да'].includes(answer);
}

// What setup.ps1 returns when something is missing, and when all works but there is
// a better model; 1 is an error.
const MISSING = 2;
const UPDATE_READY = 3;
const parts = (folder, ...args) => powershell(path.join(folder, 'setup.ps1'), args, { stdio: 'inherit' }).status;

function start(folder) {
  const program = path.join(folder, 'pikov-live-stt.exe');
  if (!fs.existsSync(program)) throw new Problem('Pikov LiveSTT is not installed. Run: npx pikov-live-stt');
  // Through Explorer: it already knows the PATH of tools that were installed a minute ago.
  spawn(path.join(process.env.SystemRoot, 'explorer.exe'), [program], { detached: true, stdio: 'ignore' }).unref();
}

async function install(folder, options) {
  if (!fs.existsSync(APP)) throw new Problem('This is the source folder. Run "npm pack" and install the file it makes.');
  copyProgram(folder);
  console.log(`Pikov LiveSTT ${version} is in ${folder}`);
  for (const file of shortcuts(path.join(folder, 'pikov-live-stt.exe'))) console.log(`Shortcut: ${file}`);
  if (options['no-parts']) return 0;
  console.log('\nChecking what transcription needs:');
  let found = parts(folder);
  if (![0, MISSING, UPDATE_READY].includes(found)) throw new Problem('The check did not finish, see the message above. The program itself is installed.');
  if (found === MISSING) {
    console.log('');
    const again = `npx pikov-live-stt --yes${options.folder ? ` --folder "${folder}"` : ''}`;
    if (!(await agreed('Download the missing parts now?', options))) {
      console.log(`The program can record already. To get text from the recordings, run later: ${again}`);
      return 0;
    }
    found = parts(folder, '-Download');
    if (![0, UPDATE_READY].includes(found)) {
      throw new Problem('Not everything was installed. Run the same command again: it continues where it stopped.');
    }
  }
  if (found === UPDATE_READY && (await agreed('Download the better recognition model now?', options)) && parts(folder, '-Download', '-Update') !== 0) {
    console.log('The model was not installed. The program works as before, with the former one. To try again run the same command.');
  }
  start(folder);
  return 0;
}

function uninstall(folder) {
  const program = path.join(folder, 'pikov-live-stt.exe');
  if (fs.existsSync(program)) {
    mustBeClosed(folder);
    for (const name of ours()) remove(path.join(folder, name));
    noGuide(folder);
    const rest = fs.readdirSync(folder);
    if (!rest.length) fs.rmdirSync(folder);
    console.log(`Removed: ${folder}${rest.length ? `\nLeft there, because it does not belong to the program: ${rest.join(', ')}` : ''}`);
  } else {
    console.log('The program is not installed.');
  }
  for (const file of shortcuts(program, '-Remove')) console.log(`Removed: ${file}`);
  const home = process.env.LIVE_STT_HOME || path.join(process.env.LOCALAPPDATA, 'Pikov LiveSTT');
  if (fs.existsSync(home)) {
    console.log(`\nYour meetings and settings stay in ${home}`);
    if (fs.existsSync(path.join(home, 'engine-data'))) {
      console.log(`The downloaded models are in ${path.join(home, 'engine-data')}. Delete that folder to free the space.`);
    }
  }
  return 0;
}

function read(args) {
  const options = {};
  const commands = [];
  for (let i = 0; i < args.length; i += 1) {
    if (['--yes', '-y'].includes(args[i])) options.yes = true;
    else if (args[i] === '--no-parts') options['no-parts'] = true;
    else if (['--help', '-h'].includes(args[i])) commands.unshift('help');
    else if (['--version', '-v'].includes(args[i])) commands.unshift('version');
    else if (args[i] === '--folder' && args[i + 1]) options.folder = args[i += 1];
    else if (args[i].startsWith('-')) throw new Problem(`Unknown option: ${args[i]}\n\n${HELP}`);
    else commands.push(args[i]);
  }
  return { command: commands[0] || 'install', options };
}

async function main() {
  const { command, options } = read(process.argv.slice(2));
  if (command === 'help') return console.log(HELP) || 0;
  if (command === 'version') return console.log(version) || 0;
  if (process.platform !== 'win32') throw new Problem('Pikov LiveSTT runs on Windows 11 only.');
  const folder = path.resolve(options.folder || path.join(process.env.LOCALAPPDATA, 'Programs', 'Pikov LiveSTT'));
  if (command === 'install') return install(folder, options);
  if (command === 'uninstall') return uninstall(folder);
  if (command === 'start') return start(folder) || 0;
  if (command === 'check') {
    if (!fs.existsSync(path.join(folder, 'setup.ps1'))) throw new Problem('Pikov LiveSTT is not installed. Run: npx pikov-live-stt');
    console.log(`Installed: ${fs.readFileSync(path.join(folder, 'version.txt'), 'utf8')} in ${folder}`);
    return parts(folder);
  }
  throw new Problem(`Unknown command: ${command}\n\n${HELP}`);
}

main().then((code) => { process.exitCode = code; }, (error) => {
  console.error(error instanceof Problem ? error.message : error);
  process.exitCode = 1;
});
