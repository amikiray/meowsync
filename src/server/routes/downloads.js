const { Hono } = require('hono');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const downloadManager = require('../services/download-manager');
const { mirrorLocalPlaylist, sanitizeMirrorTracks } = require('../services/local-mirror');
const downloadQueuesRepo = require('../repositories/downloadQueues');
const downloadTasksRepo = require('../repositories/downloadTasks');
const playlistsRepo = require('../repositories/playlists');
const { fail, handleError } = require('../lib/http-error');
const {
  isNeteasePlaylistDeleting,
  hasInflightNeteaseImport,
  markNeteasePlaylistDeleted,
} = require('../lib/deletion-locks');
const { parseJsonBody } = require('../lib/validate');
const {
  downloadTaskBody, quickDownloadBody, mirrorBody
} = require('../../shared/contracts.js');
const {
  MIRROR_PLAYLIST_ID_RE, NETEASE_ID_BOUNDED_RE, parseNumericId
} = require('../../shared/predicates.js');
// 写请求 CSRF 同源闸（与 routes/sync.js 同口径）：本文件全部非 GET/HEAD
// 端点先过 csrfOriginOk——session 写 authGate 已查，但开放部署（users
// 空表）与 DOWNLOAD_TOKEN 旁路不经那一道，且 parseJsonBody 不校验
// Content-Type，text/plain 级 CORS simple request 不触发预检即可跨站
// 写库/删文件。无 Origin 的非浏览器客户端放行（curl/脚本拿不到
// cookie，不在 CSRF 威胁模型里）——同源判定细节见 lib/auth-gate.js
const { csrfOriginOk } = require('../lib/auth-gate');
// 写端点再叠一道单 IP 限流：csrf 闸挡的是跨站，限流闸收的是「同源/无 Origin
// 客户端突发无限触发上游扇出+写盘」——桶档位对齐 uploads 20/min、
// match-retry 12/min 的写面惯例取 30/min；15 个写端点共用一桶，
// 单 IP 的全部写动作合计受限（pause/cancel 这类轻量写也计数——
// 交互式点击打不到量，超了本身就是异常信号）
const { rateLimit } = require('../lib/rate-limit');

const app = new Hono();
const LOCAL_MIRROR_ID_MAX = 80;

// 路由 :id 参数统一校验：只收纯十进制数字——Number() 会放过 '1e5'/'0x10'/' 3 '
// 这类脏输入，parseInt 又会截断 '12abc'，两者都得拦（实现收敛进 shared/predicates）
function parseIdParam(c, name = 'id') {
  return parseNumericId(c.req.param(name));
}

// 队列/单曲下载的可选参数规范化：脏值回落默认，concurrentLimit 限定 1-10
function normalizeDownloadOptions(body) {
  const { bitrate, downloadAudio, downloadLyrics, downloadCover, downloadVideo, concurrentLimit, localDelta, track } = body;
  return {
    // 网易云端常见码率 128k-999k：越界值静默回落默认（上游要么忽略要么产空文件）
    bitrate: Number.isInteger(bitrate) && bitrate >= 64000 && bitrate <= 999000 ? bitrate : 320000,
    downloadAudio: downloadAudio !== false,
    downloadLyrics: downloadLyrics !== false,
    downloadCover: downloadCover !== false,
    // 视频是显式 opt-in：默认 off 防止批量下载悄悄把每个外部曲拉一遍几百 MB
    downloadVideo: downloadVideo === true,
    concurrentLimit: Number.isInteger(concurrentLimit)
      ? Math.min(Math.max(concurrentLimit, 1), 10)
      : 1,
    // 远端单的本地增删面（addedTracks/removedIds，zod 已过形状与体量）——
    // 透传给 createDownloadQueue 在枚举曲目前落 playlist_tracks；
    // 单曲路径不消费它，缺省即 undefined 早退
    localDelta,
    // 单曲路径（/downloads/songs/:songId）的增量补行载荷：远端单追加曲的
    // 瘦身投影透传给 downloadSingleSong 补 playlist_tracks 行再枚举；
    // 建队路径不消费它（权威对账走 localDelta），缺省即 undefined 跳过
    track
  };
}

app.post('/downloads/queues', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const { data: body, error } = await parseJsonBody(c, downloadTaskBody);
    if (error) return error;

    const queue = await downloadManager.createDownloadQueue(body.playlistId, normalizeDownloadOptions(body));
    return c.json({ code: 200, data: queue });
  } catch (error) {
    return handleError(c, error, '创建下载队列失败');
  }
});

