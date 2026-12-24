// 在线播放流的本地字节缓存：/audio-proxy 代理过的媒体字节按 opaque key
// 落盘（<key>.bin 数据 + <key>.json 侧车 meta），命中完整档直接以
// 200/206 喂响应——googlevideo/bilivideo 签名过期无所谓，字节已在盘上；
// 下载相位（file-downloader）经 findComplete 复用同一批档不再重拉。
// 设计前提：
//   - 缓存是优化不是必需路径——读写盘任何失败只 warn/落空，绝不拖累响应流
//   - meta.ranges 存合并后的闭区间：断连半截档保留已写区间，下次播放续补；
//     coverage==size 才置 complete，命中门槛只看 complete
//   - 并发写同 key 不同区间安全：fd 定位写天然不交叠，meta 读改写经
//     per-key promise 链串行化
//   - 本模块不碰任何对外网络；sweep 定时器由入口文件（server.js）挂
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { dataDir } = require('../db/client');

const CACHE_DIR = path.join(dataDir, 'media-cache');
// TTL 滑动基准是 lastAccessAt（命中/捕获都会刷新）：热播内容不该在
// 「签名寿命后 + 固定写时点」上被误删；LRU 挤兑与过期共用这一个时钟域
const TTL_MS = Math.max(1, Number(process.env.MEDIA_CACHE_TTL_HOURS) || 72) * 3600e3;
// MEDIA_CACHE_MAX_MB=0 显式表示禁用缓存——不可用 `|| 4096`（0 为 falsy 会静默回落 4GiB）
const MAX_BYTES = (() => {
  const raw = process.env.MEDIA_CACHE_MAX_MB;
  if (raw === undefined || String(raw).trim() === '') return 4096 * 1024 * 1024;
  const n = Number(raw);
  return (Number.isFinite(n) && n >= 0 ? n : 4096) * 1024 * 1024;
})();
// 活跃捕获计数：sweep() 跳过正在捕获的键，防止慢暂停超过 ORPHAN_GRACE_MS 时误删在写 .bin
const activeCaptureKeys = new Map();
const incCaptureKey = (key) => activeCaptureKeys.set(key, (activeCaptureKeys.get(key) || 0) + 1);
const decCaptureKey = (key) => {
  const next = (activeCaptureKeys.get(key) || 0) - 1;
  if (next <= 0) activeCaptureKeys.delete(key);
  else activeCaptureKeys.set(key, next);
};
// 写侧近似总字节账本与节流 sweep：防止每小时一次定时扫之间把 DATA_DIR 写满
let approxCachedBytes = 0;
let lastSweepAt = 0;
let sweepScheduled = false;
const WRITE_SWEEP_COOLDOWN_MS = 30_000;
function maybeScheduleSweep() {
  if (MAX_BYTES === 0 || sweepScheduled) return;
  if (approxCachedBytes <= MAX_BYTES) return;
  if (Date.now() - lastSweepAt < WRITE_SWEEP_COOLDOWN_MS) return;
  sweepScheduled = true;
  setImmediate(() => {
    sweepScheduled = false;
    try { sweep(); } catch { /* 缓存清扫不致命 */ }
  });
}
// 原子写 meta：先写同目录临时档再 rename，避免崩溃/ENOSPC 留截断 .json 拖累整档被 sweep 误杀
function writeMetaAtomic(key, meta) {
  const target = metaPath(key);
  const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(meta));
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* 无碍 */ }
    throw e;
  }
}
// 在途捕获的 .bin 可能暂时没有 meta（meta 只在 close 时落）——孤儿清扫
// 给新鲜文件留宽限，别把正在写的档扫掉（unlinked fd 不受 unlink 伤，
// 但文件没了 meta 落盘也成孤儿，纯浪费一次捕获）
const ORPHAN_GRACE_MS = 60e3;

const binPath = (key) => path.join(CACHE_DIR, `${key}.bin`);
const metaPath = (key) => path.join(CACHE_DIR, `${key}.json`);

