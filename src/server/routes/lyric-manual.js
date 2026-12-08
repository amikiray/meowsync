// 手选词源绑定路由（手动歌词匹配的服务端半侧）——级联是「系统判官」，
// 错配时用户是终审：
//   GET    /lyric/candidates?id=&title=&artist=&duration=
//     五路外源宽检候选池（services/lyric-external.searchLyricCandidates）：
//     无标题闸/艺人闸/时长硬滤——人眼终审要看全池，含刻意可挑的异时长版
//   GET    /lyric/manual?id=
//     当前手选绑定：{code:200, hit:{lrc,plain,source,extId,synced}}；
//     未绑 404（「没挑过」是正常状态，但走 404 语义让前端省一次形状判）
//   POST   /lyric/manual {id, extId, token?}
//     点名绑定：服务端按 extId 重取词文整行落库（词文必须落库——kugou_
//     词源 accesskey 不落 extId，无 refetch 通道，token 是 download 唯一
//     凭证；只存指针重读拿不出词）
//   POST   /lyric/manual {id, lrc}
//     手录绑定：词文即用户文本零上游跳——[mm:ss] 戳行 ≥2 判 synced
//     滚动词，否则按纯文本静态行落库兜底；source 记 'manual'、库内
//     ext_id 以字面量 'manual' 占位（NOT NULL 列），读口外透 null。
//     入稿归一只动行结构与显式噪音（\r\n?/\u2028\u2029→\n、
//     ZWSP/BOM 类与 Cc 控制符剥除）——不做 \p{Cf} 全类剥除：
//     ZWJ/旗帜 tag/bidi 记号是正字字符，剥了拆 emoji/毁 RTL 正字
//   DELETE /lyric/manual?id=
//     解绑：幂等 200（没绑过也回 200——「目标状态=无绑定」已达成）
// 与 /lyric/external 同挂 /lyric 首段下：首段 'lyric' 在 ALLOWED_APIS
// 白名单内，isApiPath 命中即拿到「API 语义」全家桶——authGate 按 API
// 鉴权、SPA 兜底不喂 HTML、未匹配落 JSON 404
const { Hono } = require('hono');
const { rateLimit } = require('../lib/rate-limit');
const { csrfOriginOk } = require('../lib/auth-gate');
const { parseJsonBody } = require('../lib/validate');
const { fail } = require('../lib/http-error');
const lyricManualRepo = require('../repositories/lyricManual');
const lyricAiRepo = require('../repositories/lyricAi');
const { searchLyricCandidates, fetchByExtId } = require('../services/lyric-external');
const { lyricManualBody } = require('../../shared/contracts.js');
const { parseLrc, plainLyricLines } = require('../../shared/lrc.js'); // CJS require(ESM)
const {
  NETEASE_ID_RE, FILE_TRACK_ID_RE, QQ_SONG_ID_RE,
  BV_TRACK_ID_RE, YT_TRACK_ID_RE, EXT_LYRIC_ID_STRICT_RE,
} = require('../../shared/predicates.js');

const app = new Hono();

// song_id 词归属键白名单：键域收窄到**轨道 id**——数字网易、file_ 上传、
// qq_/bv_/yt_ 轨道。本表所有读口（usePlayer getManualLyric(song.id)、
// file-downloader getManual(任务轨道 id)、LyricPicker song0.id）都以轨道
// id 查——ext 词源 id（ytm_/lrclib_/kugou_/netease_ 形态）写行 200 收下
// 也永不消费（死行/幽灵行+用户困惑），故不收进本表白名单。词属主键域
// 属 songmeta（校准键挂词源 id 合法——那里 EXT_LYRIC_ID_STRICT_RE 仍在
// SONG_ID_RES 内），不属本绑定表，两份键域自此刻意不同集。
// EXT_LYRIC_ID_STRICT_RE import 保留——POST pick 支 extId 严校还用
const SONG_ID_RES = [
  NETEASE_ID_RE, FILE_TRACK_ID_RE, QQ_SONG_ID_RE,
  BV_TRACK_ID_RE, YT_TRACK_ID_RE,
];
const songIdOk = (id) => typeof id === 'string' && id.length <= 120
  && SONG_ID_RES.some(re => re.test(id));

