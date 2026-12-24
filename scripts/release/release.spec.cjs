'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { create, verify, routeCacheData } = require('./manifest.cjs');
const { makeInfo, checkInfo } = require('./artifact.cjs');
const { apiOf, checkNew, checkDump, fingerprint, switchCore, serialSwitchCore, checkCapacity, memAvailableKiB, releaseStateOk, retry, MEM_FLOOR_KIB, commitCore, rollbackCore, API, API_BASE, RELEASE_BASE, SAFE, OLD_FP } = require('./switch.cjs');
const SHA = '1234567' + 'a'.repeat(33);
test('artifact source commit, build run, manifest and archive bytes must all match', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lw-web-artifact-'));
  try {
    const archive = path.join(root, 'archive.tgz'); fs.writeFileSync(archive, 'compiled-build-once');
    const info = makeInfo(SHA, '123', 'a'.repeat(64), archive);
    assert.equal(checkInfo(info, SHA, '123', 'a'.repeat(64), archive), info.archiveSha256);
    for (const key of ['commit','runId','manifestSha256','archiveSha256']) {
      assert.throws(() => checkInfo({ ...info, [key]: 'tampered' }, SHA, '123', 'a'.repeat(64), archive));
    }
    assert.throws(() => checkInfo({ ...info, extra: 'PRIVATE_SENTINEL' }, SHA, '123', 'a'.repeat(64), archive));
    fs.writeFileSync(archive, 'different-build'); assert.throws(() => checkInfo(info, SHA, '123', 'a'.repeat(64), archive));
  } finally { fs.rmSync(root, { recursive: true }); }
});
const api = () => ({ name: API, pid: 100, pm2_env: { status: 'online', autorestart: true,
  pm_exec_path: API_BASE + '/releases/80e8a9b/dist/main.js', pm_cwd: API_BASE, env: { ...SAFE } } });