// 文件名安全化：键成分可能带 mime/codec 的引号、分号、逗号、空格——
// 收成 fs 合法字符；前导点剥掉防隐藏文件/特殊名
const safePart = (s) => String(s ?? '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '');
// 键形如 yt_<videoId>_a_mp4a.40.2_131024 / bv_<bvid>_p2_v_avc1.640028_3000000
// ——空成分被滤掉（调用方拿它拼前缀用），同一字节实体指纹恒定即同键
function keyOf(...parts) {
  return parts.map(safePart).filter(Boolean).join('_');
}

// mimeType 的 codec 段：'audio/mp4; codecs="mp4a.40.2"' → 'mp4a.40.2'；
// 多编码（合流）取首枚——指纹只要稳定，不求穷举
function codecOf(mimeType) {
  const m = /codecs?\s*=\s*"?([^";,\s]+)/i.exec(String(mimeType || ''));
  return m ? m[1].trim() : '';
}
// 档指纹 = codec 段（缺省回落 mime 主型）+ br；br 未知/零 → 'x'；
// 可选 streamId（yt itag / bv 流 tier id）追加 '_i<id>' 段——同 codec
// 同 br 的不同上游流实体不撞键；缺省/旧键无此段，前缀匹配不受影响
function fingerprintOf(mimeType, br, codecHint, streamId) {
  const base = codecOf(mimeType) || codecHint
    || String(mimeType || '').split(';')[0].trim() || 'bin';
  const brPart = Number.isFinite(+br) && +br > 0 ? String(Math.round(+br)) : 'x';
  const idPart = (streamId === undefined || streamId === null || streamId === '')
    ? '' : `_i${safePart(streamId)}`;
  return `${safePart(base)}_${brPart}${idPart}`;
}
// 合流判定：codecs 参数列了多枚编码 = 音画混合单文件（yt progressive mp4）。
// B 站 durl 合流由生产侧显式标 muxed，不靠这里
function muxedOf(mimeType) {
  const m = /codecs?\s*=\s*("[^"]*"|[^;]+)/i.exec(String(mimeType || ''));
  return !!m && m[1].replace(/"/g, '').split(',').map(s => s.trim()).filter(Boolean).length > 1;
}

// meta JSON 形态：{key, contentType, size, ranges:[[start,end]…], complete,
//   ino?, muxed?, br?, codec?, h?, w?, createdAt, updatedAt, lastAccessAt}
// ino 记 bin 的 inode——ranges 描述的字节属于这个 inode，换档重建后旧
// 区间必须作废（见 close 的 inode 对账）
// 损坏/形态不符一律当不存在——缓存宁缺毋滥
function readMeta(key) {
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath(key), 'utf8'));
    if (!meta || typeof meta !== 'object' || meta.key !== key) return null;
    meta.ranges = (Array.isArray(meta.ranges) ? meta.ranges : [])
      .filter(r => Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[0] <= r[1]);
    return meta;
  } catch {
    return null;
  }
}
const isExpired = (meta) =>
  Date.now() - (meta.lastAccessAt || meta.updatedAt || meta.createdAt || 0) > TTL_MS;

// fd 定位写的异步形态：tee 热路径不许用 writeSync——DATA_DIR 落挂载卷时
// 单块同步写阻塞数十~数百 ms，多路并发代理流的逐块写入会叠成全事件循环
// stall。fs.write 走 libuv 线程池，配合捕获内串行链保写序
const writeAt = (fd, buf, off, len, pos) => new Promise((resolve, reject) => {
  fs.write(fd, buf, off, len, pos, (e, written) => (e ? reject(e) : resolve(written)));
});

function lookup(key) {
  const meta = readMeta(key);
  if (!meta || isExpired(meta)) return null;
  // bin 缺席的 meta 是孤儿——不当命中，留给 sweep 收尸
  try { fs.statSync(binPath(key)); } catch { return null; }
  return meta;
}