app.get('/downloads/queues', async (c) => {
  try {
    const queues = downloadQueuesRepo.listQueues();
    return c.json({ code: 200, data: queues });
  } catch (error) {
    return handleError(c, error, '获取队列列表失败');
  }
});

app.get('/downloads/queues/:id', async (c) => {
  try {
    const queueId = parseIdParam(c);
    if (queueId === null) {
      return fail(c, 400, '无效的队列 ID');
    }
    const progress = downloadManager.getQueueProgress(queueId);
    // 任务对象的路径字段透出前相对化——见 download-manager.toPublicTask
    return c.json({ code: 200, data: {
      ...progress,
      tasks: progress.tasks.map(downloadManager.toPublicTask)
    } });
  } catch (error) {
    return handleError(c, error, '获取队列详情失败');
  }
});

app.post('/downloads/queues/:id/start', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const queueId = parseIdParam(c);
    if (queueId === null) {
      return fail(c, 400, '无效的队列 ID');
    }
    const queue = await downloadManager.startQueue(queueId);
    return c.json({ code: 200, data: queue });
  } catch (error) {
    return handleError(c, error, '启动队列失败');
  }
});

app.post('/downloads/queues/:id/pause', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const queueId = parseIdParam(c);
    if (queueId === null) {
      return fail(c, 400, '无效的队列 ID');
    }
    const queue = await downloadManager.pauseQueue(queueId);
    return c.json({ code: 200, data: queue });
  } catch (error) {
    return handleError(c, error, '暂停队列失败');
  }
});

app.post('/downloads/queues/:id/resume', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const queueId = parseIdParam(c);
    if (queueId === null) {
      return fail(c, 400, '无效的队列 ID');
    }
    const queue = await downloadManager.resumeQueue(queueId);
    return c.json({ code: 200, data: queue });
  } catch (error) {
    return handleError(c, error, '恢复队列失败');
  }
});

app.post('/downloads/queues/:id/cancel', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const queueId = parseIdParam(c);
    if (queueId === null) {
      return fail(c, 400, '无效的队列 ID');
    }
    const queue = await downloadManager.cancelQueue(queueId);
    return c.json({ code: 200, data: queue });
  } catch (error) {
    return handleError(c, error, '取消队列失败');
  }
});

app.post('/downloads/queues/:id/retry', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const queueId = parseIdParam(c);
    if (queueId === null) {
      return fail(c, 400, '无效的队列 ID');
    }
    const queue = await downloadManager.retryQueue(queueId);
    return c.json({ code: 200, data: queue });
  } catch (error) {
    return handleError(c, error, '重试队列失败');
  }
});

app.delete('/downloads/queues/:id', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const queueId = parseIdParam(c);
    if (queueId === null) {
      return fail(c, 400, '无效的队列 ID');
    }
    await downloadManager.deleteQueue(queueId);
    return c.json({ code: 200, data: { success: true } });
  } catch (error) {
    return handleError(c, error, '删除队列失败');
  }
});

app.get('/downloads/tasks', async (c) => {
  try {
    const { playlistId, queueId, status, standalone } = c.req.query();
    // playlistId 原样透传：download-manager 同时接受本地 id 与网易云 id
    const tasks = downloadManager.listTasks({ playlistId, queueId, status, standalone });
    return c.json({ code: 200, data: tasks.map(downloadManager.toPublicTask) });
  } catch (error) {
    return handleError(c, error, '获取任务列表失败');
  }
});

app.get('/downloads/tasks/:id', async (c) => {
  try {
    const taskId = parseIdParam(c);
    if (taskId === null) {
      return fail(c, 400, '无效的任务 ID');
    }
    const task = downloadTasksRepo.findTaskById(taskId);

    if (!task) {
      return fail(c, 404, '任务不存在');
    }

    return c.json({ code: 200, data: downloadManager.toPublicTask(task) });
  } catch (error) {
    return handleError(c, error, '获取任务详情失败');
  }
});

app.post('/downloads/tasks/:id/retry', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const taskId = parseIdParam(c);
    if (taskId === null) {
      return fail(c, 400, '无效的任务 ID');
    }
    const task = await downloadManager.retryTask(taskId);
    return c.json({ code: 200, data: downloadManager.toPublicTask(task) });
  } catch (error) {
    return handleError(c, error, '重试任务失败');
  }
});

