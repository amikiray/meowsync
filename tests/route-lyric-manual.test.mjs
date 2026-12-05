// routes/lyric-manual.js 冒烟：GET 未绑 404 / POST 点名绑定（服务端按
// extId 重取词文整行落库——kugou_ 须携 token=accesskey）/ POST 手录绑定
// （{id, lrc} 词文即用户文本零上游跳——synced ≥2 戳行判定、\r\n/\u2028
// 换行归一 + 显式噪音集/Cc 控制符剥除（ZWJ/旗帜 tag/bidi 正字字符原样
// 保留）、ext_id 'manual' 占位读口归 null）/ DELETE 幂等解绑 /
// id·extId 白名单闸（song_id 键域收窄到轨道 id）/ CSRF 写闸 / 写桶限流。
// 真库 + 真 service + fetch 桩——绑定持久化语义桩测不出。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { seed, tmpDataDir } from './helpers.mjs';

process.env.DATA_DIR = tmpDataDir('meowsync-rlyrmanual-');
// 限流桶按 IP 分：TRUST_PROXY 开后每用例给独立 XFF——用例间互不消耗配额
process.env.TRUST_PROXY = '1';
const require = createRequire(import.meta.url);

// AI 层桩——lyric-external require 链挂着 lib/ai（级联核验面）
seed('../src/server/lib/ai.js', {
  aiEnabled: () => false,
  aiModel: () => 'test-model',
  askAiJson: async () => null,
});

const svc = require('../src/server/services/lyric-external.js');
let app, repo, getDb;
before(() => {
  app = require('../src/server/routes/lyric-manual.js');
  repo = require('../src/server/repositories/lyricManual.js');
  getDb = require('../src/server/db/client.js').getDb;
});
after(() => {
  delete process.env.TRUST_PROXY;
  rmSync(process.env.DATA_DIR, { recursive: true, force: true });
});

// ── fetch 桩：URL 子串分发 ──
const calls = [];
let handler = async () => new Response('{}', { status: 404 });
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  calls.push(url);
  return handler(url, init || {});
};
after(() => { globalThis.fetch = realFetch; });
const J = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { 'content-type': 'application/json' },
});
const dispatch = (table) => async (url, init) => {
  for (const [match, fn] of table) {
    if (url.includes(match)) return fn(url, init);
  }
  return J({ err: 'unhandled' }, 404);
};
const reset = (table) => { calls.length = 0; handler = dispatch(table); svc._clearCache(); };

let ipSeq = 10;
const nextIp = () => `10.9.${++ipSeq}.1`;
const json = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const getM = (id, ip = nextIp()) => app.request(
  `http://t/lyric/manual?id=${encodeURIComponent(id)}`,
  { headers: { 'x-forwarded-for': ip } });
const post = (body, ip = nextIp(), headers = {}) => app.request('http://t/lyric/manual', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip, ...headers },
  body: JSON.stringify(body),
});
const del = (id, ip = nextIp(), headers = {}) => app.request(
  `http://t/lyric/manual?id=${encodeURIComponent(id)}`,
  { method: 'DELETE', headers: { 'x-forwarded-for': ip, ...headers } });

test('GET /lyric/manual：未绑 → 404；非法 id → 400', async () => {
  const unbound = await json(await getM('880100'));
  assert.equal(unbound.status, 404);
  assert.equal(unbound.body.code, 404);
  assert.equal((await getM('bad id!')).status, 400);       // 空格脏形态
  assert.equal((await getM('notavalididform')).status, 400);
  // ext 词源 id 不在本表键域——SONG_ID_RES 收窄到轨道 id：读口全以
  // 轨道 id 查（词属主键域属 songmeta 不属本绑定表），词源 id 形态
  // 是非法 id 直接 400 而非「合法未绑」404
  assert.equal((await getM('lrclib_' + 'x'.repeat(40))).status, 400);
  assert.equal((await getM('ytm_abc123def45')).status, 400);
});

