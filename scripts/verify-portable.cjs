'use strict';
// On a Windows x64 desktop or runner, pass the absolute path to the extracted EXE.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const teams = {
  desktop: ['Desktop Room', 'Checker', 5],
  editorial: ['Editorial Room', 'Author', 7],
  engineering: ['Engineering Room', 'Builder', 7],
  'local-lab': ['Desktop Room', 'Checker', 5]
};
const auditor = 'Recursive Learning Audit Bot';
const exe = process.argv[2];
const children = [];
let interrupted = false;

function launch(team, root) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(GRAV_BOT_|ELECTRON_RUN_AS_NODE|NODE_OPTIONS)|_API_KEY$/i.test(key)) delete env[key];
  }
  env.GRAV_BOT_TEAMS_DIR = root;
  env.GRAV_BOT_SMOKE_TEST = '1';
  const proc = spawn(exe, ['--team=' + team], {
    cwd: path.dirname(exe), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });
  const task = { team, proc, output: '', status: null };
  const collect = data => { task.output = (task.output + data.toString()).slice(-2500); };
  proc.stdout.on('data', collect);
  proc.stderr.on('data', collect);
  proc.once('error', error => { task.status = error.message; });
  proc.once('exit', (code, signal) => { task.status = signal || code; });
  children.push(task);
  return task;
}

function inspect(team, state) {
  const [roomName, specialist, count] = teams[team];
  const roster = state.roster;
  assert.equal(roster.length, count, team + ' seat count');
  const members = roster.filter(row => !row.isGroup);
  const rooms = roster.filter(row => row.isGroup);
  assert.deepEqual(rooms.map(row => row.name), [roomName], team + ' room');
  assert.equal(members.find(row => row.id === state.primaryBotId)?.name, 'Grav Bot');
  assert.ok(members.some(row => row.name === specialist), team + ' missing ' + specialist);
  assert.equal(members.filter(row => row.name === auditor).length, 1, team + ' missing auditor');
  assert.deepEqual([...rooms[0].memberIds].sort(), members.map(row => row.id).sort(), team + ' members');
  assert.deepEqual(Object.keys(state.transcripts).sort(), roster.map(row => row.id).sort());
  for (const messages of Object.values(state.transcripts)) assert.deepEqual(messages, []);
  if (team === 'local-lab') {
    for (const seat of roster) {
      assert.equal(seat.platform, 'compatible', seat.name);
      assert.equal(seat.model, 'llama3.1:8b-instruct-q4_K_M', seat.name);
    }
  }
}

async function waitUntil(label, predicate, originals) {
  const deadline = Date.now() + 45000;
  do {
    if (interrupted) throw Error('Verification interrupted');
    const early = originals.find(t => t.status !== null);
    if (early) throw Error(early.team + ' exited during ' + label + ' (' + early.status + ')');
    if (predicate()) return;
    await delay(150);
  } while (Date.now() < deadline);
  throw Error('Timed out waiting for ' + label);
}

async function stopAll() {
  for (const { proc } of children) {
    if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null) continue;
    // Target only a process started by this test and its Electron descendants.
    const result = spawnSync(path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
      ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 });
    if (result.status !== 0) proc.kill();
  }
  for (let i = 0; i < 100 && children.some(t => t.status === null); i++) await delay(100);
  assert.ok(children.every(t => t.status !== null), 'A test process did not exit');
}

async function verify() {
  assert.equal(process.platform, 'win32', 'Use a Windows x64 host');
  assert.equal(process.arch, 'x64', 'Use x64 Node.js');
  assert.ok(exe && path.isAbsolute(exe), 'Pass an absolute path to Grav Bot Teams.exe');
  assert.equal(path.basename(exe), 'Grav Bot Teams.exe');
  assert.ok(fs.statSync(exe).isFile(), 'Missing extracted executable');
  const app = path.join(path.dirname(exe), 'resources', 'app');
  const board = fs.readFileSync(path.join(app, 'Team Board.html'), 'utf8');
  assert.match(board, /Recursive Learning Audit Bot/);
  assert.equal(board, fs.readFileSync(path.join(path.dirname(exe), 'Team Board.html'), 'utf8'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grav-windows-test-'));
  const interrupt = () => { interrupted = true; };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    const originals = Object.keys(teams).map(team => launch(team, root));
    for (const { team } of originals) {
      const file = path.join(root, team, 'persistence', 'grav_bot_state_v2.json');
      let state;
      await waitUntil(team + ' profile ' + file, () => {
        try { state = JSON.parse(fs.readFileSync(file, 'utf8')); return true; }
        catch (error) {
          if (error.code === 'ENOENT' || error instanceof SyntaxError) return false;
          throw error;
        }
      }, originals);
      inspect(team, state);
      console.log('Verified', team, teams[team][0], 'and empty conversations');
    }
    const duplicate = launch('desktop', root);
    await waitUntil('duplicate Desktop exit', () => duplicate.status !== null, originals);
    assert.equal(duplicate.status, 0, 'Duplicate did not exit cleanly');
    await delay(1000);
    await waitUntil('original profiles to remain open', () => true, originals);
  } catch (error) {
    for (const item of children) console.error(item.team, item.status ?? 'running', item.output);
    throw error;
  } finally {
    await stopAll();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
  console.log('PASS: four concurrent profiles, rooms, auditor, Local Lab, board, duplicate lock and cleanup.');
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
