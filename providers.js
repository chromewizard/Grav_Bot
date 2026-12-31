'use strict';

// Main process only. Catalog construction is offline and never probes a paid endpoint.
// Tiers indicate relative planning preferences, not a rate card or an entitlement.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile: execute } = require('node:child_process');

const BIN_DIR = path.join(os.homedir(), '.local', 'bin');
const LOCAL_MODEL = 'llama3.1:8b-instruct-q4_K_M';
const TIMEOUT = 240_000;
const MAX_BYTES = 2 * 1024 * 1024;
const COMMON = ['low', 'medium', 'high'];
const EXTENDED = [...COMMON, 'xhigh'];
const model = (id, label, tier, efforts = COMMON) => ({ id, label, tier, efforts: [...efforts] });

// Non-orchestrator families from agy models. The CLI expects the effort suffix as
// part of the model ID as well as the effort flag. Never substitute a different model.
function agyModels() {
  return [
    model('gemini-4-hydrogen', 'Gemini Hydrogen', 1, EXTENDED),
    model('gemini-helium', 'Gemini Helium', 1, EXTENDED),
    model('gemini-4-carbon', 'Gemini Carbon', 2),
    model('gemini-4-neon', 'Gemini Neon', 3, EXTENDED),
    model('claude-sonnet-5-5', 'Claude Sonnet 5.5', 2),
    model('claude-opus-5-5', 'Claude Opus 5.5', 3)
  ];
}

function claudeModels() {
  return [
    model('claude-sonnet-5-5', 'Claude Sonnet 5.5', 2),
    model('claude-opus-5-5', 'Claude Opus 5.5', 3),
    model('claude-fable-5-2', 'Claude Fable 5.2', 3)
  ];
}

// Read only the public model metadata from the local CLI cache. Never expose the
// cache itself, model instructions, or any account data to the renderer.
let codexCache;
function codexModels() {
  const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json');
  try {
    const stat = fs.statSync(file);
    if (stat.isFile() && stat.size < 8 * 1024 * 1024) {
      if (codexCache?.file !== file || codexCache.mtime !== stat.mtimeMs) {
        const { models } = JSON.parse(fs.readFileSync(file, 'utf8'));
        const rows = [];
        for (const m of models) {
          if (m?.visibility !== 'list' || typeof m.slug !== 'string' || !/^gpt-[a-z0-9.-]{1,64}$/.test(m.slug)) continue;
          const efforts = EXTENDED.filter(e => m.supported_reasoning_levels?.some(x => x.effort === e));
          if (efforts.length && !rows.some(x => x.id === m.slug)) {
            const label = m.slug.replace(/^gpt-/, 'GPT-').replace(/-([a-z])/g, (_, c) => ' ' + c.toUpperCase());
            rows.push(model(m.slug, label, /luna|mini/.test(m.slug) ? 1 : /astra|pro/.test(m.slug) ? 3 : 2, efforts));
          }
        }
        codexCache = { file, mtime: stat.mtimeMs, rows };
      }
      return structuredClone(codexCache.rows);
    }
  } catch { /* A new installation can lack a cache. Offer a small offline preset. */ }
  return [
    model('gpt-6-luna', 'GPT-6 Luna', 1, EXTENDED),
    model('gpt-6-sol', 'GPT-6 Sol', 2, EXTENDED),
    model('gpt-6-astra', 'GPT-6 Astra', 3, EXTENDED)
  ];
}

function isWindowsPlatform(platform = process.platform) {
  return platform === 'win32';
}

function pathOps(platform = process.platform) {
  return isWindowsPlatform(platform) ? path.win32 : path.posix;
}

function isSafeAbsolutePath(file, platform = process.platform) {
  if (typeof file !== 'string' || !file || file.includes('\0')) return false;
  if (isWindowsPlatform(platform)) {
    // Require a drive-letter root (e.g. C:\...) to block relative paths,
    // drive-relative paths (\foo, C:foo), and UNC/device paths (\\server\share, \\?\...).
    return /^[A-Za-z]:[\\/]/.test(file);
  }
  return path.posix.isAbsolute(file);
}

