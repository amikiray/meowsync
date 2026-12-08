// 前后端共享的零依赖纯常量（避免前端仅取数字常量时连带把 zod 与全部服务端 schema 打进主包）

// /lyric-align 歌词行上限的唯一真相源：schema 校验、路由层取词截断、
// 客户端发送前截断（usePlayer alignCurrentLyrics）、下载链纯文本补轴
// 截断（file-downloader alignPlainLrc）共用同一份数
export const LYRIC_ALIGN_MAX_LINE_CHARS = 500;
export const LYRIC_ALIGN_MAX_LINES = 600;

// 同步引擎硬限常量（前后端统一真相源）
export const SYNC_PUSH_CHUNK_SIZE = 500;
export const SYNC_PUSH_MAX_VALUE_BYTES = 256 * 1024;
export const SYNC_PUSH_MAX_BATCH_VALUE_BYTES = 4 * 1024 * 1024;
export const SYNC_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

// RFC7230 token 字符集：server.js 与 useRemoteControl.js 共用，防子协议降级漂移
export const TOKEN_SAFE_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
