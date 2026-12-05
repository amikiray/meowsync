// RD 电台歌单（'RD'+11 位种子 videoId，YouTube Mix/电台自动单）导入回归网。
// 钉死 fetchYtPlaylistPage 头部 RD 分派与 fetchRdPlaylistPanel 面板解析：
//   - RD<11位> 走 /v1/next 面板通道（/browse 的 VLRD* browseId 恒 ERROR 的
//     修复），body 带 {videoId: RD 尾 11 位, playlistId: 全 id,
//     contentCheckOk/racyCheckOk}；
//     playlistPanelVideoRenderer 字段映射（videoId/title/byline/lengthText
//     '分:秒'→durationSec）、wrapper 形态拆收、isPlayable/unplayableText
//     死曲闸、失效条目计 skipped、同 videoId 去重、
//     continuation=null（isInfinite 无限队列——首页=全部可见）、
//     cover=首条 hqdefault、owner=ownerName/'YouTube' 兜底、mediaCount=null
//   - videoId 兜底：条目 videoId 缺席时取 navigationEndpoint.watchEndpoint
//     .videoId（不兜底全条目 skipped→200 空 tracks 假象）
//   - 无面板但 playabilityStatus 在场：ERROR/UNPLAYABLE→ALERT_ERROR
//     （路由 404 面）——reason/subreason 先过 ALERT_AUTH_RE，登录语义
//     文案升级 ALERT_AUTH+authRejected；LOGIN_REQUIRED→ALERT_AUTH+
//     authRejected（路由 502+记账）；面板与 ps 共存时面板胜出正常返回
//   - RDMM/RD<非11位>/带 continuation 的 RD 不匹配分派正则 → 落原
//     /v1/browse 分支（ERROR alert → upstreamCode，与修复前同行为）
//   - 面板缺席且无 playabilityStatus → EMPTY_SHELL；ps 在场未分档标记
//     并入消息（status=…）；contents 数组根形态取含 twoColumnWatchNext-
//     Results 的成员；面板在但 contents 非数组（缺席/裸串/普通对象）
//     同归 EMPTY_SHELL；/v1/next HTTP 5xx 走 lastErr 裸抛（路由 502 面：
//     无 upstreamCode 且非 400/404）；面板在但条目全死 → 200 空 tracks
//     面（items=[] + skipped 计数 + title 非空）
// 桩法：stub globalThis.fetch 喂真实形态响应体，不打真网络。settings
// 隔离同款写法亦被 youtube-playlist-parse/youtube-visitor 两谱照抄
// （seed() 见 tests/helpers.mjs）：effective/effectiveValue 桩控——
// 不桩的话 lib/youtube 取真身 → repo.get 惰性 getDb() 开真实 dev-DB
// （建表迁移+健康探测写），且 YT_COOKIE/YT_PROXY env 或库里存量行会
// 掺进认证档（/v1/next 多发一次请求，调用次数钉不住）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { seed, tmpDataDir } from './helpers.mjs';

// DATA_DIR 先烙再引被测链：settings→repositories→db/client 在模块载入即
// 定 dataDir——双保险在「桩被回退/新消费点绕桩」时也只污染临时目录
process.env.DATA_DIR = tmpDataDir('meowsync-ytrd-');
const require = createRequire(import.meta.url);

// 只认 yt_cookie/yt_proxy 两个可控位、其余键恒 null：
//   · ytAuthForms 因 cookie 空回空 → formsWithAuth 只剩匿名 WEB 档，
//     /v1/next 干净环境恒一发——调用次数可钉
//   · repo.get 零调用 → dev-DB 行不读不写
let cookieValue = '';   // yt_cookie 生效位（本谱恒空——不碰认证档）
let proxyValue = null;  // yt_proxy 生效位
const realSettings = require('../src/server/lib/settings.js');
seed('../src/server/lib/settings.js', {
  ...realSettings,
  effective: (k) => ({ value: k === 'yt_proxy' ? proxyValue
    : k === 'yt_cookie' ? cookieValue : null, source: null }),
  effectiveValue: (k) => (k === 'yt_proxy' ? proxyValue
    : k === 'yt_cookie' ? cookieValue : null),
});

