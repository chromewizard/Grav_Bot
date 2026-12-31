'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile: realExecFile } = require('node:child_process');
const { getCatalog, normalizeSelection, validateSelection, runProvider } = require('../providers');

const names = ['GRAV_BOT_AGY_PATH', 'GRAV_BOT_CLAUDE_PATH', 'GRAV_BOT_CODEX_PATH',
  'GRAV_BOT_API_KEY', 'GRAV_BOT_API_BASE', 'GRAV_BOT_API_MODELS', 'CODEX_HOME'];
let saved, cwd, fake;
beforeEach(() => {
  saved = Object.fromEntries(names.map(key => [key, process.env[key]]));
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'grav-providers-'));
  fake = path.join(cwd, process.platform === 'win32' ? 'fake-cli.exe' : 'fake-cli');
  fs.writeFileSync(fake, process.platform === 'win32' ? 'stub' : '#!/bin/sh\ncat\n', { mode: 0o755 });
  Object.assign(process.env, {
    GRAV_BOT_AGY_PATH: fake, GRAV_BOT_CLAUDE_PATH: fake, GRAV_BOT_CODEX_PATH: fake,
    GRAV_BOT_API_KEY: 'test-only-secret', GRAV_BOT_API_MODELS: 'test:local,org/test-2,test:local',
    GRAV_BOT_API_BASE: 'http://127.0.0.1:11434/v1/', CODEX_HOME: cwd
  });
});

function pipeExecFileForPlatform(expectedBin) {
  if (process.platform !== 'win32') return undefined;
  return (bin, args, options, cb) => {
    assert.equal(bin, expectedBin);
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.ok(Array.isArray(args));
    return realExecFile(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], options, cb);
  };
}
afterEach(() => {
  for (const name of names) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  fs.rmSync(cwd, { recursive: true, force: true });
});

test('catalog is offline, normalizes effort suffixes and exposes no credentials', () => {
  const catalog = getCatalog();
  assert.deepEqual(catalog.map(p => p.id), ['agy', 'claude', 'codex', 'compatible']);
  assert.ok(catalog.every(p => p.available));
  assert.equal(getCatalog({ agyPath: path.join(cwd, 'missing') })[0].available, false);
  assert.ok(!JSON.stringify(catalog).includes('test-only-secret'));
  assert.deepEqual(catalog.at(-1).models.map(m => m.id), ['test:local', 'org/test-2']);
  assert.deepEqual(normalizeSelection({ model: 'gemini-4-neon-high' }),
    { platform: 'agy', model: 'gemini-4-neon', effort: 'high' });
  assert.ok(validateSelection({ model: 'gemini-4-neon-high', effort: 'high' }));
  assert.ok(!validateSelection({ model: 'gemini-4-neon-high', effort: 'low' }));
  assert.ok(!validateSelection({ platform: 'agy', model: 'gemini-4-carbon', effort: 'xhigh' }));
  assert.ok(!validateSelection({ platform: 'agy', model: 'claude-fable-5-2', effort: 'medium' }));
});

test('Codex filters its own cache and offers only selectable efforts', () => {
  fs.writeFileSync(path.join(cwd, 'models_cache.json'), JSON.stringify({ models: [
    { slug: 'gpt-a', visibility: 'list', supported_reasoning_levels: [{ effort: 'high' }, { effort: 'persistent' }] },
    { slug: 'gpt-b', visibility: 'hide', supported_reasoning_levels: [{ effort: 'low' }] }
  ] }));
  const { models } = getCatalog().find(p => p.id === 'codex');
  assert.deepEqual(models.map(m => m.id), ['gpt-a']);
  assert.deepEqual(models[0].efforts, ['high']);
});

