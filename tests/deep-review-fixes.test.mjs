// 分模块深度审查回归测试（覆盖 M1/M2/M3 服务端安全、并发、下载、缓存、音源与歌词修复）
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// 独立临时 DATA_DIR：所有 DB/缓存写入隔离在临时目录，测试退出自动清理
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meowsync-deep-review-'));
process.env.DATA_DIR = tmpDir;
after(() => {
  try { require('../src/server/db/client.js').closeDb(); } catch { /* 忽略 */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
});

const { getDb } = require('../src/server/db/client.js');
getDb();

const { sameOriginMatches } = require('../src/server/lib/env.js');
const {
  rateLimitForIp, isRateLimitedForIp, rateLimitByKey, isRateLimitedByKey,
} = require('../src/server/lib/rate-limit.js');
const { protectedWrite } = require('../src/server/lib/protected-write.js');
const settings = require('../src/server/lib/settings.js');
const sessionsRepo = require('../src/server/repositories/sessions.js');
const usersRepo = require('../src/server/repositories/users.js');
const syncItems = require('../src/server/repositories/syncItems.js');
const playlistsRepo = require('../src/server/repositories/playlists.js');
const downloadQueuesRepo = require('../src/server/repositories/downloadQueues.js');
const downloadTasksRepo = require('../src/server/repositories/downloadTasks.js');
const deletionLocks = require('../src/server/lib/deletion-locks.js');
const { taskFilesIntact } = require('../src/server/services/download-fs.js');
const streamVault = require('../src/server/lib/stream-vault.js');
const { Hono } = require('hono');

test('M1-3 sameOriginMatches：支持反代默认端口 :443/:80 归一化并拒绝 https 降级与非法 host', () => {
  assert.equal(sameOriginMatches('https://app.example.com', 'app.example.com:443', 'https'), true);
  assert.equal(sameOriginMatches('http://app.example.com', 'app.example.com:80', 'http'), true);
  assert.equal(sameOriginMatches('https://app.example.com:8443', 'app.example.com:8443', 'https'), true);
  // 协议降级禁止：https 请求不接受 http origin
  assert.equal(sameOriginMatches('http://app.example.com', 'app.example.com', 'https'), false);
  // 非标端口错配、尾点 FQDN、带 userinfo/path 的畸形 host 全拒
  assert.equal(sameOriginMatches('https://app.example.com:8443', 'app.example.com', 'https'), false);
  assert.equal(sameOriginMatches('https://app.example.com.', 'app.example.com', 'https'), false);
  assert.equal(sameOriginMatches('https://app.example.com', 'user@app.example.com', 'https'), false);
  assert.equal(sameOriginMatches('https://app.example.com', 'app.example.com/evil', 'https'), false);
});

test('M1-1 rate-limit 预检不消耗额度，满额后前置拦断；protectedWrite 放行 OPTIONS 并前置拦满额 IP', async () => {
  assert.equal(isRateLimitedForIp('probe-pre', '10.1.1.1', 2), false);
  assert.equal(isRateLimitedForIp('probe-pre', '10.1.1.1', 2), false); // 预检零消耗
  assert.equal(rateLimitForIp('probe-pre', '10.1.1.1', 2), true);
  assert.equal(rateLimitForIp('probe-pre', '10.1.1.1', 2), true);
  assert.equal(isRateLimitedForIp('probe-pre', '10.1.1.1', 2), true);

  assert.equal(isRateLimitedByKey('k-pre:1', 1, 60000), false);
  assert.equal(rateLimitByKey('k-pre:1', 1, 60000), true);
  assert.equal(isRateLimitedByKey('k-pre:1', 1, 60000), true);

  const app = new Hono();
  app.use('*', protectedWrite);
  app.options('/downloads/probe', (c) => c.body(null, 204));
  app.post('/downloads/probe', (c) => c.json({ ok: true }));

  process.env.DOWNLOAD_TOKEN = 'secret-pw-token';
  process.env.TRUST_PROXY = '1';
  try {
    // OPTIONS 预检无 token 放行
    const optRes = await app.request('http://t/downloads/probe', { method: 'OPTIONS' });
    assert.equal(optRes.status, 204);

    // 单 IP 错 30 次后，即便带上正确 token 窗内也前置 429
    for (let i = 0; i < 30; i++) {
      const r = await app.request('http://t/downloads/probe', {
        method: 'POST',
        headers: { 'x-download-token': 'wrong', 'x-forwarded-for': '10.55.5.5' },
      });
      assert.equal(r.status, 401);
    }
    const blocked = await app.request('http://t/downloads/probe', {
      method: 'POST',
      headers: { 'x-download-token': 'secret-pw-token', 'x-forwarded-for': '10.55.5.5' },
    });
    assert.equal(blocked.status, 429);
    const otherIp = await app.request('http://t/downloads/probe', {
      method: 'POST',
      headers: { 'x-download-token': 'secret-pw-token', 'x-forwarded-for': '10.55.5.6' },
    });
    assert.equal(otherIp.status, 200);
  } finally {
    delete process.env.DOWNLOAD_TOKEN;
    delete process.env.TRUST_PROXY;
  }
});

test('M1-1 auth/login 跨 IP 全局账号桶前置拦断：60 次分布式失败后正确密码也被前置 429 挡在 KDF 外', async () => {
  const password = require('../src/server/lib/password.js');
  const authRoutes = require('../src/server/routes/auth.js');
  const u = usersRepo.createUser('distvictim', await password.hashPassword('correct-pass-99'), 'admin');
  assert.ok(u?.id);

  // 直接填满 globalAcctKey 60 次失败预算（等价 60 个不同 IP 分布式失败）
  const globalKey = 'auth-login:global-acct:distvictim';
  for (let i = 0; i < 60; i++) {
    assert.equal(rateLimitByKey(globalKey, 60, 10 * 60 * 1000), true);
  }
  process.env.TRUST_PROXY = '1';
  try {
    const res = await authRoutes.request('http://t/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.99.9.9' },
      body: JSON.stringify({ username: 'distvictim', password: 'correct-pass-99' }),
    });
    assert.equal(res.status, 429);
  } finally {
    delete process.env.TRUST_PROXY;
  }
});