// 闭区间合并：重叠或相邻（next.start <= last.end+1）都并——相邻即连续覆盖
function mergeRanges(ranges) {
  const sorted = ranges.slice().sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

// meta 读-改-写的 per-key 串行链：并发 close()/touchAccess 同 key 时
// 区间合并结果必须互斥落盘，否则后写覆盖先写丢区间
const metaChains = new Map();
function withKeyLock(key, fn) {
  // 链上即吞错：一处 fn 拒绝（盘故障等）不该把该 key 的后续读改写链
  // 永久饿死——存进链表的是吞错后的 promise；调用方拿到的 p 恒 fulfill，
  // 返回值语义不变（原本就靠各自 .catch 兜底）
  const p = (metaChains.get(key) || Promise.resolve()).then(fn).catch(() => {});
  metaChains.set(key, p);
  const cleanup = () => { if (metaChains.get(key) === p) metaChains.delete(key); };
  p.then(cleanup);
  return p;
}

// 命中刷新 lastAccessAt（fire-and-forget：刷不进只影响 LRU/TTL 精度）。
// 链内必须重读 fresh meta、只改访问时点写回：调用方快照是 readMeta 的旧
// 版——它到本锁的排队窗口里 close() 可能已把 ranges/muxed/codec/ino/
// updatedAt 整段重写，拿旧快照回写就是 lost update 整体回滚。fresh 已
// 不在（sweep/孤儿回收清掉）则跳过——不为一次访问刷新复活 meta
function touchAccess(key, meta) {
  if (meta) meta.lastAccessAt = Date.now(); // 调用方快照同步刷新（语义保持）
  withKeyLock(key, () => {
    try {
      const fresh = readMeta(key);
      if (!fresh) return;
      fresh.lastAccessAt = Date.now();
      writeMetaAtomic(key, fresh);
    } catch { /* 无碍 */ }
  }).catch(() => {});
}

// 捕获写入器：调用方把经过响应的每块 buffer 喂 tap()（tee 语义），
// 内部按 startOffset+序写入定位到 <key>.bin；close() 把本次覆盖区间
// 合并进 meta。写盘一旦失败本次捕获静默弃档（dead）——绝不影响响应
function beginCapture(key, opts = {}) {
  const { contentType = '', size = 0, startOffset = 0 } = opts;
  if (!key || !(size > 0) || startOffset < 0) return null;
  // 禁用缓存（MAX_BYTES===0）或单文件超过缓存总量上限时直接跳过落盘
  if (MAX_BYTES === 0 || size > MAX_BYTES) return null;
  // 生产侧 mint 时已知的档形态快照原样入 meta——下载复用侧按它们决策
  // （muxed 决定直用还是走合流、codec 决定 ffmpeg tag、h/w/br 进 videoMeta）
  const extra = {};
  for (const k of ['muxed', 'br', 'codec', 'h', 'w']) {
    if (opts[k] !== undefined && opts[k] !== null) extra[k] = opts[k];
  }
  let fd = -1;
  // 排他创建环：ENOENT → 'wx' 独占新建；EEXIST 说明并发捕获者抢先建好
  // ——回落 'r+' 续它的 inode。若用裸 'w'，后到者会 truncate 前者已写
  // 字节：文件变零洞但 pos/ranges 继续推进，close 把没写的字节记成已写，
  // 产出 complete 毒档被永久喂出。有限次重试吸掉 ENOENT/EEXIST 抖动
  for (let attempt = 0; attempt < 3 && fd < 0; attempt++) {
    try {
      // 'r+' 保已有分片不截断——续补旧档是常态（上轮断连留下的半截区间）
      fd = fs.openSync(binPath(key), 'r+');
    } catch (e) {
      if (e?.code !== 'ENOENT') {
        console.warn(`[media-cache] 落盘文件不可写，放弃捕获 ${key}:`, e?.message || e);
        return null;
      }
      try {
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        fd = fs.openSync(binPath(key), 'wx');
      } catch (e2) {
        if (e2?.code === 'EEXIST') continue; // 竞争者已建——下轮换 'r+' 续上
        console.warn(`[media-cache] 落盘文件创建失败，放弃捕获 ${key}:`, e2?.message || e2);
        return null;
      }
    }
  }
  if (fd < 0) {
    console.warn(`[media-cache] 落盘文件反复被重建/删除，放弃捕获 ${key}`);
    return null;
  }
  // 幂等关闭助手：防止 tap 写失败关一次、close 再关一次裸 FD（OS 复用 FD 后误关其他活跃句柄）
  const closeFd = () => {
    if (fd < 0) return;
    const cur = fd;
    fd = -1;
    try { fs.closeSync(cur); } catch { /* 已关 */ }
  };
  incCaptureKey(key);
  let releasedCapture = false;
  const releaseCapture = () => {
    if (releasedCapture) return;
    releasedCapture = true;
    decCaptureKey(key);
  };
  // 捕获到的 inode——close 时与盘上活档对账：fd 指向的 inode 被换掉
  // （sweep 删 bin 后他人重建）说明本次字节喂给了死文件，不能落账
  let ino = 0;
  try { ino = fs.fstatSync(fd).ino; } catch { /* 取不到按未知——close 只做单向丢弃 */ }
  // 写前前置校验 size 漂移：若盘上同 inode 已有不同声明长度的 meta，必须在任何
  // tap() 落盘前放弃捕获，否则原地覆写旧字节再在 close() 放弃更新会静默毒化旧区间
  if (ino) {
    const existingMeta = readMeta(key);
    if (existingMeta && existingMeta.ino === ino && existingMeta.size > 0 && existingMeta.size !== size) {
      closeFd();
      releaseCapture();
      console.warn(`[media-cache] 写前检测到 size 漂移（${existingMeta.size} vs ${size}），放弃捕获 ${key}`);
      return null;
    }
  }
  let pos = startOffset;
  let dead = false;
  let closed = false;
  let writeChain = Promise.resolve();
  const tap = (buf) => {
    if (dead || closed || !buf || !buf.length) return writeChain;
    const at = pos;
    const nextPos = pos + buf.length;
    // 上游低报 Content-Length 持续吐字节时不得越过声明长度或缓存上限；
    // 经 writeChain 串行关 fd，避免与前序仍在途的异步 writeAt(fd, ...) 竞态关闭复用 FD
    if (nextPos > size || nextPos > MAX_BYTES) {
      dead = true;
      writeChain = writeChain.then(() => { closeFd(); });
      console.warn(`[media-cache] 捕获写入越界（pos=${nextPos} size=${size} max=${MAX_BYTES}），弃档 ${key}`);
      return writeChain;
    }
    pos = nextPos;
    const step = writeChain.then(async () => {
      if (dead || fd < 0) return;
      try {
        let off = 0;
        while (off < buf.length) {
          const written = await writeAt(fd, buf, off, buf.length - off, at + off);
          if (!(written > 0)) throw new Error('short write');
          off += written;
        }
      } catch (e) {
        dead = true;
        closeFd();
        console.warn(`[media-cache] 捕获写失败，弃档 ${key}:`, e?.message || e);
      }
    });
    writeChain = step.catch(() => {});
    return step;
  };
  let closePromise = null;
  const close = () => {
    if (closePromise) return closePromise;
    closed = true;
    // 先等写链 drain 再落 meta——serveComplete/findComplete 只能经 meta 命中，
    // drain 后才写的 meta 天然保证「记账区间 = 盘上可读字节」
    closePromise = writeChain.then(() => withKeyLock(key, () => {
      try {
        closeFd();
        // 弃档/零字节捕获不落 meta——空段无信息量还白占键位
        if (dead || pos <= startOffset) return;
        // 活档 inode 对账：盘上 bin 不存在或已被换档重建时绝不落账
        let liveIno = 0;
        try { liveIno = fs.statSync(binPath(key)).ino; } catch { /* 活档缺席 */ }
        if (!liveIno || (ino && ino !== liveIno)) return;
        const meta = readMeta(key) || { key, ranges: [], createdAt: Date.now() };
        // 仅当 meta 记档 inode 与活档不同（旧文件消失后重建）时清空旧区间；
        // 同 inode 并发兄弟（A 用 wx 建档、B 用 r+ 续写并先落账）必须保留兄弟 ranges
        if (meta.ino !== liveIno) {
          meta.ranges = [];
          meta.size = 0;
        }
        // 上游同键 size 漂移时拒合并，避免混写不同长度字节产出毒档
        if (meta.size > 0 && size > 0 && meta.size !== size) {
          console.warn(`[media-cache] 捕获 size 不一致（${meta.size} vs ${size}），放弃合并 ${key}`);
          return;
        }
        meta.contentType = meta.contentType || contentType;
        meta.size = meta.size || size;
        meta.ino = liveIno;
        Object.assign(meta, extra);
        meta.ranges = mergeRanges([...meta.ranges, [startOffset, pos - 1]]);
        meta.complete = meta.size > 0 && meta.ranges.length === 1
          && meta.ranges[0][0] === 0 && meta.ranges[0][1] >= meta.size - 1;
        meta.updatedAt = Date.now();
        meta.lastAccessAt = meta.updatedAt;
        try {
          writeMetaAtomic(key, meta);
          approxCachedBytes += Math.max(0, pos - startOffset);
          maybeScheduleSweep();
        } catch (e) {
          console.warn(`[media-cache] meta 写失败 ${key}:`, e?.message || e);
        }
      } finally {
        releaseCapture();
      }
    }));
    return closePromise;
  };
  return { tap, close };
}

// 代理响应流的旁路落盘：逐 chunk 先写盘再放行给客户端。客户端断连/
// 流中止经 cancel/error/signal-abort 路径触发 close()——已写区间照常落 meta 续补用。
// 额外挂 signal 监听兜底 @hono/node-server 在 writable.destroyed 时丢弃流而不调 cancel() 的场景，
// 防止 FD 泄漏、上游悬挂及 activeCaptureKeys 永久钉死。
// meta 写完再 controller.close()：消费方读尽时捕获已落账（测试可依赖）
function teeStream(body, capture, signal) {
  const reader = body.getReader();
  let finished = false;
  let onSignalAbort = null;
  const finish = () => {
    if (finished) return Promise.resolve();
    finished = true;
    if (signal && onSignalAbort) {
      signal.removeEventListener('abort', onSignalAbort);
      onSignalAbort = null;
    }
    return Promise.resolve(capture.close()).catch(() => {});
  };
  if (signal) {
    onSignalAbort = () => {
      reader.cancel().catch(() => {});
      void finish();
    };
    if (signal.aborted) {
      onSignalAbort();
    } else {
      signal.addEventListener('abort', onSignalAbort, { once: true });
    }
  }
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          await finish();
          controller.close();
          return;
        }
        try { await capture.tap(value); } catch { /* 弃档不碍响应 */ }
        controller.enqueue(value);
      } catch (e) {
        await finish();
        try { await reader.cancel(); } catch { /* 已销 */ }
        try { controller.error(e); } catch { /* 已关 */ }
      }
    },
    async cancel() {
      try { await reader.cancel(); } catch { /* 已断 */ }
      await finish();
    }
  });
}

