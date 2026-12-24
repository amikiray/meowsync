import { ref, watch, onBeforeUnmount } from 'vue'
import { musicApi } from '../api/music.js'
import { downloadsApi } from '../api/downloads.js'
import { apiErrorMessage } from '../api/http.js'
import { isResolvableTrackId } from '../lib/url.js'
import { isFileTrackId, fileArtifactUrl, isLocalPlaylistId } from '../lib/song.js'
import { toast, pixelConfirm } from '../lib/feedback.js'

// SongList 的服务端下载子域：状态批量映射、行级下载/删除/视频补件、
// 轮询生命周期（切单/卸载守卫）。deps 全注入——菜单开合留在组件侧。
//
//   props — SongList props（selectedPlaylist / songs / playlistDownloadsRefreshKey）
//   closeDownloadMenu — 行菜单 UI 关闭回调
//   isLocalPlaylist / isShareShell — 组件侧已有 computed（多处共用，注入不搬）
export function useServerDownloads({ props, closeDownloadMenu, isLocalPlaylist, isShareShell }) {
  const serverDownloadedStates = ref({})  // 是否已下载（音频）
  const serverVideoDownloadedStates = ref({}) // 是否已下载视频
  const serverDownloadingStates = ref({}) // 是否正在下载
  // 组件卸载标志：单曲下载轮询挂在 v-if 挂载的组件上，切到管理面板即卸载——
  // props 卸载后仍持旧值，stillCurrent 永真会让孤儿轮询空转 10min 还跨视图弹窗
  let viewDisposed = false
  onBeforeUnmount(() => { viewDisposed = true }) // 终止下载轮询并屏蔽其状态写/弹窗

  // 「下载到服务器」可见性：分享壳全灭（isShareShell 无落库/轮询面——
  // 模板侧 `!isShareShell` 保留作双保险，谓词自身不再谎称可下）；网易云
  // 数字 id 全场景可下；qq_/bv_/yt_ 外部源曲在两类上下文可下——本地歌单
  // （镜像链带 provider 定位字段投影进曲目表）、远端数字单视图（外部源曲
  // 能出现在远端单曲目里即必是 addedTracks 成员——上游单只有数字 id；
  // track 载荷随单曲请求增量补行进曲目表，链可达）。single_song_/其他壳
  // 无落库链仍不亮（file_ 上传曲本就不收）
  const canServerDownload = (song) => {
    if (!song || isShareShell.value) return false
    const id = String(song.id ?? '')
    if (/^\d+$/.test(id)) return true
    // 非数字 id 只收外部源形态（qq_/bv_/yt_）——与镜像/分享链同一份白名单
    if (!isResolvableTrackId(id)) return false
    return isLocalPlaylist.value
      || /^\d+$/.test(String(props.selectedPlaylist?.id ?? ''))
  }

  // 「下载视频到服务器」可见性：下载口径 hasDownloadableVideo 优先于
  // 播放口径 hasVideo——下载链能合流非 avc1 档（hev1/av01/vp9→mp4），
  // 只发非 avc1 的稿件（4K 独占编码）拿不到入口是新能力的死角；
  // 旧数据无该字段时按 hasVideo 兜底（保守方向：宁可少亮不瞎亮）
  const canServerVideo = (song) =>
    Boolean(song?.bilibili?.hasDownloadableVideo || song?.bilibili?.hasVideo
      || song?.youtube?.hasDownloadableVideo || song?.youtube?.hasVideo)

  // file_ 工件下载走 <a href> 直链 + 服务端 Content-Disposition——blob 全量
  // 进内存对 2GB 视频曲是实打实的内存压力。download 属性空值：同源时文件名
  // 由 Content-Disposition 的 filename* 给（含正确扩展名）
  const downloadFileArtifact = async (song) => {
    const artists = (Array.isArray(song.ar) ? song.ar.map(a => a?.name).filter(Boolean).join(', ') : '') || '未知艺术家'
    const base = `${artists} - ${song.name}`.replace(/[\\/:*?"<>|]/g, '_')
    const link = document.createElement('a')
    link.href = `${fileArtifactUrl(song.id)}&download=${encodeURIComponent(base)}`
    link.download = ''
    document.body.appendChild(link)
    link.click()
    link.remove()
  }

  // 直接下载（浏览器下载，最高码率）
  const downloadSongDirect = async (song, bitrate = 320000) => {
    if (!song) {
      // 菜单目标已不在当前歌单（翻页/换单后残留）——关菜单而不是静默无效
      closeDownloadMenu()
      return
    }
    // 点击即关菜单：直接下载要等整个 fetch+blob（可能数十秒），
    // 留着透明 overlay 罩全屏会阻塞一切点击
    closeDownloadMenu()
    try {
      // blob 下载全程无浏览器自带进度提示——先给一个开始戳记，终点由浏览器下载栏呈现
      toast(`正在获取「${song.name}」…`, 'info')
      // 外部导入曲没有网易云下载链——拉自己的 /bilibili|youtube|qq/stream
      // （prefer=best：B 站可拿 Hi-Res FLAC/杜比，YouTube 拿 Opus 251，
      // QQ 可拿 RS01/F000 无损档）。file_ 曲资产就在服务端 uploads/，
      // file 端点直取 blob（与下方 downloadSong 的 blob 链同构）
      if (isFileTrackId(song.id)) await downloadFileArtifact(song)
      else if (song.bilibili?.bvid) await musicApi.downloadBilibiliSong(song)
      else if (song.youtube?.videoId) await musicApi.downloadYouTubeSong(song)
      else if (song.qq?.mid) await musicApi.downloadQQSong(song)
      else await musicApi.downloadSong(song, bitrate)
    } catch (error) {
      console.error('下载失败:', error)
      toast('下载失败: ' + apiErrorMessage(error), 'error')
    }
  }

  // 批量查询所有歌曲的下载状态：一次 listTasks 拉回该歌单全部任务本地映射，
  // 避免逐曲 N+1 请求（歌单未导入/未镜像时服务端返回空数组，天然无副作用）
  // 请求序号守卫：切歌单时旧歌单的 in-flight 响应不能写状态（跨歌单同 songId 会串标）
  let statusCheckSeq = 0
  const checkAllSongsDownloadStatus = async () => {
    const seq = ++statusCheckSeq
    const playlistId = props.selectedPlaylist?.id
    // single_song_ 壳无服务端镜像面；local_pl_/saved_queue_ 经镜像行
    // findExistingPlaylistId 自然解析——无需前置镜像
    if (!playlistId || !props.songs.length || isShareShell.value) {
      serverDownloadedStates.value = {}
      serverVideoDownloadedStates.value = {}
      // 在途标记不清：下载任务按 songId 键控且服务端仍在跑，标记要活到
      // 任务终态（轮询 finally 复位），不随视图清空——否则切回会露出
      // 重复下载入口撞出假失败 toast
      return
    }

    try {
      const response = await downloadsApi.listTasks({ playlistId })
      if (seq !== statusCheckSeq) return // 已有更新的请求在飞，丢弃本次结果
      // 畸形响应（如反代把 API 误指到静态服返回 HTML 200）必须当失败处理，
      // 否则 || [] 会把全部"已下载"标记静默清成未下载
      const tasks = response?.data
      if (!Array.isArray(tasks)) {
        throw new Error('任务列表响应格式异常')
      }
      // completed 但文件已被外部删除的行（filesIntact=false）不算已下载——
      // 与单曲状态口径一致，重新露出下载入口走自愈重跑
      const completedTasks = tasks.filter(t => t.status === 'completed' && t.filesIntact !== false)
      const downloadedIds = new Set(completedTasks.map(t => String(t.songId)))
      const videoDownloadedIds = new Set(
        completedTasks.filter(t => Boolean(t.videoPath)).map(t => String(t.songId))
      )
      for (const song of props.songs) {
        const sid = String(song.id)
        serverDownloadedStates.value[song.id] = downloadedIds.has(sid)
        serverVideoDownloadedStates.value[song.id] = videoDownloadedIds.has(sid)
      }
    } catch (error) {
      if (seq !== statusCheckSeq) return
      // 查询失败必须清空旧状态：否则切歌单/服务重启后残留上一歌单的"已下载"标记
      serverDownloadedStates.value = {}
      serverVideoDownloadedStates.value = {}
      console.error('查询下载状态失败:', error)
    }
  }

  // 下载到服务器或删除
  // wantVideo：补源站视频工件（仅外部曲）——跳过"已下载→删除"分支，
  // 已下载音频的任务由服务端翻 pending 只补视频相位
  const toggleServerDownload = async (song, wantVideo = false) => {
    if (!song) {
      closeDownloadMenu()
      return
    }
    // 在途守卫：处理中再点会发出重复请求撞服务端 409，
    // 用户看到的却是"下载失败"——直接关菜单静默返回
    if (serverDownloadingStates.value[song.id]) {
      closeDownloadMenu()
      return
    }
    if (wantVideo && serverVideoDownloadedStates.value[song.id]) {
      closeDownloadMenu()
      return
    }
    if (!props.selectedPlaylist) {
      toast('请先选择歌单', 'error')
      closeDownloadMenu()
      return
    }

    // 本地单下载前先镜像——服务端任务按歌单行组织，镜像后 playlist.id
    // 经 findExistingPlaylistId 解析即可复用全部既有路由
    const isDownloaded = serverDownloadedStates.value[song.id]
    // 请求在途时用户可能已切换歌单——响应落地后写状态会污染新歌单的同 id 歌曲
    // （状态 map 是"当前歌单"的视图，写前必须确认归属未变）
    const ownerPlaylistId = props.selectedPlaylist.id
    const stillCurrent = () =>
      !viewDisposed
      && String(props.selectedPlaylist?.id) === String(ownerPlaylistId)

    if (isDownloaded && !wantVideo) {
      // 删除已下载文件
      if (!await pixelConfirm(`确定要删除 "${song.name}" 的已下载文件吗？`, { confirmText: '删除', danger: true })) {
        closeDownloadMenu()
        return
      }

      closeDownloadMenu()
      try {
        serverDownloadingStates.value[song.id] = true
        await downloadsApi.deleteSongDownload(ownerPlaylistId, song.id)
        if (stillCurrent()) {
          serverDownloadedStates.value[song.id] = false
          serverVideoDownloadedStates.value[song.id] = false
        }
        // toast 有意不受 stillCurrent 把守（与下载分支不同口径）：删除是
        // 全局破坏性操作——文件已没，跨视图也要给用户一句交代；状态位
        // 才按视图归属把守
        toast('删除成功', 'success')
      } catch (error) {
        console.error('删除失败:', error)
        // 失败同理：删除结果属于操作本身而非当前视图，该弹就弹
        toast('删除失败: ' + apiErrorMessage(error), 'error')
      } finally {
        // 在途标记无条件复位：它按 songId 记到请求结算为止——切走歌单
        // 也要清，否则残留成永久「下载中」
        serverDownloadingStates.value[song.id] = false
      }
    } else {
      // 下载到服务器：提交即返回任务行，终态靠状态轮询（不再同步挂起 HTTP——
      // 长下载不会被反代/浏览器超时切断，重试也不会撞出脏响应）
      // 点击即关菜单（与 downloadSongDirect 同口径），避免分钟级轮询收尾误关用户新开的别曲菜单
      closeDownloadMenu()
      try {
        serverDownloadingStates.value[song.id] = true
        // 两处判定都锚定 ownerPlaylistId（进入时捕获的 id）而非活 computed
        // isLocalPlaylist——镜像 await 窗内用户切单会把判定读成新单形态，
        // track 载荷即打错目标（与 usePlayer 两处顶替后寻址同口径：
        // 判定用锚定 id 不用视图态）。本点尚无 await 值相同，锚定防未来
        // 插入挂起点
        if (isLocalPlaylistId(ownerPlaylistId)) {
          await downloadsApi.mirrorLocalPlaylist(props.selectedPlaylist)
        }
        const response = await downloadsApi.downloadSongToServer(ownerPlaylistId, song.id, {
          bitrate: 320000,
          downloadAudio: true,
          downloadLyrics: true,
          downloadCover: true,
          downloadVideo: wantVideo,
          // 远端单追加曲落库靠它：非本地单时把曲对象随请求下发——服务端单曲
          // 路径在枚举 playlist_tracks 前增量补行（上游单曲目表本就没有
          // addedTracks 成员）。local_pl_ 走镜像已含全表，不重复发
          ...(isLocalPlaylistId(ownerPlaylistId) ? {} : { track: song })
        })
        const submittedTask = response?.data
        let lastStData = null
        // completed 短路（幂等返回）才跳过轮询；pending/downloading 进入轮询
        if (submittedTask?.status !== 'completed') {
          // 轮询窗口封顶 10min：超时只报"仍在后台"，任务在服务端继续跑
          const deadline = Date.now() + 10 * 60 * 1000
          let terminal = null
          // 单次轮询失败（网络抖动/超时）不该判死下载——容忍连续 3 次再放弃，
          // 服务端任务不受影响
          let pollErrors = 0
          // 不随切单中断（viewDisposed 只挡组件卸载）：在途标记要活到任务
          // 终态，切回仍「下载中」；状态写/toast 仍由 stillCurrent 单独把守
          while (!viewDisposed && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 1500))
            if (viewDisposed) return
            let stData
            try {
              const st = await downloadsApi.getSongDownloadStatus(ownerPlaylistId, song.id)
              stData = st?.data
            } catch (pollErr) {
              if (++pollErrors >= 3) throw pollErr
              continue
            }
            if (stData == null) {
              if (++pollErrors >= 3) throw new Error('下载状态响应异常')
              continue
            }
            pollErrors = 0
            if (stData?.downloaded) {
              lastStData = stData
              terminal = 'completed'
              break
            }
            const taskStatus = stData?.task?.status
            if (taskStatus === 'failed') {
              throw new Error(stData.task.errorMessage || '下载失败')
            }
            // 幻影完成（任务已 completed 但文件缺失致 downloaded=false）：立即退出不空转 10min
            if (taskStatus === 'completed' && !stData.downloaded) {
              throw new Error('下载文件缺失或不完整，请重试')
            }
            // 任务行被外部删掉（管理面板清理）：没有可等的目标，快速退出
            if (stData && stData.task === null) {
              throw new Error('下载任务已不存在（可能在下载页中被清理）')
            }
          }
          // 用户已切走歌单：静默结束（状态不属于当前视图，不该弹窗打扰）
          if (!stillCurrent()) return
          if (terminal !== 'completed') {
            // 非失败语义的提示单独提示——混进"下载失败:"前缀是误导
            toast('下载仍在后台进行中，可稍后在下载页里查看结果')
            return
          }
        }
        if (!stillCurrent()) return // 幂等命中也走同一出口：视图已换即静默
        serverDownloadedStates.value[song.id] = true
        // 核验当前歌单任务实际视频工件是否落盘：不读跨歌单汇总的 videoReady，
        // 防止 A 歌单已下视频污染 B 歌单的按钮态与成功提示
        const videoPresent = submittedTask?.status === 'completed'
          ? Boolean(submittedTask.videoPath)
          : Boolean(lastStData?.task?.videoPath)
        if (videoPresent) serverVideoDownloadedStates.value[song.id] = true
        toast(
          wantVideo
            ? (videoPresent ? '视频下载成功' : '音频已下载，未获取到视频文件')
            : '下载成功',
          wantVideo && !videoPresent ? 'info' : 'success'
        )
      } catch (error) {
        console.error('下载失败:', error)
        // 409 过载：按消息区分删除墓碑（管理页级联/镜像删除后 ~130s 重下会撞）
        // 与"任务进行中"等并发冲突——前者是可重试语义，后者照原文透传
        if (stillCurrent()) {
          const message = apiErrorMessage(error)
          toast(
            error.response?.status === 409 && /正在删除中/.test(message)
              ? '歌单清理中，请稍候重试'
              : '下载失败: ' + message, 'error')
        }
      } finally {
        // 在途标记无条件复位（与删除分支同口径）——按 songId 记到结算为止
        serverDownloadingStates.value[song.id] = false
      }
    }
  }

  // 「下载视频到服务器」= 同一生命周期，只多传 wantVideo
  const downloadServerVideo = (song) => toggleServerDownload(song, true)

  // 合并监听歌单与曲目成员指纹：同 tick 内歌单切换+曲目变更只触发一次 listTasks，
  // 避免重复拉取；纯重排（同 id 集新引用）仍被指纹挡住
  let lastPlaylistId = props.selectedPlaylist?.id
  let lastSongsFingerprint = ''
  watch([() => props.selectedPlaylist?.id, () => props.songs], ([plId, list]) => {
    const plChanged = String(plId ?? '') !== String(lastPlaylistId ?? '')
    if (plChanged) {
      lastPlaylistId = plId
      serverDownloadedStates.value = {}
      serverVideoDownloadedStates.value = {}
      closeDownloadMenu() // 菜单目标已随歌单失效，不留悬空菜单
    }
    const fp = `${plId ?? ''}|${(list || []).map(t => String(t?.id)).sort().join(',')}`
    if (!plChanged && fp === lastSongsFingerprint) return
    lastSongsFingerprint = fp
    checkAllSongsDownloadStatus()
  }, { immediate: true })

  watch(() => props.playlistDownloadsRefreshKey, () => {
    checkAllSongsDownloadStatus()
  })

  return {
    serverDownloadedStates, serverVideoDownloadedStates, serverDownloadingStates,
    canServerDownload, canServerVideo,
    downloadSongDirect, toggleServerDownload, downloadServerVideo,
    checkAllSongsDownloadStatus,
  }
}
