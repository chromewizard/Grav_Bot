const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

async function studio(t, response = 'Offline test response.', team = 'studio', platform = 'test', dialog = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gravbot-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const executable = path.join(temp, process.platform === 'win32' ? 'fake-agy.exe' : 'fake-agy');
  fs.writeFileSync(executable, 'mock', {mode: 0o755});
  const calls = [], handlers = new Map();
  let ready, requestHandler;
  class Window {
    constructor() { this.webContents = { on() {}, once() {}, send() {} }; }
    on() {} loadFile() {} isDestroyed() { return false; } isMaximized() { return false; }
  }
  const electron = {
    app: { setName() {}, setPath() {}, requestSingleInstanceLock: () => true, getPath: () => temp,
      on() {}, whenReady: () => ({ then(fn) { ready = Promise.resolve().then(fn); return ready; } }) },
    BrowserWindow: Window, ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    shell: { openPath: async file => file }, nativeImage: {}, Menu: {}, systemPreferences: {}, dialog, screen: {}
  };
  const context = vm.createContext({
    require(name) {
      if (name === 'electron') return electron;
      if (name === 'child_process') return { execFile(bin, args, options, cb) {
        const call = { bin, args, options };
        calls.push(call);
        queueMicrotask(() => cb(null, response, ''));
        return { stdin: { end(prompt) { call.prompt = prompt; } } };
      }};
      if (name === 'http') return { createServer(fn) { requestHandler = fn; return { once() {}, listen(port,addr,fn) { assert.equal(port,0); fn(); }, address(){return {port:60444};} }; } };
      if (name === './teams' || name === './providers' || name === './planner') return require(path.join(root, name));
      return require(name);
    },
    __dirname: root, console, Buffer, URL, queueMicrotask,
    process: { argv: [], platform, env: { GRAV_BOT_TEAM:team, GRAV_BOT_TEAMS_DIR: path.join(temp, 'data'), GRAV_BOT_AGY_PATH: executable }, exit() { throw Error('Unexpected exit'); } },
    setTimeout() { return 0; }, clearTimeout() {}, module: { exports: {} }
  });
  const code = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  vm.runInContext(code + '\nmodule.exports = { resolveVirtualOrWorkspaceFile, buildAgentPrompt, get settings() { return appSettings; }, get workspace() { return WORKSPACE_DIR; } };', context);
  await ready;
  return { api: context.module.exports, calls, handlers, temp, requestHandler };
}

test('startup seeds 21 empty seats and makes zero model calls', async t => {
  const s = await studio(t);
  const initial = await s.handlers.get('gb:get-initial-state')();
  assert.equal(initial.appState.roster.length, 21);
  assert.ok(Object.values(initial.appState.transcripts).every(entries => entries.length === 0));
  assert.equal(s.calls.length, 0);
  assert.equal(s.api.settings.skipPermissions, false);
  assert.equal(s.api.settings.autoRoute, false);
  assert.equal(s.api.settings.autoResume, false);
  assert.ok(initial.workspaceDir.startsWith(s.temp));
});

test('workspace resolution rejects traversal, external absolute paths, and symlink escape', async t => {
  const s = await studio(t);
  const file = path.join(s.api.workspace, 'example.md');
  fs.writeFileSync(file, 'example');
  const outside = path.join(s.temp, 'outside.md');
  fs.writeFileSync(outside, 'private');
  const junction = process.platform === 'win32';
  if (junction) {
    fs.symlinkSync(s.temp, path.join(s.api.workspace, 'linked'), 'junction');
  } else {
    fs.symlinkSync(outside, path.join(s.api.workspace, 'link.md'));
  }
  assert.equal(s.api.resolveVirtualOrWorkspaceFile('example.md').full, fs.realpathSync(file));
  for (const p of [outside, '../outside.md', junction ? 'linked/outside.md' : 'link.md', '@dropped/../../outside.md']) {
    assert.equal(s.api.resolveVirtualOrWorkspaceFile(p).full, '');
  }
});

test('sending uses sandboxed plan mode and records handoff without automatically executing it', async t => {
  const s = await studio(t, 'Done.\n```route\n{"toAgentName":"Architect","content":"Review this."}\n```');
  const initial = await s.handlers.get('gb:get-initial-state')();
  const result = await s.handlers.get('gb:send-message')(null, { agentId: initial.appState.primaryBotId, content: 'Test this draft.' });
  assert.equal(result.ok, true);
  assert.equal(s.calls.length, 1);
  assert.ok(s.calls[0].args.includes('--sandbox'));
  assert.ok(s.calls[0].args.includes('--mode=plan'));
  assert.ok(!s.calls[0].args.includes('--dangerously-skip-permissions'));
  const architect = initial.appState.roster.find(row => row.name === 'Architect');
  assert.equal(initial.appState.transcripts[architect.id].length, 1);
  assert.match(initial.appState.transcripts[architect.id][0].content, /Review this/);
});