app.delete('/downloads/tasks/:id', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const taskId = parseIdParam(c);
    if (taskId === null) {
      return fail(c, 400, '无效的任务 ID');
    }
    const result = downloadManager.deleteTask(taskId);
    return c.json({ code: 200, data: result });
  } catch (error) {
    return handleError(c, error, '删除任务失败');
  }
});

// 下载单首歌曲到服务器
app.post('/downloads/songs/:songId', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const songId = c.req.param('songId');
    const { data: body, error } = await parseJsonBody(c, downloadTaskBody);
    if (error) return error;

    const task = await downloadManager.downloadSingleSong(body.playlistId, songId, normalizeDownloadOptions(body));
    return c.json({ code: 200, data: downloadManager.toPublicTask(task) });
  } catch (error) {
    return handleError(c, error, '下载歌曲失败');
  }
});

// 查询歌曲下载状态（读操作：未导入歌单返回 downloaded:false，不触发远端导入）。
// playlistId 可缺省：暂存/搜索队列的播放入口没有歌单上下文——此时
// downloaded/task 如实报「无归属单可考」，videoReady 仍按跨歌单工件算
app.get('/downloads/songs/:songId/status', async (c) => {
  try {
    const songId = c.req.param('songId');
    const { playlistId } = c.req.query();

    const status = await downloadManager.getSongDownloadStatus(playlistId || null, songId);
    return c.json({ code: 200, data: status });
  } catch (error) {
    return handleError(c, error, '查询下载状态失败');
  }
});