const { fetchYtPlaylistPage } = require('../src/server/lib/youtube.js');

const realFetch = globalThis.fetch;
// 补齐 text/headers 面：下游读法换通道（res.text() 读原文/读头）不因桩
// 缺角静默崩——与真实 Response 的三口同权
const jsonRes = (body) => ({ ok: true, status: 200, json: async () => body,
  headers: { get: () => null }, text: async () => JSON.stringify(body) });
const restore = () => { globalThis.fetch = realFetch; };
// 预期失败用例会触发 innertubePost 的 [youtube] 轮转告警——收集降噪不糊
// 测试输出（保留 warns 数组供未来断言面用）
const realWarn = console.warn;
const warns = [];
console.warn = (...a) => { warns.push(a.map(String).join(' ')); };
process.on('exit', () => { console.warn = realWarn; });

// ---- 夹具：twoColumnWatchNextResults.playlist.playlist 真实面板形态 ----
const panelVideo = (id, title, owner, dur, over = {}) => ({
  playlistPanelVideoRenderer: {
    videoId: id,
    title: { simpleText: title },
    shortBylineText: { runs: [{ text: owner }] },
    lengthText: { simpleText: dur },
    ...over },
});
const panelRes = (contents, over = {}) => jsonRes({
  contents: { twoColumnWatchNextResults: { playlist: { playlist: {
    title: 'Mix - 测试电台',
    ownerName: { simpleText: 'YouTube' },
    playlistId: 'RDabcdefghijk', isInfinite: true,
    contents, ...over } } } },
});

test('RD<11位> 分派 /v1/next 面板：请求体形/条目映射/cover/无续页', async () => {
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    // opts 缺席/无 body 的探针不裸炸（上游调用面漂移按 body=null 显形）
    calls.push({ url: String(url), body: opts?.body ? JSON.parse(opts.body) : null });
    return panelRes([
      panelVideo('dQw4w9WgXcQ', '曲目甲', '频道A', '3:32'),
      panelVideo('kJQP7kiw5Fk', '曲目乙', '频道B', '5:14'),
      // autoplay 面 wrapper 形态——primaryRenderer 内才是真 renderer，
      // 与裸 renderer 同权收（不拆会静默丢条目）；title 顺带钉纯串形态
      { playlistPanelVideoWrapperRenderer: { primaryRenderer: {
        playlistPanelVideoRenderer: {
          videoId: 'aqz-KE-bpKQ', title: '曲目丙',
          shortBylineText: { runs: [{ text: '频道C' }] },
          lengthText: { simpleText: '1:01' } } } } },
      // 无限队列重播段——同 videoId 去重不计 skipped
      panelVideo('dQw4w9WgXcQ', '曲目甲', '频道A', '3:32'),
    ]);
  };
  try {
    const r = await fetchYtPlaylistPage({ listId: 'RDabcdefghijk' });
    const next = calls.find((c) => c.url.includes('/v1/next'));
    assert.ok(next, '应发 /v1/next');
    // settings 桩后干净环境只有匿名 WEB 档——/v1/next 恒一发（认证档掺入
    // 会多发一次请求，次数断言与「无 /browse」一起钉整条调用面）
    assert.equal(calls.filter((c) => c.url.includes('/v1/next')).length, 1);
    assert.equal(calls.length, 1);
    assert.ok(calls.every((c) => !c.url.includes('/v1/browse')), 'RD 单不得走 /browse');
    assert.equal(next.body.videoId, 'abcdefghijk', '种子 videoId=RD 尾 11 位');
    assert.equal(next.body.playlistId, 'RDabcdefghijk');
    // 对齐真实 WEB 客户端的内容校验应答门——缺失时种子页可退化
    assert.equal(next.body.contentCheckOk, true);
    assert.equal(next.body.racyCheckOk, true);
    // 面板通道恒匿名 WEB 档（桌面端 renderer 结构——与 browse 歌单页同形态）
    assert.equal(next.body.context.client.clientName, 'WEB');
    assert.equal(r.title, 'Mix - 测试电台');
    assert.equal(r.owner, 'YouTube');
    assert.equal(r.items.length, 3);
    assert.equal(r.items[0].videoId, 'dQw4w9WgXcQ');
    assert.equal(r.items[0].title, '曲目甲');
    assert.equal(r.items[0].owner, '频道A');
    assert.equal(r.items[0].durationSec, 212);
    assert.equal(r.items[1].owner, '频道B');
    assert.equal(r.items[1].durationSec, 314, "'5:14'→314s");
    // wrapper 拆收 + 纯串 title 双形态
    assert.equal(r.items[2].videoId, 'aqz-KE-bpKQ');
    assert.equal(r.items[2].title, '曲目丙');
    assert.equal(r.items[2].owner, '频道C');
    assert.equal(r.items[2].durationSec, 61);
    assert.equal(r.cover, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    assert.equal(r.mediaCount, null, 'isInfinite 无总数');
    assert.equal(r.continuation, null, 'RD 单无续页（路由 truncated=false）');
    assert.equal(r.skipped, 0);
  } finally { restore(); }
});

