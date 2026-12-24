import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { songCoverUrl } from '../src/lib/song.js'
import {
  isBlankLocalPlaylistId,
  isEditablePlaylistId,
  validateCoverUploadFile,
  COVER_UPLOAD_MAX_BYTES,
  normalizePlaylistName,
  playlistNameTaken,
  acceptCoverUrl,
  trackCoverCandidates,
  playlistHasMirrorableTrack,
  playlistDisplayCover,
} from '../src/lib/playlist-edit.js'

describe('isBlankLocalPlaylistId', () => {
  test('仅 local_pl_ 加十进制毫秒为真', () => {
    assert.equal(isBlankLocalPlaylistId('local_pl_1733390000000'), true)
    assert.equal(isBlankLocalPlaylistId('local_pl_1733390000001'), true)
    const no = [
      'local_pl_yt_PLabc', 'local_pl_bili_123', 'local_pl_qq_7097197259',
      'local_pl_mix_k3j',
      'saved_queue_1733390000000', 'single_song_123', 'single_song_bv_BV1GJ411x7h7',
      'local_uploads', 123, '123', '', null, undefined, 'local_pl_', 'local_pl_12a',
    ]
    for (const id of no) {
      assert.equal(isBlankLocalPlaylistId(id), false, `expected false: ${String(id)}`)
    }
  })
})

describe('isEditablePlaylistId', () => {
  test('自建空白单、外部导入壳、mix 分享单与网易云数字单为真', () => {
    const yes = [
      'local_pl_1733390000000',
      'local_pl_yt_PLabc_123-x',
      'local_pl_bili_123456',
      'local_pl_qq_7097197259',
      'local_pl_mix_k3j9ab',
      123,
      '123456789',
    ]
    for (const id of yes) {
      assert.equal(isEditablePlaylistId(id), true, `expected true: ${String(id)}`)
    }
  })

  test('队列快照、单曲壳、上传锚、零与非法形态为假', () => {
    const no = [
      'saved_queue_1733390000000', 'single_song_123', 'single_song_bv_BV1GJ411x7h7',
      'local_uploads', 0, '0', '000', '', null, undefined, 'local_pl_', 'local_pl_12a', 'local_pl_mix_',
    ]
    for (const id of no) {
      assert.equal(isEditablePlaylistId(id), false, `expected false: ${String(id)}`)
    }
  })
})

describe('validateCoverUploadFile', () => {
  test('合法扩展名与大小通过，忽略大小写', () => {
    for (const name of ['a.jpg', 'b.JPEG', 'c.png', 'd.WebP']) {
      const r = validateCoverUploadFile({ name, size: 1024 })
      assert.equal(r.ok, true, name)
    }
    assert.equal(validateCoverUploadFile({ name: 'max.png', size: COVER_UPLOAD_MAX_BYTES }).ok, true)
  })

  test('非法扩展名、空文件、超限拒绝', () => {
    assert.deepEqual(validateCoverUploadFile(null), { ok: false, reason: 'empty' })
    assert.deepEqual(validateCoverUploadFile({ name: 'a.gif', size: 100 }), { ok: false, reason: 'bad-ext' })
    assert.deepEqual(validateCoverUploadFile({ name: 'noext', size: 100 }), { ok: false, reason: 'bad-ext' })
    assert.deepEqual(validateCoverUploadFile({ name: 'empty.jpg', size: 0 }), { ok: false, reason: 'empty' })
    assert.deepEqual(
      validateCoverUploadFile({ name: 'huge.png', size: COVER_UPLOAD_MAX_BYTES + 1 }),
      { ok: false, reason: 'too-large' }
    )
  })
})

