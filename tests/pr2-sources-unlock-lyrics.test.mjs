import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meowsync-pr2-test-'));
process.env.DATA_DIR = tmpDir;

const require = createRequire(import.meta.url);
const { Hono } = require('hono');
const { getDb, closeDb } = require('../src/server/db/client');
const { awaitWithSignal } = require('../src/server/lib/stream-resolve-cache');
const { ytProxyFingerprint } = require('../src/server/lib/yt-proxy');
const { ytCookieFingerprint } = require('../src/server/lib/youtube');
const { biliCookieFingerprint } = require('../src/server/lib/bilibili');
const { qqCookieFingerprint } = require('../src/server/lib/qq');
const unlockManualRepo = require('../src/server/repositories/unlockManual');
const lyricManualRepo = require('../src/server/repositories/lyricManual');
const { PROVIDERS } = require('../src/server/services/unlock');
const { manualStreamOverride, forgetManualStream } = require('../src/server/services/unlock/manual-stream');
const lyricManualRoutes = require('../src/server/routes/lyric-manual');
const { resolveTrackUnlock, forgetSongUnlock } = require('../src/server/services/netease-api');
const { canonicalizeTrackId } = require('../src/shared/predicates.js');

before(() => {
  getDb();
});

after(() => {
  try { closeDb(); } catch { /* ignore */ }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('PR2: sources, unlock cache isolation, abort safety & lyrics hardening', () => {
  it('C1: awaitWithSignal attaches catch handler on pre-aborted signal (no UnhandledPromiseRejection)', async () => {
    let unhandled = 0;
    const onUnhandled = () => { unhandled++; };
    process.on('unhandledRejection', onUnhandled);
    try {
      const ac = new AbortController();
      ac.abort();
      const failingUpstream = new Promise((_, reject) => {
        setTimeout(() => reject(new Error('late upstream failure')), 10);
      });
      await assert.rejects(() => awaitWithSignal(failingUpstream, ac.signal), (e) => e?.aborted === true);
      await new Promise(r => setTimeout(r, 30));
      assert.equal(unhandled, 0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('C1: manualStreamOverride handles provider internal abort timeout gracefully without detached rejection', async () => {
    const tid = 'qq_001pr2c1test';
    unlockManualRepo.upsertManual(tid, {
      source: 'youtube',
      mediaId: 'dQw4w9WgXcQ',
      title: 'Test',
      owner: 'Owner',
      durationSec: 200,
    });
    const origResolve = PROVIDERS.youtube.resolveById;
    let unhandled = 0;
    const onUnhandled = () => { unhandled++; };
    process.on('unhandledRejection', onUnhandled);
    PROVIDERS.youtube.resolveById = async () => {
      const err = new Error('aborted');
      err.aborted = true;
      throw err;
    };
    try {
      const out = await manualStreamOverride(tid, { purpose: 'playback', signal: null, skipCache: false });
      assert.equal(out, null);
      await new Promise(r => setTimeout(r, 20));
      assert.equal(unhandled, 0);

      // 预取消信号在入口直接抛 aborted，不调 provider
      let called = false;
      PROVIDERS.youtube.resolveById = async () => { called = true; return null; };
      const ac = new AbortController();
      ac.abort();
      await assert.rejects(
        () => manualStreamOverride(tid, { purpose: 'playback', signal: ac.signal, skipCache: true }),
        (e) => e?.aborted === true
      );
      assert.equal(called, false);
    } finally {
      PROVIDERS.youtube.resolveById = origResolve;
      process.off('unhandledRejection', onUnhandled);
      forgetManualStream(tid);
      unlockManualRepo.deleteManual(tid);
    }
  });

  it('H12: proxy and cookie fingerprints change on hot-update and never leak raw secrets', () => {
    const prevYtProxy = process.env.YT_PROXY;
    const prevYtCookie = process.env.YT_COOKIE;
    const prevBiliCookie = process.env.BILI_COOKIE;
    const prevQqCookie = process.env.QQ_COOKIE;
    try {
      delete process.env.YT_PROXY;
      assert.equal(ytProxyFingerprint(), '0');
      process.env.YT_PROXY = 'http://secretuser:secretpass@127.0.0.1:7890';
      const fp1 = ytProxyFingerprint();
      assert.notEqual(fp1, '0');
      assert.equal(fp1.includes('secret'), false);
      process.env.YT_PROXY = 'http://secretuser:secretpass@127.0.0.1:7891';
      const fp2 = ytProxyFingerprint();
      assert.notEqual(fp2, fp1);

      process.env.YT_COOKIE = 'SAPISID=aaa_secret_1';
      const yc1 = ytCookieFingerprint();
      process.env.YT_COOKIE = 'SAPISID=bbb_secret_2';
      const yc2 = ytCookieFingerprint();
      assert.notEqual(yc1, yc2);
      assert.equal(yc1.includes('secret'), false);

      process.env.BILI_COOKIE = 'SESSDATA=old_val';
      const bc1 = biliCookieFingerprint();
      process.env.BILI_COOKIE = 'SESSDATA=vip_val';
      const bc2 = biliCookieFingerprint();
      assert.notEqual(bc1, bc2);

      process.env.QQ_COOKIE = 'uin=100; qm_keyst=old_k';
      const qc1 = qqCookieFingerprint();
      process.env.QQ_COOKIE = 'uin=100; qm_keyst=vip_k';
      const qc2 = qqCookieFingerprint();
      assert.notEqual(qc1, qc2);
    } finally {
      if (prevYtProxy !== undefined) process.env.YT_PROXY = prevYtProxy; else delete process.env.YT_PROXY;
      if (prevYtCookie !== undefined) process.env.YT_COOKIE = prevYtCookie; else delete process.env.YT_COOKIE;
      if (prevBiliCookie !== undefined) process.env.BILI_COOKIE = prevBiliCookie; else delete process.env.BILI_COOKIE;
      if (prevQqCookie !== undefined) process.env.QQ_COOKIE = prevQqCookie; else delete process.env.QQ_COOKIE;
    }
  });

  it('H13: unlockCache and unlockInflight isolate distinct sources subsets for the same trackId', async () => {
    const trackId = 'qq_001pr2h13test';
    const origYt = PROVIDERS.youtube.resolve;
    const origBili = PROVIDERS.bilibili.resolve;
    let ytCalls = 0;
    let biliCalls = 0;
    PROVIDERS.youtube.resolve = async () => {
      ytCalls++;
      return {
        url: 'https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/yt1.m4s',
        urls: ['https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/yt1.m4s'],
        br: 135000,
        ext: 'webm',
        timeMs: 200000,
      };
    };
    PROVIDERS.bilibili.resolve = async () => {
      biliCalls++;
      return {
        url: 'https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/1.m4s',
        urls: ['https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/1.m4s'],
        br: 192000,
        ext: 'm4a',
        timeMs: 200000,
      };
    };
    try {
      const info = { id: trackId, name: 'Song', artists: ['Artist'], durationMs: 200000 };
      const r1 = await resolveTrackUnlock(trackId, {
        purpose: 'download',
        sources: ['youtube', 'bilibili'],
        proxied: true,
        includeManual: false,
        info,
      });
      assert.equal(r1.resolved?.source, 'youtube');
      assert.equal(ytCalls, 1);

      // 不同 sources 子集 ['bilibili'] 绝不能命中 ['youtube', 'bilibili'] 的正缓存
      const r2 = await resolveTrackUnlock(trackId, {
        purpose: 'download',
        sources: ['bilibili'],
        proxied: true,
        includeManual: false,
        info,
      });
      assert.equal(r2.resolved?.source, 'bilibili');
      assert.equal(biliCalls, 1);

      // forgetSongUnlock 仍能一次清理两个子集的缓存
      forgetSongUnlock(trackId);
      const r3 = await resolveTrackUnlock(trackId, {
        purpose: 'download',
        sources: ['bilibili'],
        proxied: true,
        includeManual: false,
        info,
      });
      assert.equal(r3.cached, false);
      assert.equal(biliCalls, 2);
    } finally {
      PROVIDERS.youtube.resolve = origYt;
      PROVIDERS.bilibili.resolve = origBili;
      forgetSongUnlock(trackId);
    }
  });

  it('M8b: canonicalizeTrackId and /lyric/manual normalize leading zeros, bv_ casing, and _p1 consistently', async () => {
    assert.equal(canonicalizeTrackId('000123'), '123');
    assert.equal(canonicalizeTrackId('00012345678901234567'), '12345678901234567');
    assert.equal(canonicalizeTrackId('12345678901234567890'), '12345678901234567890');
    assert.equal(canonicalizeTrackId('bv_bv1ab411c7mD_p1'), 'bv_BV1ab411c7mD');
    assert.equal(canonicalizeTrackId('bv_bv1ab411c7mD_P03'), 'bv_BV1ab411c7mD_p3');
    assert.equal(canonicalizeTrackId('file_abc12345', { allowFile: false }), null);
    assert.equal(canonicalizeTrackId('file_abc12345', { allowFile: true }), 'file_abc12345');

    const app = new Hono();
    app.route('/', lyricManualRoutes);
    const postRes = await app.request('http://127.0.0.1:3101/lyric/manual', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'bv_bv1ab411c7mD_p1',
        lrc: '[00:01.00]Line 1\n[00:05.00]Line 2',
      }),
    });
    assert.equal(postRes.status, 200);

    // 用规范 id 能直接查到，无僵尸绑定
    const getRes = await app.request('http://127.0.0.1:3101/lyric/manual?id=bv_BV1ab411c7mD');
    assert.equal(getRes.status, 200);
    const body = await getRes.json();
    assert.equal(body.hit.synced, true);

    const delRes = await app.request('http://127.0.0.1:3101/lyric/manual?id=bv_bv1ab411c7mD_p1', {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    assert.equal(lyricManualRepo.getManual('bv_BV1ab411c7mD'), null);
  });
});
