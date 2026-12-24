// 手动媒体源绑定 · 外源流端点消费步：qq_/bv_/yt_ 轨道在 song_unlock_manual
// 有行、且自有源解析已败亡（null/空集/抛错——调用方在失败分支才进本步）
// 时，绑定点名媒体经 resolveById 现解顶替。位序与数值域「官方直解→手动→
// 外源解锁」同构投影：官方直解（自有源腿）→ 手动绑定 → 外源解锁——绑定
// 不压过活的官方源（绑定媒体是「终审替换物」，自有源活着说明无需顶替——
// 与数值域「绑定存在但 pyncmd 健康 → 播官方源」同一语义）。数值 id 的
// 绑定消费在 resolveOne 手动步，不经此。abort 穿透（路由层归一 499），
// 其余失败 console.warn+60s 负档——死绑定期内每次失败不重复烧上游。
// kind=video 由调用方闸住不进本步——绑定语义是音源顶替，resolveById
// 只产音频流，视频模式恒为自有媒体
const unlockManualRepo = require('../../repositories/unlockManual');
const { PROVIDERS } = require('./index');
const { createTtlCache, awaitWithSignal } = require('../../lib/stream-resolve-cache');
const { normalizeOutboundUrl, isProxyAllowedHost } = require('../../lib/net-guard');
const { ytProxyFingerprint } = require('../../lib/yt-proxy');
const { ytCookieFingerprint } = require('../../lib/youtube');
const { biliCookieFingerprint } = require('../../lib/bilibili');
const { BVID_RE, YT_ID_RE } = require('../../../shared/predicates.js');
// 持久行严校面与路由 POST 闸同一口径：mediaId 只收源私有 id 净形，
// 永不接 URL 串（SSRF 口径）
const MEDIA_ID_RES = { youtube: YT_ID_RE, bilibili: BVID_RE };

// 60s 与 unlockCache 同档：正档复用签名产物（上游签名寿命以小时计），
// 负档挡「死绑定反复重解」。键含 purpose（playback vs download）防
// download 的 Opus/Hi-Res 串味给 Safari/匿名播放端，也防 playback 降级下载。
const manualCache = createTtlCache({ max: 256, ttlMs: 60000 });
const manualInflight = new Map();
// 按轨道号维护递增代际：forgetManualStream 时递增，阻止在途旧解覆盖新绑定
const trackGen = new Map();
const currentGen = (tid) => trackGen.get(tid) || 0;

// 过滤掉非标端口或非代理白名单宿主（如 B 站 mcdn :4483 节点），防直落 vault 致播坏
function filterProxyableUrls(rawUrls) {
  const out = [];
  for (const u of rawUrls) {
    if (typeof u !== 'string' || !u) continue;
    const norm = normalizeOutboundUrl(u);
    if (!norm.ok) continue;
    if (!isProxyAllowedHost(norm.url.hostname)) continue;
    out.push(norm.url.toString());
  }
  return out;
}

// → {source, mediaId, urls, br, ext} | null。null 三分支语义归一：未绑/
// 绑定源无 resolveById 能力/绑定媒体此刻取不出流（含负档命中）——调用方
// 按「无可用顶替」回原自有源错误分档，不区分死因（死因在 warn 日志里）
async function manualStreamOverride(trackId, { purpose = 'playback', signal = null, skipCache = false } = {}) {
  if (signal?.aborted) {
    const err = new Error('aborted');
    err.aborted = true;
    throw err;
  }
  const tid = String(trackId);
  let manual = null;
  try { manual = unlockManualRepo.getManual(tid); } catch { /* 库不可用按无绑定放行 */ }
  if (!manual) return null;
  // 绑定行防御校：行正常只能由已过同款严校的 POST 写入——手工改库/
  // 语义漂移出的脏行（source 枚举外、mediaId 不严形）按无绑处理并
  // warn，不拿脏 mediaId 去烧 provider 解析
  if (!MEDIA_ID_RES[manual.source]?.test(manual.mediaId)) {
    console.warn(`[manual-stream] ${tid} 绑定行形态非法(${manual.source}/${manual.mediaId})，按无绑定放行`);
    return null;
  }
  const provider = PROVIDERS[manual.source];
  if (!provider?.resolveById) return null;
  // 纳入源对应的代理/凭据指纹，防 yt_proxy / cookie 热切换后继续命中旧 IP/旧账号的签名缓存
  const envFp = manual.source === 'youtube'
    ? `${ytProxyFingerprint?.() ?? '0'}:${ytCookieFingerprint?.() ?? '0'}`
    : (biliCookieFingerprint?.() ?? '0');
  const key = `${tid}|${manual.source}|${manual.mediaId}|${purpose}|${envFp}`;
  if (!skipCache) {
    const hit = manualCache.get(key);
    if (hit !== undefined) return hit.neg ? null : hit;
  }
  const gen = currentGen(tid);
  let gate = !skipCache ? manualInflight.get(key) : null;
  if (!gate) {
    const produce = async () => {
      try {
        const r = await provider.resolveById(manual.mediaId, { purpose, signal: skipCache ? signal : null });
        const rawUrls = Array.isArray(r?.urls) ? r.urls : (r?.url ? [r.url] : []);
        const urls = filterProxyableUrls(rawUrls);
        if (!urls.length) {
          if (currentGen(tid) === gen) manualCache.set(key, { neg: true });
          return null;
        }
        const out = { source: manual.source, mediaId: manual.mediaId, urls, br: r.br ?? null, ext: r.ext ?? null };
        if (currentGen(tid) === gen) manualCache.set(key, out);
        return out;
      } catch (e) {
        // 仅在 skipCache 且调用方真 abort 时透传取消；共享单飞下 provider 内部 30s 超时
        // 产出的 err.aborted 必须降级为 null（绝不 reject 共享 gate，且不阻断 /qq/stream 外源解锁）
        if (skipCache && signal?.aborted) throw e;
        console.warn(`[manual-stream] ${tid} 绑定媒体 ${manual.source}/${manual.mediaId} 解析失败，原自有源错误照报: ${String(e?.message || e).replace(/[\r\n]+/g, ' ')}`);
        if (currentGen(tid) === gen) manualCache.set(key, { neg: true });
        return null;
      }
    };
    if (!skipCache) {
      // 链式挂 finally（绝不脱离调用 gate.finally() 产生无 catch 的悬空派生 Promise）
      gate = produce().finally(() => {
        if (manualInflight.get(key) === gate) manualInflight.delete(key);
      });
      manualInflight.set(key, gate);
    } else {
      gate = produce();
    }
  }
  return awaitWithSignal(gate, signal);
}

// 绑/解绑即时生效口：递增代际 + 清该轨道所有绑定身份的缓存位与在途单飞
function forgetManualStream(trackId) {
  const tid = String(trackId);
  trackGen.set(tid, currentGen(tid) + 1);
  if (trackGen.size > 1024) trackGen.delete(trackGen.keys().next().value);
  const prefix = `${tid}|`;
  for (const k of [...manualCache.keys()]) if (k.startsWith(prefix)) manualCache.delete(k);
  for (const k of [...manualInflight.keys()]) if (k.startsWith(prefix)) manualInflight.delete(k);
}

module.exports = { manualStreamOverride, forgetManualStream };