describe('normalizePlaylistName', () => {
  test('trim 后截到 40 个码点；空名拒绝', () => {
    assert.deepEqual(normalizePlaylistName('  夜  '), { ok: true, name: '夜' })
    for (const raw of ['', '   ', null]) {
      assert.deepEqual(normalizePlaylistName(raw), { ok: false, reason: 'empty' }, String(raw))
    }
    const sixty = normalizePlaylistName('a'.repeat(60))
    assert.equal(sixty.ok, true)
    assert.equal(sixty.name, 'a'.repeat(40))
  })

  test('截断落在 emoji 码点边界', () => {
    const mixed = normalizePlaylistName('x'.repeat(39) + '😀' + 'zzz')
    assert.equal(mixed.ok, true)
    assert.equal([...mixed.name].length, 40)
    assert.equal([...mixed.name].at(-1), '😀')
    const faces = normalizePlaylistName('😀'.repeat(41))
    assert.equal(faces.ok, true)
    assert.equal([...faces.name].length, 40)
  })
})

describe('playlistNameTaken', () => {
  const playlists = [{ id: 1, name: '夜' }, { id: 'local_pl_1', name: '日' }]

  test('精确比对，自身不算冲突', () => {
    assert.equal(playlistNameTaken('夜', playlists, 'local_pl_1'), true)
    assert.equal(playlistNameTaken('日', playlists, 'local_pl_1'), false)
    assert.equal(playlistNameTaken('日', playlists, 'local_pl_2'), true)
    assert.equal(playlistNameTaken('夜', playlists, 1), false)
    assert.equal(playlistNameTaken('夜', playlists, '1'), false)
  })
})