const front = () => ({ name: 'labwise-web-1234567', pid: 101, pm2_env: { status: 'online', autorestart: true,
  pm_exec_path: RELEASE_BASE + '/1234567/dist/server.js', pm_cwd: RELEASE_BASE + '/1234567/dist',
  env: { NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: '3001' } } });
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lw-web-manifest-'));
  for (const file of ['dist/server.js', 'dist/.next/BUILD_ID', 'dist/.next/static/app.js', 'dist/public/logo.svg', 'scripts/release/manifest.cjs', 'scripts/release/switch.cjs']) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), 'fixture-' + file);
  }
  return fs.realpathSync(root);
}
test('manifest verifies hidden assets, package data and exact file count', () => {
  const root = fixture();
  try { const hash = create(root); assert.equal(verify(root, hash), 6); }
  finally { fs.rmSync(root, { recursive: true }); }
});
test('streaming file hashes use exact bytes including the final partial chunk', () => {
  const root = fixture(), file = path.join(root, 'dist/server.js');
  try {
    fs.writeFileSync(file, 'abc'); create(root);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'))).files['dist/server.js'],
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    fs.unlinkSync(path.join(root, 'manifest.json'));
    const bytes = Buffer.alloc(131_073, 65); fs.writeFileSync(file, bytes); const hash = create(root);
    bytes[bytes.length - 1] = 66; fs.writeFileSync(file, bytes); assert.throws(() => verify(root, hash));
  } finally { fs.rmSync(root, { recursive: true }); }
});
for (const kind of ['changed', 'added', 'missing', 'manifest', 'env', 'prototype']) test('manifest rejects ' + kind, () => {
  const root = fixture();
  try {
    const hash = create(root);
    if (kind === 'changed') fs.writeFileSync(path.join(root, 'dist/server.js'), 'tampered');
    if (kind === 'added') fs.writeFileSync(path.join(root, 'dist/extra.js'), 'tampered');
    if (kind === 'missing') fs.unlinkSync(path.join(root, 'dist/server.js'));
    if (kind === 'manifest') fs.appendFileSync(path.join(root, 'manifest.json'), ' ');
    if (kind === 'env') fs.writeFileSync(path.join(root, 'dist/.env'), 'SECRET_SENTINEL');
    if (kind === 'prototype') fs.writeFileSync(path.join(root, '__proto__'), 'untracked');
    assert.throws(() => verify(root, hash));
  } finally { fs.rmSync(root, { recursive: true }); }
});
test('manifest rejects nested junctions without following them', () => {
  const root = fixture(), outside = fixture();
  try {
    fs.symlinkSync(outside, path.join(root, 'dist', 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => create(root));
  } finally { fs.rmSync(root, { recursive: true }); fs.rmSync(outside, { recursive: true }); }
});
test('runtime permits Next ISR/cache updates but still rejects changed executable files', () => {
  const root = fixture();
  try {
    const html = path.join(root, 'dist/.next/server/app/index.html');
    fs.mkdirSync(path.dirname(html), { recursive: true }); fs.writeFileSync(html, 'prerender');
    const hash = create(root); fs.writeFileSync(html, 'regenerated');
    const cache = path.join(root, 'dist/.next/cache/fetch-cache/key');
    fs.mkdirSync(path.dirname(cache), { recursive: true }); fs.writeFileSync(cache, 'data');
    assert.throws(() => verify(root, hash)); assert.equal(verify(root, hash, true), 6);
    fs.writeFileSync(path.join(root, 'dist/server.js'), 'tampered'); assert.throws(() => verify(root, hash, true));
  } finally { fs.rmSync(root, { recursive: true }); }
});
test('runtime does not permit executable additions outside cache paths', () => {
  const root = fixture();
  try {
    const hash = create(root); fs.writeFileSync(path.join(root, 'dist/.next/extra.js'), 'tampered');
    assert.throws(() => verify(root, hash, true));
  } finally { fs.rmSync(root, { recursive: true }); }
});
test('backend identity and actual PID are preserved', () => {
  assert.equal(apiOf([api()], 100).pid, 100);
  assert.throws(() => apiOf([api()], 999));
  assert.throws(() => apiOf([api(), api()]));
});
for (const key of Object.keys(SAFE)) test('backend safe flag enforced: ' + key, () => {
  const row = api(); row.pm2_env.env[key] = 'WRONG'; assert.throws(() => apiOf([row]));
});
for (const field of ['script', 'cwd', 'env', 'autorestart', 'status']) test('new app rejects wrong ' + field, () => {
  const row = front();
  if (field === 'script') row.pm2_env.pm_exec_path = '/unexpected';
  if (field === 'cwd') row.pm2_env.pm_cwd = '/unexpected';
  if (field === 'env') row.pm2_env.env.PORT = '3000';
  if (field === 'autorestart') row.pm2_env.autorestart = false;
  if (field === 'status') row.pm2_env.status = 'stopped';
  assert.throws(() => checkNew(row, SHA, true));
});
test('two-entry dump exact roles/env and autorestart checked', () => {
  checkDump([api(), front()], SHA, true);
  assert.throws(() => checkDump([api(), front(), front()], SHA, true));
  const row = api(); row.pm2_env.env.DB_SYNCHRONIZE = 'true';
  assert.throws(() => checkDump([row, front()], SHA, true));
  assert.throws(() => checkDump([api(), front()], SHA, false));
});
test('existing frontend dump fingerprint is accepted and unexpected path refused', () => {
  const previous = { name: 'labwise-web-ab955f0', pm_exec_path: '/home/ec2-user/labwise-frontend-releases/ab955f0/dist/server.js',
    pm_cwd: '/home/ec2-user/labwise-frontend-releases/ab955f0/dist' };
  checkDump([api(), previous], SHA, false);
  previous.pm_cwd = '/unexpected'; assert.throws(() => checkDump([api(), previous], SHA, false));
});
function ops(failing) {
  const calls = [], proxy = {};
  for (const method of ['preflight','probe','capacity','backup','stopOld','startNew','checkNew','restoreOld','checkOld','dumpUnchanged','stage','backupValid','deleteOld','saveAndVerify']) {
    proxy[method] = async (...args) => { calls.push([method, ...args]); if (failing.includes(method)) throw new Error('PRIVATE_ERROR_SENTINEL'); };
  }
  return { calls, proxy };
}
test('switch probes and backs up before stopping; never saves', async () => {
  const { calls, proxy } = ops([]); assert.equal((await switchCore(proxy)).result, 'SWITCHED');
  assert.deepEqual(calls.map(x=>x[0]), ['preflight','probe','backup','stopOld','startNew','checkNew','stage']);
});
for (const point of ['preflight', 'probe', 'backup']) test('no stop on ' + point + ' failure', async () => {
  const { calls, proxy } = ops([point]); await assert.rejects(switchCore(proxy));
  assert(!calls.some(x=>x[0] === 'stopOld' || x[0] === 'startNew'));
});
for (const point of ['stopOld','startNew','checkNew']) test('rollback verified after ' + point + ' failure', async () => {
  const { calls, proxy } = ops([point]); const result = await switchCore(proxy);
  assert.equal(result.result, 'ROLLED_BACK'); assert.equal(result.previousHealthy, true);
  assert(calls.some(x=>x[0] === 'checkOld')); assert(calls.some(x=>x[0] === 'dumpUnchanged'));
});
for (const point of ['restoreOld','checkOld','dumpUnchanged']) test('rollback failure is never reported as recovered: ' + point, async () => {
  const { proxy } = ops(['startNew', point]); assert.equal((await switchCore(proxy)).result, 'ROLLBACK_FAILED');
});
test('commit verifies new app/backup before deletion and save', async () => {
  const { calls, proxy } = ops([]); assert.equal((await commitCore(proxy)).result, 'COMMITTED');
  assert.deepEqual(calls.map(x=>x[0]), ['preflight','backupValid','checkNew','deleteOld','saveAndVerify','stage']);
});
for (const point of ['preflight','backupValid','checkNew']) test('commit refuses before delete on ' + point, async () => {
  const { calls, proxy } = ops([point]); await assert.rejects(commitCore(proxy));
  assert(!calls.some(x=>x[0] === 'deleteOld' || x[0] === 'saveAndVerify'));
});
for (const point of ['deleteOld','saveAndVerify']) test('commit holds and keeps backup on ' + point, async () => {
  const { proxy } = ops([point]); const result = await commitCore(proxy);
  assert.equal(result.result, 'COMMIT_HELD'); assert.equal(result.backupKept, true);
});
test('explicit rollback checks previous health before saving', async () => {
  const { calls, proxy } = ops([]); assert.equal((await rollbackCore(proxy)).result, 'ROLLED_BACK');
  assert.deepEqual(calls.map(x=>x[0]), ['preflight','backupValid','restoreOld','checkOld','saveAndVerify','stage']);
});

test('production build uses the public HTTPS API for browser social links',()=>{
 const workflow=fs.readFileSync(path.join(__dirname,'../../.github/workflows/deploy.yml'),'utf8');
 assert(workflow.includes('NEXT_PUBLIC_API_URL: https://labwise.co.kr/api'));
 assert(!workflow.includes('NEXT_PUBLIC_API_URL: http://127.0.0.1'));
});

test('current backend identity is pinned independently of fixture exports',()=>{
  assert.equal(API,'labwise-api-80e8a9b');
  const row=api();assert.equal(row.pm2_env.pm_exec_path,API_BASE+'/releases/80e8a9b/dist/main.js');
  assert.equal(apiOf([row]).pid,100);
  const legacy=structuredClone(row);legacy.name='labwise-api-a5ec5ca';legacy.pm2_env.pm_exec_path=API_BASE+'/releases/a5ec5ca/dist/main.js';
  assert.throws(()=>apiOf([legacy]));assert.throws(()=>checkDump([legacy,front()],SHA,true));
});
test('current backend name cannot disguise an older executable',()=>{
  const row=api();row.pm2_env.pm_exec_path=API_BASE+'/releases/a5ec5ca/dist/main.js';
  assert.throws(()=>apiOf([row]));assert.throws(()=>checkDump([row,front()],SHA,true));
});
test('prior frontend is exactly ab955f0 and an older valid-looking release is refused',()=>{
  const previous={name:'labwise-web-ab955f0',pm_exec_path:RELEASE_BASE+'/ab955f0/dist/server.js',pm_cwd:RELEASE_BASE+'/ab955f0/dist'};
  checkDump([api(),previous],SHA,false);
  const legacy={name:'labwise-web-7c676bc',pm_exec_path:RELEASE_BASE+'/7c676bc/dist/server.js',pm_cwd:RELEASE_BASE+'/7c676bc/dist'};
  assert.throws(()=>checkDump([api(),legacy],SHA,false));
  assert.throws(()=>checkDump([api(),{...previous,pm_exec_path:legacy.pm_exec_path}],SHA,false));
});
test('candidate build is manual and gates audit/security/types before canonical output',()=>{
  const workflow=fs.readFileSync(path.join(__dirname,'../../.github/workflows/deploy.yml'),'utf8');
  assert(workflow.includes('workflow_dispatch:'));assert(!/^\s+push:/m.test(workflow));
  const start=workflow.indexOf('- name: Build canonical frontend'),end=workflow.indexOf('- name: Retain exact verified build once',start);
  const block=workflow.slice(start,end);const checks=['npm audit --omit=dev','npm run test:security','node node_modules/typescript/bin/tsc --noEmit --incremental false','node --test scripts/release/release.spec.cjs','bash scripts/release/build.sh out/release'];
  let last=-1;for(const command of checks){const index=block.indexOf(command);assert(index>last);last=index;}
  assert(block.includes("if: inputs.operation == 'build'"));
});

// LW-20261218-004: previous frontend is ab955f0, switched by LW-20261216-004 and confirmed by LW-20261223-003 (was c68c58b, LW-20261214-002)
const frontAt = short => ({ name: 'labwise-web-' + short, pm_exec_path: RELEASE_BASE + '/' + short + '/dist/server.js', pm_cwd: RELEASE_BASE + '/' + short + '/dist' });
const prevAb9 = () => ({ name: 'labwise-web-ab955f0', pm_exec_path: RELEASE_BASE + '/ab955f0/dist/server.js', pm_cwd: RELEASE_BASE + '/ab955f0/dist' });
test('previous frontend pin is the ab955f0 fingerprint 6c476065ec7b1e6a', async () => {
  assert.equal(OLD_FP, '6c476065ec7b1e6a');
  // independent recomputation with WebCrypto (not the helper's digest): sha256 over name, exec path and cwd joined by NUL, first 16 hex
  const bytes = new TextEncoder().encode(['labwise-web-ab955f0', '/home/ec2-user/labwise-frontend-releases/ab955f0/dist/server.js', '/home/ec2-user/labwise-frontend-releases/ab955f0/dist'].join('\0'));
  const independent = Buffer.from(await globalThis.crypto.subtle.digest('SHA-256', bytes)).toString('hex').slice(0, 16);
  assert.equal(independent, OLD_FP);
  assert.equal(fingerprint(prevAb9()), OLD_FP);
  checkDump([api(), prevAb9()], SHA, false);
  // the same rule reproduces the former pin, so only the identity changed
  assert.equal(fingerprint(frontAt('c68c58b')), 'a709d25543a69429');
});
for (const [label, change] of [
  ['the former c68c58b pin (a709d25543a69429)', () => frontAt('c68c58b')],
  ['the ab955f0 name on the c68c58b files', row => ({ ...frontAt('c68c58b'), name: row.name })],
  ['the ab955f0 name on the c68c58b script only', row => ({ ...row, pm_exec_path: frontAt('c68c58b').pm_exec_path })],
  ['the c68c58b name on the ab955f0 files', row => ({ ...row, name: 'labwise-web-c68c58b' })],
  ['the former 7377c5c pin (df17a5383b14655a)', () => ({ name: 'labwise-web-7377c5c', pm_exec_path: RELEASE_BASE + '/7377c5c/dist/server.js', pm_cwd: RELEASE_BASE + '/7377c5c/dist' })],
  ['the ab955f0 name on the 7377c5c files', row => ({ ...row, pm_exec_path: RELEASE_BASE + '/7377c5c/dist/server.js', pm_cwd: RELEASE_BASE + '/7377c5c/dist' })],
  ['the editor-align candidate bd0d789', () => ({ name: 'labwise-web-bd0d789', pm_exec_path: RELEASE_BASE + '/bd0d789/dist/server.js', pm_cwd: RELEASE_BASE + '/bd0d789/dist' })],
  ['the former d717aa5 pin', () => ({ name: 'labwise-web-d717aa5', pm_exec_path: RELEASE_BASE + '/d717aa5/dist/server.js', pm_cwd: RELEASE_BASE + '/d717aa5/dist' })],
  ['a renamed process on the same files', row => ({ ...row, name: 'labwise-web-ab955f1' })],
  ['the same name on another script', row => ({ ...row, pm_exec_path: RELEASE_BASE + '/ab955f0/dist/other.js' })],
  ['the same name in another cwd', row => ({ ...row, pm_cwd: RELEASE_BASE + '/ab955f0' })],
  ['the candidate itself', () => ({ name: 'labwise-web-1234567', pm_exec_path: RELEASE_BASE + '/1234567/dist/server.js', pm_cwd: RELEASE_BASE + '/1234567/dist' })],
]) test('previous frontend fingerprint refuses ' + label, () => {
  const row = change(prevAb9());
  assert.notEqual(fingerprint(row), OLD_FP);
  assert.throws(() => checkDump([api(), row], SHA, false), /dump_previous/);
});
test('backend pin is unchanged by the frontend pin update', () => {
  checkDump([api(), prevAb9()], SHA, false);
  for (const key of Object.keys(SAFE)) { const row = api(); row.pm2_env.env[key] = 'WRONG'; assert.throws(() => checkDump([row, prevAb9()], SHA, false), /dump_api/); }
  const moved = api(); moved.pm2_env.pm_cwd = '/elsewhere'; assert.throws(() => checkDump([moved, prevAb9()], SHA, false), /dump_api/);
});

// LW-20261214-001: Next 16.4.6 route-cache boundary (server/lib/route-cache-key.js, incremental-cache/file-system-cache.js)
const OWNER = 'a3'.repeat(32);
const RC = 'dist/.next/server/route-cache/APP_PAGE/' + OWNER + '/$';
const routeData = [RC + '/index.html', RC + '/index.meta', RC + '/index.rsc', RC + '/products/123.html', RC + '/products/123.rsc',
  RC + '/index.segments/_tree.segment.rsc', RC + '/products/123.segments/products/$d$id/__PAGE__.segment.rsc'];
test('route-cache APP_PAGE data names derived from Next are runtime data', () => {
  for (const file of routeData) assert.equal(routeCacheData(file), true, file);
});
for (const file of [
  RC + '/index.js', RC + '/index.cjs', RC + '/index.mjs', RC + '/index.json', RC + '/index.body', RC + '/index.html.tmp',
  RC + '/index.html.1b4e28ba-2fa1-11d2-883f-0016d3cca427.tmp', RC + '/index.segments/_tree.rsc', RC + '/index.segments/_tree.segment.js',
  RC + '/.segments/_tree.segment.rsc', RC + '.html', RC + '/', 'dist/.next/server/route-cache/APP_PAGE/' + OWNER + '/index.html',
  'dist/.next/server/route-cache/APP_PAGE/' + OWNER + '/x/index.html',
  'dist/.next/server/route-cache/APP_ROUTE/' + OWNER + '/$/sitemap.body', 'dist/.next/server/route-cache/PAGES/' + OWNER + '/$/index.html',
  'dist/.next/server/route-cache/APP_PAGE/' + 'A3'.repeat(32) + '/$/index.html', 'dist/.next/server/route-cache/APP_PAGE/' + 'a3'.repeat(31) + '/$/index.html',
  'dist/.next/server/route-cache/APP_PAGE/' + OWNER + 'ff/$/index.html', 'dist/.next/server/route-cache/index.html', 'dist/.next/server/route-cache/APP_PAGE/index.html',
  'dist/server/route-cache/APP_PAGE/' + OWNER + '/$/index.html', 'x/dist/.next/server/route-cache/APP_PAGE/' + OWNER + '/$/index.html',
]) test('route-cache boundary refuses ' + file.replace(OWNER, '<owner>'), () => {
  assert.equal(routeCacheData(file), false);
});
function writeAt(root, file, text) { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); }
test('runtime accepts generated and regenerated route-cache data; upload stays strict', () => {
  const root = fixture();
  try {
    writeAt(root, RC + '/index.html', 'build-seed');
    const hash = create(root);
    for (const file of routeData) writeAt(root, file, 'runtime-' + file);
    assert.throws(() => verify(root, hash), /files_mismatch/);
    assert.equal(verify(root, hash, true), 6);
  } finally { fs.rmSync(root, { recursive: true }); }
});
test('strict upload refuses route-cache data that is not in the manifest', () => {
  const root = fixture();
  try { const hash = create(root); writeAt(root, RC + '/index.html', 'x'); assert.throws(() => verify(root, hash), /files_mismatch/); }
  finally { fs.rmSync(root, { recursive: true }); }
});
for (const [label, file] of [['script beside route data', RC + '/index.js'], ['module beside route data', RC + '/chunk.mjs'],
  ['unknown suffix', RC + '/index.txt'], ['leftover atomic temp file', RC + '/index.html.0f8fad5b-d9cb-469f-a165-70867728950e.tmp'],
  ['route handler kind', 'dist/.next/server/route-cache/APP_ROUTE/' + OWNER + '/$/feed.body'], ['non-hash owner', 'dist/.next/server/route-cache/APP_PAGE/owner/$/index.html'],
  ['server code next to the cache', 'dist/.next/server/route-cache/handler.js']])
  test('runtime refuses ' + label + ' under route-cache', () => {
    const root = fixture();
    try { const hash = create(root); writeAt(root, RC + '/index.html', 'ok'); writeAt(root, file, 'x'); assert.throws(() => verify(root, hash, true), /files_mismatch/); }
    finally { fs.rmSync(root, { recursive: true }); }
  });