test('POST /lyric/manual 入参闸：坏 id/坏 extId/缺键 → 400；异源 Origin → 403', async () => {
  assert.equal((await post({ id: 'bad id', extId: 'lrclib_1' })).status, 400);
  // 键域收窄到轨道 id：ext 词源 id 形态（netease_/ytm_/lrclib_）不进
  // song_id 白名单——写行永不消费的死行；pick/手录两支同闸 400 不落库
  assert.equal((await post({ id: 'netease_123', lrc: '词' })).status, 400);
  assert.equal((await post({ id: 'ytm_x', lrc: '词' })).status, 400);
  assert.equal((await post({ id: 'lrclib_7', extId: 'lrclib_1' })).status, 400);
  assert.equal(repo.getManual('netease_123'), null, 'ext id 拒收不落库');
  assert.equal(repo.getManual('ytm_x'), null);
  assert.equal((await del('netease_123')).status, 400);                // DELETE 同键域闸
  assert.equal((await post({ id: '880101', extId: 'spotify_1' })).status, 400);   // 源白名单外
  assert.equal((await post({ id: '880101', extId: 'lrclib_../../x' })).status, 400); // 脏尾段
  assert.equal((await post({ id: '880101' })).status, 400);                      // extId/lrc 双缺 → 400
  assert.equal((await post({ extId: 'lrclib_1' })).status, 400);                 // 缺 id
  // CSRF：异源 Origin 的写请求 403——pick/手录两支同闸；DELETE 同闸
  assert.equal((await post({ id: '880101', extId: 'lrclib_1' },
    nextIp(), { origin: 'http://evil.example' })).status, 403);
  assert.equal((await post({ id: '880101', lrc: '[00:01.00]词' },
    nextIp(), { origin: 'http://evil.example' })).status, 403);
  assert.equal((await del('880101', nextIp(), { origin: 'http://evil.example' })).status, 403);
  // GET 是只读端点——异源 Origin 不拦（与全站 GET 同口径）
  assert.equal((await getM('880101', nextIp())).status, 404);
});

test('POST lrclib 点名 → 词文整行落库 → GET 回绑定 → DELETE 幂等解绑', async () => {
  const ip = nextIp();
  reset([
    ['lrclib.net/api/get/7', () => J({
      id: 7, trackName: '曲', artistName: '艺人',
      syncedLyrics: '[00:01.00]手选词一\n[00:02.00]手选词二', plainLyrics: '手选词一\n手选词二',
    })],
  ]);
  const r = await json(await post({ id: '880102', extId: 'lrclib_7' }, ip));
  assert.equal(r.status, 200);
  assert.equal(r.body.code, 200);
  assert.equal(r.body.hit.extId, 'lrclib_7');
  assert.equal(r.body.hit.source, 'lrclib');
  assert.equal(r.body.hit.synced, true);
  assert.match(r.body.hit.lrc, /手选词一/);
  assert.equal(r.body.hit.plain, '手选词一\n手选词二');
  // 持久层直查——词文整行落库（不是指针）
  const row = repo.getManual('880102');
  assert.equal(row.extId, 'lrclib_7');
  assert.match(row.lrc, /手选词二/);
  assert.equal(row.plain, '手选词一\n手选词二');
  // GET 回绑定
  const g = await json(await getM('880102', ip));
  assert.equal(g.status, 200);
  assert.equal(g.body.hit.extId, 'lrclib_7');
  assert.equal(g.body.hit.synced, true);
  // DELETE 幂等：删后 404，再删仍 200
  assert.equal((await del('880102', ip)).status, 200);
  assert.equal((await getM('880102', ip)).status, 404);
  assert.equal((await del('880102', ip)).status, 200);
  assert.equal((await del('bad id', ip)).status, 400);
});

test('POST 数字 id（netease 数值形态 body）也收——union 归一成串主键', async () => {
  reset([['lrclib.net/api/get/8', () => J({ id: 8, syncedLyrics: '[00:01.00]数词' })]]);
  const r = await json(await post({ id: 880103, extId: 'lrclib_8' }));
  assert.equal(r.status, 200);
  assert.equal(repo.getManual('880103').extId, 'lrclib_8');   // 落库键归一成串
});