test('M1-4 sessionsRepo：过期 resolve、sweepExpired 与超 64 驱逐均触发 onRevoke 通知', () => {
  const revoked = [];
  const off = sessionsRepo.onRevoke((scope) => revoked.push(scope));
  try {
    const u = usersRepo.createUser('revoketest', 'dummyhash', 'admin');
    // 1. resolveSession 过期触发 revoke
    const rawExp = sessionsRepo.createSession(u.id);
    const tidExp = sessionsRepo.tokenId(rawExp);
    getDb().prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, tidExp);
    assert.equal(sessionsRepo.resolveSession(rawExp), null);
    assert.ok(revoked.some(r => r.tokenId === tidExp), 'resolveSession 过期应触发 onRevoke');

    // 2. sweepExpired 触发 revoke
    revoked.length = 0;
    const rawSweep = sessionsRepo.createSession(u.id);
    const tidSweep = sessionsRepo.tokenId(rawSweep);
    getDb().prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, tidSweep);
    sessionsRepo.sweepExpired();
    assert.ok(revoked.some(r => r.tokenId === tidSweep), 'sweepExpired 应触发 onRevoke');

    // 3. 超 64 条会话驱逐最旧触发 revoke
    revoked.length = 0;
    const firstRaw = sessionsRepo.createSession(u.id);
    const firstTid = sessionsRepo.tokenId(firstRaw);
    getDb().prepare('UPDATE sessions SET created_at = ? WHERE id = ?').run(1, firstTid);
    for (let i = 0; i < 64; i++) sessionsRepo.createSession(u.id);
    assert.ok(revoked.some(r => r.tokenId === firstTid), 'createSession 驱逐应触发 onRevoke');
  } finally {
    off();
  }
});

test('M1-5 syncItems.applyChanges 同批重复 key 返回真实峰值 maxSeq；settings 拒绝 ai_timeout_ms=0', () => {
  const { applied, maxSeq } = syncItems.applyChanges('u-dup', [
    { key: 'doc:a', value: '1', updatedAt: 100, deleted: false },
    { key: 'doc:b', value: '2', updatedAt: 100, deleted: false },
    { key: 'doc:a', value: '3', updatedAt: 200, deleted: false },
  ]);
  assert.deepEqual(applied, ['doc:a', 'doc:b', 'doc:a']);
  const itemA = syncItems.getItem('u-dup', 'doc:a');
  const itemB = syncItems.getItem('u-dup', 'doc:b');
  assert.ok(itemA.seq > itemB.seq);
  assert.equal(maxSeq, itemA.seq);

  assert.ok(settings.normalizeOverride('ai_timeout_ms', '0').error);
  assert.ok(settings.normalizeOverride('ai_timeout_ms', '000').error);
  assert.equal(settings.normalizeOverride('ai_timeout_ms', '5000').ok, true);
});

test('M2-1 DELETE /downloads/playlists/:id：无行但在途导入时种墓碑阻断复活，无在途导入时不种墓碑', async () => {
  const downloadsRoutes = require('../src/server/routes/downloads.js');
  // 无在途导入：幂等返回 deleted:false 且不种墓碑
  const r1 = await downloadsRoutes.request('http://t/downloads/playlists/999001', { method: 'DELETE' });
  assert.equal(r1.status, 200);
  assert.equal(deletionLocks.isNeteasePlaylistDeleting('999001'), false);

  // 有首次在途导入（前导零同样归一）：DELETE 必须种 Infinity 墓碑让导入事务内复查感知
  deletionLocks.beginNeteasePlaylistImport('999002');
  try {
    const r2 = await downloadsRoutes.request('http://t/downloads/playlists/00999002', { method: 'DELETE' });
    assert.equal(r2.status, 200);
    assert.equal(deletionLocks.isNeteasePlaylistDeleting('999002'), true);
  } finally {
    deletionLocks.endNeteasePlaylistImport('999002');
  }
});

