'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const teams = require('../teams');
const providers = require('../providers');

const ROOT = path.resolve(__dirname, '..');

function makeMockFs(entries) {
  const table = new Map(Object.entries(entries).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    constants: fs.constants,
    accessSync(file) {
      if (!table.has(String(file).toLowerCase())) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
    statSync(file) {
      const kind = table.get(String(file).toLowerCase());
      if (!kind) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return { isFile: () => kind === 'file', isDirectory: () => kind === 'dir' };
    }
  };
}

test('Windows reserved device names are rejected as team slugs while safe names pass', () => {
  const reserved = [
    'CON', 'con', 'PRN', 'AUX', 'NUL', 'nul',
    'COM0', 'COM1', 'com9', 'LPT0', 'LPT1', 'lpt9',
    'CON ', 'nul-', 'Aux  '
  ];
  for (const name of reserved) {
    assert.throws(() => teams.slug(name, 'win32'), /reserved on Windows/i, `expected ${name} to be rejected`);
  }
  for (const ok of ['console', 'company', 'null', 'com10', 'aux-team', 'local-lab', 'release-review']) {
    assert.equal(typeof teams.slug(ok, 'win32'), 'string');
  }
});

test('Windows reserved-name folders do not crash team listing on non-Windows hosts', t => {
  if (process.platform === 'win32') return;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grav-win-list-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'con'));
  fs.writeFileSync(path.join(root, 'con', 'template.txt'), 'blank');
  const app = { setPath() {}, setName() {} };
  const current = teams.currentTeam(app, ['--team=studio'], { GRAV_BOT_TEAMS_DIR: root });
  const ids = current.list().map(item => item.id);
  assert.ok(ids.includes('con'));
  assert.ok(ids.includes('local-lab'));
});

test('Windows path sanitization neutralizes reserved names, illegal characters and traversal', () => {
  assert.equal(teams.isWindowsReservedName('CON'), true);
  assert.equal(teams.isWindowsReservedName('nul.txt'), true);
  assert.equal(teams.isWindowsReservedName('COM1.tar.gz'), true);
  assert.equal(teams.isWindowsReservedName('PRN .'), true);
  assert.equal(teams.isWindowsReservedName('console.txt'), false);

  assert.equal(teams.hasReservedWindowsSegment('a/b/NUL.txt'), true);
  assert.equal(teams.hasReservedWindowsSegment('a\\COM3\\notes.md'), true);
  assert.equal(teams.hasReservedWindowsSegment('a/console/notes.md'), false);

  assert.equal(teams.sanitizeFileName('CON'), '_CON');
  assert.equal(teams.sanitizeFileName('nul.txt'), '_nul.txt');
  assert.equal(teams.sanitizeFileName('report. '), 'report');
  assert.equal(teams.sanitizeFileName('a:b*c?d<e>f|g.txt'), 'a_b_c_d_e_f_g.txt');
  assert.equal(teams.sanitizeFileName('..'), '_item');
  assert.equal(teams.sanitizeFileName(''), '_item');
  assert.equal(teams.sanitizeFileName('Lake (1).pdf'), 'Lake _1_.pdf');

  assert.equal(teams.sanitizeDroppedRelPath('project\\src\\app.js'), 'project/src/app.js');
  assert.equal(teams.sanitizeDroppedRelPath('folder/CON.txt'), 'folder/_CON.txt');
  assert.equal(teams.sanitizeDroppedRelPath('folder/notes. '), 'folder/notes');
  for (const bad of [
    '../escape.txt',
    'a/../../escape.txt',
    '/etc/passwd',
    'C:\\Windows\\System32\\cmd.exe',
    '\\\\server\\share\\file.txt',
    '//server/share/file.txt',
    'folder/file\0.txt',
    ''
  ]) {
    assert.equal(teams.sanitizeDroppedRelPath(bad), '', `expected ${bad} to be rejected`);
  }
});