test('runtime route-cache allowance does not hide tampered code or package files', () => {
  for (const target of ['dist/server.js', 'dist/.next/BUILD_ID', 'dist/.next/static/app.js', 'dist/public/logo.svg', 'scripts/release/switch.cjs']) {
    const root = fixture();
    try { const hash = create(root); for (const file of routeData) writeAt(root, file, 'x'); fs.writeFileSync(path.join(root, target), 'tampered');
      assert.throws(() => verify(root, hash, true), /files_mismatch/, target); }
    finally { fs.rmSync(root, { recursive: true }); }
  }
});
test('runtime tolerates a pinned route-cache seed disappearing but not missing code', () => {
  const root = fixture();
  try { writeAt(root, RC + '/index.html', 'seed'); const hash = create(root); fs.unlinkSync(path.join(root, RC + '/index.html'));
    assert.equal(verify(root, hash, true), 6); fs.unlinkSync(path.join(root, 'dist/server.js')); assert.throws(() => verify(root, hash, true)); }
  finally { fs.rmSync(root, { recursive: true }); }
});
for (const at of ['owner', 'page']) test('runtime refuses a linked route-cache directory at the ' + at + ' level', () => {
  const root = fixture(), outside = fixture();
  try {
    const hash = create(root); const dir = path.join(root, at === 'owner' ? 'dist/.next/server/route-cache/APP_PAGE/' + OWNER : RC);
    fs.mkdirSync(path.dirname(dir), { recursive: true }); fs.symlinkSync(outside, dir, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => verify(root, hash, true), /link/);
  } finally { fs.rmSync(root, { recursive: true }); fs.rmSync(outside, { recursive: true }); }
});
test('runtime refuses a symbolic link file inside route-cache', { skip: process.platform === 'win32' && 'file symlinks need privileges on Windows' }, () => {
  const root = fixture();
  try { const hash = create(root); fs.mkdirSync(path.join(root, RC), { recursive: true });
    fs.symlinkSync(path.join(root, 'dist/server.js'), path.join(root, RC + '/index.html')); assert.throws(() => verify(root, hash, true), /link/); }
  finally { fs.rmSync(root, { recursive: true }); }
});

// LW-20261214-001: recovery paths and safe stops
test('automatic switch rollback restores without saving; explicit rollback saves the previous state', async () => {
  const auto = ops(['checkNew']); const a = await switchCore(auto.proxy);
  assert.equal(a.result, 'ROLLED_BACK'); assert.equal(a.saved, false);
  assert(!auto.calls.some(x => x[0] === 'saveAndVerify')); assert(auto.calls.some(x => x[0] === 'dumpUnchanged'));
  const manual = ops([]); const m = await rollbackCore(manual.proxy);
  assert.equal(m.result, 'ROLLED_BACK'); assert.equal(m.saved, true);
  assert.deepEqual(manual.calls.find(x => x[0] === 'saveAndVerify'), ['saveAndVerify', false]);
  assert(!manual.calls.some(x => x[0] === 'dumpUnchanged'));
});
test('commit saves the candidate state; a later rollback restores from the backup before saving', async () => {
  const c = ops([]); await commitCore(c.proxy);
  assert.deepEqual(c.calls.find(x => x[0] === 'saveAndVerify'), ['saveAndVerify', true]);
  const r = ops([]); await rollbackCore(r.proxy);
  assert.deepEqual(r.calls.map(x => x[0]).slice(0, 3), ['preflight', 'backupValid', 'restoreOld']);
});
test('a held commit can still be rolled back from the kept backup', async () => {
  const c = ops(['saveAndVerify']); const held = await commitCore(c.proxy);
  assert.equal(held.result, 'COMMIT_HELD'); assert.equal(held.backupKept, true); assert.equal(held.saved, 'unknown');
  const r = ops([]); assert.equal((await rollbackCore(r.proxy)).result, 'ROLLED_BACK');
});
for (const point of ['preflight', 'backupValid']) test('explicit rollback stops before touching processes on ' + point + ' failure', async () => {
  const { calls, proxy } = ops([point]); await assert.rejects(rollbackCore(proxy));
  assert(!calls.some(x => ['restoreOld', 'checkOld', 'saveAndVerify', 'stage'].includes(x[0])));
});
for (const point of ['restoreOld', 'checkOld', 'saveAndVerify']) test('explicit rollback failure is reported unrecovered with the backup kept: ' + point, async () => {
  const { calls, proxy } = ops([point]); const result = await rollbackCore(proxy);
  assert.equal(result.result, 'ROLLBACK_FAILED'); assert.equal(result.previousHealthy, false); assert.equal(result.backupKept, true);
  assert(!calls.some(x => x[0] === 'stage'));
});
test('failure messages never reach the result objects', async () => {
  for (const [core, fail] of [[switchCore, ['startNew', 'checkOld']], [commitCore, ['deleteOld']], [rollbackCore, ['checkOld']]]) {
    const { proxy } = ops(fail); assert(!JSON.stringify(await core(proxy)).includes('PRIVATE_ERROR_SENTINEL'));
  }
});
for (const [label, damage] of [['tampered server code', root => fs.writeFileSync(path.join(root, 'dist/server.js'), 'tampered')],
  ['script beside route-cache data', root => writeAt(root, RC + '/index.js', 'x')], ['unknown file', root => writeAt(root, 'dist/.next/server/extra.bin', 'x')]])
  test('runtime verification failure in preflight stops before processes are touched: ' + label, async () => {
    const root = fixture();
    try {
      const hash = create(root); damage(root);
      for (const core of [switchCore, rollbackCore, commitCore]) {
        const { calls, proxy } = ops([]); proxy.preflight = async () => { calls.push(['preflight']); verify(root, hash, true); };
        await assert.rejects(core(proxy)); assert.deepEqual(calls.map(x => x[0]), ['preflight']);
      }
    } finally { fs.rmSync(root, { recursive: true }); }
  });

// LW-20261214-004: explicit serial switch mode
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function ctlOf(over = {}) {
  let fire; const ctl = { gate: { aborted: false }, reason: null, stopStarted: false, settleMs: 40, restoreMs: 300, wait: pause,
    interrupt: new Promise(resolve => { fire = resolve; }), onStop() { ctl.stopStarted = true; }, ...over };
  ctl.fire = why => { if (ctl.reason) return; ctl.reason = why; ctl.gate.aborted = true; fire(why); };
  return ctl;
}
const names = calls => calls.map(x => x[0] + (x[0] === 'stage' ? ':' + x[1] : ''));
const RESTORE = ['restoreOld', 'checkOld', 'dumpUnchanged', 'stage:rolledback'];
test('serial: backup before stop, 320MiB check after stop and before start, never saves', async () => {
  const { calls, proxy } = ops([]); const ctl = ctlOf();
  assert.deepEqual(await serialSwitchCore(proxy, ctl), { result: 'SWITCHED', changed: true, saved: false, mode: 'serial', recoveryRequired: false });
  assert.deepEqual(names(calls), ['preflight', 'backup', 'stopOld', 'capacity', 'startNew', 'checkNew', 'stage:switched']);
  assert(ctl.stopStarted);
});
for (const point of ['preflight', 'backup']) test('serial: no stop and no restore on ' + point + ' failure', async () => {
  const { calls, proxy } = ops([point]); const ctl = ctlOf();
  await assert.rejects(serialSwitchCore(proxy, ctl));
  assert(!calls.some(x => ['stopOld', 'restoreOld', 'startNew'].includes(x[0]))); assert.equal(ctl.stopStarted, false);
});
for (const [point, cause] of [['stopOld', 'stop'], ['capacity', 'capacity'], ['startNew', 'start'], ['checkNew', 'check']])
  test('serial: ' + point + ' failure restores the previous frontend and checks real health', async () => {
    const { calls, proxy } = ops([point]);
    assert.deepEqual(await serialSwitchCore(proxy, ctlOf()), { result: 'ROLLED_BACK', previousHealthy: true, saved: false, mode: 'serial', cause, recoveryRequired: false });
    const n = names(calls); assert.deepEqual(n.slice(n.indexOf(point) + 1), RESTORE);
    if (point === 'capacity') assert(!n.includes('startNew'));
    assert(!n.includes('saveAndVerify') && !n.includes('stage:switched'));
  });
test('serial: unreadable memory is reported apart from low memory and still restores', async () => {
  const { calls, proxy } = ops([]); proxy.capacity = async () => { calls.push(['capacity']); throw new Error('capacity_unreadable'); };
  const r = await serialSwitchCore(proxy, ctlOf()); assert.equal(r.result, 'ROLLED_BACK'); assert.equal(r.cause, 'capacity_unreadable');
  assert(!names(calls).includes('startNew'));
});
for (const point of ['restoreOld', 'checkOld', 'dumpUnchanged', 'stage'])
  test('serial: restore failure at ' + point + ' is ROLLBACK_FAILED, never recovered', async () => {
    const { proxy } = ops(['checkNew']); if (point === 'stage') { const f = proxy.stage; proxy.stage = async v => { if (v === 'rolledback') throw new Error('x'); return f(v); }; }
    else { const f = proxy[point]; proxy[point] = async (...a) => { await f(...a); throw new Error('PRIVATE_ERROR_SENTINEL'); }; }
    const r = await serialSwitchCore(proxy, ctlOf());
    assert.equal(r.result, 'ROLLBACK_FAILED'); assert.equal(r.previousHealthy, false); assert.equal(r.restore, 'failed'); assert.equal(r.recoveryRequired, true);
    assert(!JSON.stringify(r).includes('PRIVATE_ERROR_SENTINEL'));
  });