test('POST kugou 点名：token=accesskey 直达 download 取词落库', async () => {
  const ip = nextIp();
  reset([
    ['lyrics.kugou.com/download', () => J({
      content: Buffer.from('[00:03.00]狗词一\n[00:06.00]狗词二').toString('base64'),
      charset: 'utf8',
    })],
  ]);
  const r = await json(await post({ id: '880104', extId: 'kugou_k55', token: 'ak-9' }, ip));
  assert.equal(r.status, 200);
  assert.equal(r.body.hit.source, 'kugou');
  assert.equal(r.body.hit.extId, 'kugou_k55');
  assert.match(r.body.hit.lrc, /狗词一/);
  const dl = calls.find(u => u.includes('download'));
  assert.ok(dl.includes('id=k55') && dl.includes('accesskey=ak-9'));
  // GET 回得出手选的 kugou 词（词文已随绑定落库，不依赖 accesskey 复用）
  const g = await json(await getM('880104', ip));
  assert.equal(g.body.hit.source, 'kugou');
  assert.match(g.body.hit.lrc, /狗词二/);
});

test('POST kugou 缺 token → 404 词源取词失败，不落库零上行', async () => {
  reset([['lyrics.kugou.com', () => J({})]]);
  const r = await json(await post({ id: '880105', extId: 'kugou_k77' }));
  assert.equal(r.status, 404);
  assert.match(r.body.message, /词源取词失败/);
  assert.equal(repo.getManual('880105'), null);
  assert.equal(calls.length, 0);   // 没 token 连 download 都不发
});

test('POST 上游取词失败 → 404 不落库；传输故障 → 502', async () => {
  reset([['lrclib.net/api/get/404', () => J({ message: 'not found' }, 404)]]);
  const r = await json(await post({ id: '880106', extId: 'lrclib_404' }));
  assert.equal(r.status, 404);
  assert.equal(repo.getManual('880106'), null);
  // 传输层抛错（非无词）→ 502 与 /lyric/external 同口径
  reset([['lrclib.net/api/get/500', () => J({ message: 'boom' }, 500)]]);
  const r2 = await json(await post({ id: '880107', extId: 'lrclib_500' }));
  assert.equal(r2.status, 502);
});

test('重挑覆盖：同曲再绑新 extId → upsert last-write-wins，GET 回新绑定', async () => {
  const ip = nextIp();
  reset([
    ['lrclib.net/api/get/7', () => J({
      id: 7, trackName: '曲', artistName: '艺人', syncedLyrics: '[00:01.00]旧词一',
    })],
    ['lrclib.net/api/get/9', () => J({
      id: 9, trackName: '曲', artistName: '艺人',
      syncedLyrics: '[00:02.00]新词二', plainLyrics: '新词二',
    })],
  ]);
  const r1 = await json(await post({ id: '880109', extId: 'lrclib_7' }, ip));
  assert.equal(r1.status, 200);
  assert.equal(repo.getManual('880109').extId, 'lrclib_7');
  // 同曲第二发点名——行被替换不是追加（song_id 主键 upsert）
  const r2 = await json(await post({ id: '880109', extId: 'lrclib_9' }, ip));
  assert.equal(r2.status, 200);
  assert.equal(r2.body.hit.extId, 'lrclib_9');
  const row = repo.getManual('880109');
  assert.equal(row.extId, 'lrclib_9');
  assert.match(row.lrc, /新词二/);
  assert.equal(row.plain, '新词二');
  // GET 回的是新绑定——旧词不再透得出
  const g = await json(await getM('880109', ip));
  assert.equal(g.body.hit.extId, 'lrclib_9');
  assert.match(g.body.hit.lrc, /新词二/);
  assert.doesNotMatch(g.body.hit.lrc, /旧词一/);
});

