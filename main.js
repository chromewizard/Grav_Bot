const { app, BrowserWindow, ipcMain, shell, nativeImage, Menu, systemPreferences, dialog, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const http = require('http');
const { execFile } = require('child_process');
const { LOCAL_MODEL, getCatalog, normalizeSelection, validateSelection, runProvider } = require('./providers');
const { planTask, estimateCost, pmSkill, selectResponder } = require('./planner');
const { fileURLToPath, pathToFileURL } = require('url');

// Prevent CLI probes (like --help / --version) or duplicate launches from spawning a second Dock icon
if (process.argv.includes('--help') || process.argv.includes('--version') || process.argv.includes('-v')) {
  process.exit(0);
}

const teams = require('./teams');
const team = teams.currentTeam(app, process.argv, process.env);

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

const HOME = os.homedir();
const TEAM_TEMPLATE = team.prepare();
const localLab = team.id === 'local-lab';
if (localLab) {
  for (const key of Object.keys(process.env)) {
    if (/^GRAV_BOT_API_/i.test(key) || /^(OPENAI|ANTHROPIC|GOOGLE|GEMINI|OLLAMA)_API_KEY$/i.test(key)) delete process.env[key];
  }
}
const USER_DATA_DIR = team.dir;
const PERSISTENCE_DIR = path.join(USER_DATA_DIR, 'persistence');
const DROPPED_DIR = path.join(USER_DATA_DIR, 'dropped');
const DROPPED_MANIFEST_FILE = path.join(PERSISTENCE_DIR, 'dropped_items_v1.json');
const APP_WORKSPACE_DIR = path.join(USER_DATA_DIR, 'workspace');
const WORKSPACE_DIR = APP_WORKSPACE_DIR;
const STATE_FILE = path.join(PERSISTENCE_DIR, 'grav_bot_state_v2.json');
const SETTINGS_FILE = path.join(USER_DATA_DIR, 'settings_v2.json');
let DAEMON_PORT;
function previewURL(rel) {
  return 'http://127.0.0.1:' + DAEMON_PORT + '/workspace/' + rel.split('/').map(encodeURIComponent).join('/');
}
function refreshPreviewURLs(value) {
  if (!value || typeof value !== 'object') return;
  if (typeof value.url === 'string' && /^http:\/\/127\.0\.0\.1:\d+\/workspace\//.test(value.url)) {
    value.url = typeof value.relPath === 'string' ? previewURL(value.relPath) : '';
  }
  for (const part of Object.values(value)) refreshPreviewURLs(part);
}

const CURRENT_SCHEMA_VERSION = 2;

let mainWindow = null;
const appliedPlans = new Map();
const busy = new Set();
let appState = null;
let droppedItems = [];
let appSettings = {
  localLab,
  agyPath: process.env.GRAV_BOT_AGY_PATH || (process.platform === 'win32' ? '' : path.join(HOME, '.local', 'bin', 'agy')),
  effort: 'low',
  skipPermissions: false,
  autoRoute: false,
  autoResume: false,
  soundEffects: true,
  uiState: {}
};

app.on('second-instance', () => {
  if (!mainWindow && app.isReady() && appState) createMainWindow();
  if (process.env.GRAV_BOT_SMOKE_TEST === '1') return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

function copyDirRecursiveSync(src, dest, overwrite = false) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const sPath = path.join(src, entry.name);
    const dPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursiveSync(sPath, dPath, overwrite);
    } else if (overwrite || !fs.existsSync(dPath)) {
      fs.writeFileSync(dPath, fs.readFileSync(sPath));
    }
  }
}

function getFreshDefaultState() {
  const mainId = '61d41ebd-32f8-4633-83bd-37363a241570';
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    primaryBotId: mainId,
    roster: [
      {
        id: mainId,
        name: 'Grav Bot',
        title: 'Primary Bot',
        description: 'Coordinates your team and checks work against your brief.',
        systemPrompt: 'You are Grav Bot, the user\'s primary assistant and point of contact running inside Grav Bot.',
        avatarShape: 'blob',
        avatarColor: 'black',
        isPrimary: true,
        isPinned: true,
        isGroup: false,
        memberIds: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
        lastActivityAt: Date.now(),
        lastEntry: {
          kind: 'text',
          text: 'Ready on Antigravity.'
        }
      }
    ],
    transcripts: {
      [mainId]: []
    }
  };
}

function loadBundledCharactersSeed() {
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed', 'grav_bot_characters.json'), 'utf8'));
  const seeded = teams.seedTeam(data, TEAM_TEMPLATE);
  sanitizeLoadedState(seeded);
  return seeded;
}

function saveDroppedManifest() {
  try {
    fs.writeFileSync(DROPPED_MANIFEST_FILE, JSON.stringify(droppedItems, null, 2), 'utf8');
  } catch (e) {}
}

function ensureDirectoriesAndState() {
  fs.mkdirSync(PERSISTENCE_DIR, { recursive: true });
  fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
  fs.mkdirSync(DROPPED_DIR, { recursive: true });

  if (fs.existsSync(DROPPED_MANIFEST_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DROPPED_MANIFEST_FILE, 'utf8'));
      if (Array.isArray(parsed)) {
        refreshPreviewURLs(parsed);
        droppedItems = parsed;
      }
    } catch (e) {}
  }

  // Load settings
  if (fs.existsSync(SETTINGS_FILE)) {
    try {
      const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      appSettings = { ...appSettings, ...saved, localLab, skipPermissions: !localLab && saved.skipPermissions===true, autoRoute:false, autoResume:false };
    } catch (e) {}
  } else {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(appSettings, null, 2), 'utf8');
  }

  // Refuse to replace an unreadable profile with a fresh seed.
  if (fs.existsSync(STATE_FILE)) {
    const loaded = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (loaded?.schemaVersion !== CURRENT_SCHEMA_VERSION || !Array.isArray(loaded.roster) || !loaded.transcripts)
      throw Error('Unsupported team state. Your saved profile was left unchanged.');
    refreshPreviewURLs(loaded);
    sanitizeLoadedState(loaded);
    appState = loaded;
  } else {
    appState = loadBundledCharactersSeed();
  }
  saveAppState();
}

const CLEAN_BOT_PROFILES = {};

const MEDIUM_SEATS = new Set(['Antigravity Code Crusher Relay', 'Divine Beauty', 'Design Studio Room']);

function seatSettings(bot) {
  if (localLab) return {platform:'compatible',model:LOCAL_MODEL,effort:'default'};
  // Migrate the old preview's retired presets. Preserve unknown custom choices so
  // a missing provider never results in a silent call to another service.
  if (!bot.model || (!bot.platform && /^(gemini-4-argon|gemini-3\.8-flash)-(low|medium|high)$/.test(bot.model))) {
    return { platform: bot.platform || 'agy', model: 'gemini-4-hydrogen',
      effort: bot.effort || (MEDIUM_SEATS.has(bot.name) ? 'medium' : 'low') };
  }
  return normalizeSelection(bot);
}

const ASSET_PREFIX_TO_REL = {};

function resolveAssetRelPath(urlOrPath) {
  if (!urlOrPath) return null;
  const base = path.basename(String(urlOrPath));
  const prefix = base.split('.')[0].slice(0, 20).toLowerCase();
  const rel = ASSET_PREFIX_TO_REL[prefix];
  if (rel && (fs.existsSync(path.join(WORKSPACE_DIR, rel)) || fs.existsSync(path.join(APP_WORKSPACE_DIR, rel)))) {
    return rel;
  }
  return null;
}

