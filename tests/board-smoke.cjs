'use strict';

// Exercise the standalone board with a fresh browser profile and no provider.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'grav-board-'));
const board = path.resolve(__dirname, '..', 'Team Board.html');
for (const key of ['userData', 'sessionData', 'logs', 'crashDumps']) app.setPath(key, profile);
app.disableHardwareAcceleration();

async function testBoard(win) {
  const errors = [];
  const wc = win.webContents;
  wc.on('console-message', (_event, details, message) => {
    if (details?.level === 'error' || details === 3) errors.push(details?.message || message);
  });
  wc.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => {
    errors.push('The offline board attempted a network request.');
    done({ cancel: true });
  });

  const read = expression => wc.executeJavaScript(expression);
  const click = (action, id = '') => {
    const selector = `[data-a="${action}"]` + (id ? `[data-id="${id}"]` : '');
    return read(`document.querySelector(${JSON.stringify(selector)}).click()`);
  };
  const submit = fields => read(`(() => {
    const form = document.querySelector('#form');
    for (const [key, value] of Object.entries(${JSON.stringify(fields)})) {
      const field = form.elements.namedItem(key);
      if (field.type === 'checkbox') field.checked = value;
      else field.value = value;
    }
    form.requestSubmit();
    if (document.querySelector('#modal').open) throw Error('Form did not save');
  })()`);
  const hasLesson = () => read('brief().includes("Approved local check")');
  const issueIds = () => read('problems(deck()).map(t => t.id)');
  const result = () => read('document.querySelector("#audit .result strong").textContent');
  const preview = async (action, id) => {
    await click(action, id);
    const text = await read('document.querySelector("#prompt").value');
    await read('document.querySelector("#close").click()');
    return text;
  };

  await win.loadFile(board);
  assert.deepEqual(await issueIds(), ['03']);
  await click('run');
  assert.equal(await result(), '1 correction needed');
  assert.match(await read('deck().log[0]'), /03 review.*A review.*project held/);
  await click('fix', '03');
  assert.equal(await result(), 'Revision awaiting recheck');
  await click('run');
  assert.equal(await result(), 'Ready for human review');
  assert.equal(await read('deck().accepted'), false);
  assert.equal(await hasLesson(), false);
  await click('learn');
  assert.equal(await hasLesson(), true);
  assert.equal(await read('deck().accepted'), false);
  await click('accept');
  await win.loadFile(board);
  assert.equal(await read('deck().accepted'), true);
  assert.equal(await hasLesson(), true);

  // An unresolved review stops after two passes and cannot inherit another deck's rule.
  await click('select', '1');
  assert.equal(await hasLesson(), false);
  await click('run');
  await click('run');
  assert.equal(await result(), 'Human review required');
  assert.equal(await read('document.querySelector("[data-a=run]")'), null);
  await read('run()');
  assert.equal(await read('deck().checks'), 2);

  await click('select', '0');
  assert.match(await preview('brief', '03'), /Return evidence via A/);
  assert.match(await preview('whole'), /Approved local check/);
  await click('undo');
  assert.doesNotMatch(await preview('auditprompt'), /Approved local check/);

  // The manual edit path must also propose a lesson without approving it.
  await click('reset');
  await submit({});
  await click('run');
  await click('edit', '03');
  await click('correct');
  await submit({});
  await click('run');
  assert.equal(await result(), 'Ready for human review');
  assert.ok(await read('Boolean(deck().rule)'));
  assert.equal(await hasLesson(), false);

  await click('new');
  await submit({ name: 'Research', title: 'Review the results', goal: 'Reproducible evidence' });
  await click('add', '01');
  await submit({ name: 'Review table', who: 'Science', test: 'Check table' });
  await click('add', 'C2');
  await submit({ name: 'Compare values', who: 'QA', test: 'Match the data' });
  assert.deepEqual(await issueIds(), ['C3']);
  assert.equal(await read('document.querySelector("[data-a=add][data-id=C3]")'), null);
  await click('edit', 'C3');
  await submit({ proof: 'Checked revision 1.' });
  await click('run');
  assert.equal(await result(), '1 correction needed');
  await click('edit', 'C3');
  await submit({ verified: true });
  await click('run');
  assert.equal(await result(), 'Ready for human review');
  assert.match(await read('deck().log[0]'), /C3 ok.*C2 ok.*01 ok.*project ready/);

  await click('select', '0');
  win.setContentSize(390, 848);
  await read('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
  assert.ok(await read('document.documentElement.scrollWidth <= window.innerWidth'));
  assert.deepEqual(errors, []);
}

let win;
function finish(error) {
  if (error) console.error(error);
  if (win && !win.isDestroyed()) win.destroy();
  // Chromium holds Windows profile files open until the Electron process exits.
  if (process.platform !== 'win32') fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  if (!error) console.log('PASS · Offline board, two-pass audits, approval, persistence, deck isolation and mobile layout.');
  app.exit(error ? 1 : 0);
}
const timeout = setTimeout(() => finish(new Error('Board test timed out')), 30000);
app.whenReady().then(async () => {
  win = new BrowserWindow({
    show: false, width: 1310, height: 1030, useContentSize: true,
    webPreferences: { nodeIntegration: false, sandbox: true, contextIsolation: true, backgroundThrottling: false }
  });
  await testBoard(win);
}).finally(() => clearTimeout(timeout)).then(() => finish(), finish);
