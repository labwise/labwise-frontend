'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { create, verify, routeCacheData } = require('./manifest.cjs');
const { makeInfo, checkInfo } = require('./artifact.cjs');
const { apiOf, checkNew, checkDump, fingerprint, switchCore, commitCore, rollbackCore, API, API_BASE, RELEASE_BASE, SAFE, OLD_FP } = require('./switch.cjs');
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
  const previous = { name: 'labwise-web-7377c5c', pm_exec_path: '/home/ec2-user/labwise-frontend-releases/7377c5c/dist/server.js',
    pm_cwd: '/home/ec2-user/labwise-frontend-releases/7377c5c/dist' };
  checkDump([api(), previous], SHA, false);
  previous.pm_cwd = '/unexpected'; assert.throws(() => checkDump([api(), previous], SHA, false));
});
function ops(failing) {
  const calls = [], proxy = {};
  for (const method of ['preflight','probe','backup','stopOld','startNew','checkNew','restoreOld','checkOld','dumpUnchanged','stage','backupValid','deleteOld','saveAndVerify']) {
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
test('prior frontend is exactly 7377c5c and an older valid-looking release is refused',()=>{
  const previous={name:'labwise-web-7377c5c',pm_exec_path:RELEASE_BASE+'/7377c5c/dist/server.js',pm_cwd:RELEASE_BASE+'/7377c5c/dist'};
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

// LW-20261214-001: previous frontend observed in production (LW-20261213-005, user-run read)
const prev7377 = () => ({ name: 'labwise-web-7377c5c', pm_exec_path: RELEASE_BASE + '/7377c5c/dist/server.js', pm_cwd: RELEASE_BASE + '/7377c5c/dist' });
test('previous frontend pin is the observed 7377c5c fingerprint df17a5383b14655a', () => {
  assert.equal(OLD_FP, 'df17a5383b14655a');
  assert.equal(fingerprint(prev7377()), OLD_FP);
  checkDump([api(), prev7377()], SHA, false);
});
for (const [label, change] of [
  ['the former d717aa5 pin', () => ({ name: 'labwise-web-d717aa5', pm_exec_path: RELEASE_BASE + '/d717aa5/dist/server.js', pm_cwd: RELEASE_BASE + '/d717aa5/dist' })],
  ['a renamed process on the same files', row => ({ ...row, name: 'labwise-web-7377c5d' })],
  ['the same name on another script', row => ({ ...row, pm_exec_path: RELEASE_BASE + '/7377c5c/dist/other.js' })],
  ['the same name in another cwd', row => ({ ...row, pm_cwd: RELEASE_BASE + '/7377c5c' })],
  ['the candidate itself', () => ({ name: 'labwise-web-1234567', pm_exec_path: RELEASE_BASE + '/1234567/dist/server.js', pm_cwd: RELEASE_BASE + '/1234567/dist' })],
]) test('previous frontend fingerprint refuses ' + label, () => {
  const row = change(prev7377());
  assert.notEqual(fingerprint(row), OLD_FP);
  assert.throws(() => checkDump([api(), row], SHA, false), /dump_previous/);
});
test('backend pin is unchanged by the frontend pin update', () => {
  checkDump([api(), prev7377()], SHA, false);
  for (const key of Object.keys(SAFE)) { const row = api(); row.pm2_env.env[key] = 'WRONG'; assert.throws(() => checkDump([row, prev7377()], SHA, false), /dump_api/); }
  const moved = api(); moved.pm2_env.pm_cwd = '/elsewhere'; assert.throws(() => checkDump([moved, prev7377()], SHA, false), /dump_api/);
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
