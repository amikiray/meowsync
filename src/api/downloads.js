import http, { API_BASE_URL } from './http.js';
import { playlistDisplayCover } from '../lib/playlist-edit.js';

// 共享实例已统一剥 r.data（返回 {code,...} body）+ 10s 默认超时：
// 轮询/查询类请求挂起时必须能 settle——裸 axios 无超时会让
// DownloadsPanel 的 pollInFlight 标志永久卡住、轮询停摆。单曲下载/任务重试
// 都是"提交即返回"的异步语义，终态由状态轮询确认——不再需要长超时通道

// 下载链瘦身投影：服务端只消费 id/name/ar/al/dt + provider 定位字段。本地
// tracks 存的是全量曲对象（~2-3KB/首），原样上载 ~400 首就撞 1MB body
// 上限；投影后 2000 曲 ≈600KB。整单镜像与远端单 localDelta 共用同一份
// 投影——语义零差分，服务端消毒口径只有一份真相
// 字段归一：ar/artists 接受数组或字符串艺人名（非数组的脏数据 .map 即
// TypeError，整单镜像挂掉）；al/album 接受对象或字符串专辑名——
// obj?.name 读不到字符串形会把专辑名静默丢掉
const artistArr = (v) => Array.isArray(v) ? v
  : (typeof v === 'string' && v.trim() ? [{ name: v.trim() }] : [])
const albumObj = (v) => typeof v === 'string' ? { name: v.trim() }
  : (v && typeof v === 'object' ? v : {})
function projectTrackForDownload(t) {
  if (!t) return t
  const al = albumObj(t.al)
  const album = albumObj(t.album)
  const ar = artistArr(t.ar)
  return {
  id: t.id,
  name: t.name,
  // 成员可能是裸字符串（与 lib/song.js slimTrack 同口径）：对象取 name、
  // 字符串透传——ar:['Jay'] 若只读 a?.name 会产出 {name:undefined} 丢艺人名
  ar: (ar.length ? ar : artistArr(t.artists)).map(a => ({ name: typeof a === 'object' ? a?.name : a })),
  al: {
    name: al.name || album.name || '',
    picUrl: al.picUrl || album.picUrl || '',
    // pic_str 是上游专辑对象的双生字段——有些专辑只有它没有 picUrl，
    // 下载管理器取封面会先试 picUrl 再兜 pic_str，丢了会让封面静默缺失
    pic_str: al.pic_str || album.pic_str || ''
  },
  dt: t.dt || t.duration || 0,
  // qq mediaMid 是 vkey filename 键——带过去下载链可省一次 detail 回填往返；
  // publishedAt 与 bv/yt 同轴入镜（服务端 sigOf/providerData 都吃它）——
  // 缺席/非有限正数不出键，既有投影面零扰动
  ...(t.qq?.mediaMid ? { qq: {
    mediaMid: t.qq.mediaMid,
    ...(Number.isFinite(t.qq.publishedAt) && t.qq.publishedAt > 0
      ? { publishedAt: t.qq.publishedAt } : {}),
  } } : {}),
  // bv_/yt_ 曲的自有源流定位 + neteaseId 词源 + title/author——歌词
  // 归属核验的 verdict 签名靠来源标题/作者；缺了也能按 id 前缀自愈
  // 重解（cid 会多一次 view 往返、歌词段拿不到词源），带上更省。
  // 截断收口在服务端单边做，这里原样透传
  ...(t.bilibili?.bvid ? { bilibili: {
    bvid: t.bilibili.bvid, cid: t.bilibili.cid, page: t.bilibili.page,
    title: t.bilibili.title, author: t.bilibili.author,
    // 源稿发布日（epoch ms）入镜——服务端 sigOf 吃它做镜像签名；
    // 缺席/非有限正数不出键，既有深等于投影面零扰动
    ...(Number.isFinite(t.bilibili.publishedAt) && t.bilibili.publishedAt > 0
      ? { publishedAt: t.bilibili.publishedAt } : {})
  } } : {}),
  ...(t.youtube?.videoId ? { youtube: {
    videoId: t.youtube.videoId,
    title: t.youtube.title, author: t.youtube.author,
    ...(Number.isFinite(t.youtube.publishedAt) && t.youtube.publishedAt > 0
      ? { publishedAt: t.youtube.publishedAt } : {})
  } } : {}),
  ...(t.neteaseId ? { neteaseId: t.neteaseId } : {})
  }
}

