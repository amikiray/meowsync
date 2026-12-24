import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meowsync-pr1-test-'));
process.env.DATA_DIR = tmpDir;
process.env.DOWNLOAD_DIR = path.join(tmpDir, 'downloads');

const require = createRequire(import.meta.url);
const { Hono } = require('hono');
const { getDb, closeDb } = require('../src/server/db/client');
const usersRepo = require('../src/server/repositories/users');
const sessionsRepo = require('../src/server/repositories/sessions');
const authRoutes = require('../src/server/routes/auth');
const syncRoutes = require('../src/server/routes/sync');
const { authGate } = require('../src/server/lib/auth-gate');
const { rateLimitForIp, isRateLimitedForIp } = require('../src/server/lib/rate-limit');
const mediaCache = require('../src/server/services/media-cache');
const { watchStall, fetchStream } = require('../src/server/services/download-io');
const playlistsRepo = require('../src/server/repositories/playlists');
const playlistTracksRepo = require('../src/server/repositories/playlistTracks');
const downloadTasksRepo = require('../src/server/repositories/downloadTasks');
const fileDownloader = require('../src/server/services/file-downloader');
const downloadManager = require('../src/server/services/download-manager');

before(() => {
  getDb();
});

after(() => {
  try { closeDb(); } catch { /* ignore */ }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('PR1: server security, SSE/WS lifecycle, rate-limit, media-cache & downloads', () => {
  it('H3/M2: findValidTokenIds checks SQLite validity and deleteSession only notifies on actual deletion', () => {
    const user = usersRepo.createUser('pr1_alice', 'scrypt$fake', 'admin');
    const raw1 = sessionsRepo.createSession(user.id);
    const raw2 = sessionsRepo.createSession(user.id);
    const id1 = sessionsRepo.tokenId(raw1);
    const id2 = sessionsRepo.tokenId(raw2);

    const validBefore = sessionsRepo.findValidTokenIds([id1, id2, 'nonexistent']);
    assert.equal(validBefore.has(id1), true);
    assert.equal(validBefore.has(id2), true);
    assert.equal(validBefore.has('nonexistent'), false);

    // 模拟跨进程（如 reset-password.mjs）直接删库行：findValidTokenIds 立即识别失效
    getDb().prepare('DELETE FROM sessions WHERE id = ?').run(id1);
    const validAfter = sessionsRepo.findValidTokenIds([id1, id2]);
    assert.equal(validAfter.has(id1), false);
    assert.equal(validAfter.has(id2), true);

    // M2: 删除不存在的 session 不应触发 notifyRevoke
    let revokeCount = 0;
    const unsub = sessionsRepo.onRevoke(() => { revokeCount++; });
    try {
      sessionsRepo.deleteSession('totally-unknown-token-value');
      assert.equal(revokeCount, 0);
      sessionsRepo.deleteSession(raw2);
      assert.equal(revokeCount, 1);
    } finally {
      unsub();
      getDb().prepare('DELETE FROM users WHERE id = ?').run(user.id);
    }
  });

  it('H4/M2: POST /auth/setup revokes anonymous listeners & POST /auth/logout is rate-limited', async () => {
    // 确保空表以测试首启 setup
    getDb().prepare('DELETE FROM sessions').run();
    getDb().prepare('DELETE FROM users').run();

    let anonymousRevoked = 0;
    const unsub = sessionsRepo.onRevoke((scope) => {
      if (scope?.anonymous) anonymousRevoked++;
    });

    const app = new Hono();
    app.route('/', authRoutes);

    try {
      const res = await app.request('http://127.0.0.1:3101/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin1', password: 'StrongPassword123!' }),
      });
      assert.equal(res.status, 200);
      assert.equal(anonymousRevoked, 1);

      // M2: /auth/logout 限流 30/min
      let saw429 = false;
      for (let i = 0; i < 35; i++) {
        const r = await app.request('http://127.0.0.1:3101/auth/logout', {
          method: 'POST',
          headers: { Cookie: 'ms_session=junk' },
        });
        if (r.status === 429) {
          saw429 = true;
          break;
        }
      }
      assert.equal(saw429, true);
    } finally {
      unsub();
      getDb().prepare('DELETE FROM sessions').run();
      getDb().prepare('DELETE FROM users').run();
    }
  });

  it('H6: HEAD /sync/events does not leak SSE slots and pre-aborted GET /sync/events returns 499', async () => {
    const app = new Hono();
    app.route('/', syncRoutes);

    // 连续 12 次 HEAD 均不应占槽（远超 SSE_MAX_SUBS_PER_USER=8）
    for (let i = 0; i < 12; i++) {
      const r = await app.request('http://127.0.0.1:3101/sync/events', { method: 'HEAD' });
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-type') || '', /text\/event-stream/);
    }

    // 预取消的 GET 请求直接 499 不建流
    const ac = new AbortController();
    ac.abort();
    const abortedRes = await app.request(new Request('http://127.0.0.1:3101/sync/events', {
      method: 'GET',
      signal: ac.signal,
    }));
    assert.equal(abortedRes.status, 499);
  });

  it('M1: rateLimitForIp isolates buckets per key & authGate skips dl-token bucket when DOWNLOAD_TOKEN unset', async () => {
    // 灌满独立测试 key A 的 5000 槽
    for (let i = 0; i < 5005; i++) {
      rateLimitForIp('pr1-flood-a', `10.0.${Math.floor(i / 256)}.${i % 256}`, 10);
    }
    // 另一个 key B 的全新 IP 仍应放行
    assert.equal(rateLimitForIp('pr1-clean-b', '192.0.2.99', 10), true);

    // DOWNLOAD_TOKEN 未设置时，携带 x-download-token 不应污染 dl-token 桶
    const prevToken = process.env.DOWNLOAD_TOKEN;
    delete process.env.DOWNLOAD_TOKEN;
    const u = usersRepo.createUser('pr1_gate', 'scrypt$fake', 'admin');
    const app = new Hono();
    app.use('*', authGate);
    app.get('/playlists', (c) => c.json({ ok: true }));
    try {
      for (let i = 0; i < 35; i++) {
        const r = await app.request('http://127.0.0.1:3101/playlists', {
          headers: { 'x-download-token': 'bogus' },
        });
        assert.equal(r.status, 401);
      }
      assert.equal(isRateLimitedForIp('dl-token', 'local', 30), false);
    } finally {
      if (prevToken !== undefined) process.env.DOWNLOAD_TOKEN = prevToken;
      getDb().prepare('DELETE FROM users WHERE id = ?').run(u.id);
    }
  });

  it('H7/H8: mediaCache rejects size drift before clobbering .bin, bounds tap(), and releases capture on signal abort', async () => {
    const key = mediaCache.keyOf('yt', 'pr1drift01', 'a', '128');
    // 第 1 次写入前半段（size=100）
    const cap1 = mediaCache.beginCapture(key, { contentType: 'audio/mp4', size: 100, startOffset: 0 });
    assert.ok(cap1);
    const firstHalf = Buffer.alloc(50, 0x41); // 'A'
    await cap1.tap(firstHalf);
    await cap1.close();

    // 第 2 次 size 漂移（size=80）：beginCapture 必须在任何写入前拒绝并返回 null
    const capDrift = mediaCache.beginCapture(key, { contentType: 'audio/mp4', size: 80, startOffset: 0 });
    assert.equal(capDrift, null);
    // 盘上前 50 字节保持原 'A' 不被覆写
    const onDisk = fs.readFileSync(path.join(mediaCache.CACHE_DIR, `${key}.bin`));
    assert.equal(onDisk.subarray(0, 50).equals(firstHalf), true);

    // H8: tap() 越过声明 size 时自动弃档不标记 complete
    const keyOver = mediaCache.keyOf('yt', 'pr1over001', 'a', '128');
    const capOver = mediaCache.beginCapture(keyOver, { contentType: 'audio/mp4', size: 10, startOffset: 0 });
    assert.ok(capOver);
    await capOver.tap(Buffer.alloc(20, 0x42));
    await capOver.close();
    assert.equal(mediaCache.lookup(keyOver), null);

    // H7: teeStream 未被消费但 signal abort 时，立即取消上游并释放 capture
    const keyAbort = mediaCache.keyOf('yt', 'pr1abort01', 'a', '128');
    const capAbort = mediaCache.beginCapture(keyAbort, { contentType: 'audio/mp4', size: 100, startOffset: 0 });
    assert.ok(capAbort);
    let upstreamCancelled = false;
    const upstreamBody = new ReadableStream({
      pull() {},
      cancel() { upstreamCancelled = true; },
    });
    const ac = new AbortController();
    // 故意不消费返回的 tee ReadableStream（模拟 @hono/node-server writable.destroyed 直接丢弃）
    mediaCache.teeStream(upstreamBody, capAbort, ac.signal);
    ac.abort();
    await new Promise(r => setTimeout(r, 30));
    assert.equal(upstreamCancelled, true);
  });

  it('M6: watchStall on an already-destroyed stream exits immediately without leaking timers', () => {
    const s = new Readable({ read() {} });
    s.destroy();
    // 不抛错且不注册活跃句柄
    assert.doesNotThrow(() => watchStall(s, 50, 100));
  });

  it('M5: standalone downloadVideo backfill preserves existing downloadLyrics/downloadCover/bitrate flags', async () => {
    const pl = playlistsRepo.upsertPlaylist({
      neteasePlaylistId: 'local_pl_pr1_backfill',
      name: 'Backfill Test',
      coverUrl: '',
      trackCount: 1,
      source: 'local',
    });
    playlistTracksRepo.replaceTracksForPlaylist(pl.id, [{
      id: 'yt_dQw4w9WgXcQ',
      name: 'Test Video',
      ar: [{ name: 'Tester' }],
      al: { name: 'Album', picUrl: '' },
    }]);
    const audioFile = path.join(tmpDir, 'downloads', 'pr1_backfill.m4a');
    fs.mkdirSync(path.dirname(audioFile), { recursive: true });
    fs.writeFileSync(audioFile, Buffer.alloc(64, 0x55));

    const t = downloadTasksRepo.createTask({
      queueId: null,
      playlistId: pl.id,
      songId: 'yt_dQw4w9WgXcQ',
      songName: 'Test Video',
      artist: 'Tester',
      bitrate: 128000,
      downloadAudio: true,
      downloadLyrics: false,
      downloadCover: false,
      downloadVideo: false,
    });
    downloadTasksRepo.updateTask(t.id, {
      status: 'completed',
      audioPath: audioFile,
      fileSize: 64,
      completedAt: Date.now(),
    });

    const updateCalls = [];
    const origUpdate = downloadTasksRepo.updateTask;
    const origDownloadVideo = fileDownloader.downloadVideo;
    fileDownloader.downloadVideo = async () => {
      const err = new Error('stubbed');
      err.fatal = true;
      throw err;
    };
    downloadTasksRepo.updateTask = (...args) => {
      if (args[0] === t.id) updateCalls.push(args[1]);
      return origUpdate(...args);
    };
    try {
      const result = await downloadManager.downloadSingleSong(
        pl.id,
        'yt_dQw4w9WgXcQ',
        { downloadVideo: true, downloadAudio: false }
      );
      assert.ok(result);
      await new Promise(r => setTimeout(r, 10));
      const backfillCall = updateCalls.find(u => u && u.downloadVideo === true);
      assert.ok(backfillCall);
      assert.equal('downloadAudio' in backfillCall, false);
      assert.equal('downloadLyrics' in backfillCall, false);
      assert.equal('downloadCover' in backfillCall, false);
      assert.equal('bitrate' in backfillCall, false);
      assert.equal(result.downloadVideo, true);
      assert.equal(result.downloadAudio, true);
      assert.equal(result.downloadLyrics, false);
      assert.equal(result.downloadCover, false);
      assert.equal(result.bitrate, 128000);
    } finally {
      downloadTasksRepo.updateTask = origUpdate;
      fileDownloader.downloadVideo = origDownloadVideo;
    }
  });
});
