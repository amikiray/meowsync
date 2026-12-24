const { getDb } = require('../db/client');

function mapPlaylistRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    neteasePlaylistId: row.netease_playlist_id,
    name: row.name,
    coverImgUrl: row.cover_img_url,
    creator: { nickname: row.creator_nickname || '未知创建者' },
    trackCount: row.track_count,
    source: row.source,
    isDefault: Boolean(row.is_default),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSyncedAt: row.last_synced_at
  };
}

function listPlaylists() {
  const db = getDb();
  const rows = db.prepare(`
    SELECT *
    FROM playlists
    ORDER BY datetime(updated_at) DESC, id DESC
  `).all();
  return rows.map(mapPlaylistRow);
}

function findPlaylistById(id) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM playlists WHERE id = ?').get(id);
  return mapPlaylistRow(row);
}

function findPlaylistByNeteaseId(neteasePlaylistId) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM playlists WHERE netease_playlist_id = ?').get(String(neteasePlaylistId));
  return mapPlaylistRow(row);
}

function upsertPlaylist(input) {
  const db = getDb();
  const now = new Date().toISOString();
  // is_default 全局唯一：设为默认前先清其他默认标记，否则多次
  // 带 isDefault 的导入会并存多个"默认歌单"。调用方已包事务
  // （playlist-sync import），独立调用时本函数自身不保证原子
  if (input.isDefault) {
    db.prepare('UPDATE playlists SET is_default = 0 WHERE is_default = 1').run();
  }
  db.prepare(`
    INSERT INTO playlists (
      netease_playlist_id, name, cover_img_url, creator_nickname, track_count, source, is_default, created_at, updated_at, last_synced_at
    ) VALUES (
      @netease_playlist_id, @name, @cover_img_url, @creator_nickname, @track_count, @source, @is_default, @created_at, @updated_at, @last_synced_at
    )
    ON CONFLICT(netease_playlist_id) DO UPDATE SET
      name = excluded.name,
      cover_img_url = excluded.cover_img_url,
      creator_nickname = excluded.creator_nickname,
      track_count = excluded.track_count,
      source = excluded.source,
      -- 重复导入/刷新不带 isDefault 时不得清掉已有的默认标记
      is_default = CASE WHEN excluded.is_default = 1 THEN 1 ELSE playlists.is_default END,
      updated_at = excluded.updated_at,
      last_synced_at = excluded.last_synced_at
  `).run({
    netease_playlist_id: String(input.neteasePlaylistId),
    name: input.name,
    cover_img_url: input.coverImgUrl || '',
    creator_nickname: input.creatorNickname || '',
    track_count: input.trackCount || 0,
    source: input.source || 'netease',
    is_default: input.isDefault ? 1 : 0,
    created_at: now,
    updated_at: now,
    last_synced_at: now
  });

  return findPlaylistByNeteaseId(input.neteasePlaylistId);
}

function deletePlaylist(id) {
  const db = getDb();
  // 三张引用子表全部显式删：FK 级联依赖建表期声明，老库是 ALTER 补的列、
  // 可能没带 REFERENCES/ON DELETE CASCADE——不能把行删除押在 schema 史上
  // （AUTOINCREMENT 不复用 id，孤儿行永久残留成幻影 completed/幽灵队列）。
  // download_tasks 同时引用 playlists 与 queues——孙行先删（两条 DELETE：
  // playlist_id 直挂的与经 queue_id 间接挂的）再删子行，最后删父行；
  // 全部同事务：半途失败回滚，不留"子表已删父表还在"的不一致。
  // 注意本函数只收敛行删除——文件清理由调用方（download-manager 级联）负责
  return db.transaction(() => {
    db.prepare('DELETE FROM download_tasks WHERE playlist_id = ?').run(id);
    db.prepare(`DELETE FROM download_tasks WHERE queue_id IN (
      SELECT id FROM download_queues WHERE playlist_id = ?
    )`).run(id);
    db.prepare('DELETE FROM download_queues WHERE playlist_id = ?').run(id);
    db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?').run(id);
    const result = db.prepare('DELETE FROM playlists WHERE id = ?').run(id);
    return result.changes > 0;
  })();
}

module.exports = {
  listPlaylists,
  findPlaylistById,
  findPlaylistByNeteaseId,
  upsertPlaylist,
  deletePlaylist
};