test('serial: a restore that does not finish within its bound is ROLLBACK_FAILED (timeout)', async () => {
  const { proxy } = ops(['startNew']); proxy.checkOld = () => new Promise(() => {});
  const r = await serialSwitchCore(proxy, ctlOf({ restoreMs: 60 }));
  assert.deepEqual([r.result, r.restore, r.cause, r.recoveryRequired], ['ROLLBACK_FAILED', 'timeout', 'start', true]);
});
test('serial: deadline while health check hangs aborts forward and restores; switched stage never written', async () => {
  const { calls, proxy } = ops([]); const ctl = ctlOf();
  proxy.checkNew = () => { calls.push(['checkNew']); setTimeout(() => ctl.fire('deadline'), 10); return new Promise(() => {}); };
  const r = await serialSwitchCore(proxy, ctl);
  assert.equal(r.result, 'ROLLBACK_FAILED'); assert.equal(r.restore, 'forward_unsettled'); assert.equal(r.recoveryRequired, true);
  assert(!names(calls).includes('stage:switched'));
});
test('serial: deadline with a forward step that ends after abort restores and reports the deadline', async () => {
  const { calls, proxy } = ops([]); const ctl = ctlOf();
  proxy.checkNew = async () => { calls.push(['checkNew']); ctl.fire('deadline'); await pause(5); throw new Error('aborted'); };
  const r = await serialSwitchCore(proxy, ctl);
  assert.deepEqual([r.result, r.cause], ['ROLLED_BACK', 'deadline']);
  assert.deepEqual(names(calls).slice(-4), RESTORE); assert(!names(calls).includes('stage:switched'));
});
test('serial: signal while start is in flight; the late start cannot continue to health or stage', async () => {
  const { calls, proxy } = ops([]); const ctl = ctlOf();
  proxy.startNew = async () => { calls.push(['startNew']); ctl.fire('signal'); await pause(15); calls.push(['startLanded']); };
  const r = await serialSwitchCore(proxy, ctl);
  assert.deepEqual([r.result, r.cause], ['ROLLED_BACK', 'signal']);
  const n = names(calls); assert(n.indexOf('startLanded') < n.indexOf('restoreOld')); assert(!n.includes('checkNew') && !n.includes('stage:switched'));
});
test('serial: a start landing after the settle wait forces a second health check; a candidate then seen is ROLLBACK_FAILED', async () => {
  const { calls, proxy } = ops([]); const ctl = ctlOf({ settleMs: 20 }); let started = false;
  proxy.startNew = async () => { calls.push(['startNew']); ctl.fire('deadline'); await pause(35); started = true; };
  proxy.checkOld = async () => { calls.push(['checkOld']); if (started) throw new Error('old_unhealthy'); };
  const r = await serialSwitchCore(proxy, ctl);
  assert.deepEqual([r.result, r.restore], ['ROLLBACK_FAILED', 'failed']);
  assert.equal(names(calls).filter(x => x === 'checkOld').length, 2); assert(!names(calls).includes('stage:rolledback'));
});
test('serial: late landing removed by the second check passes only after both checks', async () => {
  const { calls, proxy } = ops([]); const ctl = ctlOf({ settleMs: 20 });
  proxy.startNew = async () => { calls.push(['startNew']); ctl.fire('deadline'); await pause(35); };
  const r = await serialSwitchCore(proxy, ctl);
  assert.equal(r.result, 'ROLLED_BACK');
  const n = names(calls); assert.deepEqual(n.slice(n.indexOf('restoreOld')), ['restoreOld', 'checkOld', 'dumpUnchanged', 'checkOld', 'stage:rolledback']);
});
test('serial: an interrupt racing a finished switch still restores rather than claiming success', async () => {
  const { calls, proxy } = ops([]); const ctl = ctlOf();
  proxy.stage = async v => { calls.push(['stage', v]); if (v === 'switched') ctl.fire('signal'); };
  const r = await serialSwitchCore(proxy, ctl);
  assert.deepEqual([r.result, r.cause], ['ROLLED_BACK', 'signal']); assert.deepEqual(names(calls).slice(-4), RESTORE);
});
test('serial: retry stops at the next turn once the forward path is aborted', async () => {
  let n = 0; const gate = { aborted: false };
  await assert.rejects(retry(async () => { n++; if (n === 2) gate.aborted = true; throw new Error('busy'); }, 30, () => gate.aborted), /aborted/);
  assert.equal(n, 2);
  await assert.rejects(retry(async () => { n++; }, 30, () => true), /aborted/);
});
test('serial: MemAvailable floor stays 320MiB and unreadable values are null, not low', () => {
  assert.equal(MEM_FLOOR_KIB, 320 * 1024);
  const info = v => 'MemTotal:  936000 kB\n' + v + '\nSwapTotal: 0 kB\n';
  assert.equal(memAvailableKiB(info('MemAvailable:   327680 kB')), 327680);
  for (const bad of ['', 'MemAvailable:   12x kB', 'MemAvailable:   300 MB', 'MemAvailable:   -5 kB', 'MemAvailable:   1.5 kB', 'MemAvailable: 1 kB\nMemAvailable: 2 kB'])
    assert.equal(memAvailableKiB(info(bad)), null, bad);
  const src = fs.readFileSync(path.join(__dirname, 'switch.cjs'), 'utf8');
  const cap = src.slice(src.indexOf('async capacity()'), src.indexOf('async startNew()'));
  assert(cap.includes('await checkedApi(await call(\'list\'))') && cap.includes("checkCapacity(fs.readFileSync('/proc/meminfo', 'utf8'))") && cap.includes("listeners(3001).length"));
  assert.doesNotThrow(() => checkCapacity(info('MemAvailable:   327680 kB')));
  assert.throws(() => checkCapacity(info('MemAvailable:   327679 kB')), /^Error: capacity$/);
  for (const bad of ['', 'MemAvailable:   300 MB', 'MemAvailable: 1 kB\nMemAvailable: 999999 kB']) assert.throws(() => checkCapacity(info(bad)), /capacity_unreadable/);
});
test('serial: rollback alone accepts the interrupted serial state; commit does not', () => {
  const stopped = () => { const r = { name: 'labwise-web-ab955f0', pid: 0, pm2_env: { status: 'stopped', pm_exec_path: RELEASE_BASE + '/ab955f0/dist/server.js', pm_cwd: RELEASE_BASE + '/ab955f0/dist' } }; return r; };
  assert.equal(releaseStateOk([api(), stopped()], SHA, 'rollback'), true);
  assert.equal(releaseStateOk([api(), stopped()], SHA, 'commit'), false);
  const online = stopped(); online.pm2_env.status = 'online';
  assert.equal(releaseStateOk([api(), online], SHA, 'rollback'), false);
  const errored = front(); errored.pm2_env.status = 'errored'; errored.pid = 0;
  assert.equal(releaseStateOk([api(), stopped(), errored], SHA, 'rollback'), true);
  assert.throws(() => releaseStateOk([api(), stopped(), errored], SHA, 'commit'));
  assert.equal(releaseStateOk([api(), stopped(), front()], SHA, 'commit'), true);
});
test('serial: only the exact mode word reaches the helper; near misses are usage errors', () => {
  const file = path.join(__dirname, 'switch.cjs');
  const runMode = m => JSON.parse(require('node:child_process').spawnSync(process.execPath, [file, m, SHA, 'a'.repeat(64)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).stdout.trim().split('\n').pop());
  for (const m of ['serial', 'switch_serial', 'Switch-Serial', 'switch-serial ', 'switch-serial2', '']) assert.equal(runMode(m).reason, 'usage', JSON.stringify(m));
  assert.notEqual(runMode('switch-serial').reason, 'usage');
});
test('serial: workflow offers switch-serial explicitly and maps it only to itself', () => {
  const wf = fs.readFileSync(path.join(__dirname, '../../.github/workflows/deploy.yml'), 'utf8');
  assert(wf.includes('options: [build, upload, switch, switch-serial, commit, rollback]'));
  assert(wf.includes('case "$OP" in build|upload|switch|switch-serial|commit|rollback) ;; *) exit 2 ;; esac'));
  assert(wf.includes('case "$OP" in upload) MODE=preflight ;; switch|switch-serial|commit|rollback) MODE="$OP" ;; *) exit 2 ;; esac'));
  assert.equal((wf.match(/switch-serial/g) || []).length, 3);
});
test('serial: run wiring keeps backend checks, never saves, and bounds fit inside the ssh timeout', () => {
  const src = fs.readFileSync(path.join(__dirname, 'switch.cjs'), 'utf8');
  const core = src.slice(src.indexOf('async function serialSwitchCore'), src.indexOf('const MEM_FLOOR_KIB'));
  assert(!/save/i.test(core.replace(/saved/g, '')));
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) assert(src.includes("'" + sig + "'"));
  assert(src.includes("settleMs: 15_000, restoreMs: 55_000") && src.includes('}, 150_000);') && src.includes('228_000'));
  assert(150_000 + 15_000 + 55_000 < 228_000 && 228_000 < 240_000);
  assert(src.includes("if (serial && ctl.stopStarted) { interrupt('deadline'); return; }"));
  for (const op of ['stopOld', 'checkNew', 'restoreOld', 'checkOld']) {
    const at = src.indexOf('    async ' + op + '()'); const body = src.slice(at, src.indexOf('\n    async ', at + 5));
    assert(body.includes('checkedApi('), op);
  }
});
test('serial: an interrupt recorded while the forward promise wins the race still restores', async () => {
  const { calls, proxy } = ops([]); const ctl = ctlOf({ interrupt: new Promise(() => {}) });
  proxy.stage = async v => { calls.push(['stage', v]); if (v === 'switched') { ctl.reason = 'signal'; ctl.gate.aborted = true; } };
  const r = await serialSwitchCore(proxy, ctl);
  assert.deepEqual([r.result, r.cause], ['ROLLED_BACK', 'signal']); assert.deepEqual(names(calls).slice(-4), RESTORE);
});