// 完整档直接喂响应：单段 Range 语义与 downloads.js /file 端点同口径
// （bytes=s-e 解析、bytes=-N 后缀段、畸形 400、越界 416、Content-Range/
// Accept-Ranges/ACAO:*）；防护头对齐 proxy 透传链。
// 命中返回 Response（truthy——调用方直接回），不完整/不存在/盘故障回 false
async function serveComplete(c, key) {
  const reqSignal = c.req.raw?.signal;
  if (reqSignal?.aborted) return c.body(null, 499);
  const meta = lookup(key);
  if (!meta || !meta.complete) return false;
  let fd;
  try {
    fd = fs.openSync(binPath(key), 'r');
  } catch {
    return false;
  }
  const closeFd = () => { try { fs.closeSync(fd); } catch { /* 已关 */ } };
  let stream;
  let status;
  let headers;
  try {
    // 尺寸以盘上真实文件为准——meta.size 是声明值，写超/截短时不该透出去
    const stat = fs.fstatSync(fd);
    // meta.size 声明与盘上对账（与 findComplete 同口径）：外力截短 .bin 而
    // meta 完好时按 miss/损坏走——回 false 让调用方落回上游透传，不回送截断字节
    if (meta.size > 0 && stat.size < meta.size) {
      closeFd();
      return false;
    }
    let start = 0;
    let end = stat.size - 1;
    status = 200;
    const range = c.req.header('range');
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
      if (!m || (!m[1] && !m[2])) {
        closeFd();
        return c.json({ code: 400, message: 'unsupported range' }, 400);
      }
      if (!m[1]) {
        start = Math.max(0, stat.size - parseInt(m[2], 10));
      } else {
        start = parseInt(m[1], 10);
        if (m[2]) end = Math.min(parseInt(m[2], 10), stat.size - 1);
      }
      if (start > end || start >= stat.size) {
        closeFd();
        return c.body(null, 416, { 'Content-Range': `bytes */${stat.size}` });
      }
      status = 206;
    }
    const origin = c.req.header('origin');
    const { corsOrigins } = require('../lib/env');
    const allowOrigin = origin && corsOrigins().includes(origin);
    headers = {
      'Content-Type': meta.contentType || 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(end - start + 1),
      ...(allowOrigin
        ? {
            'Access-Control-Allow-Origin': origin,
            'Access-Control-Allow-Credentials': 'true',
            'Vary': 'Origin',
          }
        : { 'Access-Control-Allow-Origin': '*' }),
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'sandbox',
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    touchAccess(key, meta);
    if (stat.size === 0) {
      closeFd();
      return c.body(null, 200, headers);
    }
    if (c.req.method === 'HEAD') {
      closeFd();
      return c.body(null, status, headers);
    }
    // fd 交给流持有（autoClose）——stat→stream 同一 inode 锁定，
    // sweep/淘汰并发删文件时 body 仍是完整字节
    stream = fs.createReadStream(binPath(key), { fd, start, end, autoClose: true });
    if (reqSignal) {
      const onAbort = () => stream.destroy();
      if (reqSignal.aborted) {
        stream.destroy();
        return c.body(null, 499);
      }
      reqSignal.addEventListener('abort', onAbort, { once: true });
      stream.once('close', () => reqSignal.removeEventListener('abort', onAbort));
    }
  } catch (e) {
    closeFd();
    console.warn(`[media-cache] 命中响应构造失败 ${key}:`, e?.message || e);
    return false;
  }
  return c.body(Readable.toWeb(stream), status, headers);
}

