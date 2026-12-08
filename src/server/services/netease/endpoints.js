// NetEase 端点描述表——替代 NeteaseCloudMusicApi/module/ 目录的 356 个动态装载
// 模块。每个条目复刻对应上游模块的 uri/data 构造/transform。
// 所有 handler 统一走明文 /api 通道（request.js 明文迁移后 weapi/eapi
// 加密面已退役——本机实测 17 端点明文应答与旧加密通道逐位相同）
const { request } = require('./request');

// 严格纯数字 ID 解析 + 批量上限，防止原始字符串拼接 JSON 注入与无界批量请求
const MAX_BATCH_IDS = 500;
const parseNumericIds = (raw, max = MAX_BATCH_IDS) => String(raw ?? '')
  .split(/\s*,\s*/)
  .map(s => s.trim())
  .filter(s => /^\d{1,20}$/.test(s))
  .slice(0, max);
const parseBr = (raw) => {
  const n = parseInt(String(raw ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : 999000;
};

const ENDPOINTS = {
  search: {
    handler: (q, ctx) => {
      if (q.type && q.type == '2000') {
        return request('/api/search/voice/get', {
          keyword: q.keywords, scene: 'normal',
          limit: q.limit || 30, offset: q.offset || 0,
        }, opts(q, ctx));
      }
      return request('/api/search/get', {
        s: q.keywords, type: q.type || 1,
        limit: q.limit || 30, offset: q.offset || 0,
      }, opts(q, ctx));
    },
  },
  cloudsearch: {
    handler: (q, ctx) => request('/api/cloudsearch/pc', {
      s: q.keywords, type: q.type || 1,
      limit: q.limit || 30, offset: q.offset || 0, total: true,
    }, opts(q, ctx)),
  },
  search_suggest: {
    handler: (q, ctx) => request(
      `/api/search/suggest/${q.type === 'mobile' ? 'keyword' : 'web'}`,
      { s: q.keywords || '' }, opts(q, ctx)),
  },
  search_hot: {
    handler: (q, ctx) => request('/api/search/hot', { type: 1111 }, opts(q, ctx)),
  },
  playlist_detail: {
    handler: (q, ctx) => request('/api/v6/playlist/detail', {
      id: q.id, n: 100000, s: q.s || 8,
    }, opts(q, ctx)),
  },
  playlist_track_all: {
    // 两跳编排：detail 拿 trackIds → 分片 → /api/v3/song/detail
    handler: async (q, ctx) => {
      const res = await request('/api/v6/playlist/detail', {
        id: q.id, n: 100000, s: q.s || 8,
      }, opts(q, ctx));
      if (res.body && Number(res.body.code) !== 200) return res;
      const rawLimit = parseInt(String(q.limit ?? ''), 10);
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 1000) : 1000;
      const rawOffset = parseInt(String(q.offset ?? ''), 10);
      const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
      const trackIds = res.body?.playlist?.trackIds || [];
      const slice = trackIds.slice(offset, offset + limit)
        .map(item => ({ id: Number(item?.id) }))
        .filter(item => Number.isFinite(item.id) && item.id > 0);
      return request('/api/v3/song/detail', {
        c: JSON.stringify(slice),
      }, opts(q, ctx));
    },
  },
  toplist: {
    handler: (q, ctx) => request('/api/toplist', {}, opts(q, ctx)),
  },
  song_url: {
    handler: async (q, ctx) => {
      const ids = parseNumericIds(q.id, MAX_BATCH_IDS);
      const res = await request('/api/song/enhance/player/url', {
        ids: '[' + ids.join(',') + ']', br: parseBr(q.br),
      }, opts(q, ctx));
      const result = res.body?.data;
      if (Array.isArray(result)) {
        result.sort((a, b) => ids.indexOf(String(a?.id ?? '')) - ids.indexOf(String(b?.id ?? '')));
      }
      return { status: 200, body: { code: Number(res.body?.code) || 200, data: result }, cookie: res.cookie };
    },
  },
  song_url_v1: {
    handler: (q, ctx) => {
      const ids = parseNumericIds(q.id, MAX_BATCH_IDS);
      const data = { ids: '[' + ids.join(',') + ']', level: q.level, encodeType: 'flac' };
      if (data.level === 'sky') data.immerseType = 'c51';
      return request('/api/song/enhance/player/url/v1', data, opts(q, ctx));
    },
  },
  song_detail: {
    handler: (q, ctx) => {
      const ids = parseNumericIds(q.ids, MAX_BATCH_IDS);
      return request('/api/v3/song/detail', {
        c: '[' + ids.map(id => `{"id":${id}}`).join(',') + ']',
      }, opts(q, ctx));
    },
  },
  lyric: {
    handler: (q, ctx) => request('/api/song/lyric', {
      id: q.id, tv: -1, lv: -1, rv: -1, kv: -1, _nmclfl: 1,
    }, opts(q, ctx)),
  },
  lyric_new: {
    handler: (q, ctx) => request('/api/song/lyric/v1', {
      id: q.id, cp: false, tv: 0, lv: 0, rv: -1, kv: 0, yv: 0, ytv: 0, yrv: 0,
    }, opts(q, ctx)),
  },
  check_music: {
    handler: async (q, ctx) => {
      const ids = parseNumericIds(q.id, 1);
      const res = await request('/api/song/enhance/player/url', {
        ids: '[' + ids.join(',') + ']', br: parseBr(q.br),
      }, opts(q, ctx));
      const playable = res.body?.code == 200 && res.body?.data?.[0]?.code == 200;
      res.body = playable
        ? { code: 200, success: true, message: 'ok' }
        : { code: 200, success: false, message: '亲爱的,暂无版权' };
      return res;
    },
  },
  album: {
    handler: (q, ctx) => request(`/api/v1/album/${encodeURIComponent(q.id)}`, {}, opts(q, ctx)),
  },
  artists: {
    handler: (q, ctx) => request(`/api/v1/artist/${encodeURIComponent(q.id)}`, {}, opts(q, ctx)),
  },
  banner: {
    handler: (q, ctx) => request('/api/v2/banner/get', {
      clientType: ({ 0: 'pc', 1: 'android', 2: 'iphone', 3: 'ipad' })[q.type || 0] || 'pc',
    }, opts(q, ctx)),
  },
  personalized: {
    handler: (q, ctx) => request('/api/personalized/playlist', {
      limit: q.limit || 30, total: true, n: 1000,
    }, opts(q, ctx)),
  },
};

// cookie 从 params 读（网关白名单过滤后透传）；timeoutMs/signal 走调用方
// 的 ctx（callNeteaseApi 的 options），不透传为上游业务参数
function opts(q, ctx) {
  return { cookie: q.cookie, timeoutMs: ctx?.timeoutMs, signal: ctx?.signal };
}

module.exports = { ENDPOINTS };