test('POST 词文体量闸：lrc/plain 超 512K 字 → 502 不落库；token>200 被 schema 收 400', async () => {
  reset([['lrclib.net/api/get/big', () => J({
    id: 'big', trackName: '曲', artistName: '艺人',
    // [00:01.00] 10 字 + 512K 词字 = 超闸——上游脏载荷不固化进绑定表
    syncedLyrics: `[00:01.00]${'词'.repeat(512 * 1024)}`,
  })]]);
  const r = await json(await post({ id: '880110', extId: 'lrclib_big' }));
  assert.equal(r.status, 502);
  assert.equal(r.body.message, '词源内容过大');
  assert.equal(repo.getManual('880110'), null, '超限词文不许落库');
  // token 契约上限 200（与 fetchByExtId 的 accesskey 收口同口径）：
  // 201 → schema 400；恰 200 过 schema 直通服务层（无 accesskey 回包 → 404）
  const longTok = await json(await post({
    id: '880110', extId: 'kugou_k1', token: 'a'.repeat(201),
  }));
  assert.equal(longTok.status, 400);
  const okTok = await json(await post({
    id: '880110', extId: 'kugou_k1', token: 'a'.repeat(200),
  }));
  assert.equal(okTok.status, 404);
});

test('写桶限流：lyric-manual:write 15/min——第 16 发 429', async () => {
  const ip = nextIp();
  let last = null;
  for (let i = 0; i < 15; i++) {
    last = await post({ id: '880108', extId: 'spotify_bad' }, ip);  // 过桶后 400
    assert.equal(last.status, 400, `第 ${i + 1} 发应过桶落 400`);
    await last.arrayBuffer();
  }
  last = await json(await post({ id: '880108', extId: 'spotify_bad' }, ip));
  assert.equal(last.status, 429);
  assert.equal(last.body.code, 429);
  // 手录支同写桶——桶满后 {id,lrc} 也 429（限流在分支判定之前）
  assert.equal((await post({ id: '880108', lrc: '词' }, ip)).status, 429);
  // DELETE 与 POST 共桶——写配额已尽的 IP 上 DELETE 也 429
  assert.equal((await del('880108', ip)).status, 429);
});

// ── 手录支（{id, lrc}）：词文即用户文本零上游跳 ──

test('POST 手录 LRC（≥2 戳行）→ 200：source=manual / extId 读口 null / synced=true / plain 剥戳滤元行', async () => {
  const ip = nextIp();
  calls.length = 0;
  const lrc = '[ti:手录题]\n[ar:手录人]\n[00:01.00]录词一\n[00:02.50]录词二\n[00:03.00]录词三';
  const r = await json(await post({ id: '880120', lrc }, ip));
  assert.equal(r.status, 200);
  assert.equal(r.body.code, 200);
  assert.equal(r.body.hit.source, 'manual');
  assert.equal(r.body.hit.extId, null);            // 无外源指针——读口归一后形态直回
  assert.equal(r.body.hit.synced, true);           // 3 戳行 → 滚动词
  assert.equal(r.body.hit.lrc, lrc);               // 词文原样整存（元行保留在 lrc 里）
  assert.equal(r.body.hit.plain, '录词一\n录词二\n录词三'); // plain 剥戳+滤元行
  // 持久层：ext_id 列 NOT NULL——库内以字面量 'manual' 占位；
  // 读口 getManual 归一成 null 再透（占位记永不外泄）
  const raw = getDb().prepare(
    'SELECT ext_id, source, synced FROM song_lyric_manual WHERE song_id = ?').get('880120');
  assert.equal(raw.ext_id, 'manual');
  assert.equal(raw.source, 'manual');
  assert.equal(raw.synced, 1);
  const row = repo.getManual('880120');
  assert.equal(row.extId, null);
  assert.equal(row.source, 'manual');
  assert.equal(row.synced, true);
  assert.equal(row.plain, '录词一\n录词二\n录词三');
  // GET 回包同形——占位记不透出
  const g = await json(await getM('880120', ip));
  assert.equal(g.status, 200);
  assert.equal(g.body.hit.extId, null);
  assert.equal(g.body.hit.source, 'manual');
  assert.equal(g.body.hit.synced, true);
  // 零上游跳——手录支一个 fetch 都不该发
  assert.equal(calls.length, 0);
});