// 已下载工件的本地回放：在线流被上游闸控/签名失效时，前端回落播落盘文件。
// 单段 Range（seek 必需）；多段/畸形→400、反段/越界→416（比 proxy.js 的 400
// 更贴 RFC——Range 语义端点按 Range 规范回）
// kind=video 给 videoPath（WatchView 视频模式播本地档）
const ARTIFACT_MIME = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
  ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', webm: 'audio/webm',
  mp4: 'video/mp4', mkv: 'video/x-matroska', mov: 'video/quicktime',
  // kind=cover：上传曲的封面工件；kind=lyrics：.lrc/.txt 歌词
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  lrc: 'text/plain; charset=utf-8', txt: 'text/plain; charset=utf-8'
};
app.get('/downloads/songs/:songId/file', async (c) => {
  try {
    const reqSignal = c.req.raw?.signal;
    if (reqSignal?.aborted) return c.body(null, 499);
    const songId = c.req.param('songId');
    const { playlistId, kind } = c.req.query();
    if (!playlistId) return fail(c, 400, '缺少 playlistId 参数');
    const filePath = downloadManager.getTaskArtifactPath(playlistId, songId, kind);
    if (!filePath) return fail(c, 404, '文件不存在或尚未下载完成');
    // stat→stream 单次 open 锁同一 inode：并发 DELETE/换源重传的窗口里，
    // 两次按路径 lookup 会让 Content-Length/ETag 描述旧文件、body 读新文件
    //（截断/弱校验器错标——换源正是本端点 ETag 要防的场景）。fd 路径下
    // 删掉旧文件 body 仍是旧 inode 的完整字节，响应始终自洽
    let fd;
    try {
      // O_NOFOLLOW closes the lstat→open race in getTaskArtifactPath: a leaf
      // swapped to a symlink between the check and this open throws ELOOP —
      // mapped to the same 404 as a missing file, never a 500
      fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    } catch (e) {
      // 「此刻拿不到」类 errno 归 404（ELOOP 即 O_NOFOLLOW 拦下的换链）；
      // EMFILE/ENOMEM 等资源病是服务端故障信号——也归 404 会把事故谎报成
      // "文件不存在"，抛给外层 handleError 如实归 500
      if (!['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES'].includes(e?.code)) throw e;
      return fail(c, 404, '文件不存在或尚未下载完成');
    }
    const closeFd = () => { try { fs.closeSync(fd); } catch { /* 已关 */ } };
    // openSync 之后到 createReadStream 接手之间的任何抛错都必须 closeFd——
    // fd 是裸数字（GC 不回收），漏关 = 每请求泄漏一个 fd，打到 EMFILE 全
    // 服务崩。单 try 拢住整段：fstatSync、encodeURIComponent（孤立代理项
    // URIError——?download= 文件名 slice 截断代理对/畸形输入都能造出来）等
    let stream;
    let status;
    let headers;
    try {
      const stat = fs.fstatSync(fd);
      // Same-fd regular-file check: a directory/other non-file that reached
      // this point must not be streamed — converges on the existing 404
      if (!stat.isFile()) {
        closeFd();
        return fail(c, 404, '文件不存在或尚未下载完成');
      }
      const ext = path.extname(filePath).slice(1).toLowerCase();
      // webm 二义：上传白名单里它同时是 audio/video 扩展——kind=video 优先判
      // 视频，否则 <video> 拿到 audio/webm 会按音轨播（有画面的上传视频丢画面）
      const type = (kind === 'video' && ext === 'webm') ? 'video/webm'
        : ARTIFACT_MIME[ext] || (kind === 'video' ? 'video/mp4' : 'application/octet-stream');

      // 上传曲换源不换 URL（/file?kind=…）——启发式缓存会拿旧文件。
      // no-cache + ETag(size-mtime) 使 revalidate 落 304 而非全量重拉。
      // mtimeMs 保留浮点：同 size + 同毫秒内的两次换源不撞 tag
      const etag = `W/"${stat.size}-${stat.mtimeMs}"`;
      // If-None-Match 多值/列表内 * 弱比较（RFC 9110 列表语义）——只认单值会
      // 把该 304 的再验证多发成 200 全量（安全方向，但白烧带宽）
      const inm = c.req.header('if-none-match');
      const etagBare = etag.slice(3, -1);
      if (inm && inm.split(',').some(t => {
        const tok = t.trim();
        return tok === '*' || tok.replace(/^W\//, '').replace(/^"|"$/g, '') === etagBare;
      })) {
        closeFd();
        return c.body(null, 304, { 'ETag': etag, 'Cache-Control': 'no-cache' });
      }

      let start = 0;
      let end = stat.size - 1;
      status = 200;
      // If-Range：缓存再验证带 Range 时浏览器发 etag——不匹配（换源后）必须
      // 忽略 Range 回 200 全量，否则 206 拼的是新旧文件混血的坏段
      const ifRange = c.req.header('if-range');
      let range = c.req.header('range');
      if (range && ifRange && ifRange !== etag) range = undefined;
      if (range) {
        const m = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
        if (!m || (!m[1] && !m[2])) {
          closeFd();
          return c.json({ code: 400, message: 'unsupported range' }, 400);
        }
        if (!m[1]) {
          // 后缀区间 bytes=-N：末尾 N 字节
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
      headers = {
        'Content-Type': type,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(end - start + 1),
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-cache',
        'ETag': etag,
        // 防护头与 media-cache serveComplete 同口径——同性质字节供给走同一边界
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': 'sandbox'
      };
      // download=<文件名基底>：触发附件语义并给真实扩展名——客户端 <a href>
      // 直链下载不再把整文件 blob 进内存（file_ 视频上限 2GB）。
      // toWellFormed 把 slice 切断代理对/畸形输入留下的孤立代理项换成 U+FFFD
      // ——裸进 encodeURIComponent 会抛 URIError（fd 泄漏就是这条路径）。
      // encodeURIComponent 不转 !'()*，RFC5987 attr-char 不收它们——补转义
      const downloadName = c.req.query('download');
      if (downloadName) {
        const safe = String(downloadName).slice(0, 200).replace(/[\r\n"\\]/g, '_').toWellFormed();
        const enc = encodeURIComponent(safe)
          .replace(/[!'()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
        headers['Content-Disposition'] = `attachment; filename*=UTF-8''${enc}.${ext}`;
      }
      if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
      if (stat.size === 0) {
        // 空工件：end=-1 传给 createReadStream 会 ERR_OUT_OF_RANGE——在册文件
        // 被外部截成 0 字节时回 200 空体而不是 500
        closeFd();
        return c.body(null, 200, headers);
      }
      // HEAD 走 GET 处理器拿到完整响应头（Content-Length/ETag/Range 语义都成立），
      // 但 body 会被丢弃——createReadStream 建了没人消费/销毁，fd 永开到 EMFILE。
      // fd 预开（inode 锁）语义保留：HEAD 同样验证"此刻该 inode 可供"
      if (c.req.method === 'HEAD') {
        closeFd();
        return c.body(null, status, headers);
      }
      // fd 交给 stream 持有（autoClose）——createReadStream 自身抛错时回收兜底；
      // Readable.toWeb 与 media-cache.js 同口径：客户端在首块拉取前取消时
      // Web ReadableStream.cancel 立刻触发 stream.destroy() 释放 fd（裸 Node
      // ReadStream 交 Hono c.body 在早取消时不会建 asyncIterator 致 fd 泄漏）
      stream = fs.createReadStream(filePath, { fd, start, end, autoClose: true });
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
      throw e;
    }
    return c.body(Readable.toWeb(stream), status, headers);
  } catch (error) {
    return handleError(c, error, '读取下载文件失败');
  }
});

// 删除已下载的歌曲文件
app.delete('/downloads/songs/:songId', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const songId = c.req.param('songId');
    const { playlistId } = c.req.query();

    if (!playlistId) {
      return fail(c, 400, '缺少 playlistId 参数');
    }

    const result = await downloadManager.deleteSongFiles(playlistId, songId);
    return c.json({ code: 200, data: result });
  } catch (error) {
    return handleError(c, error, '删除文件失败');
  }
});

// 删除歌单已下载歌曲文件（playlistId 接受本地 id 或网易云 id）
app.delete('/downloads/playlists/:playlistId/files', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const playlistId = c.req.param('playlistId');
    const result = await downloadManager.deletePlaylistDownloadedFiles(playlistId);
    return c.json({ code: 200, data: result });
  } catch (error) {
    return handleError(c, error, '批量删除歌单已下载文件失败');
  }
});

// 从歌单库移除歌单时级联清理服务端歌单行、队列、任务与已下载文件
// （按 netease_playlist_id 定位，不与内部自增 PK 混用；中止活跃队列、排空协程后删表行与文件，
// 未导入/未镜像过的歌单幂等返回 { deleted: false }；若远端歌单正处于首次在途导入则种墓碑阻断复活；
// local_uploads 不匹配白名单且服务层双拦）
app.delete('/downloads/playlists/:playlistId', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const rawId = String(c.req.param('playlistId') || '').trim();
    const normalizedRemote = rawId.replace(/^0+(?=\d)/, '');
    const validRemote = NETEASE_ID_BOUNDED_RE.test(normalizedRemote);
    const validLocal = MIRROR_PLAYLIST_ID_RE.test(rawId) && rawId.length <= LOCAL_MIRROR_ID_MAX;
    if (!validRemote && !validLocal) {
      return fail(c, 400, '无效的歌单 ID');
    }
    const lookupId = validRemote ? normalizedRemote : rawId;
    const pl = playlistsRepo.findPlaylistByNeteaseId(lookupId);
    if (!pl) {
      // 首次远端导入可能正在拉上游（尚无 playlists 行）：有在途导入时打墓碑，
      // 让 playlist-sync 事务内复查感知删除并 409 中止，避免已删歌单复活
      if (validRemote && hasInflightNeteaseImport(lookupId)) {
        markNeteasePlaylistDeleted(lookupId);
      }
      return c.json({ code: 200, data: { deleted: false } });
    }
    const deleted = await downloadManager.deletePlaylistCascade(pl.id);
    return c.json({ code: 200, data: { deleted: !!deleted } });
  } catch (error) {
    return handleError(c, error, '清理歌单下载资源失败');
  }
});

// 快速创建并启动歌单下载
app.post('/downloads/playlists/:playlistId/quick', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const playlistId = c.req.param('playlistId');
    const { data: body, error } = await parseJsonBody(c, quickDownloadBody);
    if (error) return error;

    const queue = await downloadManager.createDownloadQueue(playlistId, normalizeDownloadOptions(body));
    try {
      await downloadManager.startQueue(queue.id);
    } catch (error) {
      // create→start 窗口被并发抢先启动：409 且队列真的在跑（running/paused）
      // 才是幂等目标态——照常返回 progress 而非误报失败。
      // 「正在收尾/删除中/停机」类 409 下队列停在 pending 且没有任何协程会
      // 消费它，回 200 等于谎报已启动——透传给前端如实报错
      if (error.status !== 409) throw error;
      let status;
      try {
        status = downloadManager.getQueueProgress(queue.id).queue.status;
      } catch {
        throw error; // 探针失败（如同窗被删）按原始 409 如实上报，不覆盖语义
      }
      if (status !== 'running' && status !== 'paused') throw error;
    }

    // startQueue 已把 status 推进到 running——回传创建时快照的 'pending' 是脏响应；
    // reused 是 create 阶段的瞬时标记（不落库），getQueueProgress 重取的对象上没有，手动透传
    const progress = downloadManager.getQueueProgress(queue.id).queue;
    return c.json({ code: 200, data: queue.reused ? { ...progress, reused: true } : progress });
  } catch (error) {
    return handleError(c, error, '快速下载失败');
  }
});

