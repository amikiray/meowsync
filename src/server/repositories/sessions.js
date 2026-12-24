// sessions 表：opaque token 会话。id 存 sha256(token)——DB 泄露不等于会话泄露。
// 滑动续期节流：last_seen_at 距今 < TOUCH_MIN_INTERVAL 不写字（/audio-proxy
// 的 Range 请求高频，逐请求写 WAL 是纯放大）；expires_at 滑到 not_after 封顶。
const { getDb } = require('../db/client');
const crypto = require('crypto');

const IDLE_TTL_MS = 14 * 24 * 3600 * 1000;   // 空闲 14 天过期
const ABSOLUTE_TTL_MS = 90 * 24 * 3600 * 1000; // 绝对 90 天上限（重登录周期）
const TOUCH_MIN_INTERVAL_MS = 15 * 60 * 1000; // 写节流：15min 内不重复 UPDATE

function tokenId(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

// 单用户会话行上限：持凭证端可无限登录堆行（库体积膨胀面）；
// 超限逐最旧（created_at 最小者先走），语义可预期
const MAX_SESSIONS_PER_USER = 64;

function createSession(userId, { ip = '', userAgent = '' } = {}) {
  const db = getDb();
  const now = Date.now();
  const raw = crypto.randomBytes(32).toString('base64url');
  let evicted = [];
  // 驱逐+插入同事务：半途失败不留"旧会话被逐、新会话没建上"的窗口
  db.transaction(() => {
    evicted = db.prepare(`
      DELETE FROM sessions WHERE id IN (
        SELECT id FROM sessions WHERE user_id = ?
        ORDER BY created_at DESC LIMIT -1 OFFSET ?
      )
      RETURNING id
    `).all(userId, MAX_SESSIONS_PER_USER - 1);
    db.prepare(`
      INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, not_after, ip, user_agent)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tokenId(raw), userId, now, now, now + IDLE_TTL_MS, now + ABSOLUTE_TTL_MS,
      String(ip).slice(0, 64), String(userAgent).slice(0, 256));
  })();
  // 事务提交后再吊销被逐旧会话挂载的长连接（WS / SSE），避免已逐会话继续在线
  for (const row of evicted) notifyRevoke({ tokenId: row.id });
  return raw;
}

// 命中返回 {userId, username, role}；节流滑动续期；过期/未知返回 null
function resolveSession(rawToken) {
  if (!rawToken) return null;
  const db = getDb();
  const now = Date.now();
  const row = db.prepare(`
    SELECT s.id, s.user_id, s.last_seen_at, s.expires_at, s.not_after,
           u.username, u.role
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ?
  `).get(tokenId(rawToken));
  if (!row) return null;
  if (row.expires_at <= now || row.not_after <= now) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(row.id);
    notifyRevoke({ tokenId: row.id });
    return null;
  }
  if (now - row.last_seen_at > TOUCH_MIN_INTERVAL_MS) {
    db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
      .run(now, Math.min(now + IDLE_TTL_MS, row.not_after), row.id);
  }
  return { userId: row.user_id, username: row.username, role: row.role };
}

// 只读探活版 resolve：不写 last_seen/不删过期行（/auth/status 是 GET——
// 读路径带写副作用会让爬虫/预取/双击都触发 WAL 写；过期行留给 sweeper）
function peekSession(rawToken) {
  if (!rawToken) return null;
  const db = getDb();
  const now = Date.now();
  const row = db.prepare(`
    SELECT s.expires_at, s.not_after, s.user_id, u.username, u.role
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ?
  `).get(tokenId(rawToken));
  if (!row || row.expires_at <= now || row.not_after <= now) return null;
  return { userId: row.user_id, username: row.username, role: row.role };
}

// 会话吊销观察者（WS / SSE 等长连接面注册回收钩子，避免 repo 反向硬依赖路由/WS）
const revokeListeners = new Set();
function onRevoke(cb) {
  if (typeof cb !== 'function') return () => {};
  revokeListeners.add(cb);
  return () => revokeListeners.delete(cb);
}
function notifyRevoke(scope) {
  for (const cb of revokeListeners) {
    try { cb(scope); } catch { /* 单个订阅者异常不阻塞其余吊销 */ }
  }
}

function deleteSession(rawToken) {
  if (!rawToken) return;
  const tid = tokenId(rawToken);
  const res = getDb().prepare('DELETE FROM sessions WHERE id = ?').run(tid);
  if (res.changes > 0) notifyRevoke({ tokenId: tid });
}

// 批量存在性检查：供长连接（WS / SSE）周期性核对跨进程吊销（如 CLI reset-password.mjs），
// 返回仍在有效期内的 tokenId 集合
function findValidTokenIds(tokenIds) {
  const unique = [...new Set((Array.isArray(tokenIds) ? tokenIds : []).filter(Boolean))];
  const valid = new Set();
  if (!unique.length) return valid;
  const db = getDb();
  const now = Date.now();
  // SQLite 单语句参数上限保守按 200 分片
  for (let i = 0; i < unique.length; i += 200) {
    const chunk = unique.slice(i, i + 200);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db.prepare(
      `SELECT id FROM sessions WHERE id IN (${placeholders}) AND expires_at > ? AND not_after > ?`
    ).all(...chunk, now, now);
    for (const r of rows) valid.add(r.id);
  }
  return valid;
}

// 改密/「登出所有设备」用
function deleteAllForUser(userId) {
  getDb().prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  notifyRevoke({ userId });
}

// 过期行清扫（启动即跑 + 每小时，定时器 unref 不拦退出）；同步吊销仍挂着的 WS/SSE
function sweepExpired() {
  const now = Date.now();
  const removed = getDb().prepare(
    'DELETE FROM sessions WHERE expires_at <= ? OR not_after <= ? RETURNING id'
  ).all(now, now);
  for (const row of removed) notifyRevoke({ tokenId: row.id });
}

module.exports = {
  createSession, resolveSession, peekSession, deleteSession, deleteAllForUser,
  onRevoke, notifyRevoke, findValidTokenIds, sweepExpired, IDLE_TTL_MS, ABSOLUTE_TTL_MS,
  // WS 侧按它给连接钉会话身份（remote.js 的 revokeConnections 对照键）
  tokenId
};