describe('acceptCoverUrl', () => {
  test('白名单 http(s) 保留 trim 后的原串', () => {
    const https = acceptCoverUrl('  https://p1.music.126.net/a.jpg  ')
    assert.equal(https.ok, true)
    assert.equal(https.url, 'https://p1.music.126.net/a.jpg')
    assert.equal(https.url.startsWith('https:'), true)
    const http = acceptCoverUrl('http://i0.hdslb.com/a.jpg')
    assert.equal(http.ok, true)
    assert.equal(http.url, 'http://i0.hdslb.com/a.jpg')
  })

  test('非白名单、凭据、端口、危险 scheme、协议相对、空白为 bad', () => {
    const bad = [
      'https://example.com/a.jpg',
      'https://user:pw@p1.music.126.net/a.jpg',
      'https://p1.music.126.net:8443/a.jpg',
      'javascript:alert(1)',
      'data:image/png;base64,xx',
      '//p1.music.126.net/a.jpg',
      'https://p1.music.126.net/a b.jpg',
    ]
    for (const raw of bad) {
      const r = acceptCoverUrl(raw)
      assert.equal(r.ok, false, raw)
      assert.equal(r.reason, 'bad', raw)
    }
  })

  test('空串 empty；长度 500 通过、501 拒绝', () => {
    assert.deepEqual(acceptCoverUrl(''), { ok: false, reason: 'empty' })
    assert.deepEqual(acceptCoverUrl('   '), { ok: false, reason: 'empty' })
    const prefix = 'https://p1.music.126.net/'
    const okUrl = prefix + 'a'.repeat(500 - prefix.length)
    assert.equal(okUrl.length, 500)
    const ok = acceptCoverUrl(okUrl)
    assert.equal(ok.ok, true)
    assert.equal(ok.url, okUrl)
    const longUrl = prefix + 'a'.repeat(501 - prefix.length)
    assert.equal(longUrl.length, 501)
    assert.deepEqual(acceptCoverUrl(longUrl), { ok: false, reason: 'too-long' })
  })

  test('file_ 封面工件：相对路径与开发端口绝对地址；kind 不是 cover 拒绝', () => {
    const rel = '/downloads/songs/file_abc12345/file?playlistId=local_uploads&kind=cover&v=3'
    const relOk = acceptCoverUrl(rel)
    assert.equal(relOk.ok, true)
    assert.equal(relOk.url, rel)
    const abs = 'http://127.0.0.1:3101/downloads/songs/file_abc12345/file?playlistId=local_uploads&kind=cover'
    const absOk = acceptCoverUrl(abs)
    assert.equal(absOk.ok, true)
    assert.equal(absOk.url, abs)
    const audio = 'http://127.0.0.1:3101/downloads/songs/file_abc12345/file?playlistId=local_uploads&kind=audio'
    const audioR = acceptCoverUrl(audio)
    assert.equal(audioR.ok, false)
    assert.equal(audioR.reason, 'bad')
  })

  test('大写协议的 file_ 绝对地址存成小写规范形；小写与相对路径原样', () => {
    const upper = 'HTTP://127.0.0.1:3101/downloads/songs/file_abc12345/file?playlistId=local_uploads&kind=cover'
    const got = acceptCoverUrl(upper)
    assert.equal(got.ok, true)
    assert.equal(got.url.startsWith('http:'), true)
    assert.equal(got.url, 'http://127.0.0.1:3101/downloads/songs/file_abc12345/file?playlistId=local_uploads&kind=cover')
    const lower = acceptCoverUrl('https://p1.music.126.net/a.jpg')
    assert.equal(lower.ok, true)
    assert.equal(lower.url, 'https://p1.music.126.net/a.jpg')
    const rel = '/downloads/songs/file_abc12345/file?playlistId=local_uploads&kind=cover'
    const relGot = acceptCoverUrl(rel)
    assert.equal(relGot.ok, true)
    assert.equal(relGot.url, rel)
  })

  test('子目录前缀下的 file_ 封面仍接受，不收紧主机', () => {
    const q = 'playlistId=local_uploads&kind=cover'
    const rel = `/music/downloads/songs/file_abc12345/file?${q}`
    const relOk = acceptCoverUrl(rel)
    assert.equal(relOk.ok, true)
    assert.equal(relOk.url, rel)
    const prefixedPort = `http://127.0.0.1:3101/music/downloads/songs/file_abc12345/file?${q}`
    const prefixedOk = acceptCoverUrl(prefixedPort)
    assert.equal(prefixedOk.ok, true)
    assert.equal(prefixedOk.url, prefixedPort)
    const bare = `http://127.0.0.1:3101/downloads/songs/file_abc12345/file?${q}`
    assert.equal(acceptCoverUrl(bare).ok, true)
    const otherHost = `https://cdn.example/music/downloads/songs/file_abc12345/file?${q}`
    const otherOk = acceptCoverUrl(otherHost)
    assert.equal(otherOk.ok, true)
    assert.equal(otherOk.url, otherHost)
    const lan = `http://10.1.2.3:3101/music/downloads/songs/file_abc12345/file?${q}`
    assert.equal(acceptCoverUrl(lan).ok, true)
    const wrongKind = `/music/downloads/songs/file_abc12345/file?playlistId=local_uploads&kind=audio`
    assert.deepEqual(acceptCoverUrl(wrongKind), { ok: false, reason: 'bad' })
    const wrongPl = `/music/downloads/songs/file_abc12345/file?playlistId=other&kind=cover`
    assert.deepEqual(acceptCoverUrl(wrongPl), { ok: false, reason: 'bad' })
  })
})