test('HTTP interface cannot send model requests and rejects foreign origins', async t => {
  const s = await studio(t);
  function request(method, url, headers) {
    let code, body;
    const response = { setHeader() {}, writeHead(n) { code = n; }, end(value) { body = value; } };
    return s.requestHandler({ method, url, headers }, response).then(() => ({ code, body }));
  }
  assert.equal((await request('POST', '/api/send', { host: '127.0.0.1:60444' })).code, 403);
  assert.equal((await request('GET', '/health', { host: '127.0.0.1:60444', origin: 'https://example.com' })).code, 403);
  assert.equal((await request('GET', '/health', { host: 'attacker.example:60444' })).code, 403);
  assert.equal((await request('GET', '/workspace/%ZZ', { host: '127.0.0.1:60444' })).code, 400);
  assert.equal((await request('GET', '/roster', { host: '127.0.0.1:60444' })).code, 404);
  assert.equal(s.calls.length, 0);
});

test('public avatars render original SVG and reject injected color markup', async () => {
  const avatar = await import('../renderer/avatar-engine.mjs');
  const svg = avatar.renderSvgString({ body: 'hex' }, { color: '" onload="alert(1)' }, 36);
  assert.match(svg, /<svg/);
  assert.ok(!svg.includes('onload'));
  assert.match(svg, /#8d9eff/);
});

test('model choices persist and invalid routing never replaces a working seat', async t => {
  const { handlers, temp, calls } = await studio(t);
  const invoke = (name, data) => handlers.get('gb:' + name)(null, data);
  const { bot } = await invoke('create-bot', {name:'Copy', platform:'claude', model:'claude-fable-5-2', effort:'medium'});
  assert.equal(bot.platform, 'claude');
  for (const patch of [{id:'fake'}, {model:'no-such-model'}, {effort:'imaginary'}, {platform:'agy'}]) {
    assert.equal((await invoke('update-bot', {id:bot.id,patch})).ok,false);
  }
  const patch = {platform:'agy',model:'gemini-4-neon',effort:'high'};
  assert.ok((await invoke('update-bot',{id:bot.id,patch})).ok);
  const disk = JSON.parse(fs.readFileSync(path.join(temp,'data','studio','persistence','grav_bot_state_v2.json')));
  assert.equal(disk.roster.find(r=>r.id===bot.id).effort,'high');
  assert.equal(calls.length,0);
  const { replyEntry } = await invoke('send-message',{agentId:bot.id,content:'UNIT-TEST-BRIEF'});
  assert.equal(replyEntry.modelUsed,'gemini-4-neon-high');
  assert.equal(replyEntry.platformUsed,'agy');
  assert.equal(calls[0].prompt.split('UNIT-TEST-BRIEF').length,2);
  assert.ok(calls[0].args.includes('--model=gemini-4-neon-high'));
});

test('PM estimates stay local, respect a target, and preserve approved roles until send', async t => {
  const { handlers, calls } = await studio(t);
  const invoke = (name, data) => handlers.get('gb:' + name)(null, data);
  const {appState} = await invoke('get-initial-state');
  const query = {agentId:appState.primaryBotId,content:'Design a lake landscape with one duck, then have QA check the phone crop before the approved handoff to Relay.'};
  const before = JSON.stringify(appState.roster);
  const quote = await invoke('plan-task',query);
  assert.equal(quote.assignments.length,4);
  assert.equal((await invoke('apply-plan',{...query,budget:'0'})).ok,false);
  assert.equal(JSON.stringify(appState.roster),before);
  const approved = {...query,budget:'0.01'};
  const reduced = await invoke('plan-task',approved);
  assert.ok(reduced.ok && reduced.estimatedCost < quote.estimatedCost);
  assert.equal((await invoke('apply-plan',approved)).ok,true);
  assert.equal(calls.length,0);
  assert.equal(appState.transcripts[query.agentId].length,0);
  await invoke('send-message',query);
  assert.match(calls[0].prompt,/User-selected allocation/);
  for (const a of reduced.assignments) assert.ok(calls[0].prompt.includes(a.name + ' (' + a.platform + ', ' + a.model + ', ' + a.effort));
});

test('a full QA name selects the intended room member and the ledger ignores handoff copies', async t => {
  const s = await studio(t, 'Review ready.\n```route\n{"toAgentName":"Architect","content":"Review this."}\n```');
  const invoke = (name, data) => s.handlers.get('gb:' + name)(null, data);
  const { appState } = await invoke('get-initial-state');
  const members = appState.roster.filter(b=>b.name.startsWith('QA '));
  const { bot } = await invoke('create-bot',{name:'Review',isGroup:true,memberIds:members.map(b=>b.id)});
  const {replyEntry} = await invoke('send-message',{agentId:bot.id,content:'@QA Design Elegance, please check the cover.'});
  assert.equal(replyEntry.senderName,'QA Design Elegance');
  assert.equal(appState.studioUsage.totalTurns,1);
  assert.equal(s.calls.length,1);
});

test('Local Lab forces every seat and new bot to use only Ollama and rejects model edits',async t=>{
  const {handlers,calls}=await studio(t,undefined,'Local Lab');
  const call=(name,data)=>handlers.get('gb:'+name)(null,data);
  const {appState}=await call('get-initial-state');
  assert.ok(appState.roster.some(b=>b.name==='Checker'));
  const check=b=>b.platform==='compatible' && b.model==='llama3.1:8b-instruct-q4_K_M' && b.effort==='default';
  assert.ok(appState.roster.every(check));
  const {bot}=await call('create-bot',{name:'Private',platform:'agy',model:'gemini-4-neon',effort:'high'});
  assert.ok(check(bot));
  assert.equal((await call('update-bot',{id:bot.id,patch:{platform:'agy',model:'gemini-4-neon',effort:'low'}})).ok,false);
  assert.equal((await call('update-settings',{localLab:false})).ok,false);
  assert.equal((await call('update-settings',{skipPermissions:true})).ok,false);
  for (const verb of ['trash','erase','overwrite']) {
    const plan=await call('plan-task',{agentId:appState.primaryBotId,content:verb+' files on my desktop',budget:'0'});
    assert.ok(plan.ok && plan.estimatedCost===0);
    assert.match(plan.summary,/High risk/);
    assert.ok(plan.assignments.every(check));
  }
  assert.equal(calls.length,0);
});

test('the team board travels with the application, independent of the chosen workspace', async t => {
  const instance = await studio(t);
  const board = await instance.handlers.get('gb:open-board')();
  assert.equal(board, path.join(root, 'Team Board.html'));
  assert.match(fs.readFileSync(board, 'utf8'), /Recursive Learning Audit Bot/);
  assert.equal(instance.calls.length, 0);
});

test('Windows picker permits files, folders and cancel, with no implicit attachments', async t => {
  const seen = [];
  const answers = [0, 1, 2];
  const s = await studio(t, undefined, 'studio', 'win32', {
    async showMessageBox(win, options) {
      assert.deepEqual([...options.buttons], ['Files', 'Folders', 'Cancel']);
      assert.equal(options.cancelId, 2);
      return {response: answers.shift()};
    },
    async showOpenDialog(win, options) {
      seen.push([...options.properties]);
      return {canceled:true, filePaths:[]};
    }
  });
  for (let i = 0; i < 3; i++) assert.equal((await s.handlers.get('gb:pick-files-or-folders')()).canceled, true);
  assert.deepEqual(seen, [['openFile','multiSelections'], ['openDirectory','multiSelections']]);
  assert.equal(s.calls.length, 0);
});

test('dropping same-name attachments keeps separate copies and never overwrites originals', async t => {
  const s = await studio(t);
  const first = path.join(s.temp, 'A', 'Report.md');
  const second = path.join(s.temp, 'B', 'report.md');
  for (const f of [first, second]) fs.mkdirSync(path.dirname(f));
  fs.writeFileSync(first, 'one');
  fs.writeFileSync(second, 'two');
  const drop = paths => s.handlers.get('gb:ingest-dropped-paths')(null, { paths });
  const {items:[a, b]} = await drop([first, second]);
  assert.notEqual(a.relPath.toLowerCase(), b.relPath.toLowerCase());
  fs.writeFileSync(second, 'two revised');
  assert.equal((await drop([second])).items[0].relPath, b.relPath);
  const { items:[c] } = await s.handlers.get('gb:ingest-dropped-entries')(null, {
    entries:[{relPath:'Report.md', base64:Buffer.from('three').toString('base64')}]
  });
  assert.deepEqual([a,b,c].map(row => fs.readFileSync(row.stagedPath,'utf8')), ['one','two revised','three']);
  await s.handlers.get('gb:remove-dropped-item')(null,{id:b.id});
  assert.equal(fs.readFileSync(a.stagedPath, 'utf8'), 'one');
  assert.equal(fs.readFileSync(second, 'utf8'), 'two revised');
});
