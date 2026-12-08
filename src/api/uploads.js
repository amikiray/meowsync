// 上传端点客户端：POST /uploads?kind&filename&songId —— 服务端走 octet-stream
// 流式落盘（禁 multipart），客户端发原始 File/Blob body。
// 走 XMLHttpRequest 而非 http 实例：fetch/axios 都拿不到上行进度
// （upload.onprogress 是浏览器里唯一的上行进度事件源）。
// 返回 { promise, abort }——大文件（audio 512MB / video 2GB）上传中必须给
// 逃生通道；abort 走 xhr.onabort → promise reject('已取消')
import { API_BASE_URL, downloadTokenHeaders, checkAuthGateResponse } from './http.js'
import { UPLOADS_PLAYLIST_ID, fileArtifactUrl } from '../lib/song.js'

export { UPLOADS_PLAYLIST_ID, fileArtifactUrl }

// 与 http.js 拦截器同口径：服务对服务/脚本旁路凭据（全量 API）部署下裸
// XHR/fetch 也要带令牌——uploads 是 protectedWrite，会话 cookie 缺位时没它全 401
// 头构造统一收口在 http.js downloadTokenHeaders（勿再本地重复读 env）

export function uploadFile({ kind, file, filename, songId, onProgress }) {
  const params = new URLSearchParams({ kind })
  params.set('filename', filename || file?.name || 'file')
  if (songId) params.set('songId', songId)

  const xhr = new XMLHttpRequest()
  const promise = new Promise((resolve, reject) => {
    xhr.open('POST', `${API_BASE_URL}/uploads?${params}`)
    xhr.withCredentials = true
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    for (const [k, v] of Object.entries(downloadTokenHeaders())) xhr.setRequestHeader(k, v)
    // 大文件上行不定总时限（2GB 慢网以小时计）——做停滞看门狗：无上行进度
    // 满 STALL_MS 才判死（服务端挂起/连接半开裸 XHR 永不 settle），
    // 每次 onprogress 喂狗；timedOut 与用户主动 abort 在 onabort 分流
    const STALL_MS = 120000
    let stallTimer = null
    let timedOut = false
    const armStall = () => {
      clearTimeout(stallTimer)
      stallTimer = setTimeout(() => { timedOut = true; xhr.abort() }, STALL_MS)
    }
    const disarmStall = () => { clearTimeout(stallTimer); stallTimer = null }
    xhr.upload.onprogress = (e) => {
      armStall()
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total)
    }
    xhr.upload.onload = () => {
      clearTimeout(stallTimer)
      stallTimer = setTimeout(() => { timedOut = true; xhr.abort() }, 300000)
    }
    xhr.onload = () => {
      disarmStall()
      checkAuthGateResponse(xhr.status, xhr.getResponseHeader?.('x-ms-auth'), '/uploads')
      let body = null
      try { body = JSON.parse(xhr.responseText) } catch { /* 非 JSON 错误页 */ }
      if (xhr.status >= 200 && xhr.status < 300 && body?.code === 200) {
        resolve(body.data) // {songId, kind, size}——包封同仓 {code,data} 惯例
      } else {
        reject(new Error(body?.message || `上传失败（HTTP ${xhr.status}）`))
      }
    }
    xhr.onerror = () => { disarmStall(); reject(new Error('网络错误，上传失败')) }
    xhr.onabort = () => {
      disarmStall()
      reject(new Error(timedOut ? '上传停滞超时，已中止' : '已取消'))
    }
    armStall()
    // File 直发——Blob 本体进请求体，不包 FormData（服务端 octet-stream 裸读）
    xhr.send(file)
  })
  return { promise, abort: () => xhr.abort() }
}

export async function deleteUploadedSong(songId) {
  const doDelete = () => fetch(`${API_BASE_URL}/uploads/${encodeURIComponent(songId)}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: downloadTokenHeaders(),
  })
  let r = await doDelete()
  // abort→DELETE 竞态：xhr.abort 后服务端 inflight 锁要走「socket 断→流读失败
  // →finally」才释放——DELETE 抢在释放前到吃 409 锁遗留孤儿行。锁极短，缓一拍重试
  if (r.status === 409) {
    await new Promise(res => setTimeout(res, 400))
    r = await doDelete()
  }
  // 与 uploadFile 同口径校验——401/404/409/429 不能报「已删除」（破坏性操作
  // 谎报结果 = 用户以为资产清了实际还在盘上）
  checkAuthGateResponse(r.status, r.headers?.get?.('x-ms-auth'), '/uploads')
  let body = null
  try { body = await r.json() } catch { /* 非 JSON 错误页 */ }
  if (!r.ok || body?.code !== 200) {
    throw new Error(body?.message || `删除失败（HTTP ${r.status}）`)
  }
  return body
}