describe('trackCoverCandidates', () => {
  test('同一 URL 只留第一次', () => {
    const url = 'https://p1.music.126.net/a.jpg'
    const got = trackCoverCandidates([
      { id: 1, name: '甲', al: { picUrl: url } },
      { id: 2, name: '乙', al: { picUrl: url } },
    ])
    assert.equal(got.length, 1)
    assert.equal(got[0].url, url)
  })

  test('file_ 工件在前，无封面丢掉', () => {
    const fileSong = { id: 'file_abc12345', name: '本地', file: { hasCover: true } }
    const ne = { id: 2, name: '网', al: { picUrl: 'https://p1.music.126.net/b.jpg' } }
    const none = { id: 3, name: '空' }
    const got = trackCoverCandidates([fileSong, ne, none])
    assert.equal(got.length, 2)
    assert.equal(got[0].url, songCoverUrl(fileSong))
    assert.equal(got[1].url, songCoverUrl(ne))
  })

  test('最多 12 条，顺序跟曲目数组', () => {
    const tracks = Array.from({ length: 13 }, (_, i) => ({
      id: i + 1,
      name: `曲${i}`,
      al: { picUrl: `https://p1.music.126.net/${i}.jpg` },
    }))
    const got = trackCoverCandidates(tracks)
    assert.equal(got.length, 12)
    assert.deepEqual(got.map(c => c.url), tracks.slice(0, 12).map(t => songCoverUrl(t)))
  })

  test('非白名单封面丢掉', () => {
    const got = trackCoverCandidates([
      { id: 1, name: '外', al: { picUrl: 'https://example.com/a.jpg' } },
    ])
    assert.equal(got.length, 0)
  })
})

describe('playlistDisplayCover', () => {
  const first = 'https://p1.music.126.net/first.jpg'
  const second = 'https://p1.music.126.net/second.jpg'
  const stored = 'https://p1.music.126.net/stored.jpg'

  test('自建单无 coverCustom 取 tracks[0]；第一首换封面结果就变', () => {
    const pl = {
      id: 'local_pl_1',
      coverImgUrl: stored,
      tracks: [
        { id: 1, name: '甲', al: { picUrl: first } },
        { id: 2, name: '乙', al: { picUrl: second } },
      ],
    }
    assert.equal(playlistDisplayCover(pl), first)
    pl.tracks[0] = { id: 1, name: '甲', al: { picUrl: second } }
    assert.equal(playlistDisplayCover(pl), second)
  })

  test('没有曲，或第一首没有封面，是空串，不往后找', () => {
    assert.equal(playlistDisplayCover({
      id: 'local_pl_2', coverImgUrl: stored, tracks: [],
    }), '')
    assert.equal(playlistDisplayCover({
      id: 'local_pl_3',
      coverImgUrl: stored,
      tracks: [{ id: 1, name: '空' }, { id: 2, al: { picUrl: second } }],
    }), '')
  })

  test('coverCustom 为真时用 coverImgUrl，即使第一首不同', () => {
    const pl = {
      id: 'local_pl_4',
      coverCustom: true,
      coverImgUrl: stored,
      tracks: [{ id: 1, al: { picUrl: first } }],
    }
    assert.equal(playlistDisplayCover(pl), stored)
  })

  test('非自建单用自己的 coverImgUrl，不读 tracks[0]', () => {
    const tracks = [{ id: 1, al: { picUrl: first } }]
    assert.equal(playlistDisplayCover({
      id: 'local_pl_yt_PLabc', coverImgUrl: stored, tracks,
    }), stored)
    assert.equal(playlistDisplayCover({
      id: 123, coverImgUrl: stored, tracks,
    }), stored)
    assert.equal(playlistDisplayCover({
      id: 'local_pl_mix_k3j', picUrl: stored, tracks,
    }), stored)
    assert.equal(playlistDisplayCover({ id: 'saved_queue_1', tracks }), '')
  })
})

describe('playlistHasMirrorableTrack', () => {
  test('数字 / yt_ / qq_ / bv_ 为真；file_、空、null 为假', () => {
    assert.equal(playlistHasMirrorableTrack([{ id: 1 }]), true)
    assert.equal(playlistHasMirrorableTrack([{ id: 'yt_dQw4w9WgXcQ' }]), true)
    assert.equal(playlistHasMirrorableTrack([{ id: 'qq_004abc123def' }]), true)
    assert.equal(playlistHasMirrorableTrack([{ id: 'bv_BV1xx411c7mD' }]), true)
    assert.equal(playlistHasMirrorableTrack([{ id: 'file_abc12345' }]), false)
    assert.equal(playlistHasMirrorableTrack([]), false)
    assert.equal(playlistHasMirrorableTrack(null), false)
  })
})
