const { getDb } = require('../db/client');

function replaceTracksForPlaylist(playlistId, tracks) {
  const db = getDb();
  const deleteStmt = db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?');
  const now = new Date().toISOString();
  const insertStmt = db.prepare(`
    INSERT INTO playlist_tracks (
      playlist_id, song_id, name, artist_json, album_json, duration_ms, position, raw_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const transaction = db.transaction(() => {
    deleteStmt.run(playlistId);
    // 上游曲目缺 id/空 id 会写入 'undefined'/'' 脏行——直接跳过
    const validTracks = tracks.filter(
      t => t && t.id !== undefined && t.id !== null && String(t.id) !== ''
    );
    validTracks.forEach((track, index) => {
      insertStmt.run(
        playlistId,
        String(track.id),
        track.name || '未知歌曲',
        JSON.stringify(track.ar || track.artists || []),
        JSON.stringify(track.al || track.album || {}),
        track.dt || track.duration || 0,
        index,
        JSON.stringify(track),
        now
      );
    });
  });

  transaction();
}

const parseJsonColumn = (text, fallback) => {
  try {
    const parsed = JSON.parse(text || '');
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
};

function trackFromRow(row) {
  // 单行 JSON 损坏不该让整个歌单/建队列 500——退化到列字段重建；
  // 非对象/非数组形态同理（下游会对 ar 跑 .filter 之类数组方法）
  const rawObj = parseJsonColumn(row.raw_json, {});
  const raw = typeof rawObj === 'object' ? rawObj : {};
  const artists = Array.isArray(raw.ar) ? raw.ar : parseJsonColumn(row.artist_json, []);
  const rawAlbum = (raw.al && typeof raw.al === 'object' && !Array.isArray(raw.al))
    ? raw.al : parseJsonColumn(row.album_json, {});
  const album = (rawAlbum && typeof rawAlbum === 'object' && !Array.isArray(rawAlbum))
    ? rawAlbum : {};
  return {
    ...raw,
    id: raw.id ?? row.song_id,
    name: raw.name ?? row.name,
    ar: Array.isArray(artists) ? artists : [],
    al: album,
    dt: raw.dt ?? row.duration_ms
  };
}

// 单条查询：retry 类路径只需要一首歌的镜像行，全表 list+parse 是 N+1
function findTrackBySongId(playlistId, songId) {
  const db = getDb();
  const row = db.prepare(`
    SELECT *
    FROM playlist_tracks
    WHERE playlist_id = ? AND song_id = ?
    ORDER BY position ASC
    LIMIT 1
  `).get(playlistId, String(songId));
  return row ? trackFromRow(row) : null;
}

function listTracksByPlaylistId(playlistId) {
  const db = getDb();
  const rows = db.prepare(`
    SELECT *
    FROM playlist_tracks
    WHERE playlist_id = ?
    ORDER BY position ASC
  `).all(playlistId);

  return rows.map(trackFromRow);
}

// localDelta（远端单本地增删）落库原语——调用方负责包进事务：
// 同 (playlist_id, song_id) 行存在则刷新投影列、position 原位保留——
// 远端曲被本地编辑/补 provider 字段后重放不该把它挪到尾部；上游单可能重复
// 含同曲，同 id 行全刷保持投影一致。不存在则 append 到当前最大 position
// 之后——客户端渲染序即「追加尾」（[...visibleTracks, ...addedTracks]）
function upsertTrackForPlaylist(playlistId, track) {
  const db = getDb();
  const songId = String(track.id);
  const name = track.name || '未知歌曲';
  const artistJson = JSON.stringify(track.ar || track.artists || []);
  const albumJson = JSON.stringify(track.al || track.album || {});
  const durationMs = track.dt || track.duration || 0;
  const rawJson = JSON.stringify(track);
  // UPDATE 命中不改 local_added：撞同 id 的上游行（导入/镜像写入，标 0）
  // 仍是上游行——改标会让对账剪枝把远端曲当本地追加扫掉；已标 1 的
  // 追加行被重放也只刷新投影，标记照旧
  const updated = db.prepare(`
    UPDATE playlist_tracks
    SET name = ?, artist_json = ?, album_json = ?, duration_ms = ?, raw_json = ?
    WHERE playlist_id = ? AND song_id = ?
  `).run(name, artistJson, albumJson, durationMs, rawJson, playlistId, songId);
  if (updated.changes > 0) return false;
  const { nextPos } = db.prepare(`
    SELECT COALESCE(MAX(position), -1) + 1 AS nextPos
    FROM playlist_tracks
    WHERE playlist_id = ?
  `).get(playlistId);
  db.prepare(`
    INSERT INTO playlist_tracks (
      playlist_id, song_id, name, artist_json, album_json, duration_ms, position, local_added, raw_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(playlistId, songId, name, artistJson, albumJson, durationMs, nextPos, rawJson, new Date().toISOString());
  return true;
}

// 单曲下载路径（POST /downloads/songs/:songId 的 track 载荷）的增量补行
// 原语——与 upsertTrackForPlaylist 同投影列写法，但刻意去掉 UPDATE 分支：
// 行已存在（上游导入/镜像整表重写/前次补插）必须零写返回。动机：客户端
// 发的是瘦身投影（~300B/曲），UPDATE 会把服务端更丰满的 raw_json（上游
// 详情全字段/镜像对象）降级成瘦身形——已存在行本就不需要补任何东西。
// 不存在才 append 到当前最大 position 之后，同打 local_added=1——标记面
// 与 delta 对账共用：调用方谎报（曲其实不在其 addedTracks）时，下轮权威
// delta 建队的 prune 会把标记行扫掉，自愈无需本层验真
function insertTrackIfMissing(playlistId, track) {
  const db = getDb();
  const songId = String(track.id);
  // 上游单可能重复含同曲——任一 (playlist_id, song_id) 行在即算「已存在」，
  // 同 id 多行同样零写（与 UPDATE 命中多行同语义：都不 append 第三行）
  const hit = db.prepare(`
    SELECT 1 AS x
    FROM playlist_tracks
    WHERE playlist_id = ? AND song_id = ?
    LIMIT 1
  `).get(playlistId, songId);
  if (hit) return false;
  const name = track.name || '未知歌曲';
  const artistJson = JSON.stringify(track.ar || track.artists || []);
  const albumJson = JSON.stringify(track.al || track.album || {});
  const durationMs = track.dt || track.duration || 0;
  const rawJson = JSON.stringify(track);
  const { nextPos } = db.prepare(`
    SELECT COALESCE(MAX(position), -1) + 1 AS nextPos
    FROM playlist_tracks
    WHERE playlist_id = ?
  `).get(playlistId);
  db.prepare(`
    INSERT INTO playlist_tracks (
      playlist_id, song_id, name, artist_json, album_json, duration_ms, position, local_added, raw_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(playlistId, songId, name, artistJson, albumJson, durationMs, nextPos, rawJson, new Date().toISOString());
  return true;
}

// localDelta 对账的追加序对齐：存活 local_added=1 行按本次消毒后 added
// 序列重编 position——追加面本应按「客户端 addedTracks 数组序」落在非
// 标记行尾部；即时追加按落库先后排位（先经单曲路径补插 C、权威 delta 再
// 下发 [A,B,C] 时服务端序成 [C,B,A]），与客户端 [...visible, ...added]
// 渲染尾序永久漂移（只影响建队枚举序）。基值接在非标记行 MAX(position)+1
// ——撞 id 的上游行（标 0）原位不动，它们本就在上游序区。
// UNIQUE(playlist_id, position) 挡中途撞位：标记行先整体抬进负位安全区
// （-id 彼此唯一、与全部非负现位不相交），再按序落终值——终值区
// （>= base）此刻只剩待排的标记行，必不撞。
// 调用方须在 prune 之后调：幸存标记行集恰为 orderedIds 的有标记子集——
// 撞上游行的 orderedId 无标记行可动，其相对序在上游区本就由服务端序管
function renumberLocalAddedPositions(playlistId, orderedIds) {
  const db = getDb();
  const ordered = (Array.isArray(orderedIds) ? orderedIds : []).map(String);
  if (!ordered.length) return;
  db.prepare(`
    UPDATE playlist_tracks SET position = -id
    WHERE playlist_id = ? AND local_added = 1
  `).run(playlistId);
  const { base } = db.prepare(`
    SELECT COALESCE(MAX(position), -1) + 1 AS base
    FROM playlist_tracks
    WHERE playlist_id = ? AND local_added = 0
  `).get(playlistId);
  const stmt = db.prepare(`
    UPDATE playlist_tracks SET position = ?
    WHERE playlist_id = ? AND song_id = ? AND local_added = 1
  `);
  ordered.forEach((songId, index) => {
    stmt.run(base + index, playlistId, songId);
  });
}

// localDelta 对账剪枝：addedTracks 是客户端本地追加面的权威全集——标过
// local_added=1 却不在本批 keep 集里的行即「用户已删掉的追加曲」（客户端
// 只剪数组不补墓碑），物理删行清出队列枚举。上游行（标 0）永不在打击面。
// 不碰 download_tasks/盘上文件——已下完的工件归文件域管
function pruneLocalAddedTracks(playlistId, keepSongIds) {
  const db = getDb();
  const keep = (Array.isArray(keepSongIds) ? keepSongIds : []).map(String);
  // NOT IN () 是非法 SQL——空集语义=清掉全部标记行，单独分支
  if (!keep.length) {
    return db.prepare(`
      DELETE FROM playlist_tracks
      WHERE playlist_id = ? AND local_added = 1
    `).run(playlistId).changes;
  }
  const placeholders = keep.map(() => '?').join(',');
  return db.prepare(`
    DELETE FROM playlist_tracks
    WHERE playlist_id = ? AND local_added = 1 AND song_id NOT IN (${placeholders})
  `).run(playlistId, ...keep).changes;
}

module.exports = {
  replaceTracksForPlaylist,
  listTracksByPlaylistId,
  findTrackBySongId,
  upsertTrackForPlaylist,
  insertTrackIfMissing,
  renumberLocalAddedPositions,
  pruneLocalAddedTracks
};