function stripPathQuotes(entry, platform = process.platform) {
  const trimmed = String(entry || '').trim();
  if (isWindowsPlatform(platform) && trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function isAllowedWindowsExecutable(file) {
  // Only allow direct native .exe binaries on Windows so cmd.exe / shell wrappers
  // (.cmd, .bat, .ps1, .vbs) and extensionless POSIX shims are never executed.
  return /\.exe$/i.test(file);
}

function getEnvValue(env, name, platform = process.platform) {
  if (!env || typeof env !== 'object') return undefined;
  if (Object.hasOwn(env, name)) return env[name];
  if (!isWindowsPlatform(platform)) return env[name];
  const lower = name.toLowerCase();
  const key = Object.keys(env).find(k => k.toLowerCase() === lower);
  return key ? env[key] : undefined;
}

function executable(file, options = {}) {
  const platform = options.platform || process.platform;
  const fsMod = options.fs || fs;
  if (!isSafeAbsolutePath(file, platform)) return false;
  if (isWindowsPlatform(platform) && !isAllowedWindowsExecutable(file)) return false;
  try {
    fsMod.accessSync(file, fsMod.constants.X_OK);
    return fsMod.statSync(file).isFile();
  } catch { return false; }
}

function binary(providerId, settings = {}, options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const p = pathOps(platform);
  const win = isWindowsPlatform(platform);
  const binDir = options.binDir || (options.homedir ? p.join(options.homedir, '.local', 'bin') : (platform === process.platform ? BIN_DIR : p.join(os.homedir(), '.local', 'bin')));
  const override = providerId === 'agy' ? (settings.agyPath || getEnvValue(env, 'GRAV_BOT_AGY_PATH', platform))
    : providerId === 'claude' ? getEnvValue(env, 'GRAV_BOT_CLAUDE_PATH', platform)
    : getEnvValue(env, 'GRAV_BOT_CODEX_PATH', platform);
  if (override) return override;
  // Ignore relative PATH entries (and UNC/drive-relative paths on Windows) so
  // the active project or a remote share cannot shadow a CLI.
  const rawPath = getEnvValue(env, 'PATH', platform) || '';
  const pathDirs = rawPath.split(p.delimiter).map(dir => stripPathQuotes(dir, platform));
  const searchDirs = win
    ? [binDir, ...pathDirs]
    : [binDir, ...pathDirs, '/opt/homebrew/bin', '/usr/local/bin'];
  const fileName = win ? providerId + '.exe' : providerId;
  return searchDirs
    .filter(dir => isSafeAbsolutePath(dir, platform))
    .map(dir => p.join(dir, fileName))
    .find(candidate => executable(candidate, options));
}

function buildProviderEnv(baseEnv = process.env, options = {}) {
  const platform = options.platform || process.platform;
  const p = pathOps(platform);
  const win = isWindowsPlatform(platform);
  const binDir = options.binDir || (options.homedir ? p.join(options.homedir, '.local', 'bin') : (platform === process.platform ? BIN_DIR : p.join(os.homedir(), '.local', 'bin')));
  const env = { ...baseEnv };
  for (const name of Object.keys(env)) {
    if (/^GRAV_BOT_API_/i.test(name)) delete env[name];
  }
  if (win) {
    const pathKeys = Object.keys(env).filter(k => k.toLowerCase() === 'path');
    const pathKey = pathKeys[0] || 'Path';
    const current = env[pathKey] || '';
    for (const k of pathKeys.slice(1)) delete env[k];
    env[pathKey] = binDir + p.delimiter + current;
  } else {
    env.PATH = binDir + p.delimiter + (env.PATH || '');
  }
  return env;
}

function apiEndpoint() {
  try {
    const url = new URL(process.env.GRAV_BOT_API_BASE);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions';
    return url;
  } catch { return null; }
}

function getCatalog(settings = {}) {
  if (settings.localLab === true) return [{
    id:'compatible',label:'Ollama · Local only',available:true,
    models:[{...model(LOCAL_MODEL,LOCAL_MODEL,1,['default']),localOnly:true}],
    note:'Text only at 127.0.0.1:11434. Start Ollama with this model installed. No downloads or fallback.'
  }];
  function cli(id, label, models, hint, mode) {
    const installed = executable(binary(id, settings));
    const available = installed && models.length > 0;
    const note = !installed ? hint : !available ? 'No supported models found.'
      : mode + ' Model access depends on your signed-in account.';
    return { id, label, available, note, models };
  }
  const ids = (process.env.GRAV_BOT_API_MODELS || '').split(',').map(x => x.trim())
    .filter(x => /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/.test(x));
  const models = [...new Set(ids)].slice(0, 100).map(id => model(id, id, 2, ['default']));
  const endpoint = apiEndpoint();
  const available = Boolean(models.length && endpoint);
  const win = isWindowsPlatform();
  return [
    cli('agy', 'Antigravity', agyModels(),
      win ? 'Install agy.exe or set its absolute .exe path in settings (.cmd/.bat wrappers are not used).'
        : 'Set the Antigravity CLI path in settings.',
      settings.skipPermissions === true ? 'Automatic tools enabled.' : 'Sandboxed plan mode.'),
    cli('claude', 'Claude Code', claudeModels(),
      win ? 'Install claude.exe or set GRAV_BOT_CLAUDE_PATH to claude.exe.'
        : 'Install Claude Code or set GRAV_BOT_CLAUDE_PATH.',
      'Text only. Tools disabled.'),
    cli('codex', 'Codex', codexModels(),
      win ? 'Install codex.exe or set GRAV_BOT_CODEX_PATH to codex.exe.'
        : 'Install Codex or set GRAV_BOT_CODEX_PATH.',
      'Read-only workspace.'),
    {
      id: 'compatible', label: 'OpenAI-compatible API', available, models,
      note: available ? 'Text only. Sends context to ' + endpoint.host + '. Output limit 2,048 tokens.'
        : 'Set GRAV_BOT_API_BASE (HTTPS or local loopback) and GRAV_BOT_API_MODELS, then restart.'
    }
  ];
}

function normalizeSelection({ platform = 'agy', model, effort } = {}) {
  if (platform === 'agy' && typeof model === 'string') {
    const suffix = model.match(/-(low|medium|high|xhigh)$/);
    if (suffix) {
      model = model.slice(0, -suffix[0].length);
      effort = suffix[1];
    }
  }
  return { platform, model, effort };
}

function validateSelection(selection, settings = {}) {
  if (!selection || typeof selection !== 'object' || typeof selection.model !== 'string') return false;
  const { platform, model, effort } = normalizeSelection(selection);
  if (selection.effort !== undefined && selection.effort !== effort) return false;
  const provider = getCatalog(settings).find(p => p.id === platform);
  return Boolean(provider?.models.find(m => m.id === model)?.efforts.includes(effort));
}

function cliRequest(platform, id, effort, prompt, settings) {
  if (platform === 'agy') {
    const permissions = settings.skipPermissions === true
      ? ['--dangerously-skip-permissions'] : ['--sandbox', '--mode=plan'];
    // agy 1.6.6 enters print mode when stdin is piped. Supplying a prompt
    // via -p (even an empty one) disables reading the pipe.
    return {
      args: ['--input-format', 'text', '--output-format', 'text', '--disable-slash-commands',
        '--model=' + id, '--effort=' + effort, ...permissions],
      stdin: prompt
    };
  }
  if (platform === 'claude') {
    return {
      args: ['--print', '--model', id, '--effort', effort, '--safe-mode', '--restricted',
        '--permission-mode', 'plan', '--tools', '', '--strict-mcp-config', '--disable-slash-commands',
        '--no-session-persistence', '--output-format', 'text'],
      stdin: prompt
    };
  }
  return {
    args: ['exec', '--model', id, '--effort', effort, '--sandbox', 'read-only', '--web-search', 'disabled',
      '--no-subagents', '--no-read-memories', '--ignore-user-config', '--ephemeral', '--skip-git-repo-check', '-'],
    stdin: prompt
  };
}

// A direct socket to the fixed loopback service. No inherited API credentials,
// proxy selection, redirects, model pull, or cloud fallback.
function localChat(body) {
  return new Promise((resolve,reject) => {
    const req = require('node:http').request({
      hostname:'127.0.0.1', port:11434, path:'/v1/chat/completions',
      method:'POST',agent:false,signal:AbortSignal.timeout(TIMEOUT),
      headers:{'Content-Type':'application/json'}
    }, stream => {
      if (stream.statusCode !== 200) {
        stream.destroy();
        return reject(Error('Local request failed.'));
      }
      resolve({ok:true,body:stream});
    });
    req.on('error',reject);
    req.end(body);
  });
}

async function apiRequest(id, prompt, localOnly) {
  const headers = { 'Content-Type': 'application/json' };
  const body = JSON.stringify({ model: id, messages: [{ role: 'user', content: prompt }], max_tokens: 2048, stream: false });
  if (!localOnly && process.env.GRAV_BOT_API_KEY) headers.Authorization = 'Bearer ' + process.env.GRAV_BOT_API_KEY;
  const response = localOnly ? await localChat(body) : await fetch(apiEndpoint(), {
    method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT), body
  });
  if (!response.ok) {
    await response.body?.cancel();
    return { ok: false, text: 'API returned HTTP ' + response.status + '. Check access, quota and model ID.' };
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) return { ok: false, text: 'API response exceeded the size limit.' };
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const choice = data.choices?.[0];
  if (choice?.finish_reason === 'length') return { ok: false, text: 'API output limit reached. Ask for a shorter reply.' };
  const text = choice?.message?.content;
  if (typeof text !== 'string' || !text.trim()) return { ok: false, text: 'API returned no text.' };
  return { ok: true, text: text.trim() };
}

async function runProvider(request = {}) {
  if (!validateSelection(request, request?.settings)) {
    return { ok: false, text: 'Choose a supported platform, model and effort.', usedModel: '' };
  }
  const { prompt, settings = {}, cwd, execFile = execute } = request;
  const { platform, model, effort } = normalizeSelection(request);
  const usedModel = platform === 'agy' ? model + '-' + effort : model;
  const failure = text => ({ ok: false, text, usedModel });
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.includes('\0')) return failure('Invalid prompt.');
  const provider = getCatalog(settings).find(p => p.id === platform);
  if (!provider.available) return failure(provider.note);
  try {
    if (platform === 'compatible') return { ...await apiRequest(usedModel, prompt, settings.localLab === true), usedModel };
    const bin = binary(platform, settings);
    if (!executable(bin)) return failure(provider.note);
    const { args, stdin } = cliRequest(platform, usedModel, effort, prompt, settings);
    const env = buildProviderEnv(process.env);
    return await new Promise((resolve, reject) => {
      const child = execFile(bin, args, { env, cwd, timeout: TIMEOUT, maxBuffer: MAX_BYTES, shell: false, windowsHide: true }, (err, stdout) => {
        // CLI diagnostics may include the entire prompt or account details. Keep
        // them out of chat, and never treat partial output as a successful route.
        if (err?.killed) return resolve(failure(provider.label + ' timed out. Try a smaller task.'));
        if (err || !stdout?.trim()) return resolve(failure(provider.label + ' failed. Check login, quota, CLI version and model access.'));
        resolve({ ok: true, text: stdout.trim(), usedModel });
      });
      child.stdin?.on?.('error', reject);
      child.stdin?.end(stdin);
    });
  } catch {
    return failure(provider.label + ' request failed. Check the configuration or connection.');
  }
}

module.exports = {
  LOCAL_MODEL,
  getCatalog,
  normalizeSelection,
  validateSelection,
  runProvider,
  isSafeAbsolutePath,
  executable,
  binary,
  buildProviderEnv
};
