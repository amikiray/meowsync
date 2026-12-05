// song_lyric_manual：手选词源绑定表——用户在 /lyric/candidates 候选池里
// 点名挑的那条词（修同名错配/错词），或直接手录粘贴的那份词文
// （source='manual'），一首歌一条当前绑定、重挑覆盖（两支互压）。
// 词文随绑定整存：kugou_ 词源的 accesskey 不落 ext_id（无 refetch 通道），
// 只存指针会在重读时拿不出词——与级联结果同构的 {lrc, plain, source,
// extId, synced} 全量落库
const { getDb } = require('../db/client');

// 返回与级联结果同构的 camelCase 行；无行 → null（调用方映射「未绑定」）
function getManual(songId) {
  const row = getDb()
    .prepare('SELECT ext_id, source, lrc, plain, synced FROM song_lyric_manual WHERE song_id = ?')
    .get(songId);
  return row ? {
    // 手录词无外源指针——ext_id 列 NOT NULL，库内以字面量 'manual'
    // 占位，读口归一成 null 再透，占位记永不外泄。归一闸按「库里存了
    // 什么占位」判（ext_id === 'manual'）而非「source 列贴了什么签」：
    // 未来第二个占位源/手工脏行（source 非精确 'manual' 但 ext_id 仍是
    // 'manual'）照样归一，防 'manual' 字面值泄成 extLyricId 跨曲串台。
    // 播放层 hit?.extId || song.id 回落按曲词属主键（校准落本曲 meta
    // 不跨曲串台，'manual' 形态也不撞 songmeta 词源白名单）；
    // if (hit?.extId) postProcess 闸自动跳过——AI 核验/翻译对白名单外
    // 词源 id 本就打 400，null 连那一跳都省；下载链烙记行走
    // hit.extId || hit.source 兜底成 'manual'
    extId: row.ext_id === 'manual' ? null : row.ext_id,
    source: row.source,
    lrc: row.lrc,
    plain: row.plain,
    synced: Boolean(row.synced),
  } : null;
}

function upsertManual(songId, { extId, source, lrc, plain, synced }) {
  getDb().prepare(`
    INSERT INTO song_lyric_manual (song_id, ext_id, source, lrc, plain, synced, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(song_id) DO UPDATE SET
      ext_id = excluded.ext_id, source = excluded.source,
      lrc = excluded.lrc, plain = excluded.plain, synced = excluded.synced,
      updated_at = excluded.updated_at
  `).run(songId, String(extId), String(source), String(lrc || ''),
    String(plain || ''), synced ? 1 : 0);
}

function deleteManual(songId) {
  getDb().prepare('DELETE FROM song_lyric_manual WHERE song_id = ?').run(songId);
}

// ext_id 反查：AI 翻译/核验腿取「用户绑定的那份原文」——kugou_ 的
// accesskey 不落库，出 resultCache 窗 fetchByExtId 恒 null；行内词文
// 是唯一可靠原文通道，直供免上游。ext_id 非唯一键（多曲可绑同一条
// 词）——ORDER BY updated_at DESC, rowid DESC 确定性取最新绑定快照
// （同 ext_id 多行词文分叉时显示链/翻译链不劈叉；rowid DESC 兜底
// 同秒并发写）。ext_id <> 'manual' 哨兵纵深：调用方正则本已闸死
// 'manual' 形，库内再兜一层——未来第二调用点忘闸时手录私密词文
// 不外泄进 AI prompt
function getByExtId(extId) {
  const row = getDb()
    .prepare(`SELECT lrc, plain FROM song_lyric_manual
      WHERE ext_id = ? AND ext_id <> 'manual' AND (lrc != '' OR plain != '')
      ORDER BY updated_at DESC, rowid DESC LIMIT 1`)
    .get(String(extId));
  return row ? { lrc: row.lrc, plain: row.plain } : null;
}

module.exports = { getManual, getByExtId, upsertManual, deleteManual };