// 落库词文体量闸（字符数）：pick 是「上游取啥存啥」的整存面——上游被劫/
// 畸形回包吐出超大载荷时，落库行与 GET 回包都得吞它（上游响应体 2MB
// 闸在 fetch 层，但单字段仍可逼近）。512K 字已远超真实歌词体量；超限
// 拒绝不截断——半截词比「取词失败」更误导（用户以为绑成却拿到残词）。
// 兼作 POST 体帽基数（+64K=576K 字节）；手录支入参字帽不在此——
// contracts.js lyricManualBody.lrc 收 128K 字，须小过本帽字节量，
// 超帽才恒落语义化 schema 400 而非笼统 413
const MANUAL_LYRIC_MAX_CHARS = 512 * 1024;

// GET /lyric/candidates —— 候选池检索。未鉴权即直连上游扇出——限流防把
// 服务端 IP 刷进上游风控（同 /lyric/external 口径，宽检五路扇出再收一档）
app.get('/lyric/candidates', async (c) => {
  if (!rateLimit(c, 'lyric-cand', 20)) {
    return c.json({ code: 429, message: '请求太频繁，稍后再试' }, 429);
  }
  // 入参闸与 /lyric/external 同口径：id 作缓存键成分与 yt_ videoId 抽取
  // 源（形态不收敛，服务层自行抽源私有定位）；title/artist 是检索词；
  // duration 非法/缺省归一 null 而非 400——「不声明时长」是合法检索面
  const id = String(c.req.query('id') || '').trim();
  if (id && !/^[\w-]{1,80}$/.test(id)) {
    return c.json({ code: 400, message: '非法 id' }, 400);
  }
  const title = String(c.req.query('title') || '').trim();
  const artist = String(c.req.query('artist') || '').trim();
  if (title.length > 300 || artist.length > 200) {
    return c.json({ code: 400, message: 'title/artist 超长' }, 400);
  }
  const dur = Number(c.req.query('duration'));
  const durationSec = Number.isFinite(dur) && dur > 0 && dur <= 7200 ? dur : null;
  // 无 id 又无检索词 = 无米下锅（yt_ 的 videoId 只从 id 里抽）
  if (!id && !title) {
    return c.json({ code: 400, message: '缺少 id 或 title' }, 400);
  }
  try {
    const candidates = await searchLyricCandidates({
      songId: id, title, artist, durationSec, signal: c.req.raw.signal,
    });
    if (c.req.raw.signal?.aborted) return c.body(null, 499);
    return c.json({ code: 200, candidates });
  } catch (e) {
    // abort 归一双查：错误携带 aborted 标记或请求自身已断连都归一成
    // 499——与 routes/lyric-external.js 同口径
    if (e?.aborted || c.req.raw.signal?.aborted) return c.body(null, 499);
    console.error('[lyric-manual] 候选池查询失败:', e?.message || e);
    return c.json({ code: 502, message: '外部歌词源查询失败' }, 502);
  }
});

// GET /lyric/manual?id= —— 当前手选绑定；未绑 404
app.get('/lyric/manual', (c) => {
  if (!rateLimit(c, 'lyric-manual', 30)) {
    return c.json({ code: 429, message: '请求太频繁' }, 429);
  }
  const id = String(c.req.query('id') || '').trim();
  if (!songIdOk(id)) {
    return c.json({ code: 400, message: '非法 songId' }, 400);
  }
  const hit = lyricManualRepo.getManual(id);
  if (!hit) return c.json({ code: 404, message: '未绑定手选词源' }, 404);
  return c.json({ code: 200, hit });
});

