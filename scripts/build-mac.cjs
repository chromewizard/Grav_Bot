'use strict';
// Apple silicon preview. Rebuild with npm run build:mac after npm ci.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const source = path.resolve(__dirname, '..');
const electron = path.dirname(path.dirname(path.dirname(path.dirname(require('electron')))));
const name = 'Grav Bot Teams';
const identifier = 'com.chromewizard.gravbot.teams.local';
const dist = path.join(source,'dist');
fs.mkdirSync(dist,{recursive:true});
const output = path.join(dist, name + '.app');
const pkg = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
const runtimeFiles = [
  'main.js', 'teams.js', 'renderer/teams.mjs', 'preload.js', 'providers.js', 'planner.js',
  'renderer/index.html', 'renderer/styles.css', 'renderer/app.js', 'renderer/team-controls.mjs',
  'renderer/avatar-engine.mjs', 'renderer/gravbot-icon.svg', 'renderer/gravbot-icon.png',
  'seed/grav_bot_characters.json', 'Team Board.html'
];
const command = (bin, args, opts = {}) =>
  execFileSync('/usr/bin/' + bin, args, {encoding:'utf8', ...opts}).trim();
const readPlist = (file, key) => command('plutil', ['-extract', key, 'raw', file]);
const writePlist = (file, entries) => {
  for (const [key, value] of Object.entries(entries)) command('plutil', ['-replace', key, '-string', value, file]);
  command('plutil', ['-lint', file]);
};
const sign = target => command('codesign', ['--force', '--sign', '-', '--timestamp=none', target]);
const verify = target => command('codesign', ['--verify', '--strict', '--deep', '--verbose', target]);
const children = parent => fs.readdirSync(parent).map(file => path.join(parent,file));
const walk = parent => children(parent).flatMap(f => fs.lstatSync(f).isDirectory() ? walk(f) : [f]);

assert.equal(process.platform, 'darwin');
assert.equal(pkg.main, 'main.js');
assert.equal(pkg.devDependencies.electron, fs.readFileSync(path.join(electron, 'version'), 'utf8').trim());
assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-preview\.\d+)?$/);
assert.equal(command('lipo', ['-archs', path.join(electron, 'Electron.app/Contents/MacOS/Electron')]), 'arm64');
if (fs.existsSync(output)) {
  assert(!fs.lstatSync(output).isSymbolicLink());
  assert.equal(readPlist(path.join(output, 'Contents/Info.plist'), 'CFBundleIdentifier'), identifier);
  verify(output);
}
const temp = fs.mkdtempSync(path.join(dist, 'stage-'));
const bundle = path.join(temp, name + '.app');
const contents = path.join(bundle, 'Contents');
const resources = path.join(contents, 'Resources');
const app = path.join(resources, 'app');
const frameworks = path.join(contents, 'Frameworks');
const plist = path.join(contents, 'Info.plist');
const shortVersion = pkg.version.split('-')[0];
const buildVersion = pkg.version.split('-preview.')[1] || '1';
const old = path.join(temp, 'previous.app');