test('RDMM/RD<非11位>/RD+continuation 不分派：落原 /v1/browse 且 alert 原样抛', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return jsonRes({ alerts: [{ alertRenderer: {
      type: 'ERROR', text: { simpleText: 'The playlist does not exist.' } } }] });
  };
  try {
    // 'RDEM'+10 位尾是 Mix 频道单的另一形态——本批只修 RD<11位>，其余降级同旧；
    // 小写 'rd' 前缀不命中分派正则（真实 listId 前缀恒大写——大小写宽容会把
    // 'rd…' 搜索词/残参劫进 /next 面板通道）
    for (const listId of ['RDMM', 'RDabcd', 'RDEMabcdefghij', 'rdabcdefghijk']) {
      calls.length = 0;
      await assert.rejects(
        () => fetchYtPlaylistPage({ listId, continuation: null, extraSignal: null }),
        (e) => e.upstreamCode === 'ALERT_ERROR');
      assert.ok(calls.some((u) => u.includes('/v1/browse')), `${listId} 应走 /browse`);
      assert.ok(calls.every((u) => !u.includes('/v1/next')), `${listId} 不得走 /next`);
    }
    // 带 continuation 的 RD<11位> 同样不进门——续页语境只认 /browse
    calls.length = 0;
    await assert.rejects(
      () => fetchYtPlaylistPage({ listId: 'RDabcdefghijk', continuation: 'tok', extraSignal: null }),
      (e) => e.upstreamCode === 'ALERT_ERROR');
    assert.ok(calls.some((u) => u.includes('/v1/browse')), 'RD+continuation 应走 /browse');
    assert.ok(calls.every((u) => !u.includes('/v1/next')), 'RD+continuation 不得走 /next');
  } finally { restore(); }
});

test('面板失效条目计 skipped：哨兵标题/坏 videoId/无标题；非视频节点不计', async () => {
  globalThis.fetch = async () => panelRes([
    panelVideo('dQw4w9WgXcQ', '[Deleted video]', '频道', '3:00'),
    { playlistPanelVideoRenderer: { videoId: 'bad', title: { simpleText: 't' } } },
    { playlistPanelVideoRenderer: { videoId: 'kJQP7kiw5Fk' } },   // 无标题
    { playlistPanelVideoWrapperRenderer: {} },                    // 非面板视频节点
    panelVideo('jNQXAC9IVRw', '正常曲', '频道', '0:19'),
  ], { ownerName: undefined });
  try {
    const r = await fetchYtPlaylistPage({ listId: 'RDabcdefghijk' });
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].videoId, 'jNQXAC9IVRw');
    assert.equal(r.items[0].durationSec, 19);
    assert.equal(r.skipped, 3);
    assert.equal(r.owner, 'YouTube', 'ownerName 缺席兜底');
    assert.equal(r.cover, 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg');
  } finally { restore(); }
});