// LW-20261214-004 corrective: run() entry simulation. Each case spawns `node -r <preload> switch.cjs <mode> ...`
// in a sandbox. The preload maps /home/ec2-user, /tmp and /proc into the sandbox, fakes ss/http/uid, divides
// every timer by 50 and serves a fake PM2 daemon whose state lives in a file, so a request the daemon
// accepted can complete after the helper has exited. Signals: real SIGTERM to itself on Linux, emitted on Windows.
const SIM_PRELOAD = String.raw`'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process'), http = require('http'), Module = require('module');
const R = process.env.LW_SIM_DIR, S = JSON.parse(process.env.LW_SIM || '{}');
const real = { setTimeout: global.setTimeout };
global.setTimeout = (fn, ms, ...a) => {
  if ((S.stuck || []).includes(ms)) return { unref() { return this; }, ref() { return this; }, hasRef() { return false; } };
  return real.setTimeout(fn, Math.ceil((ms || 0) / 50), ...a);
};
process.getuid = () => 1000;
const ui = os.userInfo; os.userInfo = () => ({ ...ui(), username: 'ec2-user' });
const daemonFile = path.join(R, 'daemon.json');
const daemon = () => JSON.parse(fs.readFileSync(daemonFile, 'utf8'));
const map = p => {
  // only the helper's virtual paths; the sandbox itself may live under /tmp (Linux CI) and is never remapped
  if (typeof p !== 'string' || p.startsWith(R)) return null;
  if (p === '/home/ec2-user' || p.startsWith('/home/ec2-user/')) return path.join(R, 'vhome', p.slice('/home/ec2-user'.length));
  const LOCK = '/tmp/labwise-frontend-release.lock';
  if (p === LOCK || p.startsWith(LOCK + '/')) return path.join(R, 'vtmp', p.slice(5));
  if (p === '/proc/meminfo') return path.join(R, 'meminfo');
  return null;
};
const procPid = p => { const m = typeof p === 'string' && /^\/proc\/(\d+)(\/environ)?$/.exec(p); return m && { pid: Number(m[1]), environ: !!m[2] }; };
const fixStat = st => { st.uid = 1000; st.mode = st.isDirectory() ? 0o40700 : 0o100600; return st; };
const wrap = (name, fix) => { const orig = fs[name]; fs[name] = (p, ...a) => { const m = map(p); const r = orig(m || p, ...a); return fix ? fix(r, p, m) : r; }; };
const origRead = fs.readFileSync;
fs.readFileSync = (p, ...a) => {
  const q = procPid(p);
  if (q && q.environ) { const row = daemon().procs.find(x => x.pid === q.pid && x.status === 'online'); if (!row) throw Object.assign(new Error('gone'), { code: 'ENOENT' }); return Buffer.from(Object.entries(row.env).map(([k, v]) => k + '=' + v + '\0').join('')).toString(...(a[0] ? [typeof a[0] === 'string' ? a[0] : a[0].encoding] : [])); }
  const m = map(p); return origRead(m || p, ...a);
};
const origStat = fs.statSync;
fs.statSync = (p, ...a) => { const q = procPid(p); if (q) { if (!daemon().procs.some(x => x.pid === q.pid && x.status === 'online')) throw Object.assign(new Error('gone'), { code: 'ENOENT' }); return { uid: 1000, isDirectory: () => true }; } return fixStat(origStat(map(p) || p, ...a)); };
const origLstat = fs.lstatSync;
fs.lstatSync = (p, ...a) => { if (typeof p === 'string' && /\/(rpc|pub)\.sock$/.test(p)) return { isSocket: () => true, isFile: () => false, isDirectory: () => false, isSymbolicLink: () => false, uid: 1000, mode: 0o140600 }; return fixStat(origLstat(map(p) || p, ...a)); };
const origFstat = fs.fstatSync; fs.fstatSync = (...a) => fixStat(origFstat(...a));
const origReal = fs.realpathSync; fs.realpathSync = (p, ...a) => { const m = map(p); if (m) { origReal(m); return p; } return origReal(p, ...a); };
for (const n of ['openSync', 'mkdirSync', 'rmdirSync', 'existsSync', 'statfsSync', 'writeFileSync', 'readdirSync']) wrap(n);
const origExec = cp.execFileSync;
cp.execFileSync = (cmd, args, opts) => {
  if (cmd === 'ss') {
    const port = Number(/:(\d+)$/.exec(args[1])[1]);
    return Buffer.from(daemon().procs.filter(x => x.status === 'online' && x.port === port).map(x => 'LISTEN 0 511 127.0.0.1:' + port + ' 0.0.0.0:* users:(("node",pid=' + x.pid + ',fd=20))\n').join(''));
  }
  fs.appendFileSync(path.join(R, 'exec.log'), JSON.stringify([cmd, args]) + '\n');
  throw new Error('exec_refused_in_simulation');
};
http.get = (url, cb) => {
  const { EventEmitter } = require('events'); const req = new EventEmitter(); req.setTimeout = () => req; req.destroy = e => req.emit('error', e || new Error('destroyed'));
  const u = new URL(url); const row = daemon().procs.find(x => x.status === 'online' && x.port === Number(u.port));
  setImmediate(() => {
    if (!row || row.health === 'unhealthy') return req.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
    const res = new EventEmitter(); res.statusCode = 200; cb(res);
    res.emit('data', row.kind === 'new' ? '상품 찾기 <div class="min-w-0">' : 'previous page'); res.emit('end');
  });
  return req;
};
// manifest verification itself is covered by the manifest tests; here it only records the call
const manifestPath = require.resolve(path.join(process.env.LW_SIM_RELEASE, 'manifest.cjs'));
const realManifest = require(manifestPath);
require.cache[manifestPath].exports = { ...realManifest, verify: (root, expected, runtime) => { fs.appendFileSync(path.join(R, 'verify.log'), JSON.stringify([root, expected, runtime]) + '\n'); } };
`;
const SIM_PM2 = String.raw`'use strict';
const fs = require('fs'), path = require('path');
const R = process.env.LW_SIM_DIR, S = JSON.parse(process.env.LW_SIM || '{}'), F = path.join(R, 'daemon.json');
const load = () => JSON.parse(fs.readFileSync(F, 'utf8')), save = d => fs.writeFileSync(F, JSON.stringify(d));
const rowOf = x => ({ name: x.name, pid: x.status === 'online' ? x.pid : 0, pm2_env: { name: x.name, status: x.status, autorestart: x.autorestart, pm_exec_path: x.script, pm_cwd: x.cwd, env: x.env } });
const later = (fn, ms) => setTimeout(fn, ms || 0);
const signal = () => setImmediate(() => (process.platform === 'win32' ? process.emit('SIGTERM') : process.kill(process.pid, 'SIGTERM')));
let lists = 0;
module.exports = {
  connect: cb => later(() => cb(null)),
  disconnect: () => {},
  list: cb => { lists++; if (S.signal === 'beforeStop' && lists === 1) signal(); later(() => cb(null, load().procs.map(rowOf)), S.listMs); },
  stop: (name, cb) => { const d = load(); const x = d.procs.find(p => p.name === name); x.status = 'stopped'; save(d); if (S.signal === 'afterStop') signal(); later(() => cb(null)); },
  start: (opts, cb) => {
    if (opts.name && opts.name.startsWith('labwise-web-') && S.start === 'never') { fs.writeFileSync(path.join(R, 'pending.json'), JSON.stringify({ op: 'start', opts })); return; }
    const d = load(); d.next = (d.next || 5000) + 1;
    const isNew = opts.name !== 'labwise-web-ab955f0';
    d.procs.push({ name: opts.name, pid: d.next, status: 'online', autorestart: opts.autorestart !== false, script: opts.script, cwd: opts.cwd, env: opts.env, port: Number(opts.env.PORT), kind: isNew ? 'new' : 'old', health: isNew ? (S.newHealth || 'healthy') : 'healthy' });
    save(d); later(() => cb(null), S.startMs);
  },
  restart: (name, cb) => { if (S.restart === 'never') return; const d = load(); const x = d.procs.find(p => p.name === name); d.next = (d.next || 5000) + 1; x.status = 'online'; x.pid = d.next; save(d); later(() => cb(null)); },
  delete: (name, cb) => { const d = load(); d.procs = d.procs.filter(p => p.name !== name); save(d); later(() => cb(null)); },
};
`;
const SIM_SHA = 'cc366343e4d729a7ed57904635730f612a2c4cd6', SIM_MANIFEST = 'b'.repeat(64);
function simBox() {
  const R = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lw-serial-sim-')));
  const vhome = path.join(R, 'vhome'), pm2home = path.join(vhome, '.pm2');
  for (const d of [pm2home, path.join(R, 'vtmp'), path.join(R, 'pm2'), path.join(vhome, 'labwise-frontend-releases/ab955f0/dist'), path.join(vhome, 'labwise-frontend-releases/cc36634/dist')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(vhome, 'labwise-frontend-releases/ab955f0/dist/server.js'), '');
  fs.writeFileSync(path.join(vhome, 'labwise-frontend-releases/cc36634/dist/server.js'), '');
  fs.writeFileSync(path.join(pm2home, 'pm2.pid'), String(process.pid));
  fs.writeFileSync(path.join(R, 'pm2/package.json'), JSON.stringify({ version: '7.0.1' }));
  fs.writeFileSync(path.join(R, 'pm2/index.js'), SIM_PM2);
  fs.writeFileSync(path.join(R, 'preload.cjs'), SIM_PRELOAD);
  const apiRow = { name: API, pid: 4000, status: 'online', autorestart: true, script: API_BASE + '/releases/80e8a9b/dist/main.js', cwd: API_BASE, env: { ...SAFE }, port: 3000, kind: 'api', health: 'healthy' };
  const oldRow = { name: 'labwise-web-ab955f0', pid: 4001, status: 'online', autorestart: true, script: RELEASE_BASE + '/ab955f0/dist/server.js', cwd: RELEASE_BASE + '/ab955f0/dist', env: { NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: '3001' }, port: 3001, kind: 'old', health: 'healthy' };
  fs.writeFileSync(path.join(R, 'daemon.json'), JSON.stringify({ next: 5000, procs: [apiRow, oldRow] }));
  const dump = JSON.stringify([apiRow, oldRow].map(x => ({ name: x.name, pm2_env: { name: x.name, status: 'online', autorestart: true, pm_exec_path: x.script, pm_cwd: x.cwd, env: x.env } })));
  fs.writeFileSync(path.join(pm2home, 'dump.pm2'), dump); fs.writeFileSync(path.join(pm2home, 'dump.pm2.bak'), dump);
  return { R, setMem: kib => fs.writeFileSync(path.join(R, 'meminfo'), 'MemTotal: 936000 kB\nMemAvailable:   ' + kib + ' kB\n') };
}
function simRun(box, mode, scenario = {}) {
  const t0 = Date.now();
  const r = require('node:child_process').spawnSync(process.execPath, ['-r', path.join(box.R, 'preload.cjs'), path.join(__dirname, 'switch.cjs'), mode, SIM_SHA, SIM_MANIFEST], {
    encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, LW_SIM_DIR: box.R, LW_SIM: JSON.stringify(scenario), LW_SIM_RELEASE: __dirname, LW_PM2_ROOT: path.join(box.R, 'pm2'), PM2_HOME: '/home/ec2-user/.pm2', NODE_OPTIONS: '' } });
  const lines = (r.stdout || '').trim().split('\n').filter(Boolean);
  const files = name => fs.existsSync(path.join(box.R, name));
  return { status: r.status, signal: r.signal, lines, out: lines.length ? JSON.parse(lines[lines.length - 1]) : null, ms: Date.now() - t0,
    lockKept: files('vtmp/labwise-frontend-release.lock'), marker: files('vhome/.pm2/lw-front-recovery-required.json'),
    daemon: JSON.parse(fs.readFileSync(path.join(box.R, 'daemon.json'), 'utf8')), exec: files('exec.log') ? fs.readFileSync(path.join(box.R, 'exec.log'), 'utf8') : '' };
}
const procState = d => d.procs.map(x => x.name + ':' + x.status).sort().join(',');
const simTest = (name, fn) => test('serial run(): ' + name, async () => { const box = simBox(); try { await fn(box); } finally { fs.rmSync(box.R, { recursive: true, force: true }); } });