test('M2-3 detachQueueTasksNotIn 将被摘离的 pending/downloading 转为 failed，保留 completed', () => {
  const pl = playlistsRepo.upsertPlaylist({
    neteasePlaylistId: 'local_pl_detach_test',
    name: 'Detach',
    source: 'local',
    trackCount: 3,
  });
  const q = downloadQueuesRepo.createQueue({ playlistId: pl.id, name: 'Detach', totalTasks: 3 });
  const tPending = downloadTasksRepo.createTask({ playlistId: pl.id, queueId: q.id, songId: '101', songName: 'P', artist: 'A', status: 'pending' });
  const tDown = downloadTasksRepo.createTask({ playlistId: pl.id, queueId: q.id, songId: '102', songName: 'D', artist: 'A', status: 'downloading' });
  const tDone = downloadTasksRepo.createTask({ playlistId: pl.id, queueId: q.id, songId: '103', songName: 'C', artist: 'A', status: 'completed' });

  downloadTasksRepo.detachQueueTasksNotIn(q.id, ['999']);
  const p2 = downloadTasksRepo.findTaskById(tPending.id);
  const d2 = downloadTasksRepo.findTaskById(tDown.id);
  const c2 = downloadTasksRepo.findTaskById(tDone.id);
  assert.equal(p2.queueId, null);
  assert.equal(p2.status, 'failed');
  assert.equal(d2.queueId, null);
  assert.equal(d2.status, 'failed');
  assert.equal(c2.queueId, null);
  assert.equal(c2.status, 'completed');
});

test('M2-5 taskFilesIntact：同路径 3s 内重新落盘（updatedAt 变化）立即失效旧负缓存', () => {
  const audioFile = path.join(tmpDir, 'reborn.mp3');
  const baseTask = {
    id: 777001,
    status: 'completed',
    downloadAudio: true,
    audioPath: audioFile,
    lyricsPath: null,
    coverPath: null,
    videoPath: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:00:00.000Z',
  };
  // 文件不存在 → 写负缓存
  assert.equal(taskFilesIntact(baseTask), false);
  // 立即补回文件并更新 updatedAt → 3s 内立即返回 true
  fs.writeFileSync(audioFile, 'mp3data');
  assert.equal(taskFilesIntact({
    ...baseTask,
    updatedAt: '2026-01-01T00:00:01.000Z',
    completedAt: '2026-01-01T00:00:01.000Z',
  }), true);
});

test('M3-2 QQ getLyric：{ retcode: 0, code: -1000 } 与 -1901 抛带 bizCode 错误而非静默返回空词', async () => {
  const origFetch = global.fetch;
  const qq = require('../src/server/lib/qq.js');
  try {
    global.fetch = async () => new Response(JSON.stringify({ retcode: 0, code: -1000 }), { status: 200 });
    await assert.rejects(
      () => qq.getLyric('001abc'),
      (e) => e?.bizCode === -1000
    );
    global.fetch = async () => new Response(JSON.stringify({ retcode: 0, code: -1901 }), { status: 200 });
    await assert.rejects(
      () => qq.getLyric('001def'),
      (e) => e?.bizCode === -1901
    );
  } finally {
    global.fetch = origFetch;
  }
});

test('M3-7 streamVault.mint 对相同 URL 组复用未过半期 token；过半期重铸不吊销仍存活的旧 token', () => {
  const t1 = streamVault.mint(['https://cdn.example/same.m4a'], { cacheKey: 'k1' });
  const t2 = streamVault.mint(['https://cdn.example/same.m4a'], { cacheKey: 'k1' });
  const t3 = streamVault.mint(['https://cdn.example/other.m4a'], { cacheKey: 'k2' });
  assert.equal(t1, t2);
  assert.notEqual(t1, t3);

  // 过半期（13h）仍存活的旧 token：同 URL 再次 mint 应发新 token，且旧 token 依然可 resolve 不中断在途播放
  const realNow = Date.now;
  try {
    const t0 = realNow();
    Date.now = () => t0;
    const liveOld = streamVault.mint(['https://cdn.example/half-life.m4a'], { ttlMs: 14 * 3600e3 });
    Date.now = () => t0 + 13 * 3600e3;
    assert.ok(streamVault.resolve(liveOld), '13h 时旧 token 仍存活');
    const freshNew = streamVault.mint(['https://cdn.example/half-life.m4a']);
    assert.notEqual(freshNew, liveOld);
    assert.ok(streamVault.resolve(liveOld), '新 token 铸造不得吊销仍在播放中的旧 token');
    assert.ok(streamVault.resolve(freshNew));
  } finally {
    Date.now = realNow;
  }
});
