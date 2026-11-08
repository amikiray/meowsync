// 下载相位手选绑定短路（file-downloader.downloadLyrics）：
//   · song_lyric_manual 有绑定行 → 词文当级联命中直走同一落盘尾段——
//     外源级联、归属核验、网易 lyric/QQ getLyric 整链一次都不该被摸到
//     （用户终审压过全部自动词源，与播放链 getManualLyric 覆盖层同口径）
//   · 未绑定对照臂：级联照常出词落盘（writeExtHit 尾段重构的回归钉）
//   · 绑定行词文空白（畸形行）→ 落回自动链——手动层是覆盖层不锁死词载
//   · 手录 unsynced 行夹元行 → 补轴喂 plain 槽剥后文本不喂原稿 lrc
//     （[ti:] 元行不得被补成定时词行——屏显走 plain 与工件一致）
// 真库绑定行 + 桩化 lyric-external/netease-api/lyric-verify/qq/lyric-align：
// 短路语义靠「桩一次没被摸到」钉死，落盘内容断全串。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { seed, tmpDataDir } from './helpers.mjs';

process.env.DATA_DIR = tmpDataDir('meowsync-dlmanual-');
const require = createRequire(import.meta.url);

// 外源级联桩：录参——绑定在场时一次都不该被摸到；被摸到回一条级联词
// （未绑定对照臂靠它出词）
const extCalls = [];
seed('../src/server/services/lyric-external.js', {
  fetchExternalLyric: async (args) => {
    extCalls.push(args);
    return { lrc: '[00:01.00]级联词', source: 'lrclib', extId: 'lrclib_casc', synced: true };
  },
});
// 网易云 API 桩：绑定在场的数字 id 连 lyric 端点都不该打。
// 桩面给全量顶层解构成员（file-downloader 链上 download-fs 也摸本模块）
// ——qq_ 外源解锁两出口词相不触达，throw 桩兜底防静默拿到 undefined
const neCalls = [];
seed('../src/server/services/netease-api.js', {
  apiModules: { lyric: {} },
  callNeteaseApi: async (name, q) => {
    neCalls.push({ name, q });
    return { body: { code: 200, lrc: { lyric: '[00:01.00]网易词' } } };
  },
  resolveSongUrls: async () => {},
  resolveTrackUnlock: async () => { throw new Error('netease-api 桩：resolveTrackUnlock 不应被词相触达'); },
  qqUnlockInfo: async () => { throw new Error('netease-api 桩：qqUnlockInfo 不应被词相触达'); },
  needsUnlock: () => false,
  MAX_UNLOCK_ITEMS: 20,
  estimateDuration: () => null,
  forgetSongUnlock: () => {},
  baseUnlockInfo: () => null,
});
// 归属核验桩：录参——绑定路径不该问到判官（核验面可能正压着当年错判
// 该词源的 verdict/署名闸记录，复核会把用户终审挡回门外）
const verifyCalls = [];
seed('../src/server/services/lyric-verify.js', {
  verifyDownloadOwnership: async (a) => { verifyCalls.push(a); return true; },
});
// QQ 词源桩：qq_ 绑定在场时 getLyric 不该被打
const qqCalls = [];
seed('../src/server/lib/qq.js', {
  getLyric: async (mid) => { qqCalls.push(mid); return { lyric: '[00:01.00]QQ词', trans: '' }; },
  pickStreamUrl: async () => null,
  BEST_LADDER: ['M500'],
  QUALITY_TIERS: { M500: { ext: 'm4a' } },
});
// 纯文本补轴桩：不真起 ffmpeg/LLM——录参判补轴是否触发+喂进去的文本
// 形态；alignImpl 可覆写让补轴真产词（ffmpeg/LLM 真身在 lyric-align
// 测试钉，这里只钉「喂 plain 不喂原稿 lrc」的入参语义）
let alignImpl = async () => null;
const alignCalls = [];
seed('../src/server/services/lyric-align.js', {
  alignAudioToLrc: async (a) => { alignCalls.push(a); return alignImpl(a); },
});