simTest('normal switch prints SWITCHED, exits 0, releases the lock and never saves', box => {
  box.setMem(400 * 1024); const r = simRun(box, 'switch-serial');
  assert.equal(r.lines.length, 1); assert.deepEqual(r.out, { result: 'SWITCHED', changed: true, saved: false, mode: 'serial', recoveryRequired: false });
  assert.equal(r.status, 0); assert.equal(r.lockKept, false); assert.equal(r.marker, false); assert.equal(r.exec, '');
  assert.equal(procState(r.daemon), 'labwise-api-80e8a9b:online,labwise-web-ab955f0:stopped,labwise-web-cc36634:online');
});
// LW-20261218-004: preflight accepts only the ab955f0 previous frontend; nothing is touched otherwise.
const simPrevious = (box, change) => {
  const file = path.join(box.R, 'daemon.json'), d = JSON.parse(fs.readFileSync(file, 'utf8'));
  d.procs = d.procs.map(x => x.name === API ? x : change(x)); fs.writeFileSync(file, JSON.stringify(d));
  return d;
};
for (const [label, change] of [
  ['the former c68c58b frontend', x => ({ ...x, name: 'labwise-web-c68c58b', script: RELEASE_BASE + '/c68c58b/dist/server.js', cwd: RELEASE_BASE + '/c68c58b/dist' })],
  ['ab955f0 files under the c68c58b name', x => ({ ...x, name: 'labwise-web-c68c58b' })],
  ['ab955f0 by name on another script in its own directory', x => ({ ...x, script: RELEASE_BASE + '/ab955f0/dist/other.js' })],
  ['the former 7377c5c frontend', x => ({ ...x, name: 'labwise-web-7377c5c', script: RELEASE_BASE + '/7377c5c/dist/server.js', cwd: RELEASE_BASE + '/7377c5c/dist' })],
  ['ab955f0 by name on another path', x => ({ ...x, script: RELEASE_BASE + '/7377c5c/dist/server.js' })],
  ['ab955f0 by name in another cwd', x => ({ ...x, cwd: RELEASE_BASE + '/ab955f0' })],
  ['the candidate already running as the only frontend', x => ({ ...x, name: 'labwise-web-cc36634', script: RELEASE_BASE + '/cc36634/dist/server.js', cwd: RELEASE_BASE + '/cc36634/dist' })],
]) simTest('preflight refuses ' + label + ' as the previous frontend and changes nothing', box => {
  box.setMem(400 * 1024); const before = simPrevious(box, change);
  const r = simRun(box, 'switch-serial');
  assert.deepEqual([r.out.result, r.out.reason, r.out.recoveryRequired, r.status, r.lockKept, r.marker], ['HOLD', 'previous_state', false, 2, false, false]);
  assert.deepEqual(r.daemon.procs, before.procs); assert.equal(r.exec, '');
});
// Both saved PM2 lists must already hold ab955f0; a list left on c68c58b (before LW-20261223-003) refuses the switch.
for (const file of ['dump.pm2', 'dump.pm2.bak']) simTest('preflight refuses ' + file + ' still saved with c68c58b and changes nothing', box => {
  box.setMem(400 * 1024); const p = path.join(box.R, 'vhome/.pm2', file), before = fs.readFileSync(path.join(box.R, 'daemon.json'), 'utf8');
  const stale = fs.readFileSync(p, 'utf8').replaceAll('ab955f0', 'c68c58b'); assert(stale.includes('labwise-web-c68c58b')); fs.writeFileSync(p, stale);
  const r = simRun(box, 'switch-serial');
  // the helper masks the inner dump_previous as release_unconfirmed; the unmodified lists pass in the normal switch test
  assert.deepEqual([r.out.result, r.out.reason, r.out.phase, r.out.recoveryRequired, r.status, r.lockKept, r.marker], ['HOLD', 'release_unconfirmed', 'preflight', false, 2, false, false]);
  assert.equal(JSON.stringify(r.daemon), before); assert.equal(fs.readFileSync(p, 'utf8'), stale); assert.equal(r.exec, '');
});
simTest('preflight refuses a stopped c68c58b entry beside ab955f0 and changes nothing', box => {
  box.setMem(400 * 1024); const file = path.join(box.R, 'daemon.json'), d = JSON.parse(fs.readFileSync(file, 'utf8'));
  d.procs.push({ ...d.procs.find(x => x.name === 'labwise-web-ab955f0'), name: 'labwise-web-c68c58b', pid: 0, status: 'stopped', script: RELEASE_BASE + '/c68c58b/dist/server.js', cwd: RELEASE_BASE + '/c68c58b/dist' });
  fs.writeFileSync(file, JSON.stringify(d)); const r = simRun(box, 'switch-serial');
  assert.deepEqual([r.out.result, r.out.reason, r.out.recoveryRequired, r.status, r.lockKept, r.marker], ['HOLD', 'previous_state', false, 2, false, false]);
  assert.deepEqual(r.daemon.procs, d.procs); assert.equal(r.exec, '');
});
simTest('memory below 320MiB after stop restores the previous frontend and releases the lock', box => {
  box.setMem(320 * 1024 - 1); const r = simRun(box, 'switch-serial');
  assert.deepEqual([r.out.result, r.out.cause, r.out.recoveryRequired, r.status, r.lockKept, r.marker], ['ROLLED_BACK', 'capacity', false, 2, false, false]);
  assert.equal(procState(r.daemon), 'labwise-api-80e8a9b:online,labwise-web-ab955f0:online');
});
simTest('unhealthy candidate is deleted and the previous frontend restored', box => {
  box.setMem(400 * 1024); const r = simRun(box, 'switch-serial', { newHealth: 'unhealthy' });
  assert.deepEqual([r.out.result, r.out.cause, r.status, r.lockKept], ['ROLLED_BACK', 'check', 2, false]);
  assert.equal(procState(r.daemon), 'labwise-api-80e8a9b:online,labwise-web-ab955f0:online');
});
simTest('termination signal after stop restores, reports the signal, exits 2', box => {
  box.setMem(400 * 1024); const r = simRun(box, 'switch-serial', { signal: 'afterStop', startMs: 2000 });
  assert.deepEqual([r.out.result, r.out.cause, r.status, r.lockKept, r.marker], ['ROLLED_BACK', 'signal', 2, false, false]);
  assert.equal(procState(r.daemon), 'labwise-api-80e8a9b:online,labwise-web-ab955f0:online');
});
simTest('termination signal before stop changes nothing and releases the lock', box => {
  box.setMem(400 * 1024); const before = fs.readFileSync(path.join(box.R, 'daemon.json'), 'utf8');
  const r = simRun(box, 'switch-serial', { signal: 'beforeStop', listMs: 500 });
  assert.deepEqual(r.out, { result: 'HOLD', reason: 'signal', mode: 'serial', recoveryRequired: false });
  assert.deepEqual([r.status, r.lockKept, r.marker], [2, false, false]);
  assert.equal(JSON.stringify(r.daemon), before);
});
simTest('start request still pending at the deadline: ROLLBACK_FAILED, lock and marker kept; after the late start completes every mode is refused', box => {
  box.setMem(400 * 1024); const r = simRun(box, 'switch-serial', { start: 'never' });
  assert.deepEqual([r.out.result, r.out.restore, r.out.recoveryRequired, r.out.lockKept, r.out.markerWritten], ['ROLLBACK_FAILED', 'forward_unsettled', true, true, true]);
  assert.deepEqual([r.status, r.lockKept, r.marker], [2, true, true]);
  // the PM2 daemon completes the start it had accepted, after the helper is gone
  const pending = JSON.parse(fs.readFileSync(path.join(box.R, 'pending.json'), 'utf8'));
  const d = r.daemon; d.procs.push({ name: pending.opts.name, pid: 6001, status: 'online', autorestart: true, script: pending.opts.script, cwd: pending.opts.cwd, env: pending.opts.env, port: 3001, kind: 'new', health: 'healthy' });
  fs.writeFileSync(path.join(box.R, 'daemon.json'), JSON.stringify(d)); const frozen = JSON.stringify(d);
  for (const mode of ['switch-serial', 'switch', 'commit', 'rollback', 'preflight']) {
    const again = simRun(box, mode);
    assert.deepEqual([again.out.result, again.out.reason, again.out.recoveryRequired, again.status], ['HOLD', 'recovery_required', true, 2], mode);
    assert.equal(JSON.stringify(again.daemon), frozen, mode); assert(again.lockKept && again.marker, mode);
  }
});
simTest('restore that never finishes: ROLLBACK_FAILED timeout keeps lock and marker; re-entry refused', box => {
  box.setMem(100 * 1024); const r = simRun(box, 'switch-serial', { restart: 'never' });
  assert.deepEqual([r.out.result, r.out.restore, r.out.recoveryRequired, r.status, r.lockKept, r.marker], ['ROLLBACK_FAILED', 'timeout', true, 2, true, true]);
  const again = simRun(box, 'rollback'); assert.deepEqual([again.out.reason, again.status], ['recovery_required', 2]);
});
simTest('hard deadline after stop prints ROLLBACK_FAILED with recoveryRequired and keeps lock and marker', box => {
  box.setMem(400 * 1024); const r = simRun(box, 'switch-serial', { start: 'never', stuck: [15_000, 55_000] });
  assert.deepEqual(r.out, { result: 'ROLLBACK_FAILED', previousHealthy: false, saved: 'unknown', mode: 'serial', restore: 'hard_deadline', recoveryRequired: true, lockKept: true, markerWritten: true });
  assert.deepEqual([r.status, r.lockKept, r.marker], [2, true, true]);
  assert(r.ms >= 4000, 'hard deadline (228s scaled) fired after the forward deadline');
});
simTest('a lock left without a marker refuses every run and stays', box => {
  box.setMem(400 * 1024); fs.mkdirSync(path.join(box.R, 'vtmp/labwise-frontend-release.lock'));
  const before = fs.readFileSync(path.join(box.R, 'daemon.json'), 'utf8');
  const r = simRun(box, 'switch-serial');
  assert.deepEqual([r.out.result, r.out.reason, r.out.recoveryRequired, r.status, r.lockKept], ['HOLD', 'locked', false, 2, true]);
  assert.equal(JSON.stringify(r.daemon), before);
});
simTest('parallel switch is unchanged: low memory holds at the probe and releases the lock', box => {
  box.setMem(100 * 1024); const r = simRun(box, 'switch');
  assert.deepEqual([r.out.result, r.out.reason, r.out.phase, r.status, r.lockKept, r.marker], ['HOLD', 'probe_capacity', 'probe', 2, false, false]);
  assert.equal(procState(r.daemon), 'labwise-api-80e8a9b:online,labwise-web-ab955f0:online');
});
simTest('if every timer stalls and the loop empties, exit is 2 with a no_result line, never a silent 0', box => {
  box.setMem(400 * 1024); const r = simRun(box, 'switch-serial', { start: 'never', stuck: [15_000, 55_000, 228_000] });
  assert.deepEqual(r.out, { result: 'ROLLBACK_FAILED', reason: 'no_result', mode: 'serial', recoveryRequired: true, lockKept: true, markerWritten: true });
  assert.deepEqual([r.status, r.lockKept, r.marker], [2, true, true]);
  const s2 = simBox(); try { s2.setMem(400 * 1024); const b = simRun(s2, 'switch-serial', { listMs: 999, stuck: [999, 150_000, 228_000] });
    assert.deepEqual([b.out.result, b.out.reason, b.out.recoveryRequired, b.status], ['HOLD', 'no_result', false, 2]); } finally { fs.rmSync(s2.R, { recursive: true, force: true }); }
});
// LW-20261218-009: the static favicon route handler's promoted APP_ROUTE cache pair (Next 16.4.6 promoteSeed).
const { faviconCache, FAVICON_CACHE, FAVICON_SEED, digest: sha256hex } = require('./manifest.cjs');
const FAV_KEY = '/route-cache/APP_ROUTE/' + sha256hex('/favicon.ico/route') + '/$/favicon.ico';
const FAV_SEED_META = { status: 200, headers: { 'cache-control': 'public, max-age=0, must-revalidate', 'content-type': 'image/x-icon',
  'x-next-cache-tags': '_N_T_/layout,_N_T_/favicon.ico/layout,_N_T_/favicon.ico/route,_N_T_/favicon.ico' },
  routeCache: { key: FAV_KEY, owner: { kind: 'APP_ROUTE', sourceRoute: '/favicon.ico/route' }, isFallback: false } };