test('POST 手录纯文本（无戳）→ synced:false，lrc 原样、plain 同文；token 不顶用仍走手录支', async () => {
  const r = await json(await post({
    id: '880121', lrc: '纯文一行\n纯文二行', token: 'ak-9',
  }));
  assert.equal(r.status, 200);
  assert.equal(r.body.hit.source, 'manual');
  assert.equal(r.body.hit.extId, null);
  assert.equal(r.body.hit.synced, false);          // 无戳 → 静态行兜底
  assert.equal(r.body.hit.lrc, '纯文一行\n纯文二行');
  assert.equal(r.body.hit.plain, '纯文一行\n纯文二行');
  const row = repo.getManual('880121');
  assert.equal(row.synced, false);
  assert.equal(row.plain, '纯文一行\n纯文二行');
});

test('POST 手录散戳单判不翻：正文夹单个 [mm:ss] → synced:false（防一戳吞全文）', async () => {
  // 无戳行夹一个散戳——若整份判 synced，其余无戳行播放面会被当无词
  // 吞掉；1 戳行不坐实「这是 LRC」，synced:false 走 plain 静态行兜底
  const r = await json(await post({
    id: '880122',
    lrc: '第一行词\n第二行提到 [01:23] 这个时间\n第三行词',
  }));
  assert.equal(r.status, 200);
  assert.equal(r.body.hit.synced, false);
  assert.equal(r.body.hit.plain, '第一行词\n第二行提到 [01:23] 这个时间\n第三行词');
});

test('POST 手录归一化：\\r\\n/裸\\r → \\n、显式噪音集剥除；空白/全元行/纯戳无词 → 400「歌词内容为空」', async () => {
  const ip = nextIp();
  // Windows 粘贴 \r\n、老 Mac 裸 \r 统一成 \n；富文本复制夹带的
  // ZWSP（\u200B）/BOM（\uFEFF）剥除——不剥会让行首戳失配
  const r = await json(await post({
    id: '880123',
    lrc: '\uFEFF[00:01.00]甲\r\n[00:02.00]乙\r[00:03.00]\u200B丙',
  }, ip));
  assert.equal(r.status, 200);
  assert.equal(r.body.hit.lrc, '[00:01.00]甲\n[00:02.00]乙\n[00:03.00]丙');
  assert.equal(r.body.hit.plain, '甲\n乙\n丙');
  assert.equal(r.body.hit.synced, true);           // 归一后 3 戳行 → 滚动词
  // 全空白（含噪音集剥完后只剩空白）→ 400
  const blank = await json(await post({ id: '880123', lrc: '  \n\t\r\n\u200B\uFEFF  ' }, ip));
  assert.equal(blank.status, 400);
  assert.equal(blank.body.message, '歌词内容为空');
  // 空串也走手录支判空（lrc 键在场即 hasLrc）
  const emptyStr = await json(await post({ id: '880123', lrc: '' }, ip));
  assert.equal(emptyStr.status, 400);
  assert.equal(emptyStr.body.message, '歌词内容为空');
  // 全元行输入——非空白但剥完无词文 → 同文案 400
  const metaOnly = await json(await post({
    id: '880123', lrc: '[ti:题]\n[ar:人]\n[al:辑]',
  }, ip));
  assert.equal(metaOnly.status, 400);
  assert.equal(metaOnly.body.message, '歌词内容为空');
  // 纯戳无词——戳行在但行身无词，plain 剥空 → 400
  const stampOnly = await json(await post({
    id: '880123', lrc: '[00:01.00]\n[00:02.00]   ',
  }, ip));
  assert.equal(stampOnly.status, 400);
  assert.equal(stampOnly.body.message, '歌词内容为空');
  // 400 不落库——前面那次成功绑定仍是当前行
  assert.equal(repo.getManual('880123').lrc, '[00:01.00]甲\n[00:02.00]乙\n[00:03.00]丙');
});