// 本地歌单（local_pl_*/saved_queue_*）镜像上传：客户端 tracks 活在 localStorage，
// 服务端下载链要求 DB 行——把本地单落成 netease_playlist_id=local_<id> 的镜像行，
// 之后既有路由（quick 建队 / 状态查询 / 文件删除）经 findExistingPlaylistId 的
// netease_playlist_id 分支全部自然解析，零路由改动。
// tracks 收网易云数字 id、qq_<songmid>、bv_<bvid>[_pN]、yt_<videoId>——
// 后三类走各源自有流直取（不经解锁链），provider 定位字段随 track 落库。
app.post('/downloads/local/mirror', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    // 前端按瘦身投影上载（~300B/曲，2000 曲 ≈600KB）；上限放宽到 8MB
    // 兜底未瘦身的旧端/手工调用发全量对象（~2-3KB/曲）——1MB 默认上限会在
    // ~400 曲处截死整个歌单
    const { data: body, error } = await parseJsonBody(c, mirrorBody, 8 * 1024 * 1024);
    if (error) return error;
    const localId = String(body.localId || '').trim();
    if (!MIRROR_PLAYLIST_ID_RE.test(localId)
        || localId.length > LOCAL_MIRROR_ID_MAX) {
      return fail(c, 400, '无效的本地歌单 ID');
    }
    // 级联删除窗口内的镜像会以同 netease_playlist_id 复活刚删的行——与
    // playlist-sync 同款前置拒绝
    if (isNeteasePlaylistDeleting(localId)) {
      return fail(c, 409, '该歌单正在删除中');
    }
    const allTracks = Array.isArray(body.tracks) ? body.tracks : [];
    if (!allTracks.length) return fail(c, 400, '歌单中没有歌曲');
    // 只留服务端可下载的曲目：网易云数字 id + qq_/bv_/yt_ 自有源前缀；
    // 其余形态跳过并回传计数让前端提示——逐曲消毒口径收在
    // services/local-mirror.js（远端单 localDelta 建队共用同一份），
    // skipped=不支持 id，truncated=超上限截尾
    const { tracks, skipped, truncated } = sanitizeMirrorTracks(allTracks);
    if (!tracks.length) return fail(c, 400, `没有可下载的歌曲（跳过 ${skipped} 首不支持下载的曲目）`);
    const name = String(body.name || '本地歌单').slice(0, 200);
    // 落库事务收敛在 services/local-mirror.js（upsert+整表替换原子性、
    // 内容签名短路、墓碑复查都在那层）
    const pl = mirrorLocalPlaylist(localId, name,
      String(body.coverImgUrl || '').slice(0, 500), tracks);
    return c.json({ code: 200, data: { playlistId: pl.id, mirrored: tracks.length, skipped, truncated } });
  } catch (error) {
    return handleError(c, error, '本地歌单镜像失败');
  }
});