function build() {
  command('ditto', ['--norsrc','--noextattr','--noacl', path.join(electron, 'Electron.app'), bundle]);
  fs.renameSync(path.join(resources, 'default_app.asar'), path.join(temp, 'default_app.asar'));
  fs.renameSync(path.join(resources, 'electron.icns'), path.join(temp, 'electron.icns'));
  fs.renameSync(path.join(contents, 'MacOS/Electron'), path.join(contents, 'MacOS', name));
  for (const key of ['ElectronAsarIntegrity','NSAudioCaptureUsageDescription','NSCameraUsageDescription',
    'NSBluetoothAlwaysUsageDescription','NSBluetoothPeripheralUsageDescription']) {
    command('plutil', ['-remove', key, plist]);
  }
  writePlist(plist, {
    CFBundleDisplayName:name, CFBundleExecutable:name, CFBundleName:name,
    CFBundleIconFile:'GravBot.icns', CFBundleIdentifier:identifier,
    CFBundleShortVersionString:shortVersion, CFBundleVersion:buildVersion,
    NSMicrophoneUsageDescription:'Use macOS dictation when you select the microphone in the composer.'
  });

  for (const f of runtimeFiles) {
    const original = path.join(source, f);
    const copy = path.join(app, f);
    assert.equal(fs.realpathSync(original), original);
    assert(fs.statSync(original).isFile());
    const bytes = fs.readFileSync(original);
    if (!f.endsWith('.png')) {
      assert.doesNotMatch(bytes.toString('utf8'), /\/Users\/[A-Za-z0-9_-]+\/|sk-[\w-]{24,}|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----|ghp_\w{28,}/);
    }
    fs.mkdirSync(path.dirname(copy), {recursive:true});
    fs.writeFileSync(copy, bytes);
  }
  const { name: packageName, productName, version, main, description } = pkg;
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({name:packageName, productName, version, main, description},null,2)+'\n');
  for (const license of ['LICENSE','LICENSES.chromium.html']) {
    fs.writeFileSync(path.join(resources, license), fs.readFileSync(path.join(electron,license)));
  }
  // Convert the existing app artwork to Finder's native icon container.
  const iconset = path.join(temp,'GravBot.iconset');
  fs.mkdirSync(iconset);
  for (const size of [16,32,128,256,512]) {
    for (const scale of [1,2]) {
      const pixels = String(size*scale);
      const target = path.join(iconset, 'icon_'+size+'x'+size+(scale===2?'@2x':'')+'.png');
      command('sips',['-z',pixels,pixels,path.join(app,'renderer/gravbot-icon.png'),'--out',target]);
    }
  }
  function chunk(kind, data) {
    const header = Buffer.alloc(8);
    header.write(kind, 0, 'ascii');
    header.writeUInt32BE(data.length+8,4);
    return Buffer.concat([header,data]);
  }
  const icons = ['icp4','ic11','icp5','ic12','ic07','ic13','ic08','ic14','ic09','ic10'].map((kind, i) => {
    const n = [16,32,128,256,512][Math.floor(i/2)];
    const png = fs.readFileSync(path.join(iconset,'icon_'+n+'x'+n+(i%2?'@2x':'')+'.png'));
    assert.equal(png.readUInt32BE(16), n * ((i%2)+1));
    return chunk(kind,png);
  });
  const icon = path.join(resources,'GravBot.icns');
  fs.writeFileSync(icon,chunk('icns',Buffer.concat(icons)));
  assert.match(command('sips',['-g','format',icon]),/format: icns/);

  // Rename each helper to match the parent executable, then sign from the inside out.
  for (const folder of children(frameworks).filter(f => f.endsWith('.app'))) {
    const before = path.basename(folder, '.app');
    assert(before.startsWith('Electron Helper'));
    const after = before.replace(/^Electron/, name);
    const suffix = before.match(/\((\w+)\)/)?.[1].toLowerCase();
    const helperID = identifier + '.helper' + (suffix ? '.' + suffix : '');
    const mac = path.join(folder,'Contents/MacOS');
    fs.renameSync(path.join(mac,before), path.join(mac,after));
    writePlist(path.join(folder,'Contents/Info.plist'), {
      CFBundleDisplayName: after, CFBundleName: after, CFBundleExecutable: after,
      CFBundleIdentifier: helperID, CFBundleShortVersionString: shortVersion, CFBundleVersion: buildVersion
    });
    fs.renameSync(folder,path.join(frameworks,after+'.app'));
  }
  for (const framework of children(frameworks).filter(f => f.endsWith('.framework'))) {
    for (const file of walk(framework)) {
      if (fs.lstatSync(file).isSymbolicLink()) continue;
      if (file.endsWith('.dylib') || ['ShipIt','app_shim_loader','chrome_crashpad_handler'].includes(path.basename(file))) sign(file);
    }
    sign(framework);
  }
  for (const helper of children(frameworks).filter(f => f.endsWith('.app'))) sign(helper);
  sign(bundle);
  verify(bundle);
  const contentsList = walk(app).map(f => path.relative(app,f)).sort();
  assert.deepEqual(contentsList, [...runtimeFiles, 'package.json'].sort());
  for (const f of runtimeFiles) assert(fs.readFileSync(path.join(source,f)).equals(fs.readFileSync(path.join(app,f))), f+' changed, rebuild');
  for (const f of walk(bundle)) {
    if (fs.lstatSync(f).isSymbolicLink()) assert(fs.realpathSync(f).startsWith(bundle + path.sep));
  }
  assert.equal(readPlist(plist,'CFBundleIdentifier'),identifier);
  assert(!fs.existsSync(path.join(resources,'default_app.asar')));
  if (fs.existsSync(output)) fs.renameSync(output, old);
  try {
    fs.renameSync(bundle, output);
    verify(output);
  } catch (err) {
    if (fs.existsSync(output)) fs.renameSync(output,bundle);
    if (fs.existsSync(old)) fs.renameSync(old, output);
    throw err;
  }
  console.log('Verified '+pkg.version+' for arm64, Electron '+pkg.devDependencies.electron+'\n'+output);
  console.log(contentsList.join('\n'));
}
try { build(); }
finally {
  // Clean only the private staging folder. Preserve a previous app on unexpected failures.
  if (!fs.existsSync(old) || fs.existsSync(output)) fs.rmSync(temp, {recursive:true, force:true});
}
