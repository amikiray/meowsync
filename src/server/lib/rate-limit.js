// 滑动窗限流（进程内）：resolve/stream 类未鉴权扇出端点共用——防循环刷量
// 把服务端 IP 送进上游风控。桶 key 的 IP 来自共享 clientIp——TRUST_PROXY
// 下取 XFF 右起第 N 跳（可信反代追加位，客户端伪造不了）；直连用 socket
// 真实地址——不信客户端自带 XFF（可伪造轮换绕过），也不让 LAN 全员挤
// 'local' 桶
const { clientIp } = require('./env');
// 按路由 key 分桶：避免公开端点（healthz/audio-proxy/dl-token/remote-upgrade）被
// 多 IP / IPv6 /64 灌满 MAX_BUCKETS 后饿死其他鉴权端点或容器健康检查
const ipBucketsByKey = new Map();

// 满容策略（两表共用语义）：先按各表窗口扫过期键，仍超上限则拒绝为新 key
// 建桶——灌桶方的每个新 key 都被拒（自食其果），存量桶的限流语义不受洪泛
// 影响。绝不能用「逐最旧 key」：Map 插入序下受害者桶（先插入）比攻击者的
// 新鲜 key 先被逐——洪泛反而成了洗限流计数的工具
const MAX_BUCKETS = 5000;

function getIpBucketMap(key) {
  const k = String(key);
  let map = ipBucketsByKey.get(k);
  if (!map) {
    map = new Map();
    ipBucketsByKey.set(k, map);
  }
  return map;
}

// 只读预检：不消耗额度、不建新桶——用于令牌/全局账号等失败记账桶在昂贵校验
// 或 tokenMatches 前先拦已被锁的源，防止单 IP/分布式无限试探回 200 绕过限流
function isRateLimitedForIp(key, ip, limit) {
  const map = ipBucketsByKey.get(String(key));
  const hits = map?.get(String(ip));
  if (!hits || hits.length < limit) return false;
  const now = Date.now();
  return hits.filter(t => now - t < 60000).length >= limit;
}

function isRateLimited(c, key, limit) {
  return isRateLimitedForIp(key, clientIp(c), limit);
}

// 纯函数核心（key+IP → 滑动窗判定）：HTTP 经 rateLimit 包装走 Hono ctx；
// WS upgrade 没有 ctx，remote.js 用 clientIpFromHeaders 取 IP 后直调本函数——
// 两侧桶表/满容策略/TRUST_PROXY 取 IP 语义完全同源
function rateLimitForIp(key, ip, limit) {
  const map = getIpBucketMap(key);
  const ipKey = String(ip);
  const now = Date.now();
  const hits = (map.get(ipKey) || []).filter(t => now - t < 60000);
  if (hits.length >= limit) return false;
  hits.push(now);
  if (!map.has(ipKey) && map.size >= MAX_BUCKETS) {
    for (const [k, v] of map) {
      if (!v.some(t => now - t < 60000)) map.delete(k);
    }
    if (map.size >= MAX_BUCKETS) return false; // 满容拒新——存量桶不受影响
  }
  map.set(ipKey, hits);
  return true;
}

function rateLimit(c, key, limit) {
  return rateLimitForIp(key, clientIp(c), limit);
}

// 按命名空间隔离的按键限流表：避免随机用户名（auth-login:acct:*）灌满 5000 槽后
// 把合法新 IP 的登录桶（auth-login:ip:*）一并满容拒新锁死 10 分钟。
// 仅 3+ 段复合键（如 auth-login:ip:<v>）取前两段作命名空间；2 段键（feature:<v>）
// 取首段，防任意动态 2 段键无限膨胀 namespacedKeyBuckets 绕过 MAX_BUCKETS
const namespacedKeyBuckets = new Map();
function getKeyBucketMap(key) {
  const parts = String(key).split(':');
  const ns = parts.length >= 3 ? `${parts[0]}:${parts[1]}` : parts[0];
  let map = namespacedKeyBuckets.get(ns);
  if (!map) {
    map = new Map();
    namespacedKeyBuckets.set(ns, map);
  }
  return map;
}

function isRateLimitedByKey(key, limit, windowMs = 60000) {
  const map = getKeyBucketMap(key);
  const entry = map.get(key);
  if (!entry || entry.hits.length < limit) return false;
  const now = Date.now();
  return entry.hits.filter(t => now - t < windowMs).length >= limit;
}

// 不带 IP 的按键限流：登录接口的 per-account 桶——防「换 IP 轮喷同一账号」
// 绕过 per-IP 限流。windowMs 可配（登录桶要分钟级窗，不只 60s）。
// 满容清扫按每桶自身窗口判定存活——绝不用别的路由的窗口套这张表
function rateLimitByKey(key, limit, windowMs = 60000) {
  const map = getKeyBucketMap(key);
  const now = Date.now();
  const entry = map.get(key);
  const hits = (entry ? entry.hits : []).filter(t => now - t < windowMs);
  if (hits.length >= limit) return false;
  hits.push(now);
  if (!entry && map.size >= MAX_BUCKETS) {
    for (const [k, v] of map) {
      if (!v.hits.some(t => now - t < v.windowMs)) map.delete(k);
    }
    if (map.size >= MAX_BUCKETS) return false; // 满容拒新：洪泛的随机 key 全部自限
  }
  map.set(key, { hits, windowMs });
  return true;
}

// 成功宽恕一拍：成功路径不记 acct 账（rateLimitByKey 只在失败分支调用）——
// 登录成功后由本函数退一拍，宽恕账号桶里最近一次失败，防「反复失会话的
// 合法用户 8 次登录即自锁」；只退 acct 桶，IP 桶保持全量计数（20/10min
// 对单人是宽上限）
function refundByKey(key) {
  const map = getKeyBucketMap(key);
  const entry = map.get(key);
  if (!entry || !entry.hits.length) return;
  entry.hits.pop();
}

module.exports = {
  rateLimit, rateLimitForIp, rateLimitByKey, refundByKey,
  isRateLimited, isRateLimitedForIp, isRateLimitedByKey,
};