// 本地歌单从库中移除时清服务端镜像产物（镜像行 + 任务 + 已下载文件）。
// 没有这一步镜像行会成永久孤儿——reapOrphanFiles 只清无行目录，镜像行还在就不扫
app.delete('/downloads/local/mirror/:localId', async (c) => {
  if (!csrfOriginOk(c)) return fail(c, 403, 'Forbidden');
  if (!rateLimit(c, 'downloads-write', 30)) return fail(c, 429, '请求太频繁，稍后再试');
  try {
    const localId = String(c.req.param('localId') || '').trim();
    if (!MIRROR_PLAYLIST_ID_RE.test(localId)
        || localId.length > LOCAL_MIRROR_ID_MAX) {
      return fail(c, 400, '无效的本地歌单 ID');
    }
    const pl = playlistsRepo.findPlaylistByNeteaseId(localId);
    // 幂等：未镜像过视为"无可清"。localId 前缀与数字 id 命名空间天然不相交——
    // 能以前缀命中即镜像产物，source 字段仅作冗余旁证不门槛
    if (!pl) {
      return c.json({ code: 200, data: { deleted: false } });
    }
    const deleted = await downloadManager.deletePlaylistCascade(pl.id);
    return c.json({ code: 200, data: { deleted: !!deleted } });
  } catch (error) {
    return handleError(c, error, '本地歌单镜像删除失败');
  }
});

module.exports = app;