function sanitizeLoadedState(state) {
  if (!state || !state.transcripts) return;
  for (const r of state.roster || []) {
    if (r.name === 'Cursor Code Crusher Relay') {
      r.name = 'Antigravity Code Crusher Relay';
    }
    const cleanProfile = CLEAN_BOT_PROFILES[r.name];
    if (cleanProfile) {
      if (!r.title || r.title === 'Bot' || r.title === 'Group' || r.title === 'Timestamp Geolocation' || r.title === 'Designer' || r.title === 'Architect' || r.title === 'Negotiation' || r.title === 'Compliance') {
        r.title = cleanProfile.title;
      }
      if (!r.description || r.description.length < 30 || r.description.includes('SetPrimaryBot')) {
        r.description = cleanProfile.description;
      }
      if (
        !r.systemPrompt ||
        r.systemPrompt.includes('=== GRAV BOT & GEMINI ANTIGRAVITY ENVIRONMENT IDENTITY ===') ||
        r.systemPrompt.includes('LEGACY_PRIVATE_PROFILE') ||
        r.systemPrompt.includes('GRAVBOT_HANDOFF_')
      ) {
        r.systemPrompt = cleanProfile.systemPrompt;
      }
    }
    Object.assign(r, seatSettings(r));
    delete r.fallbackModel;
  }
  for (const [agentId, entries] of Object.entries(state.transcripts)) {
    if (!Array.isArray(entries)) continue;
    const cleaned = entries.filter((e) => {
      const txt = e.content || (e.message && e.message.content) || '';
      if (
        typeof txt === 'string' &&
        (txt.startsWith('Could not complete request via Antigravity CLI: Command failed:') ||
         txt.startsWith('⚠️ Task timed out before finishing.'))
      ) {
        return false;
      }
      if (e.message && e.message.type === 'widget' && e.message.widget && e.message.widget.prompt === 'Question?') {
        return false;
      }
      if (e.role === 'user' && e.content === 'Option A') {
        return false;
      }
      if (e.kind === 'user-attachment' && !e.localRelPath) {
        const rel = resolveAssetRelPath(e.file_path || e.originalUrl);
        if (rel) e.localRelPath = rel;
      }
      if (e.message) {
        if (e.message.type === 'attachment' && !e.message.localRelPath) {
          const rel = resolveAssetRelPath(e.message.url || e.message.originalUrl);
          if (rel) e.message.localRelPath = rel;
        }
        if (Array.isArray(e.message.images)) {
          for (const im of e.message.images) {
            if (!im.localRelPath || im.localRelPath.includes('grok-cache')) {
              const rel = resolveAssetRelPath(im.originalUrl || im.url);
              if (rel) im.localRelPath = rel;
            }
          }
        }
      }
      return true;
    });
    if (cleaned.length !== entries.length) {
      state.transcripts[agentId] = cleaned;
    }
    const row = (state.roster || []).find((r) => r.id === agentId);
    if (row && state.transcripts[agentId].length > 0) {
      const lastMsg = [...state.transcripts[agentId]].reverse().find((m) => m.content || (m.message && m.message.content));
      if (lastMsg) {
        const preview = (lastMsg.content || (lastMsg.message && lastMsg.message.content) || '').slice(0, 180);
        row.lastEntry = { kind: 'text', text: preview };
      }
    }
  }
}

function recalculateAndWriteTokenCostLedger(state) {
  if (!state || !Array.isArray(state.roster) || !state.transcripts) return;
  let totalTurns = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;

  const catalog = getCatalog(appSettings);

  for (const bot of state.roster) {
    const entries = state.transcripts[bot.id] || [];
    const sysPromptTokens = Math.ceil(((bot.systemPrompt || bot.description || '').length || 320) / 4);
    let botTurns = 0;
    let botIn = 0;
    let botOut = 0;
    let botCost = 0;
    let rollingContextTokens = sysPromptTokens;

    for (const e of entries) {
      const txt = e.content || (e.message && e.message.content) || '';
      const tok = Math.ceil((txt.length || 40) / 4);
      if (e.failed || e.message?.type === 'widget' || e.toAgent) continue;
      const isUser = e.role === 'user';
      if (isUser) {
        rollingContextTokens += tok;
      } else if (txt) {
        botTurns += 1;
        if (e.usage && e.usage.totalTokens) {
          botIn += e.usage.inputTokens;
          botOut += e.usage.outputTokens;
          botCost += e.usage.costUsd;
        } else {
          const turnIn = Math.min(rollingContextTokens + 250, 14000);
          const turnOut = tok;
          const turnCost = estimateCost({ ...normalizeSelection({
            platform: e.platformUsed || 'agy', model: e.modelUsed, effort: e.effortUsed
          }), inputTokens: turnIn, outputTokens: turnOut, catalog });
          e.usage = {
            inputTokens: turnIn,
            outputTokens: turnOut,
            totalTokens: turnIn + turnOut,
            costUsd: Number(turnCost.toFixed(6))
          };
          botIn += turnIn;
          botOut += turnOut;
          botCost += turnCost;
        }
        rollingContextTokens += tok;
      }
    }

    bot.usage = {
      turns: botTurns,
      inputTokens: botIn,
      outputTokens: botOut,
      totalTokens: botIn + botOut,
      costUsd: Number(botCost.toFixed(4))
    };

    totalTurns += botTurns;
    totalInputTokens += botIn;
    totalOutputTokens += botOut;
    totalCostUsd += botCost;
  }

  state.studioUsage = {
    totalTurns,
    totalInputTokens,
    totalOutputTokens,
    totalTokens: totalInputTokens + totalOutputTokens,
    totalCostUsd: Number(totalCostUsd.toFixed(4)),
    updatedAtIso: new Date().toISOString()
  };

  try {
    const sorted = [...state.roster].sort(
      (a, b) => ((b.usage && b.usage.totalTokens) || 0) - ((a.usage && a.usage.totalTokens) || 0)
    );
    const rowsMd = sorted
      .map((r) => {
        const u = r.usage || { turns: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 };
        return `| **${r.name}** | ${r.isGroup ? 'Group' : r.title || 'Bot'} | ${u.turns} | ${u.inputTokens.toLocaleString()} | ${u.outputTokens.toLocaleString()} | **${u.totalTokens.toLocaleString()}** | **$${u.costUsd.toFixed(4)}** |`;
      })
      .join('\n');

    const md = `# Grav Bot — Multi-Agent Token & Cost Estimates
**Illustrative estimates exclude provider tools, reasoning and subscription limits. Actual charges may vary.**\n**Updated:** ${new Date().toLocaleString()}
**Total Bot Turns:** ${totalTurns.toLocaleString()} · **Total Input Tokens:** ${totalInputTokens.toLocaleString()} · **Total Output Tokens:** ${totalOutputTokens.toLocaleString()} · **Grand Total Tokens:** ${(totalInputTokens + totalOutputTokens).toLocaleString()} · **Estimated Total Cost:** **$${totalCostUsd.toFixed(4)}**

| Bot / Room | Role | Turns | Input Tokens | Output Tokens | Total Tokens | Est. Cost (USD) |
|---|---|---:|---:|---:|---:|---:|
${rowsMd}
| **STUDIO TOTAL (${state.roster.length} Seats)** | — | **${totalTurns}** | **${totalInputTokens.toLocaleString()}** | **${totalOutputTokens.toLocaleString()}** | **${(totalInputTokens + totalOutputTokens).toLocaleString()}** | **$${totalCostUsd.toFixed(4)}** |
`;
    fs.writeFileSync(path.join(WORKSPACE_DIR, 'TOKEN_COST_LOG.md'), md, 'utf8');
  } catch (e) {}
}