// POST /lyric/manual —— 同端点两支：{id, extId, token?} 点名绑定 /
// {id, lrc} 手录绑定（词文即用户文本，零上游跳）。同写桶同 CSRF 闸
app.post('/lyric/manual', async (c) => {
  // 写请求 CSRF 纵深（与 songmeta/lyric-align 同口径）：session 写经
  // authGate 查过，但 DOWNLOAD_TOKEN 旁路/开放部署不经那一道——无登录
  // 态下跨站 POST 也能打上游取词+写库
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  // 写端点独立桶更紧（songmeta:write 同口径）：pick 要发上游 download
  // +写库，GET 读流量不占写配额
  if (!rateLimit(c, 'lyric-manual:write', 15)) {
    return c.json({ code: 429, message: '请求太频繁' }, 429);
  }
  // 并集契约 + 体帽 576K 字节（512K 基数 + 64K JSON 转义/字段开销）：
  // 手录支 lrc schema 字帽收 128K 字——最坏 CJK ~384K 字节加转义恒在
  // 体帽内，超帽吃语义化 400 而非笼统 413；pick 支 tiny body 同口
  // 不受影响（413/schema 400 都在进分支前收掉）
  const { data: body, error } = await parseJsonBody(
    c, lyricManualBody, MANUAL_LYRIC_MAX_CHARS + 64 * 1024);
  if (error) return error;
  const id = String(body.id ?? '').trim();
  const extId = String(body.extId ?? '').trim();
  if (!songIdOk(id)) return c.json({ code: 400, message: '非法 songId' }, 400);
  // 分支闸：extId 取 trim 后非空（空白串不算点名），lrc 以「string 键
  // 在场」计——空串也走手录支判「歌词内容为空」，语义比「缺少 lrc」
  // 诚实（用户确实发了词文字段，只是内容是空）
  const hasLrc = typeof body.lrc === 'string';
  const hasExt = extId.length > 0;
  if (hasLrc && hasExt) {
    return c.json({ code: 400, message: 'extId 与 lrc 不可同发' }, 400);
  }
  if (!hasLrc && !hasExt) {
    return c.json({ code: 400, message: '缺少 extId 或 lrc' }, 400);
  }
  if (hasLrc) {
    // 手录支：词文即用户文本。归一顺序——换行结构在最前（\r\n? 与
    // Unicode 行分隔符 \u2028\u2029 统一成 \n 的 LRC 行结构），显式
    // 噪音集其次，Cc 控制符最后（\x0D 已被换行归一吃掉不重复剥）。
    // 噪音集是「显式枚举」而非 \p{Cf} 全类剥除：Cf 含 ZWJ U+200D /
    // ZWNJ U+200C / 旗帜 tag 块 U+E0020-E007F / LRM·RLM bidi 记号——
    // 这些是正字字符，剥掉会拆 emoji ZWJ 序列（👨‍👩‍👧→👨👩👧）、
    // 塌旗帜（🏴󠁧󠁢󠁥󠁮󠁧󠁿→🏴）、毁波斯/阿拉伯正字与 RTL 混排，
    // 落库不可逆。真噪音（ZWSP/BOM/WORD JOINER/SOFT HYPHEN/蒙古元音
    // 分隔）才剥——留着会让行首戳失配、词文藏不可见噪音
    const text = String(body.lrc)
      .replace(/\r\n?/g, '\n')
      .replace(/[\u2028\u2029]/g, '\n')    // Unicode 行分隔符同归 LRC 行结构
      .replace(/[\u200B\uFEFF\u2060\u00AD\u180E]/g, '') // 显式噪音集：ZWSP U+200B/BOM U+FEFF/WORD JOINER U+2060/SOFT HYPHEN U+00AD/蒙古元音分隔 U+180E——留 ZWNJ/ZWJ/tag/bidi（正字字符）
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g, ''); // Cc 控制符剥除：NUL/ESC(ANSI)/DEL/C1——保 \n(\x0A) 与 \t(\x09)
    if (!text.trim()) {
      return c.json({ code: 400, message: '歌词内容为空' }, 400);
    }
    // synced 闸：parseLrc 产行 ≥2 才算滚动词——手录文本夹一个散
    // [mm:ss] 不能把整份判成 synced 吞掉其余无戳行；1 戳/无戳归
    // synced:false 走 plainLyricLines 静态行兜底（时间戳被剥照常显
    // 行——宁 plain 不丢词）。parseLrc 本已滤空文本戳行，「一行戳+
    // 无词」也不产行
    const synced = parseLrc(text).length >= 2;
    const plain = plainLyricLines(text).map((l) => l.text).join('\n');
    // 全元行/纯戳无词输入——非空白但剥完无词文，与空白同语义 400
    if (!plain.trim()) {
      return c.json({ code: 400, message: '歌词内容为空' }, 400);
    }
    // 手录词无外源指针：ext_id NOT NULL 列以字面量 'manual' 占位落库，
    // 读口 getManual 归一成 null 再透——回包直接给归一后形态
    const stored = {
      lrc: text, plain, source: 'manual', extId: 'manual', synced,
    };
    lyricManualRepo.upsertManual(id, stored);
    return c.json({ code: 200, hit: { ...stored, extId: null } });
  }
  if (!EXT_LYRIC_ID_STRICT_RE.test(extId)) {
    return c.json({ code: 400, message: '非法 extId' }, 400);
  }
  try {
    // 服务端重取词文整存而非存指针：kugou_ 无 refetch 通道（accesskey
    // 不落 extId），token 透回走 download 直达；lrclib_/ytm_ 走既有
    // /api/get 与 YTM 支路；进程内 LRU 里级联刚产出的词先吃（免一跳）
    const hit = await fetchByExtId(extId, {
      signal: c.req.raw.signal,
      token: typeof body.token === 'string' ? body.token : undefined,
    });
    if (c.req.raw.signal?.aborted) return c.body(null, 499);
    if (!hit || !String(hit.lrc || '').trim()) {
      return c.json({ code: 404, message: '词源取词失败' }, 404);
    }
    // 体量闸先于落库——上游面脏载荷不固化进绑定表（502 与「词源侧
    // 产出不可用」同口径，不是客户端入参错）
    if (String(hit.lrc).length > MANUAL_LYRIC_MAX_CHARS
      || String(hit.plain || '').length > MANUAL_LYRIC_MAX_CHARS) {
      return c.json({ code: 502, message: '词源内容过大' }, 502);
    }
    const stored = {
      lrc: String(hit.lrc),
      plain: String(hit.plain || ''),
      source: String(hit.source || ''),
      // hit.extId 优先于入参但不可尽信——lrclib 支回的是上游回包字段
      // （lrclib_${it.id} 未验形），畸形/错位回包会落死键
      // （getByExtId(请求形) 永远 miss，绑定静默失效）。过 STRICT_RE
      // 才信上游回包，否则回落已验入参
      extId: EXT_LYRIC_ID_STRICT_RE.test(String(hit.extId || ''))
        ? String(hit.extId) : extId,
      synced: Boolean(hit.synced),
    };
    lyricManualRepo.upsertManual(id, stored);
    // 绑定=「有词」新证据：清该 extId 的 skip:* 哨兵——反查 null 固化
    // 的「无词」不得压住后到的绑定词（否则 cached0 命中哨兵直回
    // tlyric:null，绑定词被 7 天 TTL 锁死）。只清哨兵——真译文/官方
    // 行绝不动。fail-soft：绑定已落库，清哨兵失败不翻成功响应
    try { lyricAiRepo.clearTranslationSkip(stored.extId); }
    catch (e) { console.warn('[lyric-manual] 清翻译哨兵失败:', e?.message || e); }
    return c.json({ code: 200, hit: stored });
  } catch (e) {
    if (e?.aborted || c.req.raw.signal?.aborted) return c.body(null, 499);
    console.error('[lyric-manual] 取词绑定失败:', e?.message || e);
    return c.json({ code: 502, message: '词源取词失败' }, 502);
  }
});

// DELETE /lyric/manual?id= —— 解绑；幂等 200
app.delete('/lyric/manual', (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'lyric-manual:write', 15)) {
    return c.json({ code: 429, message: '请求太频繁' }, 429);
  }
  const id = String(c.req.query('id') || '').trim();
  if (!songIdOk(id)) return c.json({ code: 400, message: '非法 songId' }, 400);
  lyricManualRepo.deleteManual(id);
  return c.json({ code: 200 });
});

module.exports = app;
