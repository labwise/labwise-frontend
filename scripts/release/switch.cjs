'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const { verify, digest } = require('./manifest.cjs');
const API = 'labwise-api-80e8a9b';
const API_BASE = '/home/ec2-user/labwise-backend';
const RELEASE_BASE = '/home/ec2-user/labwise-frontend-releases';
// Previous frontend labwise-web-ab955f0: started by LW-20261216-004 switch-serial (checkNew: name,
// releases/ab955f0/dist/server.js, cwd releases/ab955f0/dist) and confirmed in both saved PM2 lists by LW-20261223-003 (2026-12-24).
// The former pin a709d25543a69429 (labwise-web-c68c58b) is no longer the running frontend. (LW-20261218-004)
const OLD_FP = '6c476065ec7b1e6a';
const SAFE = { NODE_ENV: 'production', DB_SYNCHRONIZE: 'false', AUTO_CANCEL_CRON_ENABLED: 'false', DORMANT_CRON_ENABLED: 'false', PORT: '3000' };
let phase = 'setup';
// Set when a serial run ends with its outcome unknown; printed as a fixed field on every HOLD line.
let recoveryRequired = false;
const pe = row => row.pm2_env || row;
const name = row => row.name || pe(row).name;
const envValue = (row, key) => Object.hasOwn(pe(row).env || {}, key) ? pe(row).env[key] : pe(row)[key];
const fingerprint = row => digest([name(row), pe(row).pm_exec_path, pe(row).pm_cwd].join('\0')).slice(0, 16);
function apiOf(rows, expectedPid) {
  if (!Array.isArray(rows)) throw new Error('list');
  const hits = rows.filter(row => name(row) === API);
  if (hits.length !== 1) throw new Error('api_count');
  const row = hits[0], p = pe(row);
  if (p.status !== 'online' || p.autorestart !== true || !Number.isInteger(row.pid) || row.pid <= 0 ||
      p.pm_exec_path !== API_BASE + '/releases/80e8a9b/dist/main.js' || p.pm_cwd !== API_BASE ||
      Object.entries(SAFE).some(([key, value]) => String(envValue(row, key)) !== value) ||
      (expectedPid !== undefined && row.pid !== expectedPid)) throw new Error('api_changed');
  return row;
}
function oldOf(rows) { return rows.filter(row => fingerprint(row) === OLD_FP); }
function newOf(rows, sha) { return rows.filter(row => name(row) === 'labwise-web-' + sha.slice(0, 7)); }
function checkNew(row, sha, live) {
  const dir = RELEASE_BASE + '/' + sha.slice(0, 7) + '/dist', p = pe(row);
  if (name(row) !== 'labwise-web-' + sha.slice(0, 7) || p.pm_exec_path !== dir + '/server.js' || p.pm_cwd !== dir ||
      p.autorestart !== true || String(envValue(row, 'PORT')) !== '3001' ||
      envValue(row, 'NODE_ENV') !== 'production' || envValue(row, 'HOSTNAME') !== '127.0.0.1' ||
      (live && (p.status !== 'online' || !Number.isInteger(row.pid) || row.pid <= 0))) throw new Error('new_invalid');
}
function checkDump(rows, sha, wantNew) {
  if (!Array.isArray(rows) || rows.length !== 2) throw new Error('dump_count');
  // PM2 dumps do not guarantee live PIDs/status. Only persisted API identity/env are checked here.
  const api = rows.find(row => name(row) === API);
  if (!api || pe(api).pm_exec_path !== API_BASE + '/releases/80e8a9b/dist/main.js' || pe(api).pm_cwd !== API_BASE ||
      pe(api).autorestart !== true || Object.entries(SAFE).some(([k, v]) => String(envValue(api, k)) !== v)) throw new Error('dump_api');
  const rest = rows.filter(row => name(row) !== API);
  if (rest.length !== 1) throw new Error('dump_roles');
  if (wantNew) checkNew(rest[0], sha, false);
  else if (fingerprint(rest[0]) !== OLD_FP) throw new Error('dump_previous');
}
async function switchCore(ops) {
  await ops.preflight();
  await ops.probe();
  await ops.backup();
  try {
    await ops.stopOld();
    await ops.startNew();
    await ops.checkNew();
    await ops.stage('switched');
    return { result: 'SWITCHED', changed: true, saved: false };
  } catch {
    try {
      await ops.restoreOld();
      await ops.checkOld();
      await ops.dumpUnchanged();
      await ops.stage('rolledback');
      return { result: 'ROLLED_BACK', previousHealthy: true, saved: false };
    } catch { return { result: 'ROLLBACK_FAILED', previousHealthy: false, saved: 'unknown' }; }
  }
}
// Serial mode (LW-20261214-004), chosen only by the exact mode word 'switch-serial'. The previous frontend is
// stopped before the unchanged 320MiB check, so the candidate never runs beside it (the parallel probe needs
// that room while both run). From the moment stop is requested, an error, the forward deadline or a
// catchable signal (ctl.interrupt) ends the forward path for good (ctl.gate.aborted) and starts one restore
// bounded by ctl.restoreMs and judged by real health. A forward step still in flight is awaited for
// ctl.settleMs; if it settles only during the restore, previous health is checked once more after it, so a
// late start can never be reported as recovered. pm2 save is never called here.
async function serialSwitchCore(ops, ctl) {
  await ops.preflight();
  await ops.backup();
  const gate = ctl.gate;
  let at = 'stop', settled = false;
  const step = async (name, fn) => { if (gate.aborted) throw new Error('aborted'); at = name; await fn(); };
  ctl.onStop();
  const forward = (async () => {
    await step('stop', () => ops.stopOld());
    await step('capacity', () => ops.capacity());
    await step('start', () => ops.startNew());
    await step('check', () => ops.checkNew());
    await step('stage', () => ops.stage('switched'));
  })();
  const tracked = forward.then(() => { settled = true; return { ok: true }; },
    error => { settled = true; return { ok: false, cause: error && error.message === 'capacity_unreadable' ? 'capacity_unreadable' : at }; });
  const first = await Promise.race([tracked, ctl.interrupt.then(why => ({ ok: false, cause: why === 'signal' ? 'signal' : 'deadline' }))]);
  if (first.ok && !gate.aborted) return { result: 'SWITCHED', changed: true, saved: false, mode: 'serial', recoveryRequired: false };
  gate.aborted = true;
  const cause = first.ok ? (ctl.reason === 'signal' ? 'signal' : 'deadline') : first.cause;
  await Promise.race([tracked, ctl.wait(ctl.settleMs)]);
  const settledBefore = settled;
  const restore = (async () => {
    await ops.restoreOld();
    await ops.checkOld();
    await ops.dumpUnchanged();
    if (!settledBefore) {
      await Promise.race([tracked, ctl.wait(ctl.settleMs)]);
      if (!settled) throw new Error('forward_unsettled');
      await ops.checkOld();
    }
    await ops.stage('rolledback');
  })();
  const outcome = await Promise.race([restore.then(() => 'ok', error => (error && error.message === 'forward_unsettled' ? 'forward_unsettled' : 'failed')),
    ctl.wait(ctl.restoreMs).then(() => 'timeout')]);
  if (outcome === 'ok') return { result: 'ROLLED_BACK', previousHealthy: true, saved: false, mode: 'serial', cause, recoveryRequired: false };
  // Not recovered, or a forward/restore request may still be running in the PM2 daemon: a person must check first.
  return { result: 'ROLLBACK_FAILED', previousHealthy: false, saved: 'unknown', mode: 'serial', cause, restore: outcome, recoveryRequired: true };
}
const MEM_FLOOR_KIB = 320 * 1024;
// Exactly one "MemAvailable: <digits> kB" line, otherwise null (unreadable is not the same as low).
function memAvailableKiB(text) {
  const hits = String(text).split('\n').filter(line => line.startsWith('MemAvailable:'));
  const m = hits.length === 1 && /^MemAvailable:\s+(\d{1,13}) kB\s*$/.exec(hits[0]);
  return m ? Number(m[1]) : null;
}
// Serial capacity verdict after the previous frontend is stopped: unreadable and low are different failures.
function checkCapacity(meminfo) {
  const available = memAvailableKiB(meminfo);
  if (available === null) throw new Error('capacity_unreadable');
  if (available < MEM_FLOOR_KIB) throw new Error('capacity');
}
// Release state accepted by commit/rollback. Rollback alone also accepts the state an interrupted serial
// switch can leave (previous stopped, candidate absent or not online) so the reviewed manual path can restore it.
function releaseStateOk(rows, sha, mode) {
  const fresh = newOf(rows, sha), old = oldOf(rows);
  if (mode === 'rollback' && fresh.length === 0) return rows.length === 2 && old.length === 1 && pe(old[0]).status === 'stopped';
  if (fresh.length !== 1 || ![2, 3].includes(rows.length) || old.length !== rows.length - 2 || (old.length && pe(old[0]).status !== 'stopped')) return false;
  checkNew(fresh[0], sha, mode !== 'rollback');
  return true;
}
async function commitCore(ops) {
  await ops.preflight();
  await ops.backupValid();
  await ops.checkNew();
  try {
    await ops.deleteOld();
    await ops.saveAndVerify(true);
    await ops.stage('committed');
    return { result: 'COMMITTED', saved: true, bootDumps: 2, mode600: true, backendUnchanged: true };
  } catch { return { result: 'COMMIT_HELD', saved: 'unknown', backupKept: true }; }
}
async function rollbackCore(ops) {
  await ops.preflight();
  await ops.backupValid();
  try {
    await ops.restoreOld();
    await ops.checkOld();
    await ops.saveAndVerify(false);
    await ops.stage('rolledback');
    return { result: 'ROLLED_BACK', previousHealthy: true, saved: true, bootDumps: 2, mode600: true, backendUnchanged: true };
  } catch { return { result: 'ROLLBACK_FAILED', previousHealthy: false, saved: 'unknown', backupKept: true }; }
}
function privateRead(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const s = fs.fstatSync(fd);
    if (!s.isFile() || s.uid !== process.getuid() || (s.mode & 511) !== 384) throw new Error('private_file');
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}
function privateWrite(file, bytes, exclusive = false) {
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW |
    (exclusive ? fs.constants.O_EXCL : fs.constants.O_TRUNC), 0o600);
  try { fs.fchmodSync(fd, 0o600); fs.writeFileSync(fd, bytes); } finally { fs.closeSync(fd); }
}
function actualEnv(pid) {
  if (fs.statSync('/proc/' + pid).uid !== process.getuid()) throw new Error('process_owner');
  return Object.fromEntries(fs.readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0').filter(x => x.includes('=')).map(x => {
    const at = x.indexOf('='); return [x.slice(0, at), x.slice(at + 1)];
  }));
}
function listeners(port) {
  return execFileSync('ss', ['-ltnpH', 'sport = :' + port], { stdio: 'pipe', timeout: 5000 }).toString().trim().split('\n').filter(Boolean);
}
function portOwner(port, pid) {
  const lines = listeners(port);
  if (!lines.length || lines.some(line => {
    const pids = [...line.matchAll(/pid=(\d+)/g)].map(m => Number(m[1]));
    return !pids.length || pids.some(p => p !== pid);
  })) throw new Error('port_owner');
}
function get(port, url) {
  return new Promise((resolve, reject) => {
    const req = http.get('http://127.0.0.1:' + port + url, res => {
      let text = '';
      res.on('data', bytes => { text += bytes; if (text.length > 2_000_000) req.destroy(new Error('limit')); });
      res.on('end', () => res.statusCode === 200 ? resolve(text) : reject(new Error('status')));
    });
    req.setTimeout(5000, () => req.destroy(new Error('timeout'))); req.on('error', reject);
  });
}
async function health(port, candidate) {
  const home = await get(port, '/');
  const register = await get(port, '/register');
  await get(port, '/products');
  if (candidate && (!home.includes('상품 찾기') || home.includes('10,000종') || !register.includes('min-w-0'))) throw new Error('wrong_screen');
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function retry(fn, attempts = 30, stop = () => false) {
  for (let i = 0; i < attempts; i++) {
    if (stop()) throw new Error('aborted');
    try { return await fn(); } catch { if (stop()) throw new Error('aborted'); if (i === attempts - 1) throw new Error('health_timeout'); await sleep(500); }
  }
}
async function run() {
  const [mode, sha, expected] = process.argv.slice(2);
  if (!['preflight', 'switch', 'switch-serial', 'commit', 'rollback'].includes(mode) || !/^[0-9a-f]{40}$/.test(sha) || !/^[0-9a-f]{64}$/.test(expected)) throw new Error('usage');
  if (process.getuid() === 0 || os.userInfo().username !== 'ec2-user') throw new Error('user');
  const home = process.env.PM2_HOME || os.homedir() + '/.pm2';
  if (fs.realpathSync(home) !== home || !fs.lstatSync(home + '/rpc.sock').isSocket() || !fs.lstatSync(home + '/pub.sock').isSocket()) throw new Error('daemon');
  const pidFd = fs.openSync(home + '/pm2.pid', fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let daemon;
  try {
    const st = fs.fstatSync(pidFd);
    if (!st.isFile() || st.uid !== process.getuid()) throw new Error('daemon');
    daemon = Number(fs.readFileSync(pidFd, 'utf8').trim());
  } finally { fs.closeSync(pidFd); }
  if (!Number.isInteger(daemon) || daemon <= 0) throw new Error('daemon');
  process.kill(daemon, 0);
  const root = process.env.LW_PM2_ROOT;
  if (!root || fs.realpathSync(root) !== root || require(root + '/package.json').version !== '7.0.1') throw new Error('pm2_version');
  const rel = RELEASE_BASE + '/' + sha.slice(0, 7), backup = home + '/lw-front-backup-' + sha.slice(0, 7);
  const lock = '/tmp/labwise-frontend-release.lock';
  // LW-20261214-004: an unknown serial outcome leaves this marker (it survives reboot, unlike /tmp) and the lock.
  // Every mode refuses while either exists; only the documented manual check may remove them.
  const marker = home + '/lw-front-recovery-required.json';
  let markerPresent = true;
  try { fs.lstatSync(marker); } catch (error) { if (error.code === 'ENOENT') markerPresent = false; }
  if (markerPresent) { recoveryRequired = true; throw new Error('recovery_required'); }
  try { fs.mkdirSync(lock); } catch (error) { throw new Error(error.code === 'EEXIST' ? 'locked' : 'lock'); }
  console.log = console.warn = console.error = () => {};
  const pm2 = require(root);
  const call = (method, ...args) => new Promise((resolve, reject) => pm2[method](...args, (e, value) => e ? reject(new Error('pm2_operation')) : resolve(value)));
  let activeProbe;
  const serial = mode === 'switch-serial';
  // gate: set once the serial forward path is abandoned; shared retry loops then stop at their next turn.
  const gate = { aborted: false };
  let fireInterrupt;
  const ctl = { gate, stopStarted: false, reason: null, settleMs: 15_000, restoreMs: 55_000,
    interrupt: new Promise(resolve => { fireInterrupt = resolve; }),
    wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
    onStop() { ctl.stopStarted = true; } };
  const interrupt = why => { if (ctl.reason) return; ctl.reason = why; gate.aborted = true; fireInterrupt(why); };
  // Exiting this process does not cancel a request already sent to the PM2 daemon. When the outcome is unknown
  // the lock is kept and the marker written, so nothing runs again until a person has checked the state.
  let keepLock = false;
  const holdForRecovery = reason => {
    keepLock = true; recoveryRequired = true;
    try { privateWrite(marker, JSON.stringify({ version: 1, recoveryRequired: true, mode: 'serial', sha, reason: String(reason) }), true); return true; }
    catch { return false; }
  };
  let printed = false, hardTimer;
  const quit = (text, uncertain) => {
    const markerWritten = uncertain ? holdForRecovery('hard_deadline') : null;
    try { pm2.disconnect(); } catch {}
    if (!keepLock) { try { fs.rmdirSync(lock); } catch {} }
    printed = true;
    process.stdout.write(uncertain ? text.replace(/}$/, ',"recoveryRequired":true,"lockKept":true,"markerWritten":' + markerWritten + '}') + '\n' : text + '\n');
    process.exit(2);
  };
  if (serial) {
    // Before stop nothing has changed: stop with HOLD. After stop: restore through serialSwitchCore.
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => {
      if (ctl.stopStarted) interrupt('signal'); else quit('{"result":"HOLD","reason":"signal","mode":"serial","recoveryRequired":false}', false);
    });
    // Forward 150s + settle 15s + restore 55s stay below this, and this stays below the 4m ssh command timeout.
    hardTimer = setTimeout(() => (ctl.stopStarted ? quit('{"result":"ROLLBACK_FAILED","previousHealthy":false,"saved":"unknown","mode":"serial","restore":"hard_deadline"}', true)
      : quit('{"result":"HOLD","reason":"deadline","mode":"serial","recoveryRequired":false}', false)), 228_000);
    // If nothing is left to run and no result was printed, never end silently with exit code 0.
    process.on('exit', () => {
      if (printed) return;
      const uncertain = ctl.stopStarted, markerWritten = uncertain ? holdForRecovery('no_result') : null;
      process.stdout.write(JSON.stringify({ result: uncertain ? 'ROLLBACK_FAILED' : 'HOLD', reason: 'no_result', mode: 'serial', recoveryRequired: uncertain,
        ...(uncertain ? { lockKept: true, markerWritten } : {}) }) + '\n');
      process.exitCode = 2;
    });
  }
  const timer = setTimeout(() => {
    if (serial && ctl.stopStarted) { interrupt('deadline'); return; }
    if (activeProbe) activeProbe.kill('SIGTERM');
    pm2.disconnect();
    try { fs.rmdirSync(lock); } catch {}
    process.stdout.write('{"result":"HOLD","reason":"deadline"}\n'); process.exit(2);
  }, 150_000);
  let state, original, apiPid, previous;
  const dumpFiles = ['dump.pm2', 'dump.pm2.bak'];
  function readState() {
    const st = fs.lstatSync(backup);
    if (!st.isDirectory() || st.isSymbolicLink() || fs.realpathSync(backup) !== backup || st.uid !== process.getuid() || (st.mode & 511) !== 448) throw new Error('backup_directory');
    const data = JSON.parse(privateRead(backup + '/state.json'));
    if (data.version !== 1 || data.sha !== sha || data.manifest !== expected || !data.previous || fingerprint({ name: data.previous.name, pm_exec_path: data.previous.script, pm_cwd: data.previous.cwd }) !== OLD_FP) throw new Error('backup_state');
    return data;
  }
  async function checkedApi(rows) {
    const api = apiOf(rows, apiPid);
    const env = actualEnv(api.pid);
    if (Object.entries(SAFE).some(([k, v]) => env[k] !== v)) throw new Error('actual_api_env');
    portOwner(3000, api.pid); return api;
  }
  const ops = {
    async preflight() {
      phase = 'preflight';
      const rows = await call('list');
      if (mode === 'switch' || mode === 'switch-serial' || mode === 'preflight') {
        const api = apiOf(rows); apiPid = api.pid;
        const old = oldOf(rows);
        if (rows.length !== 2 || old.length !== 1 || pe(old[0]).status !== 'online' || newOf(rows, sha).length) throw new Error('previous_state');
        previous = old[0];
        if (!fs.lstatSync(pe(previous).pm_exec_path).isFile() || fs.realpathSync(pe(previous).pm_cwd) !== pe(previous).pm_cwd) throw new Error('previous_files');
        portOwner(3001, previous.pid);
        if (actualEnv(previous.pid).PORT !== '3001') throw new Error('previous_env');
        original = dumpFiles.map(file => privateRead(home + '/' + file));
        original.forEach(bytes => checkDump(JSON.parse(bytes), sha, false));
        if ((mode === 'switch' || serial) && fs.existsSync(backup)) throw new Error('backup_exists');
        const disk = fs.statfsSync('/home/ec2-user');
        if (disk.bavail * disk.bsize < 512 * 1024 * 1024) throw new Error('disk_capacity');
      } else {
        state = readState(); apiPid = state.apiPid;
        if (!releaseStateOk(rows, sha, mode)) throw new Error('release_state');
      }
      await checkedApi(rows);
      // Upload pins every file. Next.js later updates its documented ISR/image/fetch caches.
      // Activation keeps all executable/static/package files pinned and allows only those cache paths.
      if (mode !== 'preflight') verify(rel, expected, true);
    },
    async probe() {
      phase = 'probe';
      if (listeners(3103).length) throw new Error('probe_port');
      const memory = fs.readFileSync('/proc/meminfo', 'utf8').match(/^MemAvailable:\s+(\d+) kB$/m);
      if (!memory || Number(memory[1]) < MEM_FLOOR_KIB) throw new Error('probe_capacity');
      const probe = spawn(process.execPath, [rel + '/dist/server.js'], { cwd: rel + '/dist', stdio: 'ignore', env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=192', NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: '3103' } });
      activeProbe = probe;
      probe.on('error', () => {});
      try { await retry(async () => { portOwner(3103, probe.pid); await health(3103, true); }); }
      finally {
        probe.kill('SIGTERM');
        await retry(async () => { if (listeners(3103).length) throw new Error('probe_alive'); }, 15);
        activeProbe = undefined;
      }
    },
    async backup() {
      phase = 'backup';
      fs.mkdirSync(backup, { mode: 0o700 });
      const sums = {};
      for (let i = 0; i < dumpFiles.length; i++) {
        if (!privateRead(home + '/' + dumpFiles[i]).equals(original[i])) throw new Error('dump_changed');
        privateWrite(backup + '/' + dumpFiles[i], original[i], true); sums[dumpFiles[i]] = digest(original[i]);
      }
      state = { version: 1, sha, manifest: expected, apiPid, stage: 'prepared', previous: { name: name(previous), script: pe(previous).pm_exec_path,
        cwd: pe(previous).pm_cwd, env: actualEnv(previous.pid), autorestart: pe(previous).autorestart !== false } };
      privateWrite(backup + '/state.json', JSON.stringify(state), true); privateWrite(backup + '/sums.json', JSON.stringify(sums), true);
      await ops.backupValid();
    },
    async backupValid() {
      state = readState();
      const sums = JSON.parse(privateRead(backup + '/sums.json'));
      if (Object.keys(sums).sort().join(',') !== dumpFiles.slice().sort().join(',')) throw new Error('backup_sums');
      for (const file of dumpFiles) {
        const data = privateRead(backup + '/' + file);
        if (digest(data) !== sums[file]) throw new Error('backup_hash');
        checkDump(JSON.parse(data), sha, false);
      }
    },
    async stopOld() {
      phase = 'stop_previous'; await checkedApi(await call('list'));
      if (gate.aborted) throw new Error('aborted');
      await call('stop', state.previous.name);
      await retry(async () => { if (listeners(3001).length) throw new Error('port_busy'); }, 30, () => gate.aborted);
    },
    async capacity() {
      phase = 'capacity';
      await checkedApi(await call('list'));
      if (listeners(3001).length) throw new Error('port_busy');
      checkCapacity(fs.readFileSync('/proc/meminfo', 'utf8'));
    },
    async startNew() {
      phase = 'start_candidate';
      if (gate.aborted) throw new Error('aborted');
      await call('start', { name: 'labwise-web-' + sha.slice(0, 7), script: rel + '/dist/server.js', cwd: rel + '/dist',
        autorestart: true, env: { NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: '3001' } });
    },
    async checkNew() { await retry(async () => {
      const rows = await call('list'); await checkedApi(rows);
      const hits = newOf(rows, sha); if (hits.length !== 1) throw new Error('new_count');
      checkNew(hits[0], sha, true); portOwner(3001, hits[0].pid); await health(3001, true);
    }, 30, () => gate.aborted); },
    async restoreOld() {
      phase = 'restore_previous';
      await ops.backupValid();
      let rows = await call('list'); await checkedApi(rows);
      const fresh = newOf(rows, sha);
      if (fresh.length > 1) throw new Error('new_count');
      if (fresh.length) { checkNew(fresh[0], sha, false); await call('delete', name(fresh[0])); }
      rows = await call('list'); if (newOf(rows, sha).length) throw new Error('new_not_deleted');
      const old = oldOf(rows);
      if (old.length > 1 || rows.length !== 1 + old.length) throw new Error('old_count');
      if (old.length) { if (pe(old[0]).status !== 'online') await call('restart', state.previous.name); }
      else await call('start', state.previous);
    },
    async checkOld() { await retry(async () => {
      const rows = await call('list'); await checkedApi(rows);
      const old = oldOf(rows);
      if (rows.length !== 2 || old.length !== 1 || pe(old[0]).status !== 'online') throw new Error('old_unhealthy');
      portOwner(3001, old[0].pid); await health(3001, false);
    }); },
    async dumpUnchanged() { for (const file of dumpFiles) if (!privateRead(home + '/' + file).equals(privateRead(backup + '/' + file))) throw new Error('dump_changed'); },
    async deleteOld() {
      let rows = await call('list'); await checkedApi(rows);
      const old = oldOf(rows);
      if (old.length > 1 || (old.length && pe(old[0]).status !== 'stopped')) throw new Error('old_active');
      if (old.length) await call('delete', state.previous.name);
      rows = await call('list'); await checkedApi(rows);
      if (rows.length !== 2 || oldOf(rows).length || newOf(rows, sha).length !== 1) throw new Error('delete_unconfirmed');
    },
    async saveAndVerify(wantNew) {
      phase = 'save';
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const rows = await call('list'); await checkedApi(rows); checkDump(rows, sha, wantNew);
          for (let i = 0; i < 2; i++) { process.kill(daemon, 0); execFileSync(process.execPath, [root + '/bin/pm2', 'save'], { stdio: 'pipe', timeout: 15_000 }); }
          for (const file of dumpFiles) {
            const fd = fs.openSync(home + '/' + file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
            try { const st = fs.fstatSync(fd); if (!st.isFile() || st.uid !== process.getuid()) throw new Error('dump_owner'); fs.fchmodSync(fd, 0o600); } finally { fs.closeSync(fd); }
            checkDump(JSON.parse(privateRead(home + '/' + file)), sha, wantNew);
          }
          return;
        } catch { if (attempt === 1) throw new Error('save_unconfirmed'); }
      }
    },
    async stage(value) { state.stage = value; privateWrite(backup + '/state.json', JSON.stringify(state)); },
  };
  try {
    await call('connect');
    let result;
    if (mode === 'preflight') { await ops.preflight(); result = { result: 'PREFLIGHT_OK', backendUnchanged: true }; }
    else if (mode === 'switch') result = await switchCore(ops);
    else if (serial) {
      try { result = await serialSwitchCore(ops, ctl); }
      catch (error) { if (ctl.stopStarted) holdForRecovery('error'); throw error; }
      if (result.recoveryRequired) result = { ...result, lockKept: true, markerWritten: holdForRecovery(result.restore) };
    }
    else if (mode === 'commit') result = await commitCore(ops);
    else result = await rollbackCore(ops);
    printed = true;
    process.stdout.write(JSON.stringify(result) + '\n');
    const expectedResult = { preflight: 'PREFLIGHT_OK', switch: 'SWITCHED', 'switch-serial': 'SWITCHED', commit: 'COMMITTED', rollback: 'ROLLED_BACK' }[mode];
    if (result.result !== expectedResult) process.exitCode = 2;
  } catch (error) { if (serial) printed = 'by_catch'; throw error; }
  finally { clearTimeout(timer); clearTimeout(hardTimer); pm2.disconnect(); if (!keepLock) fs.rmdirSync(lock); }
  // The result line is final. Exiting stops this client only; a kept lock and marker cover the daemon side.
  if (serial) process.exit(process.exitCode || 0);
}
module.exports = { apiOf, checkNew, checkDump, fingerprint, switchCore, serialSwitchCore, memAvailableKiB, checkCapacity, releaseStateOk, retry, MEM_FLOOR_KIB, commitCore, rollbackCore, API, API_BASE, RELEASE_BASE, SAFE, OLD_FP };
if (require.main === module) run().catch(error => {
  const known = new Set(['usage', 'user', 'daemon', 'pm2_version', 'previous_state', 'previous_files', 'previous_env',
    'backup_exists', 'disk_capacity', 'probe_capacity', 'release_state', 'recovery_required', 'locked', 'probe_port', 'health_timeout', 'private_file', 'api_changed', 'actual_api_env', 'api_count']);
  process.stdout.write(JSON.stringify({ result: 'HOLD', reason: known.has(error.message) ? error.message : 'release_unconfirmed', phase,
    code: ['ENOENT','EACCES','EPERM','EIO','ETIMEDOUT'].includes(error.code) ? error.code : 'other', recoveryRequired }) + '\n'); process.exitCode = 2;
});