// codec 质量档序：与 lib 选流 prefer='best' 的 flac>杜比>AAC 同口径——
// 无损/杜比轨 bandwidth 常缺省（指纹 '_x' 尾），裸比 br 会被普通 AAC
// 挤掉；缺省 br 的档按白名单序仍应优先于有 br 的低码率档
const CODEC_QUALITY_RANK = (codec) => {
  const s = String(codec || '');
  return /flac|alac|pcm|wav/i.test(s) ? 2
    : (/ec-?3|ac-?[34]|eac-?3|dolby|dts/i.test(s) ? 1 : 0);
};

// 前缀扫描找最优完整档：providerKeyPrefix 形如 'yt_<videoId>_a_' /
// 'bv_<bvid>_p2_v_'——返回 codec 质量档序最高（同档比 br，再平手取最近
// 访问）的 {binPath, meta}。opts.minBr：低于该码率的档不复用（下载侧
// prefer='best' 的音质底线——br 缺失的 '_x' 档天然过不了门槛）
function findComplete(prefix, { minBr = 0 } = {}) {
  let names;
  try {
    names = fs.readdirSync(CACHE_DIR);
  } catch {
    return null; // 目录不存在 = 无缓存
  }
  let best = null;
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const key = name.slice(0, -'.json'.length);
    if (!key.startsWith(prefix)) continue;
    const meta = readMeta(key);
    if (!meta || !meta.complete || isExpired(meta)) continue;
    let stat;
    try {
      stat = fs.statSync(binPath(key));
    } catch {
      continue; // bin 缺席的 meta 孤儿
    }
    // meta.size 声明与盘上对账——被外力截短的档不能当完整复用
    if (meta.size > 0 && stat.size < meta.size) continue;
    // br 取自 meta 快照，缺省回落键指纹尾段（'_i<streamId>' 段要剥掉）
    const br = (Number.isFinite(meta.br) && meta.br > 0)
      ? meta.br
      : (parseInt(/_(\d+)(?:_i[^_]+)?$/.exec(key)?.[1] || '0', 10) || 0);
    if (br < minBr) continue;
    const rank = CODEC_QUALITY_RANK(meta.codec || codecOf(meta.contentType) || key);
    if (!best || rank > best.rank
        || (rank === best.rank && (br > best.br
          || (br === best.br && (meta.lastAccessAt || 0) > (best.meta.lastAccessAt || 0))))) {
      best = { binPath: binPath(key), meta, br, rank };
    }
  }
  if (best) touchAccess(best.meta.key, best.meta);
  return best;
}