test('path containment rejects traversal, prefix collisions, cross-drive and UNC paths', () => {
  assert.equal(teams.isPathInside('C:\\Users\\Alice\\ws', 'C:\\Users\\Alice\\ws\\sub\\a.txt', path.win32), true);
  assert.equal(teams.isPathInside('C:\\Users\\Alice\\ws', 'C:\\Users\\Alice\\ws-other\\a.txt', path.win32), false);
  assert.equal(teams.isPathInside('C:\\Users\\Alice\\ws', 'C:\\Users\\Alice\\ws\\..\\secret.txt', path.win32), false);
  assert.equal(teams.isPathInside('C:\\Users\\Alice\\ws', 'D:\\Users\\Alice\\ws\\a.txt', path.win32), false);
  assert.equal(teams.isPathInside('C:\\Users\\Alice\\ws', '\\\\evil\\share\\a.txt', path.win32), false);
  assert.equal(teams.isPathInside('/tmp/ws', '/tmp/ws/sub/a.txt', path.posix), true);
  assert.equal(teams.isPathInside('/tmp/ws', '/tmp/ws-other/a.txt', path.posix), false);
});

test('Windows provider discovery requires drive-rooted .exe binaries and rejects shell wrappers', () => {
  assert.equal(providers.isSafeAbsolutePath('C:\\Tools\\agy.exe', 'win32'), true);
  assert.equal(providers.isSafeAbsolutePath('D:/bin/claude.exe', 'win32'), true);
  for (const bad of [
    'agy.exe',
    '.\\agy.exe',
    '\\Tools\\agy.exe',
    '/usr/local/bin/agy',
    'C:agy.exe',
    '\\\\server\\share\\agy.exe',
    '//server/share/agy.exe',
    '\\\\?\\C:\\Tools\\agy.exe',
    'C:\\Tools\\agy.exe\0'
  ]) {
    assert.equal(providers.isSafeAbsolutePath(bad, 'win32'), false, `expected ${bad} to be rejected`);
  }

  const mockFs = makeMockFs({
    'C:\\Users\\Alice\\.local\\bin\\agy.cmd': 'file',
    'C:\\Tools\\npm\\claude': 'file',
    'C:\\Tools\\npm\\claude.cmd': 'file',
    'C:\\Tools\\npm\\claude.bat': 'file',
    'C:\\Tools\\npm\\claude.ps1': 'file',
    'C:\\Program Files\\Claude\\claude.exe': 'file',
    'C:\\Tools\\AGY.EXE': 'file',
    'C:\\Tools\\dir.exe': 'dir',
    '\\\\evil\\share\\codex.exe': 'file',
    'D:\\Bin\\codex.exe': 'file'
  });

  assert.equal(providers.executable('C:\\Tools\\AGY.EXE', { platform: 'win32', fs: mockFs }), true);
  assert.equal(providers.executable('C:\\Tools\\dir.exe', { platform: 'win32', fs: mockFs }), false);
  for (const wrapper of [
    'C:\\Users\\Alice\\.local\\bin\\agy.cmd',
    'C:\\Tools\\npm\\claude',
    'C:\\Tools\\npm\\claude.cmd',
    'C:\\Tools\\npm\\claude.bat',
    'C:\\Tools\\npm\\claude.ps1',
    '\\\\evil\\share\\codex.exe'
  ]) {
    assert.equal(providers.executable(wrapper, { platform: 'win32', fs: mockFs }), false, `wrapper ${wrapper} must be rejected`);
  }

  const env = {
    Path: '.;.\\bin;\\\\evil\\share;"C:\\Tools\\npm";"C:\\Program Files\\Claude";D:\\Bin'
  };
  const opts = { platform: 'win32', env, homedir: 'C:\\Users\\Alice', fs: mockFs };

  // Skips relative, UNC and .cmd/.bat/extensionless entries to find the real .exe.
  assert.equal(providers.binary('claude', {}, opts), 'C:\\Program Files\\Claude\\claude.exe');
  assert.equal(providers.binary('codex', {}, opts), 'D:\\Bin\\codex.exe');
  // agy.cmd in .local\bin is ignored; no agy.exe in Path.
  assert.equal(providers.binary('agy', {}, opts), undefined);
  // Explicit override to a .cmd wrapper does not fall back to Path and fails executable().
  const badOverride = providers.binary('claude', {}, {
    ...opts,
    env: { ...env, grav_bot_claude_path: 'C:\\Tools\\npm\\claude.cmd' }
  });
  assert.equal(badOverride, 'C:\\Tools\\npm\\claude.cmd');
  assert.equal(providers.executable(badOverride, opts), false);
});