// 远端单（纯数字 id）的本地增删面：addedTracks 走同一份瘦身投影上载，
// removedIds 是墓碑 id 集（持久化层可能混数字形，归一成串——服务端 schema
// 只收 string）。local_pl_ 本地单由镜像整体承载，不重复发这个键。
// 发送前按 schema 上限截尾（added 500 / removed 2000，与镜像 2000 截断同
// 哲学）——超限静默截尾而不是整单撞上体量硬边界吃 400
const projectLocalDelta = (delta) => delta ? {
  localDelta: {
    addedTracks: (Array.isArray(delta.addedTracks) ? delta.addedTracks : [])
      .map(projectTrackForDownload).slice(0, 500),
    removedIds: (Array.isArray(delta.removedIds) ? delta.removedIds : [])
      .map(String).slice(0, 2000)
  }
} : {}

// 同一 localId 的镜像 POST 与 removeLocalMirror 的 DELETE 共用一条队尾。
// 后一次等上一次落定（成功或失败都算）再发，下载镜像不会越过编辑镜像，
// 先发后到把空封面盖回去。
// removeLocalMirror 把该 id 的 cancelGen 加一：还没轮到的 POST 到队首时
// 发现代次已过，直接成功返回、不发请求，编辑侧也就不会弹失败 toast。
// 已经发出的 POST 继续落定；DELETE 排在当前队尾，等它结束再删。
// 之后新的 mirrorLocalPlaylist 捕获的是加一之后的代次，不会被这次取消吞掉，
// 并且排在 DELETE 后面——同 id 又建镜像是合法的。
const mirrorTailById = new Map()
const mirrorCancelGenById = new Map()

function enqueueMirrorOp(localId, run) {
  const key = String(localId)
  const prev = mirrorTailById.get(key) || Promise.resolve()
  const queued = prev.then(run, run)
  const clearWhenIdle = () => {
    if (mirrorTailById.get(key) === tail) {
      mirrorTailById.delete(key)
      mirrorCancelGenById.delete(key)
    }
  }
  const tail = queued.then(clearWhenIdle, clearWhenIdle)
  mirrorTailById.set(key, tail)
  return queued
}