test('POST 手录归一化（续）：\\u2028/\\u2029 → \\n 成行；Cc 控制符剥除；纯 \\x00 → 400', async () => {
  const ip = nextIp();
  // Unicode 行分隔符 \u2028/\u2029 同归 \n——富文本粘贴的段分隔
  // 并进 LRC 行结构（归成行不是剥字）
  const uls = await json(await post({ id: '880129', lrc: '一\u2028二\u2029三' }, ip));
  assert.equal(uls.status, 200);
  assert.equal(uls.body.hit.lrc, '一\n二\n三');
  assert.equal(uls.body.hit.plain, '一\n二\n三');
  // Cc 剥除：NUL \x00/ESC \x1b（ANSI 转义头）/DEL \x7f/C1 \x85
  // 掉落库——\n(\x0A) 与 \t(\x09) 保留
  const cc = await json(await post({ id: '880130', lrc: '\x00词一\x1b\n\t词二\x7f\x85' }, ip));
  assert.equal(cc.status, 200);
  assert.equal(cc.body.hit.lrc, '词一\n\t词二');
  assert.equal(cc.body.hit.plain, '词一\n词二');
  assert.ok(!/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(repo.getManual('880130').lrc),
    '落库词文不得残留 Cc 控制符');
  // 纯 \x00 输入——Cc 剥完即空 → 400「歌词内容为空」不落库
  const nul = await json(await post({ id: '880131', lrc: '\x00\x00\x00' }, ip));
  assert.equal(nul.status, 400);
  assert.equal(nul.body.message, '歌词内容为空');
  assert.equal(repo.getManual('880131'), null);
});

test('POST 手录正字字符保留：emoji ZWJ 序列/旗帜 tag/ZWNJ/bidi 原样落库（不当噪音剥除）', async () => {
  const ip = nextIp();
  // \p{Cf} 全类剥除的旧行为会拆 ZWJ 序列（U+200D）、把旗帜 emoji
  // （U+1F3F4 + tag 块 U+E0067/E0062/E0065/E006E/E0067/E007F）塌成
  // 黑旗、毁波斯/阿拉伯 ZWNJ U+200C 与 LRM U+200E/RLM U+200F 混排——
  // 收窄成显式噪音集后这些正字字符原样落库
  const zwjSeq = '家\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
  const flag = '旗\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}';
  const lrc = `${zwjSeq}\n${flag}\n波斯\u200C文\u200E混\u200F排`;
  const r = await json(await post({ id: '880132', lrc }, ip));
  assert.equal(r.status, 200);
  assert.equal(r.body.hit.lrc, lrc, '正字字符零剥除——词文原样落库');
  const row = repo.getManual('880132');
  assert.equal(row.lrc, lrc);
  assert.ok(row.lrc.includes('\u200D'), 'ZWJ U+200D 保留');
  assert.ok(row.lrc.includes('\u200C'), 'ZWNJ U+200C 保留');
  assert.ok(row.lrc.includes('\u{E0062}'), '旗帜 tag U+E0062 保留');
  assert.ok(row.lrc.includes('\u200E') && row.lrc.includes('\u200F'),
    'LRM/RLM bidi 记号保留');
  // GET 回包同形原样透——剥除若发生落库即不可逆，读口看到的还是原文
  const g = await json(await getM('880132', ip));
  assert.equal(g.body.hit.lrc, lrc);
});

test('repo getManual 哨兵闸按列值判：ext_id=manual 占位即归 null——source 签不参与判定', () => {
  // 手工脏行/未来第二占位源：source 贴了别的签但 ext_id 仍是 'manual'
  // 占位字面量——归一按「库里存了什么占位」判，'manual' 永不泄成
  // extLyricId 跨曲串台
  repo.upsertManual('880133', {
    extId: 'manual', source: 'lrclib', lrc: '词', plain: '词', synced: false,
  });
  const dirty = repo.getManual('880133');
  assert.equal(dirty.extId, null, 'ext_id 占位字面值即归 null（与 source 签无关）');
  assert.equal(dirty.source, 'lrclib', 'source 签原样透——闸只动 extId');
  // 反向同理：source 贴了 'manual' 签但 ext_id 不是占位字面量——
  // 列值非哨兵就按原值透（判的是库里存的指针，不是标签）
  repo.upsertManual('880134', {
    extId: 'lrclib_9', source: 'manual', lrc: '词', plain: '词', synced: false,
  });
  assert.equal(repo.getManual('880134').extId, 'lrclib_9');
});