test('面板缺席按 EMPTY_SHELL 抛出（路由 502 面）；alerts ERROR 同样透', async () => {
  globalThis.fetch = async () => jsonRes({ contents: {} });
  try {
    await assert.rejects(
      () => fetchYtPlaylistPage({ listId: 'RDabcdefghijk' }),
      (e) => e.upstreamCode === 'EMPTY_SHELL');
  } finally { restore(); }

  // playabilityStatus 在场但未分档标记（OK 等）——仍归 EMPTY_SHELL，
  // 标记并入消息供排障
  globalThis.fetch = async () => jsonRes({
    contents: {}, playabilityStatus: { status: 'OK' } });
  try {
    await assert.rejects(
      () => fetchYtPlaylistPage({ listId: 'RDabcdefghijk' }),
      (e) => e.upstreamCode === 'EMPTY_SHELL' && /status=OK/.test(e.message));
  } finally { restore(); }

  globalThis.fetch = async () => jsonRes({ alerts: [{ alertRenderer: {
    type: 'ERROR', text: { simpleText: 'This video is unavailable.' } } }] });
  try {
    await assert.rejects(
      () => fetchYtPlaylistPage({ listId: 'RDabcdefghijk' }),
      (e) => e.upstreamCode === 'ALERT_ERROR');
  } finally { restore(); }
});

test('/v1/next HTTP 5xx：lastErr 裸抛（路由 502 面——非 ALERT_ERROR 非 400/404）', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return { ok: false, status: 500, json: async () => ({}) };
  };
  try {
    await assert.rejects(
      () => fetchYtPlaylistPage({ listId: 'RDabcdefghijk' }),
      (e) => {
        // 502 面语义（routes/youtube.js 分档）：innertubePost 的 5xx 不带
        // upstreamCode（只给 alert/401/403 挂码）→ 走 lastErr 原样抛。
        // 钉语义不钉字符串：非终态 ALERT_ERROR 且非 400/404 即落 502；
        // HTTP 5\d\d 钉的是「上游 5xx 透传」语义类而非具体文案
        assert.equal(e.upstreamCode, undefined, '5xx 无 upstreamCode');
        assert.doesNotMatch(e.message || '', /HTTP (400|404)/, '不得误入 404 面');
        assert.match(e.message, /HTTP 5\d\d/, '5xx 应原样透传');
        return true;
      });
    assert.ok(calls.some((u) => u.includes('/v1/next')), '应发 /v1/next');
    assert.ok(calls.every((u) => !u.includes('/v1/browse')), '不得走 /browse');
  } finally { restore(); }
});

test('面板在但条目全死：返空 items + skipped 计数 + title 非空（路由 200 空 tracks 面）', async () => {
  globalThis.fetch = async () => panelRes([
    panelVideo('dQw4w9WgXcQ', '[Deleted video]', '频道', '3:00'),     // 哨兵标题
    // isPlayable:false / unplayableText 死曲闸——标题非哨兵串，只有新闸
    // 才拦得下（对齐 browse 侧 playlistVideoRenderer 口径，防导入死曲）
    panelVideo('kJQP7kiw5Fk', '正常标题但被闸', '频道', '4:00', { isPlayable: false }),
    panelVideo('jNQXAC9IVRw', '另一条正常标题', '频道', '2:00',
      { unplayableText: { simpleText: '因版权方要求无法播放' } }),
    { playlistPanelVideoRenderer: { title: { simpleText: '无 videoId' } } },
  ]);
  try {
    const r = await fetchYtPlaylistPage({ listId: 'RDabcdefghijk' });
    assert.deepEqual(r.items, []);
    assert.equal(r.skipped, 4, '四种失效形态全计 skipped');
    assert.equal(r.title, 'Mix - 测试电台', '面板 title 在场——非空单语义');
    assert.equal(r.continuation, null, 'RD 单恒无续页');
    assert.equal(r.cover, '', '无存活条目——无首条封面');
    assert.equal(r.owner, 'YouTube');
    assert.equal(r.mediaCount, null);
  } finally { restore(); }
});