function saveAppState() {
  try {
    recalculateAndWriteTokenCostLedger(appState);
    fs.writeFileSync(STATE_FILE, JSON.stringify(appState, null, 2), 'utf8');
    emitRendererEvent('usage-updated', {
      studioUsage: appState.studioUsage,
      roster: appState.roster
    });
  } catch (e) {
    console.error('Failed to save state:', e);
  }
}

function saveAppSettings() {
  try {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(appSettings, null, 2), 'utf8');
  } catch (e) {
    console.error('Failed to save settings:', e);
  }
}

function emitRendererEvent(type, data) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('gb:event', { type, data });
  }
}

const SKIP_DROP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', '.DS_Store', '.next', 'dist']);
const TEXT_SNIPPET_EXTS = new Set([
  '.md', '.txt', '.js', '.ts', '.jsx', '.tsx', '.py', '.html', '.css',
  '.json', '.yml', '.yaml', '.sh', '.sql', '.log', '.csv', '.xml', '.svg'
]);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);

function resolveVirtualOrWorkspaceFile(relOrAbsPath) {
  const raw = String(relOrAbsPath || '').trim();
  if (!raw || raw.includes('\0')) return { full: '', webRel: '' };
  const dropped = raw.startsWith('@dropped/') || raw.startsWith('@dropped\\');
  const roots = dropped ? [DROPPED_DIR] : [WORKSPACE_DIR, APP_WORKSPACE_DIR, DROPPED_DIR];
  const local = dropped ? raw.slice('@dropped/'.length) : raw;
  for (const root of roots) {
    const full = path.resolve(root, local);
    const relative = path.relative(root, full);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
    if (process.platform === 'win32' && teams.hasReservedWindowsSegment(relative)) continue;
    if (!fs.existsSync(full)) continue;
    const realRoot = fs.realpathSync(root);
    const realFull = fs.realpathSync(full);
    const realRelative = path.relative(realRoot, realFull);
    if (realRelative === '..' || realRelative.startsWith('..' + path.sep) || path.isAbsolute(realRelative)) continue;
    return { full: realFull, webRel: (root === DROPPED_DIR ? '@dropped/' : '') + relative.split(path.sep).join('/') };
  }
  return { full: '', webRel: '' };
}

function copyDroppedSafeSync(src, dest, depth = 0) {
  if (depth > 8 || !fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || SKIP_DROP_DIRS.has(entry.name)) continue;
      const sPath = path.join(src, entry.name);
      const dPath = path.join(dest, entry.name);
      if (entry.isDirectory()) {
        copyDroppedSafeSync(sPath, dPath, depth + 1);
      } else if (entry.isFile()) {
        try {
          const fStat = fs.statSync(sPath);
          if (fStat.size <= 40 * 1024 * 1024) {
            fs.copyFileSync(sPath, dPath);
          }
        } catch (e) {}
      }
    }
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (stat.size <= 40 * 1024 * 1024) {
      fs.copyFileSync(src, dest);
    }
  }
}