test('POST 分支闸：extId+lrc 同发 → 400 歧义不收；lrc 非 string/超帽 → schema 400', async () => {
  const both = await json(await post({ id: '880124', extId: 'lrclib_1', lrc: '词' }));
  assert.equal(both.status, 400);
  assert.match(both.body.message, /不可同发/);
  const none = await json(await post({ id: '880124' }));
  assert.equal(none.status, 400);
  assert.match(none.body.message, /缺少 extId 或 lrc/);
  // lrc schema 字帽 128K（与 pick 支 512K 库容闸不同源——入参帽须收
  // 在 POST 体帽字节量内，语义化 400 才恒可达；恰值边界钉在下一例）
  const over = await json(await post({ id: '880124', lrc: 'a'.repeat(128 * 1024 + 1) }));
  assert.equal(over.status, 400);
  // 非 string lrc schema 收（数字/布尔同拒）
  assert.equal((await post({ id: '880124', lrc: 123 })).status, 400);
  // 超帽/拒收面零落库
  assert.equal(repo.getManual('880124'), null);
});

test('POST 手录 lrc 字帽边界：128K+1 字 CJK → schema 400 不落库；恰 128K 收进手录支', async () => {
  // 帽值+可达性双钉：CJK 顶格字节账 128K 字 UTF-8 ~384K 字节 < 体帽
  // 576K——帽若松回 512K 字，~192K 字 CJK 先撞 413，本例 400/200 都
  // 拿不到（一个笼统 413 盖掉全部语义化判定）
  const over = await json(await post({
    id: '880127', lrc: '词'.repeat(128 * 1024 + 1),
  }));
  assert.equal(over.status, 400);
  assert.equal(repo.getManual('880127'), null, 'schema 层拒不落库');
  // 恰 128K 过帽——单行纯文本走手录支落库（synced:false 兜底）
  const at = await json(await post({ id: '880127', lrc: '词'.repeat(128 * 1024) }));
  assert.equal(at.status, 200);
  assert.equal(at.body.hit.source, 'manual');
  assert.equal(at.body.hit.synced, false);
  assert.equal(repo.getManual('880127').lrc.length, 128 * 1024);
});

test('POST 手录↔点名双向覆盖：同曲同一写桶 upsert，last-write-wins', async () => {
  const ip = nextIp();
  reset([
    ['lrclib.net/api/get/7', () => J({
      id: 7, trackName: '曲', artistName: '艺人', syncedLyrics: '[00:01.00]点名词',
    })],
  ]);
  // pick → typed：手录压点名绑定
  assert.equal((await post({ id: '880125', extId: 'lrclib_7' }, ip)).status, 200);
  assert.equal(repo.getManual('880125').source, 'lrclib');
  const r2 = await json(await post({
    id: '880125', lrc: '[00:01.00]手录词一\n[00:02.00]手录词二',
  }, ip));
  assert.equal(r2.status, 200);
  assert.equal(r2.body.hit.source, 'manual');
  const row1 = repo.getManual('880125');
  assert.equal(row1.source, 'manual');
  assert.equal(row1.extId, null);
  assert.match(row1.lrc, /手录词一/);
  // typed → pick：再点名压手录绑定（同 song_id 主键 upsert）
  const r3 = await json(await post({ id: '880125', extId: 'lrclib_7' }, ip));
  assert.equal(r3.status, 200);
  const row2 = repo.getManual('880125');
  assert.equal(row2.source, 'lrclib');
  assert.equal(row2.extId, 'lrclib_7');
  assert.match(row2.lrc, /点名词/);
});

test('DELETE 清手录行：删后 repo/GET 均 404，再删幂等 200', async () => {
  const ip = nextIp();
  assert.equal((await post({ id: '880126', lrc: '手录词' }, ip)).status, 200);
  assert.equal(repo.getManual('880126').source, 'manual');
  assert.equal((await del('880126', ip)).status, 200);
  assert.equal(repo.getManual('880126'), null);
  assert.equal((await getM('880126', ip)).status, 404);
  assert.equal((await del('880126', ip)).status, 200);   // 幂等
});

// ── getByExtId 反查收口（F2/F4 修复轮钉）──

