import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { normalizeLlmTimes } = require('../src/server/services/lyric-align.js');
const { forwardedValueFromHeader, effectiveProto, effectiveHostFromHeaders } = require('../src/server/lib/env.js');
const { rateLimitByKey } = require('../src/server/lib/rate-limit.js');
const { mergeLrcText, plainLyricLines } = await import('../src/shared/lrc.js');
const { proxiedCoverUrl } = await import('../src/lib/song.js');

test('P0-3 proxiedCoverUrl: 拒绝控制字符/反斜杠相对路径走私与 SVG data URL', () => {
  assert.equal(proxiedCoverUrl('/\t/evil.com/x.jpg'), '');
  assert.equal(proxiedCoverUrl('/\n/evil.com/x.jpg'), '');
  assert.equal(proxiedCoverUrl('/\\evil.com/x.jpg'), '');
  assert.equal(proxiedCoverUrl('//evil.com/x.jpg'), '');
  assert.equal(proxiedCoverUrl('data:image/svg+xml;base64,PHN2Zz4='), '');
  assert.equal(proxiedCoverUrl('/api/downloads/files/1'), '/api/downloads/files/1');
  assert.equal(proxiedCoverUrl('blob:https://example.com/123'), 'blob:https://example.com/123');
  assert.equal(proxiedCoverUrl('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
});

test('P1 lyric-align normalizeLlmTimes: 跨分块拒收早于 startHintMs 的倒退时间轴', () => {
  assert.equal(normalizeLlmTimes([50_000, 95_000, 110_000], 3, 200_000, 90_000), null);
  const ok = normalizeLlmTimes([92_000, 100_000, 115_000], 3, 200_000, 90_000);
  assert.deepEqual(ok, [92_000, 100_000, 115_000]);
});

test('P1 shared/lrc: mergeLrcText 保留多时间戳且兼容 BOM；plainLyricLines 剥除行内逐字戳', () => {
  const lrc = '\uFEFF[00:10.00][01:20.00]Chorus line\n\n[00:20.00]Second';
  const merged = mergeLrcText(lrc, '[00:10.00]副歌');
  assert.match(merged, /\[00:10\.00\].*Chorus line/);
  assert.match(merged, /\[01:20\.00\].*Chorus line/);
  assert.match(merged, /副歌/);

  const plain = plainLyricLines('Hello <00:01.20>world\n<00:02.00>Next');
  assert.deepEqual(plain.map(r => r.text), ['Hello world', 'Next']);
});

test('P1 env.js: TRUST_PROXY 从右向左取可信代理层而非最左伪造值', () => {
  const prev = process.env.TRUST_PROXY;
  try {
    process.env.TRUST_PROXY = '1';
    assert.equal(forwardedValueFromHeader('https, http'), 'http');
    assert.equal(
      effectiveHostFromHeaders({ host: 'internal:3000', 'x-forwarded-host': 'spoof.evil, app.example.com' }),
      'app.example.com'
    );
    const fakeC = {
      req: {
        url: 'http://internal:3000/api/auth',
        header: (name) => name.toLowerCase() === 'x-forwarded-proto' ? 'https, http' : undefined,
      },
    };
    assert.equal(effectiveProto(fakeC), 'http');
  } finally {
    if (prev === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prev;
  }
});

test('P1 rate-limit.js: keyBuckets 按 scope 隔离，不同域键洪泛不互相驱逐', () => {
  assert.equal(rateLimitByKey('rl-iso-a:sub:u1', 2, 60_000), true);
  // 向另一命名空间灌入键不影响 rl-iso-a:sub 桶
  for (let i = 0; i < 20; i++) {
    rateLimitByKey(`rl-iso-b:sub:k${i}`, 10, 60_000);
  }
  assert.equal(rateLimitByKey('rl-iso-a:sub:u1', 2, 60_000), true);
  assert.equal(rateLimitByKey('rl-iso-a:sub:u1', 2, 60_000), false);
});
