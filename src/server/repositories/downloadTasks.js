const { getDb } = require('../db/client');

function mapTaskRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    playlistId: row.playlist_id,
    queueId: row.queue_id,
    songId: row.song_id,
    songName: row.song_name,
    artist: row.artist,
    album: row.album,
    coverUrl: row.cover_url,
    status: row.status,
    progress: row.progress,
    errorMessage: row.error_message,
    retryCount: row.retry_count,
    downloadAudio: Boolean(row.download_audio),
    downloadLyrics: Boolean(row.download_lyrics),
    downloadCover: Boolean(row.download_cover),
    downloadVideo: Boolean(row.download_video),
    audioPath: row.audio_path,
    lyricsPath: row.lyrics_path,
    coverPath: row.cover_path,
    videoPath: row.video_path,
    videoMeta: parseProviderData(row.video_meta),
    bitrate: row.bitrate,
    fileSize: row.file_size,
    audioBr: row.audio_br,
    durationMs: row.duration_ms,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
    providerData: parseProviderData(row.provider_data)
  };
}

// provider_data 是源私有 JSON blob——坏数据只让该字段缺省，不炸任务行
function parseProviderData(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function createTask(input) {
  const db = getDb();
  const now = new Date().toISOString();

  // download_* 标志只写显式传入的键：未传时落 0 会把建表默认 1（要音频/歌词/
  // 封面）悄悄改成"不要该工件"——缺省字段语义应交给 schema DEFAULT
  const flagDefs = [
    ['download_audio', input.downloadAudio],
    ['download_lyrics', input.downloadLyrics],
    ['download_cover', input.downloadCover],
    ['download_video', input.downloadVideo]
  ].filter(([, value]) => value !== undefined);
  const flagColumns = flagDefs.map(([column]) => column);
  const flagValues = flagDefs.map(([column]) => `@${column}`);

  const params = {
    playlist_id: input.playlistId,
    queue_id: input.queueId || null,
    song_id: input.songId,
    song_name: input.songName,
    artist: input.artist,
    album: input.album || null,
    cover_url: input.coverUrl || null,
    status: input.status || 'pending',
    progress: input.progress || 0,
    bitrate: input.bitrate || 320000,
    duration_ms: input.durationMs || 0,
    provider_data: input.providerData ? JSON.stringify(input.providerData) : null,
    created_at: now,
    updated_at: now
  };
  for (const [column, value] of flagDefs) params[column] = value ? 1 : 0;

  const result = db.prepare(`
    INSERT INTO download_tasks (
      playlist_id, queue_id, song_id, song_name, artist, album, cover_url,
      status, progress${flagColumns.length ? `, ${flagColumns.join(', ')}` : ''},
      bitrate, duration_ms, provider_data, created_at, updated_at
    ) VALUES (
      @playlist_id, @queue_id, @song_id, @song_name, @artist, @album, @cover_url,
      @status, @progress${flagValues.length ? `, ${flagValues.join(', ')}` : ''},
      @bitrate, @duration_ms, @provider_data, @created_at, @updated_at
    )
  `).run(params);

  return findTaskById(result.lastInsertRowid);
}

function updateTask(id, updates) {
  const db = getDb();
  const now = new Date().toISOString();

  const fields = [];
  const params = { id };

  if (updates.queueId !== undefined) {
    fields.push('queue_id = @queue_id');
    params.queue_id = updates.queueId;
  }
  if (updates.status !== undefined) {
    fields.push('status = @status');
    params.status = updates.status;
  }
  if (updates.progress !== undefined) {
    fields.push('progress = @progress');
    params.progress = updates.progress;
  }
  if (updates.errorMessage !== undefined) {
    fields.push('error_message = @error_message');
    params.error_message = updates.errorMessage;
  }
  if (updates.retryCount !== undefined) {
    fields.push('retry_count = @retry_count');
    params.retry_count = updates.retryCount;
  }
  if (updates.songName !== undefined) {
    fields.push('song_name = @song_name');
    params.song_name = updates.songName;
  }
  if (updates.audioPath !== undefined) {
    fields.push('audio_path = @audio_path');
    params.audio_path = updates.audioPath;
  }
  if (updates.lyricsPath !== undefined) {
    fields.push('lyrics_path = @lyrics_path');
    params.lyrics_path = updates.lyricsPath;
  }
  if (updates.coverPath !== undefined) {
    fields.push('cover_path = @cover_path');
    params.cover_path = updates.coverPath;
  }
  if (updates.videoPath !== undefined) {
    fields.push('video_path = @video_path');
    params.video_path = updates.videoPath;
  }
  if (updates.videoMeta !== undefined) {
    fields.push('video_meta = @video_meta');
    params.video_meta = updates.videoMeta ? JSON.stringify(updates.videoMeta) : null;
  }
  if (updates.fileSize !== undefined) {
    fields.push('file_size = @file_size');
    params.file_size = updates.fileSize;
  }
  if (updates.audioBr !== undefined) {
    fields.push('audio_br = @audio_br');
    params.audio_br = updates.audioBr;
  }
  if (updates.bitrate !== undefined) {
    fields.push('bitrate = @bitrate');
    params.bitrate = updates.bitrate;
  }
  // providerData 可刷新：镜像行的 title/author/neteaseId 会变（标题改名、
  // 词源重匹配），收养/复位路径要能把新快照写回老任务行
  if (updates.providerData !== undefined) {
    fields.push('provider_data = @provider_data');
    params.provider_data = updates.providerData ? JSON.stringify(updates.providerData) : null;
  }
  if (updates.downloadAudio !== undefined) {
    fields.push('download_audio = @download_audio');
    params.download_audio = updates.downloadAudio ? 1 : 0;
  }
  if (updates.downloadLyrics !== undefined) {
    fields.push('download_lyrics = @download_lyrics');
    params.download_lyrics = updates.downloadLyrics ? 1 : 0;
  }
  if (updates.downloadCover !== undefined) {
    fields.push('download_cover = @download_cover');
    params.download_cover = updates.downloadCover ? 1 : 0;
  }
  if (updates.downloadVideo !== undefined) {
    fields.push('download_video = @download_video');
    params.download_video = updates.downloadVideo ? 1 : 0;
  }
  if (updates.completedAt !== undefined) {
    fields.push('completed_at = @completed_at');
    params.completed_at = updates.completedAt;
  }

  fields.push('updated_at = @updated_at');
  params.updated_at = now;

  if (fields.length === 1) return findTaskById(id);

  db.prepare(`
    UPDATE download_tasks
    SET ${fields.join(', ')}
    WHERE id = @id
  `).run(params);

  return findTaskById(id);
}

function findTaskById(id) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM download_tasks WHERE id = ?').get(id);
  return mapTaskRow(row);
}