const FAV_ICON = Buffer.from(Array.from({ length: 25931 }, (_, i) => (i * 31 + 7) & 255));
function favFixture({ seedMeta = JSON.stringify(FAV_SEED_META), icon = FAV_ICON } = {}) {
  const root = fixture();
  writeAt(root, FAVICON_SEED + '.body', icon); writeAt(root, FAVICON_SEED + '.meta', seedMeta);
  return { root, hash: create(root) };
}
// What Next writes on the first request: the body copied, the seed meta plus routeCacheLastModified (seed body mtime).
function promote(root, over = {}) {
  const lastModified = Math.round(fs.statSync(path.join(root, FAVICON_SEED + '.body')).mtimeMs);
  const meta = over.metaText ?? JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(root, FAVICON_SEED + '.meta'), 'utf8')), routeCacheLastModified: lastModified });
  if (over.body !== false) writeAt(root, FAVICON_CACHE + '.body', over.bodyBytes ?? fs.readFileSync(path.join(root, FAVICON_SEED + '.body')));
  if (over.meta !== false) writeAt(root, FAVICON_CACHE + '.meta', meta);
  return lastModified;
}
const pinnedOf = root => JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'))).files;
const check = root => faviconCache(root, pinnedOf(root), files(root));
const { files } = require('./manifest.cjs');
test('favicon: cache path is the Next route-cache key of /favicon.ico/route', () => {
  assert.equal(FAVICON_CACHE, 'dist/.next/server/route-cache/APP_ROUTE/adb2ea089a587cf57dd95fa5b11714bc555600b8777692e029801fce568a54ac/$/favicon.ico');
  assert.equal(FAVICON_SEED, 'dist/.next/server/app/favicon.ico');
});
test('favicon: no promoted cache keeps the existing runtime and strict results', () => {
  const { root, hash } = favFixture();
  try { assert.equal(check(root), 'absent'); assert.equal(verify(root, hash), 8); assert.equal(verify(root, hash, true), 6); }
  finally { fs.rmSync(root, { recursive: true }); }
});
test('favicon: the exact promoted pair passes at runtime only; strict upload still refuses it', () => {
  const { root, hash } = favFixture();
  try { promote(root); assert.equal(check(root), 'ok'); assert.equal(verify(root, hash, true), 6);
    assert.throws(() => verify(root, hash), /files_mismatch/); }
  finally { fs.rmSync(root, { recursive: true }); }
});
test('favicon: the pair coexists with the existing APP_PAGE, images and fetch-cache allowances', () => {
  const { root, hash } = favFixture();
  try { promote(root); for (const file of routeData) writeAt(root, file, 'x');
    writeAt(root, 'dist/.next/cache/images/k/a.webp', 'img'); writeAt(root, 'dist/.next/cache/fetch-cache/k', 'f');
    assert.equal(verify(root, hash, true), 6); }
  finally { fs.rmSync(root, { recursive: true }); }
});
test('favicon: an allowed pair does not hide tampered code, helper or package files', () => {
  for (const target of ['dist/server.js', 'dist/.next/BUILD_ID', 'dist/.next/static/app.js', 'dist/public/logo.svg', 'scripts/release/switch.cjs', 'scripts/release/manifest.cjs']) {
    const { root, hash } = favFixture();
    try { promote(root); fs.writeFileSync(path.join(root, target), 'tampered'); assert.throws(() => verify(root, hash, true), /files_mismatch/, target); }
    finally { fs.rmSync(root, { recursive: true }); }
  }
});
const metaWith = (root, edit) => { const m = { ...FAV_SEED_META, routeCacheLastModified: Math.round(fs.statSync(path.join(root, FAVICON_SEED + '.body')).mtimeMs) }; return edit(JSON.parse(JSON.stringify(m))); };
const forged = {
  'body changed by one byte': [root => { const b = Buffer.from(FAV_ICON); b[100] ^= 1; promote(root, { bodyBytes: b }); }, 'body'],
  'body truncated': [root => promote(root, { bodyBytes: FAV_ICON.subarray(1) }), 'body'],
  'meta status changed': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => (m.status = 404, m))) }), 'meta_bytes'],
  'meta status as string': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => (m.status = '200', m))) }), 'meta_bytes'],
  'meta content-type header changed': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => (m.headers['content-type'] = 'text/html', m))) }), 'meta_bytes'],
  'meta header added': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => (m.headers['set-cookie'] = 'a=b', m))) }), 'meta_bytes'],
  'meta header removed': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => (delete m.headers['cache-control'], m))) }), 'meta_bytes'],
  'meta routeCache key changed': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => (m.routeCache.key += 'x', m))) }), 'meta_bytes'],
  'meta routeCache isFallback changed': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => (m.routeCache.isFallback = true, m))) }), 'meta_bytes'],
  'meta extra key': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => (m.cacheControl = { revalidate: 1 }, m))) }), 'meta_keys'],
  'meta missing routeCacheLastModified': [root => promote(root, { metaText: JSON.stringify(FAV_SEED_META) }), 'meta_keys'],
  'meta missing status': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => (delete m.status, m))) }), 'meta_keys'],
  'meta keys reordered': [root => promote(root, { metaText: JSON.stringify(metaWith(root, ({ headers, ...rest }) => ({ headers, ...rest }))) }), 'meta_keys'],
  'meta duplicate key': [root => { const m = metaWith(root, x => x); promote(root, { metaText: JSON.stringify(m).replace('{"status":200,', '{"status":500,"status":200,') }); }, 'meta_bytes'],
  'meta duplicate last-modified key': [root => { const m = metaWith(root, x => x); const t = JSON.stringify(m); promote(root, { metaText: t.slice(0, -1) + ',"routeCacheLastModified":' + m.routeCacheLastModified + '}' }); }, 'meta_bytes'],
  'meta pretty-printed (set() format)': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => m), null, 2) }), 'meta_bytes'],
  'meta trailing newline': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => m)) + '\n' }), 'meta_bytes'],
  'meta lastModified as string': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => (m.routeCacheLastModified = String(m.routeCacheLastModified), m))) }), 'meta_last_modified'],
  'meta lastModified fractional': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => (m.routeCacheLastModified += 0.5, m))) }), 'meta_last_modified'],
  'meta lastModified negative': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => (m.routeCacheLastModified = -1, m))) }), 'meta_last_modified'],
  'meta lastModified not the seed mtime': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => (m.routeCacheLastModified += 2, m))) }), 'meta_last_modified'],
  'meta lastModified null': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => (m.routeCacheLastModified = null, m))) }), 'meta_last_modified'],
  'meta not JSON (truncated)': [root => promote(root, { metaText: JSON.stringify(metaWith(root, m => m)).slice(0, -1) }), 'meta_keys'],
  'meta JSON array': [root => promote(root, { metaText: '[]' }), 'meta_keys'],
  'meta invalid UTF-8': [root => writeAt(root, FAVICON_CACHE + '.meta', Buffer.from([0x7b, 0xff, 0x7d])) || promote(root, { meta: false }), 'meta_encoding'],
  'body alone': [root => promote(root, { meta: false }), 'unpaired'],
  'meta alone': [root => promote(root, { body: false }), 'unpaired'],
  'seed body changed after build': [root => { promote(root); fs.writeFileSync(path.join(root, FAVICON_SEED + '.body'), 'x'); }, 'seed'],
  'seed meta changed after build': [root => { promote(root); fs.appendFileSync(path.join(root, FAVICON_SEED + '.meta'), ' '); }, 'seed'],
  'seed body missing': [root => { promote(root); fs.unlinkSync(path.join(root, FAVICON_SEED + '.body')); }, 'seed'],
  'seed meta missing': [root => { promote(root); fs.unlinkSync(path.join(root, FAVICON_SEED + '.meta')); }, 'seed'],
};
for (const [label, [forge, reason]] of Object.entries(forged)) test('favicon refuses: ' + label, () => {
  const { root, hash } = favFixture();
  try { forge(root); assert.equal(check(root), reason); assert.throws(() => verify(root, hash, true), /files_mismatch/); }
  finally { fs.rmSync(root, { recursive: true }); }
});
for (const [label, seedMeta] of [
  ['seed already carrying routeCacheLastModified', JSON.stringify({ ...FAV_SEED_META, routeCacheLastModified: 1 })],
  ['seed with another route key', JSON.stringify({ ...FAV_SEED_META, routeCache: { ...FAV_SEED_META.routeCache, key: '/route-cache/APP_ROUTE/' + 'a'.repeat(64) + '/$/favicon.ico' } })],
  ['seed with another owner', JSON.stringify({ ...FAV_SEED_META, routeCache: { ...FAV_SEED_META.routeCache, owner: { kind: 'APP_ROUTE', sourceRoute: '/icon/route' } } })],
  ['seed with status 404', JSON.stringify({ ...FAV_SEED_META, status: 404 })],
  ['seed with a non-string header', JSON.stringify({ ...FAV_SEED_META, headers: { 'x-a': ['1'] } })],
  ['seed pretty-printed', JSON.stringify(FAV_SEED_META, null, 2)],
  ['seed with an extra key', JSON.stringify({ ...FAV_SEED_META, cacheControl: { revalidate: false } })],
]) test('favicon refuses an unexpected build seed: ' + label, () => {
  const { root, hash } = favFixture({ seedMeta });
  try { promote(root); assert.equal(check(root), 'seed_meta'); assert.throws(() => verify(root, hash, true), /files_mismatch/); }
  finally { fs.rmSync(root, { recursive: true }); }
});
test('favicon refuses a pair when the build never had the favicon seed', () => {
  const root = fixture();
  try { const hash = create(root); writeAt(root, FAVICON_CACHE + '.body', FAV_ICON); writeAt(root, FAVICON_CACHE + '.meta', JSON.stringify({ ...FAV_SEED_META, routeCacheLastModified: 1 }));
    assert.equal(check(root), 'seed'); assert.throws(() => verify(root, hash, true), /files_mismatch/); }
  finally { fs.rmSync(root, { recursive: true }); }
});
for (const [label, file] of [
  ['another owner hash', 'dist/.next/server/route-cache/APP_ROUTE/' + sha256hex('/icon.ico/route') + '/$/favicon.ico'],
  ['an uppercase owner hash', 'dist/.next/server/route-cache/APP_ROUTE/' + sha256hex('/favicon.ico/route').toUpperCase() + '/$/favicon.ico'],
  ['another page path', 'dist/.next/server/route-cache/APP_ROUTE/' + sha256hex('/favicon.ico/route') + '/$/icon.png'],
  ['a nested page path', 'dist/.next/server/route-cache/APP_ROUTE/' + sha256hex('/favicon.ico/route') + '/$/x/favicon.ico'],
  ['another APP_ROUTE (sitemap)', 'dist/.next/server/route-cache/APP_ROUTE/' + sha256hex('/sitemap.xml/route') + '/$/sitemap.xml'],
  ['the APP_PAGE kind', 'dist/.next/server/route-cache/APP_PAGE/' + sha256hex('/favicon.ico/route') + '/$/favicon.ico'],
  ['the PAGES kind', 'dist/.next/server/route-cache/PAGES/' + sha256hex('/favicon.ico/route') + '/$/favicon.ico'],
  ['no $ prefix', 'dist/.next/server/route-cache/APP_ROUTE/' + sha256hex('/favicon.ico/route') + '/favicon.ico'],
]) test('favicon refuses a correct-looking pair at ' + label, () => {
  const { root, hash } = favFixture();
  try { const m = JSON.stringify({ ...FAV_SEED_META, routeCacheLastModified: Math.round(fs.statSync(path.join(root, FAVICON_SEED + '.body')).mtimeMs) });
    writeAt(root, file + '.body', FAV_ICON); writeAt(root, file + '.meta', m);
    assert.equal(check(root), 'absent'); assert.throws(() => verify(root, hash, true), /files_mismatch/); }
  finally { fs.rmSync(root, { recursive: true }); }
});
for (const [label, extra] of [['a leftover atomic temp file', '.body.0f8fad5b-d9cb-469f-a165-70867728950e.tmp'], ['a third sibling', '.rsc'], ['a .json sibling', '.json']])
  test('favicon refuses the valid pair with ' + label + ' beside it', () => {
    const { root, hash } = favFixture();
    try { promote(root); writeAt(root, FAVICON_CACHE + extra, 'x'); assert.equal(check(root), 'ok'); assert.throws(() => verify(root, hash, true), /files_mismatch/); }
    finally { fs.rmSync(root, { recursive: true }); }
  });
