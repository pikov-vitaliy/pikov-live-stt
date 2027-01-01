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
  const found = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
    { encoding: 'utf8', windowsHide: true, ...options });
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
    if (!busy(error)) throw error;
    throw new Problem('Pikov LiveSTT is open. Close it and run the command again; nothing was changed.');
  }
}

// The new version is complete before the old one is touched.
function copyProgram(from, folder) {
  const next = `${folder}.new`;
  const old = `${folder}.old`;
  if (fs.existsSync(folder) && !fs.existsSync(path.join(folder, 'pikov-live-stt.exe')) && fs.readdirSync(folder).length) {
    throw new Problem(`${folder} holds other files. Choose another place with --folder.`);
  }
  mustBeClosed(folder);
  for (const rest of [next, old]) {
    // Left over from an installation that was cut off.
    if (fs.existsSync(path.join(rest, 'pikov-live-stt.exe'))) remove(rest);
  }
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  fs.cpSync(from, next, { recursive: true });
  const before = fs.existsSync(folder);
  if (before) fs.renameSync(folder, old);
  try {
    fs.renameSync(next, folder);
  } catch (error) {
    if (before) fs.renameSync(old, folder);
    throw error;
  }
  if (before) remove(old);
}

const busy = (error) => ['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY'].includes(error.code);

function remove(folder) {
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

async function agreed(question, options) {
  if (options.yes) return true;
  if (!process.stdin.isTTY) return false;
  const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await ask.question(`${question} [Y/n] `)).trim().toLowerCase();
  ask.close();
  return ['', 'y', 'yes', 'д', 'да'].includes(answer);
}

const parts = (folder, ...args) => powershell(path.join(folder, 'setup.ps1'), args, { stdio: 'inherit' }).status;

function start(folder) {
  const program = path.join(folder, 'pikov-live-stt.exe');
  if (!fs.existsSync(program)) throw new Problem('Pikov LiveSTT is not installed. Run: npx pikov-live-stt');
  // Through Explorer: it already knows the PATH of tools that were installed a minute ago.
  spawn('explorer.exe', [program], { detached: true, stdio: 'ignore' }).unref();
}

async function install(folder, options) {
  const from = path.join(__dirname, 'app');
  if (!fs.existsSync(from)) throw new Problem('This is the source folder. Run "npm pack" and install the file it makes.');
  copyProgram(from, folder);
  console.log(`Pikov LiveSTT ${version} is in ${folder}`);
  for (const file of shortcuts(path.join(folder, 'pikov-live-stt.exe'))) console.log(`Shortcut: ${file}`);
  if (options['no-parts']) return 0;
  console.log('\nChecking what transcription needs:');
  if (parts(folder) !== 0) {
    console.log('');
    if (!(await agreed('Download the missing parts now?', options))) {
      console.log('The program can record already. To get text from the recordings, run later: npx pikov-live-stt --yes');
      return 0;
    }
    if (parts(folder, '-Download') !== 0) {
      throw new Problem('Not everything was installed. Run the same command again: it continues where it stopped.');
    }
  }
  start(folder);
  return 0;
}

function uninstall(folder) {
  const old = `${folder}.old`;
  if (fs.existsSync(path.join(folder, 'pikov-live-stt.exe'))) {
    mustBeClosed(folder);
    fs.renameSync(folder, old);
    remove(old);
    console.log(`Removed: ${folder}`);
  } else {
    console.log('The program is not installed.');
  }
  for (const file of shortcuts('-Remove')) console.log(`Removed: ${file}`);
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
  if (process.platform !== 'win32') throw new Problem('Pikov LiveSTT runs on Windows 10 and 11 only.');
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
