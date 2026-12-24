// 登录体系路由：status（探活/引导判定）、setup（首启建号，仅空 users 表）、
// login/logout/me。会话 = sqlite opaque token + HttpOnly cookie。
// 防护：per-IP + per-account 双键限流；用户不存在也跑完整 KDF（恒时间防枚举）；
// POST 校验 Origin（cookie 会话的 CSRF 纵深——SameSite=Lax 之外的兜底）。
const { Hono } = require('hono');
const { getCookie, setCookie, deleteCookie } = require('hono/cookie');
const { fail, handleError } = require('../lib/http-error');
const { parseJsonBody } = require('../lib/validate');
const { authCredentialsBody } = require('../../shared/contracts.js');
const { rateLimit, rateLimitByKey, isRateLimitedByKey, refundByKey } = require('../lib/rate-limit');
const { tokenMatches } = require('../lib/token-eq');
const { effectiveProto, clientIp } = require('../lib/env');
const { basePath } = require('../lib/base-path');
const { getDb } = require('../db/client');
// CSRF 判定与 authGate 同一份实现——login/setup/logout 是公开路由，
// authGate 的写请求 Origin 校验不会覆盖 /auth/*，必须各自显式调用；
// COOKIE_NAME 同源复用防两处字面量漂移
const { csrfOriginOk, COOKIE_NAME } = require('../lib/auth-gate');
const usersRepo = require('../repositories/users');
const sessionsRepo = require('../repositories/sessions');
const { hashPassword, verifyPassword, needsRehash, getDummyHash, argon2Available } = require('../lib/password');

const app = new Hono();
const SESSION_COOKIE_AGE_S = Math.floor(sessionsRepo.ABSOLUTE_TTL_MS / 1000);

function requestIsHttps(c) {
  return effectiveProto(c) === 'https';
}

function cookiePath() {
  return basePath();
}

function setSessionCookie(c, rawToken) {
  setCookie(c, COOKIE_NAME, rawToken, {
    httpOnly: true, sameSite: 'Lax', path: cookiePath(),
    // Secure 按请求协议动态：自托管常跑 http://局域网，恒 Secure 会让 cookie
    // 根本写不进去；公网经反代 HTTPS 时 TRUST_PROXY 给出真实协议
    secure: requestIsHttps(c),
    maxAge: SESSION_COOKIE_AGE_S
  });
}

// 探活：前端首屏分流依据。永远 200——authenticated/username/setupRequired
// 三个字段足够前端决定渲染登录页、建号页还是直接进应用
app.get('/auth/status', (c) => {
  c.header('Cache-Control', 'no-store');
  const authEnabled = usersRepo.countUsers() > 0;
  const raw = getCookie(c, COOKIE_NAME);
  // 只读探活：GET 语义不该带 UPDATE/DELETE 副作用（爬虫/预取也会触发）
  const sess = authEnabled && raw ? sessionsRepo.peekSession(raw) : null;
  return c.json({
    code: 200,
    data: {
      authEnabled,
      setupRequired: !authEnabled,
      authenticated: !!sess,
      username: sess?.username || null
    }
  });
});

// 首启建号：仅空 users 表。count 复查在写库事务内（TOCTOU），并发双 setup
// 由 UNIQUE(username) 兜底——负方 409。建号即登录
app.post('/auth/setup', async (c) => {
  if (!csrfOriginOk(c)) {
    return fail(c, 403, '非法请求来源');
  }
  if (!rateLimit(c, 'auth-setup', 5)) {
    return fail(c, 429, '请求太频繁，稍后再试');
  }
  // SETUP_TOKEN（opt-in）：设置后建号必须携带匹配的 x-setup-token 头——
  // 给公网新实例的「空 users 表先到先得」窗口上闸；未设置保持 LAN 友好
  // 默认。猜测本身吃上面 5/min 的 auth-setup IP 桶，不设独立计数
  if (process.env.SETUP_TOKEN
    && !tokenMatches(c.req.header('x-setup-token'), process.env.SETUP_TOKEN)) {
    return fail(c, 403, '缺少或错误的 x-setup-token');
  }
  const { data: body, error } = await parseJsonBody(c, authCredentialsBody, 8 * 1024);
  if (error) return error;
  if (usersRepo.countUsers() > 0) {
    return fail(c, 409, '管理员已存在，请直接登录');
  }
  const passwordHash = await hashPassword(body.password);
  // 事务内原子复查+建号（多进程并发 setup 由 SQLite 写锁 + UNIQUE 双重兜底）
  let user;
  try {
    user = getDb().transaction(() => {
      if (usersRepo.countUsers() > 0) return null;
      return usersRepo.createUser(body.username.trim(), passwordHash, 'admin');
    })();
  } catch (err) {
    // 仅 UNIQUE 冲突按并发 setup 负方 409；其余 DB 故障（磁盘满/只读/IO 错）交 handleError 留痕
    if (err?.code === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE/i.test(err?.message || '')) {
      return fail(c, 409, '管理员已存在，请直接登录');
    }
    return handleError(c, err, '[auth/setup]');
  }
  if (!user) {
    return fail(c, 409, '管理员已存在，请直接登录');
  }
  console.log(`[auth] 管理员 '${user.username}' 已创建（首个用户，登录体系启用）`);
  // 建号即切换进登录态：踢掉启用认证前建立的匿名 WS/SSE 长连接，防预初始化残留旁路
  sessionsRepo.notifyRevoke({ anonymous: true });
  const raw = sessionsRepo.createSession(user.id, {
    ip: clientIp(c), userAgent: c.req.header('user-agent') || ''
  });
  setSessionCookie(c, raw);
  c.header('Cache-Control', 'no-store');
  return c.json({ code: 200, data: { username: user.username } });
});