test('favicon refuses a pair whose bytes change between enumeration and the check', () => {
  const { root, hash } = favFixture();
  try { promote(root); const seen = files(root); const lm = JSON.parse(fs.readFileSync(path.join(root, FAVICON_CACHE + '.meta'))).routeCacheLastModified;
    fs.writeFileSync(path.join(root, FAVICON_CACHE + '.meta'), JSON.stringify({ ...FAV_SEED_META, routeCacheLastModified: lm }) + ' ');
    assert.equal(faviconCache(root, pinnedOf(root), seen), 'changed'); }
  finally { fs.rmSync(root, { recursive: true }); }
});
test('favicon refuses a pair once the seed body mtime no longer matches the recorded value', () => {
  const { root, hash } = favFixture();
  try { promote(root); const t = fs.statSync(path.join(root, FAVICON_SEED + '.body')).mtimeMs / 1000 + 5; fs.utimesSync(path.join(root, FAVICON_SEED + '.body'), t, t);
    assert.equal(check(root), 'meta_last_modified'); assert.throws(() => verify(root, hash, true), /files_mismatch/); }
  finally { fs.rmSync(root, { recursive: true }); }
});
test('favicon accepts both mtime roundings Node uses for lastModified (truncated and rounded)', () => {
  const { root, hash } = favFixture();
  try { const ms = 1766050000123.789; fs.utimesSync(path.join(root, FAVICON_SEED + '.body'), ms / 1000, ms / 1000);
    const actualMs = fs.statSync(path.join(root, FAVICON_SEED + '.body')).mtimeMs;
    for (const lm of [Math.trunc(actualMs), Math.round(actualMs)]) { promote(root, { metaText: JSON.stringify({ ...FAV_SEED_META, routeCacheLastModified: lm }) }); assert.equal(check(root), 'ok', String(lm)); assert.equal(verify(root, hash, true), 6); } }
  finally { fs.rmSync(root, { recursive: true }); }
});
test('favicon: a pair already pinned by the build manifest stays under the exact comparison', () => {
  const root = fixture();
  try { writeAt(root, FAVICON_SEED + '.body', FAV_ICON); writeAt(root, FAVICON_SEED + '.meta', JSON.stringify(FAV_SEED_META)); promote(root);
    const hash = create(root); assert.equal(check(root), 'pinned'); assert.equal(verify(root, hash, true), 8);
    fs.appendFileSync(path.join(root, FAVICON_CACHE + '.meta'), ' '); assert.throws(() => verify(root, hash, true), /files_mismatch/); }
  finally { fs.rmSync(root, { recursive: true }); }
});
test('favicon: a changed manifest.json is still refused before any cache rule', () => {
  const { root, hash } = favFixture();
  try { promote(root); fs.appendFileSync(path.join(root, 'manifest.json'), ' '); assert.throws(() => verify(root, hash, true), /manifest_hash/); }
  finally { fs.rmSync(root, { recursive: true }); }
});
test('favicon refuses a linked owner directory', () => {
  const { root, hash } = favFixture(), outside = fixture();
  try { const dir = path.join(root, path.dirname(path.dirname(FAVICON_CACHE))); fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.symlinkSync(outside, dir, process.platform === 'win32' ? 'junction' : 'dir'); assert.throws(() => verify(root, hash, true), /link/); }
  finally { fs.rmSync(root, { recursive: true }); fs.rmSync(outside, { recursive: true }); }
});
test('favicon refuses a symbolic link in place of the cache body', { skip: process.platform === 'win32' && 'file symlinks need privileges on Windows' }, () => {
  const { root, hash } = favFixture();
  try { promote(root, { body: false }); fs.symlinkSync(path.join(root, FAVICON_SEED + '.body'), path.join(root, FAVICON_CACHE + '.body')); assert.throws(() => verify(root, hash, true), /link/); }
  finally { fs.rmSync(root, { recursive: true }); }
});
test('favicon refuses a directory in place of the cache meta', () => {
  const { root, hash } = favFixture();
  try { promote(root, { meta: false }); fs.mkdirSync(path.join(root, FAVICON_CACHE + '.meta')); writeAt(root, FAVICON_CACHE + '.meta/x', 'x');
    assert.throws(() => verify(root, hash, true), /files_mismatch/); }
  finally { fs.rmSync(root, { recursive: true }); }
});