function listTasksByPlaylist(playlistId) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM download_tasks
    WHERE playlist_id = ?
    ORDER BY id ASC
  `).all(playlistId);
  return rows.map(mapTaskRow);
}

// standalone 专属面：queue_id IS NULL 的单曲任务——下载页「未入队单曲」
// 分节用它替代"拉全量客户端滤"，大歌单不用每 2s 搬一遍队列任务行
function listStandaloneTasksByPlaylist(playlistId) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM download_tasks
    WHERE playlist_id = ? AND queue_id IS NULL
    ORDER BY id ASC
  `).all(playlistId);
  return rows.map(mapTaskRow);
}

function listTasksByQueue(queueId) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM download_tasks
    WHERE queue_id = ?
    ORDER BY id ASC
  `).all(queueId);
  return rows.map(mapTaskRow);
}

function listTasksByStatus(status) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM download_tasks
    WHERE status = ?
    ORDER BY id ASC
  `).all(status);
  return rows.map(mapTaskRow);
}

// 复活队列建队的陈旧成员摘离：重建时 song_id 已不在本次枚举集（曲目被
// 对账剪掉/歌单瘦身）的行继续挂 queue_id 即成幽灵——队列详情多出行、
// recountQueueCounters 把它计入 total/completed、还可能按陈旧语义残留
// 被重跑。摘成 standalone（queue_id=NULL）落「未入队单曲」分节：行与
// 已下工件都保留（与「prune 不碰 download_tasks」同哲学——换归属不是
// 灭迹）。crash 残留的 downloading 行同样摘离——孤儿 standalone 语义与
// recoverStaleStates 自愈一致（standalone pending/downloading 复位成
// failed，有重试+删除入口）。
// NOT IN () 是非法 SQL——keep 空集语义=全摘，单独分支
// （与 playlistTracks.pruneLocalAddedTracks 同款形态）
function detachQueueTasksNotIn(queueId, keepSongIds) {
  const db = getDb();
  const keep = (Array.isArray(keepSongIds) ? keepSongIds : []).map(String);
  const now = new Date().toISOString();
  // 被摘离的 pending/downloading 任务同步转成 failed（与 recoverStaleStates 口径
  // 一致）：无独立调度器消费 standalone pending，不降态会在「未入队单曲」里
  // 永久卡死且既无重试键也无删除键
  const setClause = `
      SET queue_id = NULL,
          status = CASE WHEN status IN ('pending', 'downloading') THEN 'failed' ELSE status END,
          progress = CASE WHEN status IN ('pending', 'downloading') THEN 0 ELSE progress END,
          error_message = CASE WHEN status IN ('pending', 'downloading') THEN COALESCE(error_message, '已从队列移出') ELSE error_message END,
          updated_at = ?`;
  if (!keep.length) {
    return db.prepare(`
      UPDATE download_tasks${setClause}
      WHERE queue_id = ?
    `).run(now, queueId).changes;
  }
  const placeholders = keep.map(() => '?').join(',');
  return db.prepare(`
    UPDATE download_tasks${setClause}
    WHERE queue_id = ? AND song_id NOT IN (${placeholders})
  `).run(now, queueId, ...keep).changes;
}