function scanDirectoryForDropMeta(rootDir, webRelPrefix) {
  const files = [];
  const images = [];
  const htmlFiles = [];
  const textSnippets = [];
  let totalSize = 0;

  function walk(currDir, subPrefix, depth) {
    if (depth > 7 || !fs.existsSync(currDir)) return;
    let entries = [];
    try {
      entries = fs.readdirSync(currDir, { withFileTypes: true });
    } catch (e) {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || SKIP_DROP_DIRS.has(entry.name)) continue;
      const full = path.join(currDir, entry.name);
      const subPath = subPrefix ? `${subPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, subPath, depth + 1);
      } else if (entry.isFile()) {
        let fStat;
        try {
          fStat = fs.statSync(full);
        } catch (e) {
          continue;
        }
        totalSize += fStat.size;
        const ext = path.extname(entry.name).toLowerCase();
        const relPath = `${webRelPrefix}/${subPath}`;
        const url = previewURL(relPath);
        const isImage = IMAGE_EXTS.has(ext);
        const isHtml = ext === '.html';
        const fileItem = {
          relPath,
          subPath,
          name: entry.name,
          ext,
          size: fStat.size,
          isImage,
          isHtml,
          url
        };
        if (files.length < 150) {
          files.push(fileItem);
        }
        if (isImage && images.length < 8) {
          images.push({
            relPath,
            url,
            alt: subPath
          });
        }
        if (isHtml && htmlFiles.length < 10) {
          htmlFiles.push({
            relPath,
            url,
            name: subPath
          });
        }
        if (TEXT_SNIPPET_EXTS.has(ext) && textSnippets.length < 6 && fStat.size <= 150 * 1024) {
          try {
            const rawText = fs.readFileSync(full, 'utf8');
            textSnippets.push({
              subPath,
              content: rawText.slice(0, 2200)
            });
          } catch (e) {}
        }
      }
    }
  }

  walk(rootDir, '', 0);
  return { files, images, htmlFiles, textSnippets, totalSize, fileCount: files.length };
}

// Reserve distinct working copies even on case-insensitive file systems.
function freshDropName(base) {
  const ext = path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  let name = base;
  while (fs.lstatSync(path.join(DROPPED_DIR, name), {throwIfNoEntry:false}) ||
         droppedItems.some(item => item.relPath.toLowerCase() === ('@dropped/' + name).toLowerCase())) {
    name = stem + '-' + crypto.randomUUID().slice(0, 8) + ext;
  }
  return name;
}

function inspectTargetForDrop(rawTarget, statusTag = '') {
  let cleanPath = String(rawTarget || '').trim();
  if (!cleanPath) return null;
  if (cleanPath.startsWith('file://')) {
    try {
      cleanPath = fileURLToPath(cleanPath);
    } catch (e) {
      return null;
    }
  }
  if (!path.isAbsolute(cleanPath)) {
    const resolved = resolveVirtualOrWorkspaceFile(cleanPath);
    if (resolved.full && fs.existsSync(resolved.full)) {
      cleanPath = resolved.full;
    }
  }
  if (!fs.existsSync(cleanPath)) return null;

  const stat = fs.statSync(cleanPath);
  const baseName = path.basename(cleanPath);
  const hash = crypto.createHash('sha1').update(cleanPath).digest('hex').slice(0, 10);
  const id = `drop-${hash}`;

  let stagedFull = cleanPath;
  let webRel = '';

  const relToWs = path.relative(WORKSPACE_DIR, cleanPath);
  const relToDrop = path.relative(DROPPED_DIR, cleanPath);

  if (teams.isPathInside(WORKSPACE_DIR, cleanPath)) {
    webRel = relToWs.split(path.sep).join('/');
  } else if (teams.isPathInside(DROPPED_DIR, cleanPath)) {
    webRel = `@dropped/${relToDrop.split(path.sep).join('/')}`;
  } else {
    const previous = droppedItems.find(x => x.id === id && x.absPath === cleanPath);
    const stored = previous?.stagedPath;
    const canRefresh = stored && path.dirname(stored) === DROPPED_DIR &&
      previous.relPath === '@dropped/' + path.basename(stored) &&
      !fs.lstatSync(stored, {throwIfNoEntry:false})?.isSymbolicLink();
    const destName = canRefresh ? path.basename(stored) : freshDropName(teams.sanitizeFileName(baseName));
    stagedFull = path.join(DROPPED_DIR, destName);
    copyDroppedSafeSync(cleanPath, stagedFull, 0);
    webRel = `@dropped/${destName}`;
  }

  const existing = droppedItems.find((x) => x.id === id || x.relPath === webRel);
  const resolvedTag = statusTag || (existing && existing.statusTag) || '';

  if (stat.isDirectory()) {
    const meta = scanDirectoryForDropMeta(stagedFull, webRel);
    const item = {
      id,
      name: baseName,
      absPath: cleanPath,
      stagedPath: stagedFull,
      relPath: webRel,
      isDirectory: true,
      statusTag: resolvedTag,
      addedAt: Date.now(),
      fileCount: meta.fileCount,
      size: meta.totalSize,
      files: meta.files,
      images: meta.images,
      htmlFiles: meta.htmlFiles,
      textSnippets: meta.textSnippets
    };
    const idx = droppedItems.findIndex((x) => x.id === id || x.relPath === webRel);
    if (idx >= 0) {
      droppedItems[idx] = item;
    } else {
      droppedItems.unshift(item);
    }
    saveDroppedManifest();
    return item;
  } else {
    const ext = path.extname(baseName).toLowerCase();
    const isImage = IMAGE_EXTS.has(ext);
    const isHtml = ext === '.html';
    const url = previewURL(webRel);
    const textSnippets = [];
    if (TEXT_SNIPPET_EXTS.has(ext) && stat.size <= 150 * 1024) {
      try {
        textSnippets.push({
          subPath: baseName,
          content: fs.readFileSync(stagedFull, 'utf8').slice(0, 3500)
        });
      } catch (e) {}
    }
    const fileEntry = {
      relPath: webRel,
      subPath: baseName,
      name: baseName,
      ext,
      size: stat.size,
      isImage,
      isHtml,
      url
    };
    const item = {
      id,
      name: baseName,
      absPath: cleanPath,
      stagedPath: stagedFull,
      relPath: webRel,
      isDirectory: false,
      statusTag: resolvedTag,
      addedAt: Date.now(),
      fileCount: 1,
      size: stat.size,
      ext,
      isImage,
      isHtml,
      url,
      files: [fileEntry],
      images: isImage ? [{ relPath: webRel, url, alt: baseName }] : [],
      htmlFiles: isHtml ? [{ relPath: webRel, url, name: baseName }] : [],
      textSnippets
    };
    const idx = droppedItems.findIndex((x) => x.id === id || x.relPath === webRel);
    if (idx >= 0) {
      droppedItems[idx] = item;
    } else {
      droppedItems.unshift(item);
    }
    saveDroppedManifest();
    return item;
  }
}

function getWorkspaceFileList(dir = WORKSPACE_DIR, prefix = '', includeDropped = true) {
  const results = [];
  if (fs.existsSync(dir)) {
    const skipDirs = new Set(['__pycache__', 'node_modules', 'venv', '.venv', 'data']);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || skipDirs.has(entry.name)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        results.push(...getWorkspaceFileList(full, rel, false));
      } else {
        const stat = fs.statSync(full);
        const ext = path.extname(entry.name).toLowerCase();
        results.push({
          path: rel,
          ext,
          url: previewURL(rel),
          fileUrl: pathToFileURL(full).href,
          size: stat.size,
          mtimeMs: stat.mtimeMs
        });
      }
    }
  }
  if (includeDropped && fs.existsSync(DROPPED_DIR)) {
    const droppedFiles = getWorkspaceFileList(DROPPED_DIR, '@dropped', false);
    for (const df of droppedFiles) {
      const parentItem = droppedItems.find((item) => df.path === item.relPath || df.path.startsWith(`${item.relPath}/`));
      if (parentItem && parentItem.statusTag) {
        df.statusTag = parentItem.statusTag;
      }
      results.push(df);
    }
  }
  return results;
}

function formatAttachmentsBlockForPrompt(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return '';
  const blocks = attachments.map((att, i) => {
    const statusLabel = att.statusTag === 'working'
      ? ' [✓ WORKING EXAMPLE]'
      : att.statusTag === 'not-working'
        ? ' [✕ NOT WORKING / ISSUE]'
        : '';
    const kindLabel = att.isDirectory ? 'FOLDER' : 'FILE';
    const fileLines = (att.files || []).slice(0, 40).map((f) => `    - ${f.subPath || f.name} (${Math.max(1, Math.round((f.size || 0) / 1024))} KB)`).join('\n');
    const snippetLines = (att.textSnippets || []).slice(0, 5).map((sn) => `  --- File Content: ${sn.subPath} ---\n${sn.content}`).join('\n\n');
    return `${i + 1}. [${kindLabel}] ${att.name}${statusLabel}
  - Original Disk Path: ${att.absPath || att.relPath}
  - Staged Workspace Path: ${att.stagedPath || att.relPath}
  - File Count: ${att.fileCount || 1}
${fileLines ? `  - Files inside:\n${fileLines}\n` : ''}${snippetLines ? `\n${snippetLines}\n` : ''}`;
  });
  return `\n=== ATTACHED FOLDERS & FILES FROM USER ===\nThe user dragged and dropped the following folder(s)/file(s) into this conversation (note any [✓ WORKING EXAMPLE] vs [✕ NOT WORKING / ISSUE] tags):\n\n${blocks.join('\n')}\n`;
}

function buildAgentPrompt(agent, userText, recentEntries, responderAgent = null, currentAttachments = []) {
  const speaker = responderAgent || agent;
  const recentFormatted = recentEntries.slice(-12).map((e) => {
    const role = e.role || (e.kind === 'send-message' ? 'assistant' : 'user');
    const sender = e.fromAgent ? e.fromAgent.name : (e.senderName || (role === 'user' ? 'User' : speaker.name));
    const text = e.content || (e.message && e.message.content) || '';
    if (e.failed || !text || text.startsWith('Could not complete request via Antigravity CLI:') || text.startsWith('⚠️ ')) {
      return '';
    }
    const attNote = Array.isArray(e.attachments) && e.attachments.length > 0
      ? `\n  [Attached: ${e.attachments.map((a) => `${a.isDirectory ? 'Folder' : 'File'} "${a.name}"${a.statusTag ? ` (${a.statusTag.toUpperCase()})` : ''} at ${a.absPath || a.relPath}`).join(', ')}]`
      : '';
    return `[${sender}]: ${text}${attNote}`;
  }).filter(Boolean).join('\n\n');

  const instructions = speaker.systemPrompt || speaker.description || `You are ${speaker.name}, a helpful AI Bot in Grav Bot.`;
  const attachmentSection = formatAttachmentsBlockForPrompt(currentAttachments);

  const isPM = speaker.id === appState.primaryBotId || /\b(pm|project manager)\b/i.test(speaker.title || '');
  const pending = appliedPlans.get(agent.id);
  appliedPlans.delete(agent.id);
  const matches = pending && pending.content === userText.trim() &&
    pending.plan.assignments.every(a => appState.roster.some(b => b.id === a.agentId &&
      b.platform === a.platform && b.model === a.model && b.effort === a.effort));
  const proposed = matches ? pending.plan : isPM ? propose({agentId: agent.id, content: userText}) : null;
  const allocation = proposed?.ok ? proposed.assignments.map(a =>
    `${a.role}: ${a.name} (${a.platform}, ${a.model}, ${a.effort}), est. $${a.estimatedCost.toFixed(6)}. ${a.reason}`
  ).join('\n') : proposed?.reason;
  const guidance = isPM ? `\n=== PM SKILL ===\n${pmSkill}\n${matches ? "User-selected allocation. Stay within this plan." : "Suggested allocation only."} No tasks have been dispatched.\n${allocation}\n` : '';
  return `${instructions}
${guidance}
=== BOT CONTEXT ===
- Bot Name: ${speaker.name}
- Role: ${speaker.title || 'Bot'}
- Platform: Grav Bot using ${speaker.platform}, ${speaker.model} at ${speaker.effort} effort
- Project Workspace: ${WORKSPACE_DIR}
- Dropped / Attached Examples Directory: ${DROPPED_DIR}
- Workspace: keep project writes inside the configured workspace or folders explicitly attached by the user.

${recentFormatted ? `=== RECENT CONVERSATION ===\n${recentFormatted}\n\n` : ''}${attachmentSection}=== MESSAGE FROM USER ===
${userText}

=== REPLY GUIDELINES ===
Reply directly as ${speaker.name}. Distinguish proposed actions from completed ones.
Only mention files and checks you can substantiate. Avoid exposing local paths.
- If you want to present clickable option buttons (a decision widget), include a block at the end:
  \`\`\`widget {"prompt": "Question?", "options": [{"label": "Option A", "value": "opt_a", "style": "primary"}]}\`\`\`
- If you want to hand off a message to another Bot, include:
  \`\`\`route {"toAgentName": "Bot Name", "content": "Message"}\`\`\``;
}

function propose({ agentId, content, budget } = {}) {
  return planTask({ agentId, content, budget, bots: appState.roster, catalog: getCatalog(appSettings) });
}

function applyPlan(request) {
  // Treat the renderer's preview as display data. Revalidate against live members,
  // prices and configuration before changing any saved default.
  const plan = propose(request);
  if (!plan.ok || !plan.withinBudget) return plan;
  const changes = plan.assignments.map(({ agentId, platform, model, effort }) => ({
    bot: appState.roster.find(b => b.id === agentId), selection: { platform, model, effort }
  }));
  if (changes.some(c => !c.bot || !validateSelection(c.selection, appSettings))) {
    return { ok: false, reason: 'Model choices changed. Preview the plan again.' };
  }
  for (const { bot, selection } of changes) Object.assign(bot, selection, { updatedAt: Date.now() });
  appliedPlans.set(request.agentId, { content: request.content.trim(), plan });
  saveAppState();
  emitRendererEvent('roster-updated', appState.roster);
  return { ok: true };
}

function parseRichBlocks(rawText) {
  let cleanText = rawText;
  const widgets = [];
  const routes = [];

  cleanText = cleanText.replace(/```widget\s*([\s\S]*?)```/g, (_m, jsonStr) => {
    try {
      const parsed = JSON.parse(jsonStr.trim());
      if (parsed && parsed.prompt !== 'Question?') {
        widgets.push(parsed);
      }
    } catch (e) {}
    return '';
  });

  cleanText = cleanText.replace(/```route\s*([\s\S]*?)```/g, (_m, jsonStr) => {
    try {
      const parsed = JSON.parse(jsonStr.trim());
      if (typeof parsed?.toAgentName === 'string' && parsed.toAgentName !== 'Bot Name' && typeof parsed.content === 'string' && parsed.content.trim()) {
        routes.push(parsed);
      }
    } catch (e) {}
    return '';
  });

  return { cleanText: cleanText.trim(), widgets, routes };
}

function appendTranscriptEntry(agentId, entry) {
  if (!appState.transcripts[agentId]) {
    appState.transcripts[agentId] = [];
  }
  appState.transcripts[agentId].push(entry);

  const row = appState.roster.find((r) => r.id === agentId);
  if (row) {
    row.updatedAt = entry.timestampMs || Date.now();
    row.lastActivityAt = row.updatedAt;
    const previewText = entry.content || (entry.message && entry.message.content) || '';
    if (previewText) {
      row.lastEntry = {
        kind: 'text',
        text: previewText.slice(0, 180)
      };
    }
  }
  saveAppState();
  emitRendererEvent('transcript-updated', { agentId, entry });
}

async function handleSendMessage(payload) {
  const id = payload.agentId;
  if (busy.has(id)) return { ok: false, error: 'Wait for the current reply before sending again.' };
  busy.add(id);
  try {
    return await sendTurn(payload);
  } finally {
    busy.delete(id);
  }
}

async function sendTurn({ agentId, content, attachments = [], replyTo = null, replyQuote = null, isRoutedTurn = false, isResumedTurn = false, routeDepth = 0 }) {
  const agent = appState.roster.find((r) => r.id === agentId);
  if (!agent) throw new Error('Bot not found');

  const safeAttachments = Array.isArray(attachments) ? attachments : [];
  let effectiveContent = String(content || '').trim();
  if (!effectiveContent && safeAttachments.length > 0) {
    const summaryLabels = safeAttachments.map((a) => {
      const tag = a.statusTag === 'working' ? ' [✓ Working]' : a.statusTag === 'not-working' ? ' [✕ Not Working]' : '';
      return `${a.isDirectory ? '📁' : '📄'} ${a.name}${tag}`;
    });
    effectiveContent = `Please inspect the attached item(s): ${summaryLabels.join(', ')}`;
  }

  if (!isRoutedTurn && !isResumedTurn) {
    const now = Date.now();
    const userEntry = {
      kind: 'message',
      id: `msg-${now}-u`,
      role: 'user',
      content: effectiveContent,
      attachments: safeAttachments.length > 0 ? safeAttachments : undefined,
      replyTo: replyTo || undefined,
      replyQuote: replyQuote || undefined,
      timestampMs: now
    };
    appendTranscriptEntry(agentId, userEntry);
  }

  // Determine responder if Group Room
  let responder = agent;
  if (agent.isGroup && Array.isArray(agent.memberIds) && agent.memberIds.length > 0) {
    const team = agent.memberIds.map(id => appState.roster.find(r => r.id === id && !r.isGroup));
    responder = selectResponder(team, effectiveContent) || agent;
  }

  emitRendererEvent('bot-status', { agentId, responderId: responder.id, state: 'thinking' });

  const history = appState.transcripts[agentId] || [];
  // Snapshot the route so edits while a request runs cannot change its attribution.
  const selection = seatSettings(responder);
  const prior = isRoutedTurn && !effectiveContent.endsWith(history.at(-1)?.content) ? history : history.slice(0, -1);
  const prompt = buildAgentPrompt(agent, effectiveContent, prior, responder, safeAttachments);
  const llmResult = await runProvider({ ...selection, prompt, settings: appSettings, cwd: WORKSPACE_DIR, execFile });

  emitRendererEvent('bot-status', { agentId, responderId: responder.id, state: 'idle' });

  const { cleanText, widgets, routes } = llmResult.ok
    ? parseRichBlocks(llmResult.text)
    : { cleanText: llmResult.text, widgets: [], routes: [] };

  const usedModel = llmResult.usedModel || selection.model;
  const inputTokens = Math.ceil(prompt.length / 4);
  const outputTokens = Math.ceil((llmResult.text || '').length / 4);
  const costUsd = estimateCost({ ...selection, inputTokens, outputTokens, catalog: getCatalog(appSettings) });

  const replyEntry = {
    kind: 'send-message',
    id: `msg-${Date.now()}-a`,
    senderAgentId: responder.id,
    senderName: responder.name,
    modelUsed: usedModel,
    platformUsed: selection.platform,
    effortUsed: selection.effort,
    failed: !llmResult.ok,
    message: {
      type: 'text',
      content: llmResult.ok ? cleanText : `⚠️ ${cleanText}`
    },
    usage: llmResult.ok && {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      costUsd
    },
    timestampMs: Date.now()
  };
  appendTranscriptEntry(agentId, replyEntry);

  for (const w of widgets) {
    appendTranscriptEntry(agentId, {
      kind: 'send-message',
      id: `msg-${Date.now()}-w-${Math.random().toString(36).slice(2, 6)}`,
      senderAgentId: responder.id,
      senderName: responder.name,
      message: {
        type: 'widget',
        widget: w
      },
      timestampMs: Date.now()
    });
  }

  for (const rt of routes.slice(0, 2)) {
    const targetNameLower = (rt.toAgentName || '').toLowerCase().trim();
    const targetSeat = appState.roster.find(
      (r) =>
        r.name.toLowerCase() === targetNameLower ||
        (targetNameLower === 'cursor code crusher relay' && r.name === 'Antigravity Code Crusher Relay')
    );
    if (targetSeat && targetSeat.id !== agentId) {
      appendTranscriptEntry(agentId, {
        kind: 'message',
        id: crypto.randomUUID(),
        role: 'assistant',
        content: rt.content,
        toAgent: { id: targetSeat.id, name: targetSeat.name },
        timestampMs: Date.now()
      });
      appendTranscriptEntry(targetSeat.id, {
        kind: 'message',
        id: crypto.randomUUID(),
        role: 'user',
        content: rt.content,
        fromAgent: { id: responder.id, name: responder.name },
        timestampMs: Date.now()
      });
    }
  }

  return { ok: llmResult.ok, replyEntry };
}

function startLocalDaemon() {
  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }
    const allowedHost = `127.0.0.1:${DAEMON_PORT}`;
    if (req.headers.host !== allowedHost || (req.headers.origin && req.headers.origin !== 'null' && req.headers.origin !== `http://${allowedHost}`)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    let url;
    try { url = new URL(req.url, `http://${allowedHost}`); } catch { res.writeHead(400); return res.end('Bad request'); }
    if (req.method === 'GET' && url.pathname.startsWith('/workspace/')) {
      let rel;
      try { rel = decodeURIComponent(url.pathname.slice('/workspace/'.length)); } catch { res.writeHead(400); return res.end('Bad path'); }
      const { full } = resolveVirtualOrWorkspaceFile(rel);
      if (!full || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('Not found');
      }
      const ext = path.extname(full).toLowerCase();
      const mimeMap = {
        '.html': 'text/html; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.webp': 'image/webp',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.woff2': 'font/woff2',
        '.md': 'text/plain; charset=utf-8'
      };
      res.writeHead(200, { 'Content-Type': mimeMap[ext] || 'application/octet-stream' });
      return res.end(fs.readFileSync(full));
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, app: 'Grav Bot', bots: appState.roster.length }));
    }
    if (req.method === 'POST') {
      res.writeHead(403);
      return res.end('Use the desktop composer.');
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });
  return new Promise((resolve,reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      DAEMON_PORT = server.address().port;
      resolve();
    });
  });
}