test('videoId 缺席但 navigationEndpoint.watchEndpoint.videoId 在场：兜底收录不计 skipped', async () => {
  globalThis.fetch = async () => panelRes([
    // 上游漂移形态：videoId 置空、id 残留在 watchEndpoint——不兜底会全
    // 条目 skipped，给用户 200 空 tracks 的「歌单就是空的」假象
    { playlistPanelVideoRenderer: {
      title: { simpleText: '端点兜底曲' },
      navigationEndpoint: { watchEndpoint: { videoId: 'dQw4w9WgXcQ' } },
      shortBylineText: { runs: [{ text: '频道A' }] },
      lengthText: { simpleText: '3:32' } } },
    panelVideo('kJQP7kiw5Fk', '正常曲', '频道B', '1:00'),
  ]);
  try {
    const r = await fetchYtPlaylistPage({ listId: 'RDabcdefghijk' });
    assert.equal(r.items.length, 2);
    assert.equal(r.items[0].videoId, 'dQw4w9WgXcQ', 'watchEndpoint 兜底收录');
    assert.equal(r.items[0].title, '端点兜底曲');
    assert.equal(r.items[0].owner, '频道A');
    assert.equal(r.items[0].durationSec, 212);
    assert.equal(r.skipped, 0, '端点形态条目不是失效条目');
  } finally { restore(); }
});

test('renderer 漂移形态：runs title/longBylineText 兜底/无 lengthText/panel.title 对象/unplayableText 裸串/isPlayable:true 对照', async () => {
  globalThis.fetch = async () => panelRes([
    // 漂移件：title 是 runs 数组（非 simpleText）；shortBylineText 缺席——
    // 署名兜底链 shortBylineText||longBylineText 后段才是真命中的那位；
    // lengthText 缺席→时长语义 0 而非 NaN；isPlayable:true 显式可播对照
    { playlistPanelVideoRenderer: {
      videoId: 'dQw4w9WgXcQ',
      title: { runs: [{ text: 'runs 拼' }, { text: '接标题' }] },
      longBylineText: { runs: [{ text: '长署名频道' }] },
      isPlayable: true } },
    // unplayableText 裸串形态（非 {simpleText}/{runs} 对象）——死曲闸按
    // 真值判，裸串同样拦下
    panelVideo('kJQP7kiw5Fk', '裸串闸曲', '频道', '1:00', { unplayableText: '区域不可用' }),
    panelVideo('jNQXAC9IVRw', '对照正常曲', '频道', '0:19'),
  ], { title: { runs: [{ text: 'Mix - ' }, { text: '对象面板题' }] } });
  try {
    const r = await fetchYtPlaylistPage({ listId: 'RDabcdefghijk' });
    assert.equal(r.title, 'Mix - 对象面板题', 'panel.title 对象形态经 rendererText');
    assert.equal(r.items.length, 2);
    assert.equal(r.items[0].videoId, 'dQw4w9WgXcQ');
    assert.equal(r.items[0].title, 'runs 拼接标题', 'runs 数组 title 拼接');
    assert.equal(r.items[0].owner, '长署名频道', 'shortBylineText 缺席→longBylineText 兜底');
    assert.equal(r.items[0].durationSec, 0, 'lengthText 缺席→0 语义');
    assert.equal(r.items[1].videoId, 'jNQXAC9IVRw');
    assert.equal(r.items[1].durationSec, 19);
    assert.equal(r.skipped, 1, 'unplayableText 裸串同样计失效');
  } finally { restore(); }
});