export const downloadsApi = {
  createQueue: (playlistId, options = {}) => {
    // 歌单未导入时服务端会先走两次上游往返（detail+tracks），慢网可超默认 10s——
    // 超时后服务端仍建成队列，重试只会撞 409，给足 60s
    return http.post(`/downloads/queues`, {
      playlistId,
      bitrate: options.bitrate || 320000,
      downloadAudio: options.downloadAudio !== false,
      downloadLyrics: options.downloadLyrics !== false,
      downloadCover: options.downloadCover !== false,
      downloadVideo: options.downloadVideo === true,
      concurrentLimit: options.concurrentLimit || 3,
      ...projectLocalDelta(options.localDelta)
    }, { timeout: 60000 });
  },

  listQueues: () => {
    return http.get(`/downloads/queues`);
  },

  getQueue: (id) => {
    return http.get(`/downloads/queues/${encodeURIComponent(id)}`);
  },

  startQueue: (id) => {
    return http.post(`/downloads/queues/${encodeURIComponent(id)}/start`);
  },

  pauseQueue: (id) => {
    return http.post(`/downloads/queues/${encodeURIComponent(id)}/pause`);
  },

  resumeQueue: (id) => {
    return http.post(`/downloads/queues/${encodeURIComponent(id)}/resume`);
  },

  cancelQueue: (id) => {
    return http.post(`/downloads/queues/${encodeURIComponent(id)}/cancel`);
  },

  retryQueue: (id) => {
    return http.post(`/downloads/queues/${encodeURIComponent(id)}/retry`);
  },

  deleteQueue: (id) => {
    // 队列删除已升级为歌单级联：最坏要等两轮排空（首轮+重扫各 ~30s）再加
    // 文件清理——60s 贴边会让客户端先报"失败"而服务端实际删完，重试 404
    return http.delete(`/downloads/queues/${encodeURIComponent(id)}`, {
      timeout: 90000
    });
  },

  // params: { playlistId, queueId, status, standalone }——standalone=1
  // 收窄到 queue_id IS NULL 的未入队单曲任务（下载页「未入队单曲」分节）
  listTasks: (params = {}) => {
    return http.get(`/downloads/tasks`, { params });
  },

  retryTask: (id) => {
    // 重试即提交即返回（后台协程跑），终态由任务轮询确认
    return http.post(`/downloads/tasks/${encodeURIComponent(id)}/retry`);
  },

  // 删除单条任务（行+盘上文件）。服务端语义：进行中任务 409 拒删——
  // standalone 行先删文件后删，下载页"未入队单曲"分节的删除入口走这里
  deleteTask: (id) => {
    return http.delete(`/downloads/tasks/${encodeURIComponent(id)}`);
  },

  // 提交单曲下载到服务器（返回 pending/completed 任务行，不阻塞等下载完成——
  // 终态用 getSongDownloadStatus 轮询；completed 行是幂等短路返回）。
  // 超时仍要给足：歌单未导入时服务端先走两次上游往返才提交任务
  downloadSongToServer: (playlistId, songId, options = {}) => {
    return http.post(`/downloads/songs/${encodeURIComponent(songId)}`, {
      playlistId,
      bitrate: options.bitrate || 320000,
      downloadAudio: options.downloadAudio !== false,
      downloadLyrics: options.downloadLyrics !== false,
      downloadCover: options.downloadCover !== false,
      downloadVideo: options.downloadVideo === true,
      // 远端单追加曲落库靠它：瘦身投影随请求下发，服务端单曲路径在枚举前
      // 增量补插 playlist_tracks（只插不改）。与镜像/localDelta 同一份投影
      // 函数——服务端消毒口径只有一份真相。缺席不发键（行为逐位兼容旧端）
      ...(options.track ? { track: projectTrackForDownload(options.track) } : {})
    }, { timeout: 60000 });
  },

  // 查询歌曲下载状态；signal 可选——播放链探测随切歌 abort（未 abort 的
  // 结果也会被各调用方的 seq/stale 闸丢弃，abort 只是省一跳）
  getSongDownloadStatus: (playlistId, songId, signal) => {
    return http.get(`/downloads/songs/${encodeURIComponent(songId)}/status`, {
      params: { playlistId },
      signal
    });
  },

  // 已下载工件的本地回放地址：在线流被上游闸控/签名失效时的兜底源。
  // 同源 cookie 鉴权，媒体元素直接消费；kind=video 取 videoPath。
  // 媒体元素不走 axios——裸相对路径会解析到页面源：跨源部署
  // （VITE_API_BASE_URL/开发期独立 API 端口）下打到静态服务器拿 404，
  // 必须拼 API_BASE_URL（同源时它就是页面 origin，等价不变）
  songFileUrl: (playlistId, songId, kind) => {
    const params = new URLSearchParams({ playlistId: String(playlistId) });
    if (kind) params.set('kind', kind);
    return `${API_BASE_URL}/downloads/songs/${encodeURIComponent(songId)}/file?${params}`;
  },

  // 删除已下载的歌曲
  deleteSongDownload: (playlistId, songId) => {
    return http.delete(`/downloads/songs/${encodeURIComponent(songId)}`, {
      params: { playlistId }
    });
  },

  // 删除歌单全部已下载歌曲（排空在途下载可能耗数秒，给足超时）
  deletePlaylistDownloads: (playlistId) => {
    return http.delete(`/downloads/playlists/${encodeURIComponent(playlistId)}/files`, {
      timeout: 60000
    });
  },

  // 歌单从库移除时级联清理服务端歌单行、队列、任务与已下载文件（中止活跃队列+排空）
  deletePlaylistCascade: (playlistId) => {
    return http.delete(`/downloads/playlists/${encodeURIComponent(playlistId)}`, {
      timeout: 90000
    });
  },

  // 本地歌单（local_pl_*/saved_queue_*）先镜像到服务端 DB，之后所有下载路由
  // 用 playlist.id 直调（服务端 findExistingPlaylistId 按 netease_playlist_id 解析镜像）。
  // 返回 {playlistId, mirrored, skipped, truncated}——skipped = 无服务端下载源
  // 的曲目数（网易云数字、qq_/bv_/yt_ 前缀之外的不明 id 形态）；
  // truncated = 投影超服务端上限被截断时置真
  mirrorLocalPlaylist: (playlist) => {
    // 请求体在调用当下就冻结。跟随第一首时库里的 coverImgUrl 仍是空串，
    // 发给服务端的是此刻的 playlistDisplayCover，不写回库。
    // 之后用户调序或改名，已经排进队列的这一次不再变。
    const key = String(playlist.id)
    const seenGen = mirrorCancelGenById.get(key) || 0
    const tracks = (playlist.tracks || []).slice()
    const body = {
      localId: playlist.id,
      name: playlist.name,
      coverImgUrl: playlistDisplayCover(playlist) || '',
      tracks: tracks.map(projectTrackForDownload),
    }
    return enqueueMirrorOp(key, () => {
      if ((mirrorCancelGenById.get(key) || 0) > seenGen) return {}
      return http.post(`/downloads/local/mirror`, body, { timeout: 30000 })
    })
  },

  // 本地单从库中移除时清服务端镜像（行+任务+文件级联）。与同 id 的镜像 POST
  // 串行：还没开始的 POST 直接成功结束，DELETE 等已经发出的 POST 落定再发。
  // 失败仅留孤儿行，不阻塞前端删除
  removeLocalMirror: (localId) => {
    const key = String(localId)
    mirrorCancelGenById.set(key, (mirrorCancelGenById.get(key) || 0) + 1)
    return enqueueMirrorOp(key, () =>
      http.delete(`/downloads/local/mirror/${encodeURIComponent(localId)}`))
  },

  // 歌曲级歌词时间校准：GET 无行时返回 offsetMs:0；PUT 写绝对值（0=删行复位）
  getSongMeta: (songId) => {
    return http.get(`/song-meta/${encodeURIComponent(songId)}`);
  },
  saveLyricOffset: (songId, offsetMs) => {
    return http.put(`/song-meta/${encodeURIComponent(songId)}`, { offsetMs });
  },

  // 快速下载歌单（建队列 + 启动即返回，后台跑）；歌单未导入时同样要先走上游
  // 导入（detail+tracks 两次往返），超时后重试会撞"已有进行中队列"的 409——给 60s
  quickDownloadPlaylist: (playlistId, options = {}) => {
    return http.post(`/downloads/playlists/${encodeURIComponent(playlistId)}/quick`, {
      bitrate: options.bitrate || 320000,
      downloadAudio: options.downloadAudio !== false,
      downloadLyrics: options.downloadLyrics !== false,
      downloadCover: options.downloadCover !== false,
      downloadVideo: options.downloadVideo === true,
      concurrentLimit: options.concurrentLimit || 3,
      ...projectLocalDelta(options.localDelta)
    }, { timeout: 60000 });
  }
};