// 周期清扫：过期档删、meta 损坏/bin 孤儿清、总量超限按 lastAccessAt
// LRU 挤兑。全部失败路径静默——缓存清扫不配有炸进程权
function sweep() {
  let names;
  try {
    names = fs.readdirSync(CACHE_DIR);
  } catch {
    return { expired: 0, evicted: 0, orphans: 0 };
  }
  const now = Date.now();
  const drop = (key) => {
    try { fs.unlinkSync(binPath(key)); } catch { /* 缺席/占用皆无碍 */ }
    try { fs.unlinkSync(metaPath(key)); } catch { /* 同上 */ }
  };
  const liveKeys = new Set();
  const live = [];
  let activeBytes = 0;
  let expired = 0;
  let orphans = 0;
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const key = name.slice(0, -'.json'.length);
    let binSize = null;
    try {
      binSize = fs.statSync(binPath(key)).size;
    } catch { /* bin 缺席 */ }
    // 正在活跃捕获的条目（旧 .json 仍在，正在续写/重写 .bin）：跳过过期/损坏清扫，
    // 也不加入 LRU 驱逐池，但计入总占用字节避免旁路挤爆预算
    if (activeCaptureKeys.has(key)) {
      liveKeys.add(key);
      if (binSize !== null) activeBytes += binSize;
      continue;
    }
    const meta = readMeta(key);
    if (!meta || binSize === null) {
      // meta 损坏/bin 孤儿：成对清（留着永远读不出）
      drop(key);
      orphans++;
      continue;
    }
    if (isExpired(meta)) {
      drop(key);
      expired++;
      continue;
    }
    liveKeys.add(key);
    live.push({ key, meta, bytes: binSize });
  }
  // 无 meta 的孤儿 .bin（写盘崩/进程死的产物）；活跃捕获或 mtime 新鲜的跳过
  for (const name of names) {
    if (!name.endsWith('.bin')) continue;
    const key = name.slice(0, -'.bin'.length);
    if (liveKeys.has(key) || activeCaptureKeys.has(key)) continue;
    try {
      const st = fs.statSync(binPath(key));
      if (now - st.mtimeMs < ORPHAN_GRACE_MS) continue;
      fs.unlinkSync(binPath(key));
      orphans++;
    } catch { /* 已不在 */ }
  }
  // 清理遗留的 .json.*.tmp 临时档（超宽限即删）
  for (const name of names) {
    if (!name.endsWith('.tmp')) continue;
    try {
      const p = path.join(CACHE_DIR, name);
      if (now - fs.statSync(p).mtimeMs >= ORPHAN_GRACE_MS) {
        fs.unlinkSync(p);
        orphans++;
      }
    } catch { /* 已不在 */ }
  }
  let evicted = 0;
  let total = activeBytes + live.reduce((s, l) => s + l.bytes, 0);
  if (total > MAX_BYTES) {
    live.sort((a, b) => (a.meta.lastAccessAt || 0) - (b.meta.lastAccessAt || 0));
    for (const l of live) {
      if (total <= MAX_BYTES) break;
      drop(l.key);
      total -= l.bytes;
      evicted++;
    }
  }
  approxCachedBytes = Math.max(0, total);
  lastSweepAt = Date.now();
  if (expired || evicted || orphans) {
    console.info(`[media-cache] sweep：过期 ${expired} / LRU 挤兑 ${evicted} / 孤儿 ${orphans}`);
  }
  return { expired, evicted, orphans };
}

module.exports = {
  CACHE_DIR,
  TTL_MS,
  MAX_BYTES,
  keyOf,
  fingerprintOf,
  codecOf,
  muxedOf,
  lookup,
  serveComplete,
  beginCapture,
  teeStream,
  findComplete,
  sweep,
};