// 同一曲跨歌单各有一行（(playlist_id, song_id) 唯一）——播放入口不总带
// 歌单上下文，按曲找下载档需要全表视角
function listTasksBySongId(songId) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM download_tasks
    WHERE song_id = ?
    ORDER BY completed_at DESC, id DESC
  `).all(songId);
  return rows.map(mapTaskRow);
}

function deleteTask(id) {
  const db = getDb();
  db.prepare('DELETE FROM download_tasks WHERE id = ?').run(id);
}

// (playlist_id, song_id) 上有唯一约束——不限 queue_id 查那一行，
// 用于建队列时判断是否收养 standalone 任务而非盲插撞 UNIQUE
function findAnyTaskByPlaylistAndSongId(playlistId, songId) {
  const db = getDb();
  const row = db.prepare(`
    SELECT * FROM download_tasks
    WHERE playlist_id = ? AND song_id = ?
  `).get(playlistId, songId);
  return mapTaskRow(row);
}

function countTasksByQueueAndStatus(queueId) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT status, COUNT(*) as count
    FROM download_tasks
    WHERE queue_id = ?
    GROUP BY status
  `).all(queueId);

  const result = {
    pending: 0,
    downloading: 0,
    completed: 0,
    failed: 0
  };

  rows.forEach(row => {
    // status 取自 DB 行而非纯枚举——脏行可写 '__proto__'/'constructor' 这类键：
    // 只回填预置的 own 键（in 会认原型链键，必须 hasOwn），脏状态不混进响应对象
    if (Object.hasOwn(result, row.status)) result[row.status] = row.count;
  });

  return result;
}

// 轻量名称投影：taskLockKeys 仅需同歌单的 (id, artist, song_name) 做碰撞判定，
// 避免每条任务全量反序列化 album_json / provider_data（消除 O(N²) 热路径）
function listTaskNamesByPlaylist(playlistId) {
  const db = getDb();
  return db.prepare(`
    SELECT id, artist, song_name AS songName
    FROM download_tasks
    WHERE playlist_id = ?
  `).all(playlistId);
}

module.exports = {
  createTask,
  updateTask,
  findTaskById,
  listTasksByPlaylist,
  listTaskNamesByPlaylist,
  listStandaloneTasksByPlaylist,
  listTasksByQueue,
  listTasksByStatus,
  listTasksBySongId,
  detachQueueTasksNotIn,
  deleteTask,
  findAnyTaskByPlaylistAndSongId,
  countTasksByQueueAndStatus
};