let fd, lyricManualRepo, downloadTasksRepo, playlistsRepo, DOWNLOAD_BASE_DIR;
before(() => {
  fd = require('../src/server/services/file-downloader.js');
  lyricManualRepo = require('../src/server/repositories/lyricManual.js');
  // 补轴相位的任务行寻址需要真库：任务行 audioPath 即 extSongContext
  // 上下文源（盘上无档不触发补轴）
  downloadTasksRepo = require('../src/server/repositories/downloadTasks.js');
  playlistsRepo = require('../src/server/repositories/playlists.js');
  DOWNLOAD_BASE_DIR = require('../src/server/services/download-fs.js').DOWNLOAD_BASE_DIR;
});
after(() => { rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

const outFor = (name) => join(process.env.DATA_DIR, `${name}.lrc`);
const bind = (songId, over) => lyricManualRepo.upsertManual(songId, over);

test('downloadLyrics：yt_ 绑定在场 → 手选词直落盘，级联/核验零触碰', async () => {
  bind('yt_boundvid001', {
    extId: 'lrclib_7', source: 'lrclib',
    lrc: '[00:01.00]手选一\n[00:02.00]手选二', plain: '手选一\n手选二', synced: true,
  });
  const out = outFor('manual-yt');
  const r = await fd.downloadLyrics('yt_boundvid001', out, null, {
    youtube: { videoId: 'boundvid001', title: '题', author: '人' },
  });
  assert.equal(r.path, out);
  // 与外源命中同款落盘形态：词源 extId 烙进首部 [re:] 元行
  assert.equal(readFileSync(out, 'utf-8'),
    '[re:MeowSync lrclib_7]\n[00:01.00]手选一\n[00:02.00]手选二');
  assert.equal(extCalls.length, 0, '绑定在场不该触发外源级联');
  assert.equal(verifyCalls.length, 0, '用户终审不该被归属核验复核');
  assert.equal(neCalls.length, 0, 'yt_ 支路的网易 lyric 端点也不该碰');
});

test('downloadLyrics：数字 id 绑定在场 → 手选词压过网易词（整链覆盖）', async () => {
  bind('880300', {
    extId: 'kugou_k1', source: 'kugou', lrc: '[00:05.00]手选狗词', plain: '', synced: true,
  });
  const out = outFor('manual-ne');
  const r = await fd.downloadLyrics('880300', out, null, null);
  assert.equal(readFileSync(out, 'utf-8'), '[re:MeowSync kugou_k1]\n[00:05.00]手选狗词');
  assert.equal(neCalls.filter((c) => c.name === 'lyric').length, 0,
    '绑定在场连网易 lyric 端点都不该打');
});

test('downloadLyrics：qq_ 绑定在场 → getLyric 不打；纯文本绑定词照落', async () => {
  bind('qq_ab12cd34ef', {
    extId: 'ytm_ab12cd34ef', source: 'ytm',
    lrc: '纯文手选一\n纯文手选二', plain: '', synced: false,
  });
  const out = outFor('manual-qq');
  const r = await fd.downloadLyrics('qq_ab12cd34ef', out, null, { title: 't', author: 'a' });
  // synced=false 且盘上无音频工件 → 不补轴，纯文本照落（有词好过没词）
  assert.equal(readFileSync(out, 'utf-8'), '[re:MeowSync ytm_ab12cd34ef]\n纯文手选一\n纯文手选二');
  assert.equal(qqCalls.length, 0, 'qq_ 绑定在场不该打 getLyric');
  assert.equal(alignCalls.length, 0, '无音频工件不触发补轴');
});

test('downloadLyrics：未绑定对照——级联照常出词、过核验、落盘', async () => {
  extCalls.length = 0;
  verifyCalls.length = 0;
  const out = outFor('cascade-ctl');
  await fd.downloadLyrics('yt_unbound0001', out, null, {
    youtube: { videoId: 'unbound0001', title: 't', author: 'a' },
  });
  assert.equal(extCalls.length, 1, '未绑定应走外源级联');
  assert.equal(verifyCalls.length, 1, '级联命中仍过归属核验');
  assert.equal(readFileSync(out, 'utf-8'), '[re:MeowSync lrclib_casc]\n[00:01.00]级联词');
});

test('downloadLyrics：绑定行词文空白 → 落回级联（手动层不锁死词载）', async () => {
  bind('yt_blankman011', {
    extId: 'lrclib_b', source: 'lrclib', lrc: '   ', plain: '', synced: false,
  });
  extCalls.length = 0;
  const out = outFor('manual-blank');
  await fd.downloadLyrics('yt_blankman011', out, null, {
    youtube: { videoId: 'blankman011', title: 't', author: 'a' },
  });
  assert.equal(extCalls.length, 1, '空白绑定行应落回级联');
  assert.equal(readFileSync(out, 'utf-8'), '[re:MeowSync lrclib_casc]\n[00:01.00]级联词');
});

test('downloadLyrics：手录绑定行（source=manual，ext_id 占位读口归 null）→ 烙 [re:MeowSync manual]', async () => {
  // 手录支落库形态：source='manual'、ext_id 字面量 'manual'（NOT NULL
  // 列占位）——读口 getManual 归一成 extId=null，落盘烙记走
  // hit.extId || hit.source 兜底成 'manual'；AI 译文键 getCachedTranslation
  // (null) SQL = NULL 恒无行 → || '' 安全
  bind('yt_typedman001', {
    extId: 'manual', source: 'manual',
    lrc: '[00:01.00]手录词\n[00:02.00]手录词二',
    plain: '手录词\n手录词二', synced: true,
  });
  extCalls.length = 0;
  verifyCalls.length = 0;
  neCalls.length = 0;
  const out = outFor('manual-typed');
  const r = await fd.downloadLyrics('yt_typedman001', out, null, {
    youtube: { videoId: 'typedman001', title: 't', author: 'a' },
  });
  assert.equal(r.path, out);
  // 首行烙 [re:MeowSync manual]（归一后形态），词文是手录行词文
  // ——不是级联桩的「级联词」也不是网易桩词
  assert.equal(readFileSync(out, 'utf-8'),
    '[re:MeowSync manual]\n[00:01.00]手录词\n[00:02.00]手录词二');
  assert.equal(extCalls.length, 0, '手录绑定在场不该触发外源级联');
  assert.equal(verifyCalls.length, 0, '手录终审不该被归属核验复核');
  assert.equal(neCalls.length, 0, 'yt_ 支路的网易 lyric 端点也不该碰');
});

test('downloadLyrics：手录 unsynced 行夹 [ti:] 元行 → 补轴喂 plain 剥后文本，元行不落盘成词行', async () => {
  // 手录 unsynced 行的 lrc 槽是用户原稿，可夹 [ti:]/[ar:] 元行与散戳；
  // plain 槽才是剥后词行文本。旧实现把原稿 lrc 喂 alignPlainLrc——
  // 按 \n 切行不滤元行，[ti:歌名] 会被补成定时词行落盘（屏显走
  // plain 看不到它，工件与屏显不一致）。盘上造真音频工件让补轴触发，
  // alignCalls 录制入参钉「喂的是 plain」
  const songId = 'yt_plainmeta01';
  const pl = playlistsRepo.upsertPlaylist({
    neteasePlaylistId: 'local_pl_manalign', name: 'al',
  });
  const audio = join(DOWNLOAD_BASE_DIR, 'manalign', 'audio', 'yt_plainmeta01.m4a');
  mkdirSync(dirname(audio), { recursive: true });
  writeFileSync(audio, Buffer.alloc(2048));
  const t = downloadTasksRepo.createTask({
    playlistId: pl.id, queueId: null, songId, songName: 'n', artist: 'a',
  });
  downloadTasksRepo.updateTask(t.id, { audioPath: audio });
  bind(songId, {
    extId: 'manual', source: 'manual', synced: false,
    lrc: '[ti:歌名]\n纯词一\n纯词二', plain: '纯词一\n纯词二',
  });
  alignCalls.length = 0;
  alignImpl = async ({ lines }) => ({
    lrc: lines.map((l, i) => `[00:0${i + 1}.00]${l}`).join('\n'),
    alignedBy: 'heuristic',
  });
  const out = outFor('manual-plainalign');
  const r = await fd.downloadLyrics(songId, out, null, {
    youtube: { videoId: 'plainmeta01', title: 't', author: 'a' },
  });
  assert.equal(r.alignedBy, 'heuristic');
  // 最强断言：喂给对齐的行集是 plain 剥后文本——元行不进轴
  assert.equal(alignCalls.length, 1, '盘上有音频工件应触发补轴');
  assert.deepEqual(alignCalls[0].lines, ['纯词一', '纯词二'],
    '补轴入参应是 plain 槽词行——[ti:] 元行不得进轴');
  // 落盘产物：烙记 + 补轴行，「歌名」元行词不在、只有两条词行
  const body = readFileSync(out, 'utf-8');
  assert.equal(body,
    '[re:MeowSync manual]\n[ve:align-heuristic]\n[00:01.00]纯词一\n[00:02.00]纯词二');
  assert.ok(!body.includes('歌名'), '落盘产物不得含 [ti:] 元行词');
  alignImpl = async () => null; // 复位——后续用例不受影响
});