test('无面板但 playabilityStatus 在场分档：ERROR/UNPLAYABLE→ALERT_ERROR（路由 404 面），LOGIN_REQUIRED→ALERT_AUTH+authRejected', async () => {
  // 种子被删/私有的 /next 退化页：无 alert、无面板、只有 playabilityStatus
  // 标记——修前坍缩成 EMPTY_SHELL→502「上游故障」，死种子正确语义是 404
  for (const status of ['ERROR', 'UNPLAYABLE']) {
    globalThis.fetch = async () => jsonRes({
      playabilityStatus: { status, reason: 'Video unavailable' } });
    try {
      await assert.rejects(
        () => fetchYtPlaylistPage({ listId: 'RDabcdefghijk' }),
        (e) => e.upstreamCode === 'ALERT_ERROR' && !e.authRejected,
        `${status} 应挂 ALERT_ERROR（死种子终态——路由映射 404）`);
    } finally { restore(); }
  }
  // 登录墙是凭据被拒信号——ALERT_AUTH（路由 502）+ authRejected 供认证档
  // 负缓存记账
  globalThis.fetch = async () => jsonRes({
    playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in' } });
  try {
    await assert.rejects(
      () => fetchYtPlaylistPage({ listId: 'RDabcdefghijk' }),
      (e) => e.upstreamCode === 'ALERT_AUTH' && e.authRejected === true,
      'LOGIN_REQUIRED 应挂 ALERT_AUTH+authRejected');
  } finally { restore(); }

  // UNPLAYABLE 壳但 reason 是登录语义文案——过 ALERT_AUTH_RE 升级
  // ALERT_AUTH+authRejected（与 alerts 文本分档同口径，非死种子 404）
  globalThis.fetch = async () => jsonRes({
    playabilityStatus: { status: 'UNPLAYABLE',
      reason: 'Sign in to confirm you’re not a bot' } });
  try {
    await assert.rejects(
      () => fetchYtPlaylistPage({ listId: 'RDabcdefghijk' }),
      (e) => e.upstreamCode === 'ALERT_AUTH' && e.authRejected === true,
      'UNPLAYABLE+登录语义 reason 应升级 ALERT_AUTH+authRejected');
  } finally { restore(); }
});

test('contents 数组根形态（上游漂移回摆）：取含 twoColumnWatchNextResults 的成员正常解析', async () => {
  globalThis.fetch = async () => jsonRes({
    contents: [
      { breadcrumbsRenderer: {} },   // 面包屑等无关成员——find 只认面板槽位
      { twoColumnWatchNextResults: { playlist: { playlist: {
        title: 'Mix - 数组根电台', ownerName: 'YouTube', isInfinite: true,
        contents: [panelVideo('dQw4w9WgXcQ', '曲目甲', '频道A', '3:32')] } } } },
    ],
  });
  try {
    const r = await fetchYtPlaylistPage({ listId: 'RDabcdefghijk' });
    assert.equal(r.title, 'Mix - 数组根电台');
    // ownerName 纯串形态直收——非被 rendererText 啃空后的 'YouTube' 兜底
    assert.equal(r.owner, 'YouTube');
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].videoId, 'dQw4w9WgXcQ');
    assert.equal(r.continuation, null);
    assert.equal(r.skipped, 0);
  } finally { restore(); }
});

test('面板与 playabilityStatus 共存时面板胜出：ps 不参与分档、正常返回', async () => {
  globalThis.fetch = async () => jsonRes({
    playabilityStatus: { status: 'ERROR', reason: 'Video unavailable' },
    contents: { twoColumnWatchNextResults: { playlist: { playlist: {
      title: 'Mix - 面板胜出', contents: [
        panelVideo('kJQP7kiw5Fk', '曲目', '频道', '1:00')] } } } },
  });
  try {
    const r = await fetchYtPlaylistPage({ listId: 'RDabcdefghijk' });
    assert.equal(r.title, 'Mix - 面板胜出');
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].videoId, 'kJQP7kiw5Fk');
  } finally { restore(); }
});

test('contents 缺席/裸串/普通对象 → EMPTY_SHELL；面板在而 contents 非数组同归', async () => {
  // 根级 contents 四形态缺席/畸形：面板缺席按空壳轮转——含数组根但无
  // twoColumnWatchNextResults 成员的形态（漂移回摆≠必含面板槽位）
  for (const contents of [undefined, 'x', { notPanel: true }, [{ breadcrumb: {} }]]) {
    globalThis.fetch = async () => jsonRes({ contents });
    try {
      await assert.rejects(
        () => fetchYtPlaylistPage({ listId: 'RDabcdefghijk' }),
        (e) => e.upstreamCode === 'EMPTY_SHELL',
        `contents=${JSON.stringify(contents)} 应归 EMPTY_SHELL`);
    } finally { restore(); }
  }
  // 面板在但 panel.contents 非数组（缺席/裸串/普通对象）：同属空壳畸形——
  // 不产「200 空 tracks」假象（那条契约只认数组在场）
  for (const bad of [undefined, 'x', { item: {} }]) {
    globalThis.fetch = async () => panelRes(bad);
    try {
      await assert.rejects(
        () => fetchYtPlaylistPage({ listId: 'RDabcdefghijk' }),
        (e) => e.upstreamCode === 'EMPTY_SHELL',
        `panel.contents=${JSON.stringify(bad)} 应归 EMPTY_SHELL`);
    } finally { restore(); }
  }
});