function createMainWindow() {
  const savedBounds = (appSettings && appSettings.windowBounds) || {};
  let width = Math.max(900, Number(savedBounds.width) || 1320);
  let height = Math.max(600, Number(savedBounds.height) || 840);
  let x = typeof savedBounds.x === 'number' ? savedBounds.x : undefined;
  let y = typeof savedBounds.y === 'number' ? savedBounds.y : undefined;

  if (x !== undefined && y !== undefined) {
    try {
      const displays = screen.getAllDisplays();
      const onAnyDisplay = displays.some((d) => {
        const b = d.bounds;
        return x >= b.x - 100 && x < b.x + b.width - 100 && y >= b.y - 50 && y < b.y + b.height - 50;
      });
      if (!onAnyDisplay) {
        x = undefined;
        y = undefined;
      }
    } catch (e) {}
  }

  const isMac = process.platform === 'darwin';
  const windowIcon = !isMac ? path.join(__dirname, 'renderer', 'gravbot-icon.png') : '';

  mainWindow = new BrowserWindow({
    show: process.env.GRAV_BOT_SMOKE_TEST !== '1',
    x,
    y,
    width,
    height,
    minWidth: 900,
    minHeight: 600,
    title: 'Grav Bot · ' + team.name,
    backgroundColor: '#141414',
    ...(isMac
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 } }
      : { autoHideMenuBar: true, ...(windowIcon && fs.existsSync(windowIcon) ? { icon: windowIcon } : {}) }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  if (savedBounds.isMaximized) {
    mainWindow.maximize();
  }

  let boundsSaveTimer = null;
  const persistWindowBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
    boundsSaveTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const isMaximized = mainWindow.isMaximized();
      const b = isMaximized ? (appSettings.windowBounds || mainWindow.getBounds()) : mainWindow.getBounds();
      appSettings.windowBounds = {
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
        isMaximized
      };
      saveAppSettings();
    }, 300);
  };

  mainWindow.on('resize', persistWindowBounds);
  mainWindow.on('move', persistWindowBounds);

  // Prevent Electron from navigating away when folders or files are dragged and dropped onto the window
  const appEntryUrl = pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).href;
  mainWindow.webContents.on('will-navigate', (event, navUrl) => {
    const same = process.platform === 'win32'
      ? navUrl.toLowerCase() === appEntryUrl.toLowerCase()
      : navUrl === appEntryUrl;
    if (!same) {
      event.preventDefault();
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  const iconPath = ['gravbot-icon.png', 'gravbot-icon.svg']
    .map((name) => path.join(__dirname, 'renderer', name))
    .find((candidate) => fs.existsSync(candidate));
  if (process.platform === 'darwin' && app.dock && iconPath) {
    try {
      const img = nativeImage.createFromBuffer(fs.readFileSync(iconPath));
      if (img && !img.isEmpty()) app.dock.setIcon(img);
    } catch (e) {}
  }

  await startLocalDaemon();
  ensureDirectoriesAndState();
  ipcMain.handle('gb:list-teams', () => team.list());
  ipcMain.handle('gb:open-team', (_event, request) => teams.launch(app,team,request));
  ipcMain.handle('gb:open-board', async () => {
    const location = path.join(__dirname, 'Team Board.html');
    if (!fs.lstatSync(location, {throwIfNoEntry:false})?.isFile()) return 'The board is missing. Open the standalone Team Board.html from this release.';
    return shell.openPath(location);
  });
  ipcMain.handle('gb:get-provider-catalog', async () => getCatalog(appSettings));
  ipcMain.handle('gb:plan-task', async (_e, request) => propose(request));
  ipcMain.handle('gb:apply-plan', async (_e, request) => applyPlan(request));

  ipcMain.handle('gb:get-initial-state', async () => {
    return {
      platform: process.platform,
      appState,
      appSettings,
      team: {name:team.name,id:team.id,templates:teams.templates,packaged:app.isPackaged},
      previewBase: 'http://127.0.0.1:' + DAEMON_PORT + '/workspace/',
      workspaceDir: WORKSPACE_DIR,
      droppedDir: DROPPED_DIR,
      droppedItems,
      workspaceFiles: getWorkspaceFileList()
    };
  });

  ipcMain.handle('gb:send-message', async (_e, payload) => {
    return handleSendMessage(payload);
  });

  ipcMain.handle('gb:toggle-reaction', async (_e, { agentId, entryId, emoji }) => {
    const entries = appState.transcripts[agentId] || [];
    const target = entries.find((e) => e.id === entryId);
    if (!target || !emoji) return { ok: false };
    if (!Array.isArray(target.reactions)) {
      target.reactions = [];
    }
    const existingIdx = target.reactions.findIndex((r) => r.emoji === emoji && (r.by === 'me' || r.by === 'user'));
    if (existingIdx >= 0) {
      target.reactions.splice(existingIdx, 1);
    } else {
      target.reactions.push({ emoji, by: 'me' });
    }
    if (target.reactions.length === 0) {
      delete target.reactions;
    }
    saveAppState();
    return { ok: true, reactions: target.reactions || [] };
  });

  ipcMain.handle('gb:respond-widget', async (_e, { agentId, entryId, value, label }) => {
    const entries = appState.transcripts[agentId] || [];
    const target = entries.find((e) => e.id === entryId);
    if (target) {
      target.respondedValue = value;
      saveAppState();
    }
    return handleSendMessage({
      agentId,
      content: label || value
    });
  });

  ipcMain.handle('gb:create-bot', async (_e, payload) => {
    const id = crypto.randomUUID();
    const isGroup = Boolean(payload.isGroup);
    const selection = seatSettings(payload);
    if (!validateSelection(selection, appSettings)) return { ok: false, error: 'Invalid model or effort for this platform.' };
    const newBot = {
      ...selection,
      id,
      name: (payload.name || (isGroup ? 'New Group' : 'New Bot')).trim(),
      title: (payload.title || (isGroup ? 'Group' : 'Bot')).trim(),
      description: (payload.description || '').trim(),
      systemPrompt: (payload.systemPrompt || '').trim(),
      avatarShape: payload.avatarShape || 'blob',
      avatarColor: payload.avatarColor || 'blue',
      isPrimary: false,
      isPinned: Boolean(payload.isPinned),
      isGroup,
      memberIds: Array.isArray(payload.memberIds) ? payload.memberIds : [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      lastActivityAt: Date.now(),
      lastEntry: {
        kind: 'text',
        text: payload.description || (isGroup ? 'Group conversation' : 'No messages yet')
      }
    };
    appState.roster.push(newBot);
    appState.transcripts[id] = [];
    saveAppState();
    emitRendererEvent('roster-updated', appState.roster);
    return { ok: true, bot: newBot };
  });

  ipcMain.handle('gb:update-bot', async (_e, { id, patch }) => {
    const bot = appState.roster.find((r) => r.id === id);
    if (!bot) return { ok: false, error: 'Bot not found' };
    const fields = ['name','title','description','systemPrompt','avatarShape','avatarColor','isPinned','memberIds','platform','model','effort'];
    if (!patch || Object.entries(patch).some(([key, value]) => !fields.includes(key) ||
        (key === 'isPinned' ? typeof value !== 'boolean' : key === 'memberIds'
          ? !Array.isArray(value) || value.some(mid => typeof mid !== 'string')
          : typeof value !== 'string'))) {
      return { ok: false, error: 'Invalid bot settings.' };
    }
    const updated = { ...bot, ...patch };
    const changed = ['platform', 'model', 'effort'].some(key => updated[key] !== bot[key]);
    if (changed && !validateSelection(updated, appSettings)) {
      return { ok: false, error: 'Choose a supported platform, model and effort.' };
    }
    appliedPlans.clear();
    Object.assign(bot, patch, normalizeSelection(updated), { updatedAt: Date.now() });
    saveAppState();
    emitRendererEvent('roster-updated', appState.roster);
    return { ok: true, bot };
  });

  ipcMain.handle('gb:delete-bot', async (_e, id) => {
    if (id === appState.primaryBotId) {
      return { ok: false, error: 'Cannot delete the Primary Bot.' };
    }
    appliedPlans.clear();
    appState.roster = appState.roster.filter((r) => r.id !== id);
    delete appState.transcripts[id];
    saveAppState();
    emitRendererEvent('roster-updated', appState.roster);
    return { ok: true };
  });

  ipcMain.handle('gb:clear-transcript', async (_e, id) => {
    appState.transcripts[id] = [];
    const bot = appState.roster.find((r) => r.id === id);
    if (bot) {
      bot.lastEntry = { kind: 'text', text: 'No messages yet' };
    }
    saveAppState();
    emitRendererEvent('roster-updated', appState.roster);
    return { ok: true };
  });

  ipcMain.handle('gb:set-primary-bot', async (_e, id) => {
    appliedPlans.clear();
    appState.primaryBotId = id;
    for (const r of appState.roster) {
      r.isPrimary = r.id === id;
      if (r.id === id) r.isPinned = true;
    }
    saveAppState();
    emitRendererEvent('roster-updated', appState.roster);
    return { ok: true, primaryBotId: id };
  });

  ipcMain.handle('gb:reset-studio-mode', async (_e, mode) => {
    appliedPlans.clear();
    if (mode === 'fresh') {
      appState = getFreshDefaultState();
      sanitizeLoadedState(appState);
    } else {
      appState = loadBundledCharactersSeed();
    }
    saveAppState();
    emitRendererEvent('state-reset', appState);
    return { ok: true, appState };
  });

  ipcMain.handle('gb:read-workspace-file', async (_e, relPath) => {
    const { full, webRel } = resolveVirtualOrWorkspaceFile(relPath);
    if (!full || !fs.existsSync(full)) return { ok: false, error: 'File not found' };
    if (fs.statSync(full).isDirectory()) {
      const meta = scanDirectoryForDropMeta(full, webRel);
      const listing = meta.files.map((f) => `${f.subPath} (${Math.max(1, Math.round(f.size / 1024))} KB)`).join('\n');
      return {
        ok: true,
        path: webRel,
        ext: 'folder',
        isDirectory: true,
        isImage: false,
        isHtml: false,
        url: '',
        fileUrl: pathToFileURL(full).href,
        content: `Folder: ${webRel}\nTotal files: ${meta.fileCount}\n\n${listing}`
      };
    }
    const ext = path.extname(full).toLowerCase();
    const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext);
    const isHtml = ext === '.html';
    const url = previewURL(webRel);
    const fileUrl = pathToFileURL(full).href;
    let content = '';
    if (!isImage || ext === '.svg') {
      try {
        content = fs.readFileSync(full, 'utf8');
      } catch (e) {}
    }
    return { ok: true, path: webRel, ext, isImage, isHtml, url, fileUrl, content };
  });

  ipcMain.handle('gb:reveal-workspace-file', async (_e, { relPath, mode }) => {
    const { full, webRel } = resolveVirtualOrWorkspaceFile(relPath || '');
    if (!full || !fs.existsSync(full)) return { ok: false };
    if (mode === 'browser') {
      await shell.openExternal(previewURL(webRel));
    } else {
      shell.showItemInFolder(full);
    }
    return { ok: true };
  });

  ipcMain.handle('gb:list-workspace-files', async () => {
    return getWorkspaceFileList();
  });

  ipcMain.handle('gb:ingest-dropped-paths', async (_e, { paths = [], statusTag = '' } = {}) => {
    const ingested = [];
    for (const rawPath of paths) {
      try {
        const item = inspectTargetForDrop(rawPath, statusTag);
        if (item) ingested.push(item);
      } catch (err) {
        console.error('Failed to ingest dropped path:', rawPath, err);
      }
    }
    const workspaceFiles = getWorkspaceFileList();
    emitRendererEvent('workspace-files-updated', { droppedItems, workspaceFiles });
    return { ok: true, items: ingested, droppedItems, workspaceFiles };
  });

  ipcMain.handle('gb:ingest-dropped-entries', async (_e, { entries = [], statusTag = '' } = {}) => {
    const roots = new Map();
    const stagedRoots = new Set();
    for (const ent of entries) {
      if (!ent || !ent.relPath) continue;
      const safeRel = teams.sanitizeDroppedRelPath(ent.relPath);
      if (!safeRel) continue;
      const segments = safeRel.split('/');
      const sourceRoot = segments[0];
      if (!roots.has(sourceRoot) || (segments.length === 1 && !ent.isDirectory)) {
        roots.set(sourceRoot, freshDropName(sourceRoot));
      }
      segments[0] = roots.get(sourceRoot);
      stagedRoots.add(segments[0]);
      const targetFull = path.resolve(DROPPED_DIR, ...segments);
      if (!teams.isPathInside(DROPPED_DIR, targetFull)) continue;
      if (ent.isDirectory) {
        fs.mkdirSync(targetFull, { recursive: true });
      } else if (typeof ent.base64 === 'string') {
        fs.mkdirSync(path.dirname(targetFull), { recursive: true });
        fs.writeFileSync(targetFull, Buffer.from(ent.base64, 'base64'));
      }
    }
    const ingested = [];
    for (const rootName of stagedRoots) {
      const fullRoot = path.join(DROPPED_DIR, rootName);
      if (fs.existsSync(fullRoot)) {
        const item = inspectTargetForDrop(fullRoot, statusTag);
        if (item) ingested.push(item);
      }
    }
    const workspaceFiles = getWorkspaceFileList();
    emitRendererEvent('workspace-files-updated', { droppedItems, workspaceFiles });
    return { ok: true, items: ingested, droppedItems, workspaceFiles };
  });

  ipcMain.handle('gb:pick-files-or-folders', async (_e, { statusTag = '' } = {}) => {
    let properties = ['openFile', 'openDirectory', 'multiSelections', 'createDirectory'];
    if (process.platform === 'win32') {
      // A combined Windows picker silently prevents the selection of individual files.
      const { response } = await dialog.showMessageBox(mainWindow, {
        message: 'What would you like to attach?',
        buttons: ['Files', 'Folders', 'Cancel'], defaultId: 0, cancelId: 2
      });
      if (response !== 0 && response !== 1) return { ok: false, canceled: true };
      properties = [response === 0 ? 'openFile' : 'openDirectory', 'multiSelections'];
    }
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose attachments for Grav Bot',
      buttonLabel: 'Attach to Grav Bot',
      properties
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    const ingested = [];
    for (const p of res.filePaths) {
      const item = inspectTargetForDrop(p, statusTag);
      if (item) ingested.push(item);
    }
    const workspaceFiles = getWorkspaceFileList();
    emitRendererEvent('workspace-files-updated', { droppedItems, workspaceFiles });
    return { ok: true, items: ingested, droppedItems, workspaceFiles };
  });

  ipcMain.handle('gb:set-dropped-item-tag', async (_e, { id, relPath, statusTag = '' }) => {
    const target = droppedItems.find((x) => (id && x.id === id) || (relPath && x.relPath === relPath));
    if (target) {
      target.statusTag = statusTag;
      saveDroppedManifest();
    }
    const workspaceFiles = getWorkspaceFileList();
    emitRendererEvent('workspace-files-updated', { droppedItems, workspaceFiles });
    return { ok: true, item: target, droppedItems, workspaceFiles };
  });

  ipcMain.handle('gb:remove-dropped-item', async (_e, { id, relPath }) => {
    const idx = droppedItems.findIndex((x) => (id && x.id === id) || (relPath && x.relPath === relPath));
    if (idx >= 0) {
      const removed = droppedItems[idx];
      droppedItems.splice(idx, 1);
      saveDroppedManifest();
      if (removed.stagedPath && teams.isPathInside(DROPPED_DIR, removed.stagedPath) &&
          path.resolve(removed.stagedPath) !== path.resolve(DROPPED_DIR) && fs.existsSync(removed.stagedPath)) {
        try {
          fs.rmSync(removed.stagedPath, { recursive: true, force: true });
        } catch (e) {}
      }
    }
    const workspaceFiles = getWorkspaceFileList();
    emitRendererEvent('workspace-files-updated', { droppedItems, workspaceFiles });
    return { ok: true, droppedItems, workspaceFiles };
  });

  ipcMain.handle('gb:update-settings', async (_e, patch) => {
    if (localLab && (patch.skipPermissions || patch.agyPath)) return {ok:false,error:'The Local Lab only uses Ollama.'};
    const allowed = ['agyPath','effort','skipPermissions','uiState','soundEffects'];
    if (Object.keys(patch).some(key => !allowed.includes(key))) return { ok: false, error: 'Unknown setting.' };
    appSettings = { ...appSettings, ...patch };
    saveAppSettings();
    return { ok: true, appSettings };
  });

  ipcMain.handle('gb:start-native-dictation', async () => {
    if (process.platform !== 'darwin') {
      return {
        ok: false,
        error: process.platform === 'win32'
          ? 'Press Win+H to use Windows Voice Typing in the message box.'
          : 'Use your system dictation shortcut in the message box.'
      };
    }
    try {
      Menu.sendActionToFirstResponder('startDictation:');
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  // Private language-server credential discovery is excluded from the public preview.
  const voiceHint = process.platform === 'win32'
    ? 'Press Win+H for Windows Voice Typing in this preview.'
    : 'Use macOS Dictation for voice input in this preview.';
  for (const channel of ['gb:voice-stream-start', 'gb:voice-stream-chunk', 'gb:voice-stream-stop', 'gb:transcribe-audio']) {
    ipcMain.handle(channel, async () => ({ ok: false, error: voiceHint }));
  }

  ipcMain.handle('gb:open-external-path', async (_e, targetPath) => {
    if (typeof targetPath !== 'string' || !targetPath.trim()) return { ok: false };
    if (targetPath.startsWith('http://') || targetPath.startsWith('https://')) {
      await shell.openExternal(targetPath);
    } else {
      await shell.showItemInFolder(targetPath);
    }
    return { ok: true };
  });
  createMainWindow();
}).catch(error=>{
  console.error(error);
  if (process.env.GRAV_BOT_SMOKE_TEST !== '1') dialog.showErrorBox('Cannot open team', error.message);
  app.exit(1);
});

app.on('window-all-closed', () => {
  app.quit();  // Close the team process and its preview server when its last window closes.
});

app.on('activate', () => {
  if (appState && BrowserWindow.getAllWindows().length === 0) createMainWindow();
});