test('Windows provider env preserves Path casing and scrubs API secrets case-insensitively', () => {
  const env = providers.buildProviderEnv({
    Path: 'C:\\Windows\\System32',
    GRAV_BOT_API_KEY: 'secret-1',
    grav_bot_api_base: 'https://example.invalid/v1',
    Grav_Bot_Api_Models: 'm1',
    USERPROFILE: 'C:\\Users\\Alice'
  }, { platform: 'win32', homedir: 'C:\\Users\\Alice' });

  assert.equal(env.Path, 'C:\\Users\\Alice\\.local\\bin;C:\\Windows\\System32');
  assert.equal(Object.keys(env).filter(k => k.toLowerCase() === 'path').length, 1);
  assert.equal(env.GRAV_BOT_API_KEY, undefined);
  assert.equal(env.grav_bot_api_base, undefined);
  assert.equal(env.Grav_Bot_Api_Models, undefined);
  assert.equal(env.USERPROFILE, 'C:\\Users\\Alice');
});

test('CLI dispatch never enables shell and keeps cmd metacharacters out of argv', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grav-win-exec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, process.platform === 'win32' ? 'agy.exe' : 'agy');
  fs.writeFileSync(bin, 'stub', { mode: 0o755 });

  const prompt = 'Check %TEMP% & calc.exe | whoami ^ > out.txt "quoted"\r\nSecond line';
  let captured;
  const result = await providers.runProvider({
    platform: 'agy',
    model: 'gemini-4-hydrogen',
    effort: 'low',
    prompt,
    cwd: dir,
    settings: { agyPath: bin },
    execFile(file, args, options, done) {
      captured = { file, args, options };
      return { stdin: { end(value) { captured.stdin = value; done(null, 'safe'); } } };
    }
  });

  assert.equal(result.ok, true);
  assert.equal(captured.file, bin);
  assert.equal(captured.options.shell, false);
  assert.equal(captured.options.windowsHide, true);
  assert.ok(!captured.args.some(arg => arg.includes('calc.exe') || arg.includes('%TEMP%') || arg.includes('whoami')));
  assert.equal(captured.stdin, prompt);
});

test('portable layout files, Windows titlebar guard and docs contract remain intact', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  const boardHtml = fs.readFileSync(path.join(ROOT, 'Team Board.html'), 'utf8');
  const winDoc = fs.readFileSync(path.join(ROOT, 'docs', 'WINDOWS.md'), 'utf8');

  assert.match(mainSrc, /const isMac = process\.platform === 'darwin'/);
  assert.match(mainSrc, /pathToFileURL\(full\)\.href/);
  assert.doesNotMatch(mainSrc, /encodeURI\(`file:\/\//);
  assert.match(preloadSrc, /platform:\s*process\.platform/);
  assert.match(boardHtml, /connect-src 'none'/);
  assert.match(winDoc, /Grav Bot Teams\.exe/);
  assert.match(winDoc, /resources[\\/]app/);
  assert.match(winDoc, /Team Board\.html/);
  assert.match(winDoc, /Start here\.txt/);
  assert.match(winDoc, /%APPDATA%/);
});