test('repo getByExtId：同 ext_id 多行取最新绑定快照（updated_at DESC, rowid DESC）', () => {
  // 直 SQL INSERT 显式时间戳绕过 upsertManual 的 CURRENT_TIMESTAMP——
  // 模拟上游漂移期两次 pick 分词文：确定性取最新行而非任意行，
  // 显示链/翻译链不劈叉
  const ins = getDb().prepare(`INSERT INTO song_lyric_manual
    (song_id, ext_id, source, lrc, plain, synced, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  ins.run('song_ob1', 'ytm_ord01', 'ytm', '[00:01.00]旧快照词', '', 1, '2020-01-01 00:00:00');
  ins.run('song_ob2', 'ytm_ord01', 'ytm', '[00:01.00]新快照词', '', 1, '2020-06-01 00:00:00');
  // rowid DESC 兜底同秒并发：同 updated_at 两行取后落库行
  ins.run('song_ob3', 'ytm_ord02', 'ytm', '[00:01.00]同秒先行', '', 1, '2020-03-01 00:00:00');
  ins.run('song_ob4', 'ytm_ord02', 'ytm', '[00:01.00]同秒后行', '', 1, '2020-03-01 00:00:00');
  try {
    const hit = repo.getByExtId('ytm_ord01');
    assert.ok(hit);
    assert.match(hit.lrc, /新快照词/);
    assert.doesNotMatch(hit.lrc, /旧快照词/);
    const hit2 = repo.getByExtId('ytm_ord02');
    assert.match(hit2.lrc, /同秒后行/);
  } finally {
    for (const sid of ['song_ob1', 'song_ob2', 'song_ob3', 'song_ob4']) {
      repo.deleteManual(sid);
    }
  }
});

test('repo getByExtId：ext_id=manual 手录行库内兜底不外泄（哨兵纵深）', () => {
  // 调用方正则（EXT_LYRIC_ID_RE/STRICT_RE）本已闸死 'manual' 形——
  // WHERE ext_id <> 'manual' 是库内第二道纵深：未来忘闸的第二调用点
  // 也不会把手录私密词文喂进 AI prompt
  repo.upsertManual('880140', {
    extId: 'manual', source: 'manual',
    lrc: '手录私密词一\n手录私密词二', plain: '手录私密词一\n手录私密词二', synced: false,
  });
  try {
    assert.equal(repo.getByExtId('manual'), null, "'manual' 哨兵形不得经反查外泄");
    // 同曲读口归一照旧（getManual 哨兵闸不受反查闸影响）
    const row = repo.getManual('880140');
    assert.equal(row.extId, null);
    assert.match(row.lrc, /手录私密词一/);
  } finally { repo.deleteManual('880140'); }
});

test('POST pick：上游回包 extId 未过 STRICT_RE → 回落已验入参不落死键', async () => {
  const ip = nextIp();
  reset([['lrclib.net/api/get/bad1', () => J({
    // 畸形/敌对回包：条目 id 含空格——lrclib_${it.id} 产的 extId 过不了
    // STRICT_RE；尽信会落死键（getByExtId(请求形) 永远 miss，绑定静默失效）
    id: 'garbage id with spaces', trackName: '曲', artistName: '艺人',
    syncedLyrics: '[00:01.00]回验词一\n[00:02.00]回验词二',
  })]]);
  const r = await json(await post({ id: '880141', extId: 'lrclib_bad1' }, ip));
  assert.equal(r.status, 200);
  // 落库 ext_id=已验请求形——不是上游回包的垃圾形
  assert.equal(r.body.hit.extId, 'lrclib_bad1');
  const row = repo.getManual('880141');
  assert.equal(row.extId, 'lrclib_bad1');
  assert.match(repo.getByExtId('lrclib_bad1').lrc, /回验词一/);
  // 对照：合法回包 extId（STRICT_RE 过闸）仍照收不误
  reset([['lrclib.net/api/get/42', () => J({
    id: 42, trackName: '曲', artistName: '艺人', syncedLyrics: '[00:01.00]合法词',
  })]]);
  const r2 = await json(await post({ id: '880142', extId: 'lrclib_42' }, ip));
  assert.equal(r2.status, 200);
  assert.equal(repo.getManual('880142').extId, 'lrclib_42');
});