test('CLI dispatch pins exact IDs and uses safe modes without sending API secrets', async () => {
  const calls = [];
  function execFile(bin, args, options, done) {
    const call = { bin, args, options };
    calls.push(call);
    return { stdin: { end(value) { call.stdin = value; done(null, 'reply'); } } };
  }
  for (const [platform, model] of [['agy', 'gemini-4-neon'], ['claude', 'claude-fable-5-2'], ['codex', 'gpt-6-astra']]) {
    const result = await runProvider({ platform, model, effort: 'medium', prompt: 'test', cwd, execFile });
    assert.equal(result.ok, true);
    assert.equal(result.usedModel, platform === 'agy' ? model + '-medium' : model);
  }
  assert.equal(calls.length, 3);
  for (const c of calls) {
    assert.equal(c.bin, fake);
    assert.equal(c.options.cwd, cwd);
    assert.equal(c.options.env.GRAV_BOT_API_KEY, undefined);
    assert.equal(c.options.shell, false);
    assert.equal(c.options.windowsHide, true);
    assert.ok(c.options.timeout > 0);
    assert.ok(!c.args.some(x => x.includes('dangerously')));
    assert.ok(!c.args.includes('test'));
    assert.equal(c.stdin, 'test');
  }
  const [agy, claude, codex] = calls;
  assert.ok(agy.args.includes('--model=gemini-4-neon-medium'));
  assert.ok(agy.args.includes('--mode=plan') && agy.args.includes('--sandbox'));
  assert.ok(!agy.args.includes('-p') && !agy.args.includes('--print'));
  assert.equal(agy.args[agy.args.indexOf('--input-format') + 1], 'text');
  assert.ok(agy.args.includes('--disable-slash-commands'));
  assert.equal(claude.args[claude.args.indexOf('--model') + 1], 'claude-fable-5-2');
  assert.equal(claude.args[claude.args.indexOf('--tools') + 1], '');
  assert.ok(claude.args.includes('--restricted') && claude.args.includes('--strict-mcp-config'));
  assert.equal(codex.args[codex.args.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(codex.args.includes('--ephemeral') && codex.args.includes('--no-subagents'));
});

test('Antigravity pipes large private prompts instead of putting them in argv', async () => {
  const prompt = 'review this\n' + 'abcα '.repeat(60000) + 'end';
  const execFile = pipeExecFileForPlatform(fake);
  const result = await runProvider({ platform: 'agy', model: 'gemini-4-neon', effort: 'high', prompt, cwd, ...(execFile ? { execFile } : {}) });
  assert.equal(result.ok, true);
  assert.equal(result.text === prompt, true);
});

test('read-only CLI runner sends multiline input via stdin to a real local stub', async () => {
  const prompt = 'One line\n$HOME and quotes " stay literal';
  const execFile = pipeExecFileForPlatform(fake);
  const result = await runProvider({ platform: 'claude', model: 'claude-sonnet-5-5', effort: 'low', prompt, cwd, ...(execFile ? { execFile } : {}) });
  assert.deepEqual(result, { ok: true, text: prompt, usedModel: 'claude-sonnet-5-5' });
});

test('invalid combinations never run and failed CLIs never return partial routes or retry', async () => {
  let calls = 0;
  const req = { platform: 'agy', model: 'gemini-4-hydrogen', effort: 'low', prompt: 'test', cwd,
    execFile(_bin, _args, _options, cb) {
      calls++;
      cb(new Error('private'), 'partial route', 'private');
      return {};
    } };
  for (const bad of [{ platform: 'unknown' }, { model: '--option' }, { effort: 'max' }, { prompt: 'xx\0xx' }]) {
    assert.equal((await runProvider({ ...req, ...bad })).ok, false);
  }
  assert.equal(calls, 0);
  const result = await runProvider(req);
  assert.equal(result.ok, false);
  assert.doesNotMatch(result.text, /private|partial/);
  assert.equal(calls, 1);
});

test('compatible API enforces allowlist, no redirects and a bounded completion', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: String(url), options });
    return Response.json({ choices: [{ message: { content: 'test answer' }, finish_reason: 'stop' }] });
  });
  const req = { platform: 'compatible', model: 'test:local', effort: 'default', prompt: 'test', cwd };
  const result = await runProvider(req);
  assert.equal(result.text, 'test answer');
  assert.equal(calls[0].url, 'http://127.0.0.1:11434/v1/chat/completions');
  const { options } = calls[0];
  assert.equal(options.headers.Authorization, 'Bearer test-only-secret');
  assert.equal(options.redirect, 'error');
  assert.deepEqual(JSON.parse(options.body), { model: 'test:local', messages: [{ role: 'user', content: 'test' }],
    max_tokens: 2048, stream: false });
  assert.equal((await runProvider({ ...req, model: 'unlisted' })).ok, false);
  for (const url of ['http://remote.invalid/v1', 'https://user:pass@remote.invalid/v1', 'https://remote.invalid/v1?key=secret']) {
    process.env.GRAV_BOT_API_BASE = url;
    assert.equal((await runProvider(req)).ok, false);
  }
  assert.equal(calls.length, 1);
});

test('compatible API never forwards provider diagnostics or truncated output as a handoff', async t => {
  const req = { platform: 'compatible', model: 'test:local', effort: 'default', prompt: 'test' };
  const responses = [
    new Response('private diagnostic', { status: 401 }),
    Response.json({ choices: [{ message: { content: 'partial' }, finish_reason: 'length' }] }),
    new Response('not JSON')
  ];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  for (let i = 0; i < 3; i++) {
    const result = await runProvider(req);
    assert.equal(result.ok, false);
    assert.doesNotMatch(result.text, /private|partial|test-only-secret/);
  }
  assert.equal(responses.length, 0);
});

test('local lab uses only a direct loopback socket, no inherited key, redirect, CLI or alternate model',async t=>{
  const {Readable}=require('node:stream');
  const {EventEmitter}=require('node:events');
  process.env.GRAV_BOT_API_BASE='https://example.invalid/v1';
  const calls=[];
  const fetchStub=t.mock.method(globalThis,'fetch',async()=>{throw Error('Cloud disabled')});
  t.mock.method(require('node:http'),'request',(options,callback)=>{
    const socket=new EventEmitter();
    socket.end=body=>{
      calls.push({options,body});
      const stream=Readable.from([Buffer.from(JSON.stringify({choices:[{message:{content:'OK'}}]}))]);
      stream.statusCode=calls.length===1?200:302;
      callback(stream);
    };
    return socket;
  });
  const req={platform:'compatible',model:'llama3.1:8b-instruct-q4_K_M',effort:'default',prompt:'sample',settings:{localLab:true},execFile:()=>{throw Error('CLI disabled')}};
  assert.deepEqual(getCatalog(req.settings).map(x=>x.id),['compatible']);
  assert.equal((await runProvider(req)).text,'OK');
  assert.equal((await runProvider(req)).ok,false);
  assert.equal((await runProvider({...req,model:'test:local'})).ok,false);
  assert.equal((await runProvider({...req,platform:'agy',model:'gemini-4-neon',effort:'low'})).ok,false);
  assert.equal(fetchStub.mock.calls.length,0);
  assert.equal(calls.length,2);
  for(const {options,body} of calls) {
    assert.equal(options.hostname,'127.0.0.1');
    assert.equal(options.port,11434);
    assert.equal(options.path,'/v1/chat/completions');
    assert.equal(options.agent,false);
    assert.equal(options.headers.Authorization,undefined);
    assert.ok(!body.includes('test-only-secret'));
    assert.equal(JSON.parse(body).model,req.model);
    assert.equal(JSON.parse(body).tools,undefined);
  }
});