app.post('/auth/login', async (c) => {
  if (!csrfOriginOk(c)) {
    return fail(c, 403, '非法请求来源');
  }
  const { data: body, error } = await parseJsonBody(c, authCredentialsBody, 8 * 1024);
  if (error) return error;
  // 双键限流：per-IP 前置记全量尝试（无差别喷洒的硬墙，20/10min）；
  // acct+ip 复合键只做失败记账——见下方失败分支。复合键把账号锁限定在
  // (ip, 账号) 对上：单 IP 喷错密只会自锁本 IP 对该号的失败预算，
  // 「某账号全局永远无法新登录」的 DoS 不再成立
  const ip = clientIp(c);
  const normUser = body.username.trim().toLowerCase();
  const acctKey = `auth-login:acct:${ip}:${normUser}`;
  const globalAcctKey = `auth-login:global-acct:${normUser}`;
  if (!rateLimitByKey(`auth-login:ip:${ip}`, 20, 10 * 60 * 1000)) {
    return fail(c, 429, '尝试太频繁，请 10 分钟后再试');
  }
  // 跨 IP 全局账号桶前置预检：分布式换 IP 喷满 60 次失败后立即挡在 KDF 前，
  // 阻止无上限 Argon2id/scrypt CPU/RAM 耗尽与分布式撞库（单 IP 8 次失败的
  // acctKey 仍留给下方失败路径，不因本 IP 偶发输错锁死正确密码）
  if (isRateLimitedByKey(globalAcctKey, 60, 10 * 60 * 1000)) {
    return fail(c, 429, '尝试太频繁，请 10 分钟后再试');
  }
  const user = usersRepo.findAuthByUsername(body.username.trim());
  // a2id 哈希在无 crypto.argon2 的运行时（<24.7）根本无法验证——如实回 503
  // 给可操作的指引，而不是报「密码错误」让用户反复重试。
  // 仍先跑一趟 dummy verify：「账号存在但 KDF 缺失」与「密码错误」的时序
  // 不能拉开，否则此分支本身就成了账号存在性探针
  if (user && user.passwordHash.startsWith('a2id$') && !argon2Available) {
    await verifyPassword(body.password, await getDummyHash());
    return fail(c, 503, '当前运行时不支持 argon2（需 Node>=24.7）——请联系管理员重置密码');
  }
  // 用户不存在也对 dummy hash 跑完整校验——「用户不存在」与「密码错误」
  // 在响应文案和时序上都必须不可区分
  const stored = user ? user.passwordHash : await getDummyHash();
  const ok = await verifyPassword(body.password, stored);
  if (!user || !ok) {
    console.warn(`[auth] 登录失败 user=${body.username} ip=${ip}`);
    // 失败才消费 (ip,acct) 桶与跨 IP 宽松全局账号桶（60/10min 防分布式撞库），
    // 保持正确密码恒透明不因他人错密自锁
    const ipAcctOk = rateLimitByKey(acctKey, 8, 10 * 60 * 1000);
    const globalOk = rateLimitByKey(globalAcctKey, 60, 10 * 60 * 1000);
    return (ipAcctOk && globalOk)
      ? fail(c, 401, '用户名或密码错误')
      : fail(c, 429, '尝试太频繁，请 10 分钟后再试');
  }
  // 成功登录不计账，并退一拍宽恕最近一次失败——爆破防御针对的是失败
  // 尝试，长期自用设备的偶发错密不累积成自锁（cookie 反复失效场景）
  refundByKey(acctKey);
  // 参数落后基线的旧 hash 透明升档
  if (needsRehash(user.passwordHash)) {
    hashPassword(body.password)
      .then(h => usersRepo.updatePasswordHash(user.id, h))
      .catch(() => { /* 升档失败不阻塞登录 */ });
  }
  const raw = sessionsRepo.createSession(user.id, {
    ip: clientIp(c), userAgent: c.req.header('user-agent') || ''
  });
  setSessionCookie(c, raw);
  c.header('Cache-Control', 'no-store');
  return c.json({ code: 200, data: { username: user.username } });
});

app.post('/auth/logout', (c) => {
  // 公开路由不经 authGate 的写请求 Origin 检查——logout 自身补（防跨站
  // 强制登出骚扰：响应里的 Set-Cookie 清 cookie 对跨站表单也生效）
  if (!csrfOriginOk(c)) {
    return fail(c, 403, '非法请求来源');
  }
  if (!rateLimit(c, 'auth-logout', 30)) {
    return fail(c, 429, '请求太频繁，稍后再试');
  }
  const raw = getCookie(c, COOKIE_NAME);
  if (raw) {
    // deleteSession 通过 sessionsRepo.onRevoke 统一回收挂在该会话上的 WS 与 SSE 连接
    sessionsRepo.deleteSession(raw);
  }
  deleteCookie(c, COOKIE_NAME, { path: cookiePath() });
  c.header('Cache-Control', 'no-store');
  return c.json({ code: 200 });
});

// 当前会话（前端轮询/页内校验用）
app.get('/auth/me', (c) => {
  c.header('Cache-Control', 'no-store');
  const raw = getCookie(c, COOKIE_NAME);
  // 与 /auth/status 同用只读 peek——滑动续期由 authGate 覆盖的业务请求承担，
  // GET 探测端点自身不带写副作用
  const sess = raw ? sessionsRepo.peekSession(raw) : null;
  if (!sess) return fail(c, 401, '未登录');
  return c.json({ code: 200, data: { username: sess.username, role: sess.role } });
});

module.exports = app;
module.exports.COOKIE_NAME = COOKIE_NAME;
module.exports.sessionsRepo = sessionsRepo;
module.exports.usersRepo = usersRepo;
