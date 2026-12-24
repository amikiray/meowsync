<template>
  <!-- 歌曲列表：songs 视图，落在 sage 纸色画布上（.app-shell[data-view="songs"] → --canvas-sage #abbab9） -->
  <div class="song-list-main flex flex-col h-full min-h-0">
    <!-- 歌单页头：裁切角标封面 + 元信息 + 墨块按钮组，未选歌单时不占位 -->
    <div v-if="selectedPlaylist" class="playlist-hero">
      <div class="playlist-hero-cover-wrap pg-corners">
        <img
          v-if="coverSizeUrl(playlistDisplayCover(selectedPlaylist), 240)"
          :src="httpsCover(coverSizeUrl(playlistDisplayCover(selectedPlaylist), 240))"
          :alt="selectedPlaylist.name"
          class="playlist-hero-cover"
        />
        <div v-else class="playlist-hero-cover playlist-hero-fallback"><PixelIcon name="note" :size="34" /></div>
      </div>
      <div class="playlist-hero-meta">
        <h2 class="playlist-hero-name" data-nosnippet><GlitchText :text="selectedPlaylist.name || ''" /></h2>
        <p class="playlist-hero-sub">
          {{ selectedPlaylist.creator?.nickname || '神秘创建者' }} · {{ selectedPlaylist.trackCount || songs.length }} 首
        </p>
        <!-- 主按钮墨块 / 随机、VIP 过滤同为幽灵键；VIP on 态实墨反白 + ✓ 前缀
             （accent 字色在 sage 画布上仅 ~2.8:1，违 style.css 彩纸禁令）。
             loadingSongs 期 disabled：远端单拉取未落地时点播放会把旧单曲目拍进
             队列却冠新单 playingPlaylistId（queueTitle/历史/刷新恢复全错位） -->
        <div class="playlist-hero-actions">
          <button
            @click="$emit('play-all')"
            class="ink-btn"
            :disabled="loadingSongs"
            title="播放全部"
          ><PixelIcon name="play" :size="18" /> 播放</button>
          <button
            @click="$emit('play-shuffle')"
            class="ink-btn ink-btn--ghost"
            :disabled="loadingSongs"
            title="随机播放"
          ><PixelIcon name="shuffle" :size="15" /> 随机</button>
          <!-- 排序态 VIP 开关虚设（displayRows 绕过滤）——禁用避免假动作。
               可见文案恒「VIP」：状态由 ✓ + aria-pressed + 反白承担，
               title 说动作——旧写法把「显示VIP/隐藏VIP」文案当状态位，
               on 态读起来像「点我隐藏」的动作钮而非已开的开关 -->
          <button
            @click="$emit('toggle-vip-songs')"
            class="ink-btn ink-btn--ghost hero-vip-toggle"
            :aria-pressed="showVipSongs"
            :disabled="reorderMode"
            :title="showVipSongs ? '隐藏VIP歌曲' : '显示VIP歌曲'"
          >
            <PixelIcon v-if="showVipSongs" name="check" :size="13" />
            VIP
          </button>
          <!-- 单向同步：静默重拉远端并合并本地增删（本地单没有远端可拉，隐藏） -->
          <button
            v-if="!isLocalPlaylist"
            @click="$emit('sync-playlist')"
            class="ink-btn ink-btn--ghost"
            :disabled="loadingSongs || reorderMode"
            title="与远端同步曲目：远端增删会生效，本地添加/移除保留"
          ><PixelIcon name="m-loop" :size="14" /> 同步</button>
          <!-- 收藏：预览态远端单（搜索/链接打开未入库）显式入库入口——
               搜索只预览不自动加，用户自主选择（本地单无远端实体，天然在库） -->
          <button
            v-if="!isLocalPlaylist && !playlistInLibrary"
            @click="$emit('collect-playlist')"
            class="ink-btn ink-btn--ghost"
            title="收藏到歌单库（预览单刷新后即丢失）"
          ><PixelIcon name="more" :size="15" /> 收藏歌单</button>
          <!-- 点歌台：搜索网易云/粘 B 站、YouTube 链接向本单追加。single_song_ 壳是单曲
               容器，加第二首会改其语义——保持隐藏（与行级菜单同口径） -->
          <button
            v-if="!isShareShell"
            @click="$emit('add-songs')"
            class="ink-btn ink-btn--ghost"
            :disabled="loadingSongs || reorderMode"
            title="搜索歌曲加入本歌单（支持 B 站/YouTube 链接）"
          ><PixelIcon name="more" :size="15" /> 添加歌曲</button>
          <!-- 下载管理：复用顶栏 ⋯「下载」同视图；当前歌单有队列时深链预选直达 -->
          <button
            @click="$emit('open-downloads')"
            class="ink-btn ink-btn--ghost"
            title="下载队列与任务管理"
          ><PixelIcon name="download" :size="15" /> 下载管理</button>
          <!-- 歌单编辑：已入库的可编辑歌单（自建/外部导入/网易云）页头直达改名与换封面 -->
          <button
            v-if="canEditPlaylist && !reorderMode"
            type="button"
            @click="$emit('edit-playlist', selectedPlaylist.id, $event.currentTarget)"
            class="ink-btn ink-btn--ghost"
            :disabled="loadingSongs"
            title="编辑歌单名称与封面"
          ><PixelIcon name="edit" :size="14" /> 编辑</button>
          <!-- 排序模式入口：本地单重排 tracks 本序，已入库远端单落 trackOrder
               覆盖层；未入库预览单无持久化落点（与 applyTrackEdit 同口径）不出入口 -->
          <button
            v-if="canReorder && !reorderMode"
            ref="sortBtn"
            @click="reorderMode = true"
            class="ink-btn ink-btn--ghost"
            :disabled="loadingSongs"
            title="拖拽或逐行移动调整歌曲顺序"
          ><PixelIcon name="grip" :size="15" /> 排序</button>
          <!-- 歌单内筛选：滑窗列表窗外行不进 DOM——Cmd+F 只能命中已渲段，
               本地过滤是虚拟化的补位。排序态隐藏：displayRows 绕过
               filteredSongs，留着输入框会口径不一致（词还挂着行却不动） -->
          <div v-if="!reorderMode" class="pg-field song-filter">
            <PixelIcon name="search" :size="14" class="song-filter-icon" />
            <input
              ref="filterInputEl"
              v-model="listQuery"
              type="text"
              placeholder="筛选本歌单…"
              aria-label="歌单内筛选"
              class="song-filter-input"
            />
            <button
              v-if="listQuery"
              class="pg-icobtn pg-icobtn--bare pg-icobtn--sm song-filter-clear"
              title="清除筛选"
              aria-label="清除筛选"
              @click="clearListQuery"
            ><PixelIcon name="close" :size="12" /></button>
          </div>
        </div>
      </div>
    </div>

    <!-- 排序模式工具条：归拢一键整理 + 完成收态。常态 hero 键不动 -->
    <div v-if="reorderMode" class="reorder-bar">
      <span class="pg-label pg-label--dim reorder-bar-hint">拖拽行或用行尾 ↑ ↓ 调整顺序</span>
      <button
        class="ink-btn ink-btn--ghost"
        @click="$emit('group-by-artist')"
        title="相同作者的歌曲自动归拢到一起"
      ><PixelIcon name="m-list" :size="14" /> 按歌手归拢</button>
      <button class="ink-btn" @click="exitReorderMode">完成</button>
    </div>

    <div v-if="loadingSongs" class="song-state">
      <div class="pixel-loading" aria-hidden="true"></div>
      <p class="song-state-text">加载歌曲中喵...</p>
    </div>

    <div v-else-if="songs.length === 0" class="song-state">
      <PixelIcon name="note" :size="36" class="song-state-icon" />
      <!-- 空歌单与未选歌单分文案：前者指路「添加歌曲」入口 -->
      <p class="song-state-text">{{ selectedPlaylist ? '歌单还是空的喵~' : '从左侧选择歌单，或在顶部搜索发现新歌单喵~' }}</p>
      <p v-if="selectedPlaylist && !isShareShell" class="song-state-sub">点上方「添加歌曲」搜歌/粘链接进来</p>
    </div>

    <!-- 筛选落空态：songs 非空 + 有词 + 零命中——无分支会渲出空滚动器+「共0首」，
         把「没歌」与「没搜到」混成一团。排序态豁免：displayRows 走全量口径，
         词还被挂着但行要照排（筛选框已隐，不与过滤态并存） -->
    <div v-else-if="!reorderMode && filteredSongs.length === 0 && listQueryTrimmed" class="song-state">
      <PixelIcon name="search" :size="36" class="song-state-icon" />
      <p class="song-state-text">没有匹配「{{ listQueryTrimmed }}」的歌曲</p>
    </div>

    <div v-else ref="rowsEl" class="flex-1 min-h-0 overflow-y-auto song-rows" @dragleave="onRowsDragLeave">
      <!-- 虚拟滚动上沿 spacer：高度=窗外行数×行高，撑起真实 scrollHeight；
           bindAnchor 是窗数学的列表上沿实测锚（本列表第一子元素） -->
      <div v-if="!reorderMode" :ref="bindVAnchor" :style="{ height: vTopPad + 'px' }" aria-hidden="true"></div>
      <!-- 拖拽监听器只在排序态挂载（v-on 对象）：常挂=每行 4 个永不触发的死监听 -->
      <div
        v-for="(song, index) in displayRows"
        :key="displayRowKeys[index]"
        class="song-row"
        :class="{
          'song-row--playing': isCurrent(song),
          'song-row--vip': isVipSong(song),
          'song-row--reorder': reorderMode,
          'song-row--dragging': reorderMode && dragIndex === index,
          'song-row--dragover': reorderMode && dragOverIndex === index && dragIndex !== index,
          'song-row--dragover-above': reorderMode && dragOverIndex === index && dragIndex > index
        }"
        :draggable="reorderMode"
        v-on="reorderMode ? {
          dragstart: (e) => onRowDragStart(index, e),
          dragover: (e) => onRowDragOver(index, e),
          drop: (e) => onRowDrop(index, e),
          dragend: onRowDragEnd,
        } : {}"
      >
        <div
          @click="onRowActivate(song)"
          @keydown.enter="onRowActivate(song)"
          @keydown.space.prevent="onRowActivate(song)"
          class="song-row-main"
          :tabindex="reorderMode ? -1 : 0"
          :role="reorderMode ? undefined : 'button'"
          :aria-label="reorderMode ? undefined : `播放 ${song.name}`"
        >
          <!-- 行首序号：常态两位等宽数字（01/02…），悬停/当前曲换 ▶；排序模式换 grip 把手+位次 -->
          <span class="song-row-index">
            <PixelIcon v-if="reorderMode" name="grip" :size="13" class="song-row-grip" />
            <span class="song-row-index-num">{{ rowNumber(index) }}</span>
            <span v-if="!reorderMode" class="song-row-index-play"><PixelIcon name="play" :size="14" /></span>
          </span>
          <div
            class="song-cover-wrap"
            :class="{ 'playing-animation': isCurrent(song) && isPlaying }"
          >
            <img
              v-if="songThumbUrl(song, 96)"
              :src="httpsCover(songThumbUrl(song, 96))"
              :alt="song.name"
              class="song-cover"
              loading="lazy"
              decoding="async"
              draggable="false"
            />
            <div v-else class="song-cover song-cover--fallback"><PixelIcon name="note" :size="16" /></div>
          </div>
          <div class="song-info">
            <h4 class="song-title">
              <span class="song-title-text">{{ song.name }}</span>
              <span
                v-if="songSourceTag(song)"
                class="pg-chip pg-chip--static song-tag"
                :title="`来源：${songSourceTag(song)}`"
              >{{ songSourceTag(song) }}</span>
              <span v-if="isVipSong(song)" class="pg-chip pg-chip--static song-tag">VIP</span>
              <span
                v-if="serverDownloadedStates[song.id]"
                class="pg-chip pg-chip--static song-tag"
                :title="serverVideoDownloadedStates[song.id] ? '已下载音视频到服务器' : '已下载到服务器'"
                :aria-label="serverVideoDownloadedStates[song.id] ? '已下载音视频到服务器' : '已下载到服务器'"
              ><PixelIcon name="check" :size="11" /></span>
            </h4>
            <p class="song-artist">
              {{ song.ar?.map(artist => artist.name).join(', ') || song.artists?.map(a => a.name).join(', ') }}
            </p>
          </div>
          <!-- YTM 曲目行第四列：专辑名（缺省留空，不挂突兀破折号；窄屏让位） -->
          <div class="song-album">{{ song.al?.name || song.album?.name || '' }}</div>
          <div class="song-duration">{{ formatDuration(song.dt || song.duration) }}</div>
        </div>

        <!-- 行尾 ⋯ 菜单键：悬停/聚焦时露出，触屏常显；排序模式换 ↑↓ 位移键 -->
        <div class="song-actions">
          <template v-if="reorderMode">
            <button
              class="song-move-btn pg-icobtn pg-icobtn--bare pg-icobtn--sm"
              @click.stop="$emit('move-song', { dragRef: song, targetRef: displayRows[index - 1] })"
              :disabled="index === 0"
              title="上移"
              aria-label="上移"
            >↑</button>
            <button
              class="song-move-btn pg-icobtn pg-icobtn--bare pg-icobtn--sm"
              @click.stop="$emit('move-song', { dragRef: song, targetRef: displayRows[index + 1] })"
              :disabled="index === displayRows.length - 1"
              title="下移"
              aria-label="下移"
            >↓</button>
          </template>
          <button
            v-else
            class="song-menu-btn pg-icobtn pg-icobtn--bare pg-icobtn--sm"
            @click.stop="toggleDownloadMenu(song.id, $event)"
            title="更多操作"
            aria-label="更多操作"
            aria-haspopup="menu"
            :aria-expanded="showDownloadMenu === song.id"
          >
            <PixelIcon name="kebab" :size="15" />
          </button>
        </div>
      </div>

      <!-- 虚拟滚动下沿 spacer：撑出窗外余量（排序态渲全量不需要 spacer 对） -->
      <div v-if="!reorderMode" :style="{ height: vBottomPad + 'px' }" aria-hidden="true"></div>

      <!-- YTM 曲目列表全滚动：底部只留计数（分页器拆除）。两级过滤分账：
           「共 n 首」吃筛选前基线（vipVisibleSongs——「筛选出」括弧是命中数，
           主数再写 filteredSongs 会同数双份）；「隐藏 n 首VIP」只算 VIP 谓词
           砍掉的。筛选括弧基线同锚 vipVisibleSongs——比对 songs.length 会让
           VIP 先行收缩时零过滤词也挂出假筛选计数；排序态行量=displayRows -->
      <div class="song-list-footer">
        <span class="pg-label pg-label--dim">
          共 {{ reorderMode ? displayRows.length : vipVisibleSongs.length }} 首<template v-if="!reorderMode && !showVipSongs && songs.length > vipVisibleSongs.length">（隐藏 {{ songs.length - vipVisibleSongs.length }} 首VIP）</template><template v-if="!reorderMode && listQueryTrimmed && filteredSongs.length < vipVisibleSongs.length">（筛选出 {{ filteredSongs.length }} 首）</template>
        </span>
      </div>
    </div>

    <!-- 歌曲 ⋯ 菜单 - Teleport 到 body，容器走全局 .pg-menu（菜单类必须是全局类） -->
    <Teleport to="body">
      <div
        v-if="showDownloadMenu"
        class="download-menu-overlay"
        @click.self="closeDownloadMenu(true)"
      >
        <div
          class="pg-menu"
          role="menu"
          :style="getMenuPosition(showDownloadMenu)"
          @click.stop
          @keydown="cycleMenuItems"
        >
          <div class="pg-menu-head">
            {{ menuSong?.name || '歌曲操作' }}
          </div>

          <!-- 行内 ⋯ 菜单：分四组——播放队列 / 歌曲 / 下载 / 尾组（纠正+危险，
               无头）。组头只在其组有可见项时渲染（估高与 toggleDownloadMenu
               同口径）。菜单项一律 <button>：.pg-menu-item 全局类已含 button
               归一化；原生 Enter/Space 即派发 click——旧 div+tabindex 形态
               的 @keydown.enter/space 全删，留着会双发 -->

          <div class="pg-menu-head">播放队列</div>
          <button type="button" class="pg-menu-item" role="menuitem" @click="playNextFromMenu">
            <PixelIcon name="next" :size="15" /> 下一首播放
          </button>
          <button type="button" class="pg-menu-item" role="menuitem" @click="addToQueueFromMenu">
            <PixelIcon name="more" :size="13" /> 加入队列末尾
          </button>
          <button type="button" class="pg-menu-item" role="menuitem" @click="addToPlaylistFromMenu">
            <PixelIcon name="m-list" :size="13" /> 添加到歌单
          </button>

          <div v-if="menuHasSongGroup" class="pg-menu-head">歌曲</div>
          <!-- 编辑：元数据（名字/艺人/专辑/时长）对所有曲开放；file_ 上传曲
               另可换音频/视频/封面/歌词源文件。分享壳隐藏——壳不持久化，编辑
               写了也没处落 -->
          <button
            v-if="selectedPlaylist && !isShareShell"
            type="button"
            class="pg-menu-item"
            role="menuitem"
            @click="editFromMenu"
          >
            <PixelIcon name="edit" :size="13" /> 编辑歌曲
          </button>
          <!-- file_ 曲没有可分享的源链接（?song= 只收数字 id）——死链不亮 -->
          <button
            v-if="!isFileTrackId(menuSong?.id)"
            type="button"
            class="pg-menu-item"
            role="menuitem"
            @click="shareFromMenu"
          >
            <PixelIcon name="share" :size="13" /> 分享歌曲
          </button>
          <!-- 回源：新页打开曲目在源站的原页面（B站/YouTube/QQ/网易云）。
               分享壳也亮——纯外链跳转无服务端语义 -->
          <button
            v-if="menuSourceUrl"
            type="button"
            class="pg-menu-item"
            role="menuitem"
            @click="openSourceFromMenu"
          >
            <PixelIcon name="external" :size="13" /> {{ menuSourceName }}
          </button>

          <div class="pg-menu-head">下载</div>
          <!-- 获取源文件（浏览器下载）。菜单目标从全量 props.songs 查，不依赖渲染切片 -->
          <button
            type="button"
            class="pg-menu-item"
            role="menuitem"
            @click="downloadSongDirect(menuSong, 320000)"
          >
            <PixelIcon name="download" :size="13" /> {{ isFileTrackId(menuSong?.id) ? '下载文件' : (menuSong?.bilibili || menuSong?.youtube || menuSong?.qq) ? '获取源文件（最优音质）' : '获取源文件 (320k)' }}
          </button>
          <!-- 下载到服务器（未下载面）：single_song_ 分享壳无服务端持久化意义隐藏；
               qq_/bv_/yt_ 除本地歌单（镜像链投影 provider 定位字段进曲目表）外，
               远端数字单视图同样可下——能出现在远端单曲目里即必是 addedTracks
               成员，track 载荷随单曲请求增量补行进 playlist_tracks（链可达）；
               file_ 上传曲资产本就在服务端不收。
               已下载面（danger「删除已下载文件」）落在尾组——危险项集中尾部 -->
          <button
            v-if="!isShareShell && selectedPlaylist && canServerDownload(menuSong) && !serverDownloadedStates[showDownloadMenu]"
            type="button"
            class="pg-menu-item"
            role="menuitem"
            :disabled="Boolean(serverDownloadingStates[showDownloadMenu])"
            @click="toggleServerDownload(menuSong)"
          >
            <template v-if="serverDownloadingStates[showDownloadMenu]"><span class="pixel-loading" aria-hidden="true"></span> 处理中...</template>
            <template v-else><PixelIcon name="download" :size="13" /> 下载到服务器</template>
          </button>
          <!-- 源站视频下载（仅 bv_/yt_ 且确认有浏览器可放视频流的曲目）——
               服务端 ffmpeg 合流出真·最高画质 mp4；已下过音频的任务翻 pending
               只补视频相位 -->
          <button
            v-if="!isShareShell && selectedPlaylist && canServerDownload(menuSong) && canServerVideo(menuSong)"
            type="button"
            class="pg-menu-item"
            role="menuitem"
            :disabled="Boolean(serverDownloadingStates[showDownloadMenu]) || Boolean(serverVideoDownloadedStates[showDownloadMenu])"
            @click="downloadServerVideo(menuSong)"
          >
            <template v-if="serverDownloadingStates[showDownloadMenu]"><span class="pixel-loading" aria-hidden="true"></span> 处理中...</template>
            <template v-else-if="serverVideoDownloadedStates[showDownloadMenu]"><PixelIcon name="check" :size="13" /> 视频已下载</template>
            <template v-else><PixelIcon name="play" :size="13" /> 下载视频到服务器</template>
          </button>

          <!-- 尾组（无头）：外源曲词源纠错——自动匹配判错词（verify 否决）或没配上
               时重打服务端匹配链，命中把新 neteaseId 写回曲对象。分享壳不开放
               （壳对象不持久化——与「编辑歌曲」等 !isShareShell 项同口径） -->
          <button
            v-if="!isShareShell && (menuSong?.youtube || menuSong?.bilibili)"
            type="button"
            class="pg-menu-item"
            role="menuitem"
            @click="rematchLyricFromMenu"
          >
            <PixelIcon name="m-loop" :size="13" /> 重新匹配歌词
          </button>
          <!-- 删除已下载文件：与组3「下载到服务器」同一 toggleServerDownload 动作
               的已下载面——按 serverDownloadedStates 分位渲染，danger 项得以集中
               尾部（在途「处理中…」仍按下载前位置算，位不随中间态跳） -->
          <button
            v-if="!isShareShell && selectedPlaylist && canServerDownload(menuSong) && serverDownloadedStates[showDownloadMenu]"
            type="button"
            class="pg-menu-item pg-menu-item--danger"
            role="menuitem"
            :disabled="Boolean(serverDownloadingStates[showDownloadMenu])"
            @click="toggleServerDownload(menuSong)"
          >
            <template v-if="serverDownloadingStates[showDownloadMenu]"><span class="pixel-loading" aria-hidden="true"></span> 处理中...</template>
            <template v-else><PixelIcon name="warn" :size="13" /> 删除已下载文件</template>
          </button>
          <!-- 从歌单移除：远端曲写墓碑防同步复活，本地追加/本地单曲直接删。
               分享壳（single_song_）隐藏——移除唯一曲只会留个待剪枝的空壳 -->
          <button
            v-if="selectedPlaylist && !isShareShell"
            type="button"
            class="pg-menu-item pg-menu-item--danger"
            role="menuitem"
            @click="removeFromPlaylistFromMenu"
          >
            <PixelIcon name="close" :size="13" /> 从歌单移除
          </button>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.song-list-main {
  /* 竖向 24px（移动端收 12px），横向与 HomeFeed/顶栏搜索框同走 --page-pad-x / --feed-max 帽公式
     （cqw 解析到 .app-main 容器），桌面端左右间距与上方搜索框起点严密对齐且左右对称 */
  padding: 24px max(var(--page-pad-x, 20px), calc((100cqw - var(--feed-max, 1280px)) / 2));
}
@media (max-width: 640.98px) {
  .song-list-main { padding-top: 12px; padding-bottom: 12px; }
}

.song-rows {
  scrollbar-gutter: stable;
  /* 左右负出血 10px + 行内左右 pad 10px：常态序号左缘与时长右缘严密对齐上方封面/搜索框轴，
     悬停与当前曲反白条向外舒展 10px 不挤字 */
  margin-inline: -10px;
  padding-top: 8px;
  /* 列 flex：页脚短内容钉底缘；> * shrink:0 守虚拟垫片高度契约——
     空内容 spacer 的 auto 最小高是 0，不锁会被 flex 压扁滚塌 scrollHeight */
  display: flex;
  flex-direction: column;
}
/* min-width:0 解列 flex item 的 min-content 地板（stretch 交叉轴下 auto 按
   min-content 计）——不松则 .song-artist 等 nowrap 省略链最外端贡献整段
   文本宽，窄视口撑出横滚 */
.song-rows > * { flex-shrink: 0; min-width: 0; }

/* ── 歌单页头：裁切角标封面 + 墨块按钮组 ── */
.playlist-hero {
  display: flex;
  align-items: center;
  gap: 16px;
  padding-bottom: 18px;
  border-bottom: var(--hairline-soft);
  flex-shrink: 0;
}

.playlist-hero-cover-wrap {
  width: 112px;
  height: 112px;
  flex-shrink: 0;
  /* pg-corners 角标外扩 7px，竖向留呼吸位防贴邻；
     横向左缘与歌曲行条带（song-row 盒缘）齐平——角标左标线伸进页内边距属标线正常悬出 */
  margin: 8px 8px 8px 0;
}

.playlist-hero-cover {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border: var(--hairline);
  display: block;
}

.playlist-hero-fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ink-64);
  background: var(--paper);
}

.playlist-hero-meta {
  flex: 1;
  min-width: 0;
}

.playlist-hero-name {
  font-family: var(--font-display);
  font-size: 20px;
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.playlist-hero-sub {
  font-family: var(--font-mono);
  font-weight: 300;
  font-size: 11px;
  letter-spacing: .05em;
  color: var(--ink-64);
  margin-top: 6px;
}

.playlist-hero-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 14px;
  align-items: center;
}

/* VIP 开关 on 态：实墨反白（ghost 的 on = ink-btn 实底观感）+ ✓ 前缀。
   旧 accent-magenta-ink 字色在 sage 画布仅 ~2.8:1，违 style.css 「-ink 深档
   勿上彩纸画布」禁令；缩写词豁免 CTA 小写规则 */
.hero-vip-toggle { text-transform: none; }
.hero-vip-toggle[aria-pressed="true"] {
  background: var(--ink);
  color: var(--paper);
  border-color: var(--ink);
}
/* on 态墨底上 hover 要 on-ink 档粉字——不盖则被 ink-btn--ghost:hover 的
   -ink 深档压回去（深粉字压墨底 ≈1.6:1 隐形）。glitch 的 ghost-hover 还会
   把底刷成 #f3f5f7 并挂灰辉光——亮 teal 字落浅灰底 ≈1.5:1，background
   与 box-shadow 一并钉回：on 态 hover 恒为墨底反白 */
.hero-vip-toggle[aria-pressed="true"]:hover:not(:disabled) {
  color: var(--accent-magenta-on-ink);
  background: var(--ink);
  box-shadow: none;
}

/* 歌单内筛选：hero 键列尾的小字段（topnav-search-field 同族小化版） */
.song-filter {
  width: 200px;
  max-width: 100%;
}
.song-filter-icon {
  margin-left: 10px;
  color: var(--ink-64);
  pointer-events: none;
  flex-shrink: 0;
}
/* 两层类选择器压全局 .pg-field input 的 padding:8px 12px——
   图标已贴左缘，文字距图标再留 12px 太松（topnav 同位 8px） */
.song-filter .song-filter-input { padding-left: 8px; }
.song-filter-clear { margin-right: 6px; }

/* ── 加载 / 空态 ── */
.song-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  /* 与 grid-state/home-state 同规约：64 竖 + 16 横；
     无顶线——hero 底缘已承担分区，无线时孤儿线没有可分隔的对象 */
  padding: 64px 16px;
}

.song-state-icon {
  color: var(--ink-64);
}

.song-state-text {
  font-size: 12px;
  color: var(--ink-86);
}

.song-state-sub {
  font-size: 11px; /* 站内次级信息行档（pl-meta/song-artist/panel-state-sub 同规约） */
  color: var(--ink-64);
}

/* ── 歌曲行：留白节奏（无分隔线）+ 悬停浅墨 + 当前曲墨底反白 ── */
.song-row {
  position: relative;
  /* 全滚动大歌单的渲染摊销：屏外行跳布局/绘制（YTM 虚拟列表的廉价版） */
  content-visibility: auto;
  contain-intrinsic-size: auto 60px;
}

/* VIP 曲弱化：不压整行透明度（.55 让歌名掉到 3.01:1），改降级文字色 + VIP 戳记 */
.song-row--vip .song-title { color: var(--ink-86); }
.song-row--vip .song-artist, .song-row--vip .song-duration,
.song-row--vip .song-row-index { color: var(--ink-64); }

.song-row-main {
  display: grid;
  grid-template-columns: 28px 44px minmax(0, 1.8fr) minmax(0, 1fr) 48px;
  align-items: center;
  column-gap: 14px;
  padding: 8px 10px;
  cursor: pointer;
  transition: background .12s;
}

:root[data-theme="glitch-restoration"] .song-row-main { border-radius: 6px; }
:root[data-theme="glitch-restoration"] .song-cover { border-radius: 4px; }

.song-row:not(.song-row--playing):hover .song-row-main {
  background: var(--ink-06);
}

.song-row--playing .song-row-main {
  background: var(--ink);
}

.song-row--playing .song-row-main:focus-visible {
  outline-color: var(--paper);
}

/* 行首序号：等宽表格式数字左齐封面/搜索框轴线，悬停/当前曲原位切 ▶ */
.song-row-index {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  line-height: 1;
  letter-spacing: .02em;
  color: var(--ink-64);
}

.song-row-index-play {
  display: none;
  color: var(--ink);
}

.song-row:hover .song-row-index-num,
.song-row:focus-within .song-row-index-num,
.song-row--playing .song-row-index-num {
  display: none;
}

.song-row:hover .song-row-index-play,
.song-row:focus-within .song-row-index-play,
.song-row--playing .song-row-index-play {
  display: inline-flex;
  align-items: center;
}

.song-row--playing .song-row-index-play {
  color: var(--paper);
}

.song-cover-wrap {
  position: relative;
  width: 44px;
  height: 44px;
  flex-shrink: 0;
}

.song-cover {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border: var(--hairline);
  display: block;
  background: var(--ink-06);
}

.song-cover--fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ink-64);
  background: var(--paper);
}

.song-row--playing .song-cover {
  border-color: var(--paper);
}

.song-info {
  min-width: 0;
}

.song-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: var(--fs-row, 13px);
  line-height: 1.35;
  font-weight: 500;
  color: var(--ink);
}

.song-title-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 行内小牌（VIP / 已下载勾）：pg-chip 的紧凑变体 */
.song-tag {
  height: 20px;
  padding: 0 7px;
  font-size: 10px;
  flex-shrink: 0;
}

.song-row--playing .song-tag {
  border-color: var(--paper);
  color: var(--paper);
}

.song-artist {
  font-size: 12px;
  line-height: 1.35;
  color: var(--ink-64);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-top: 2px;
}

/* 曲目行第四列：专辑名（与信息列 1.8:1 分栏，≤640 compact 档让位） */
.song-album {
  min-width: 0;
  font-size: 12px;
  color: var(--ink-64);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.song-row--playing .song-album { color: var(--label-grey); }
@media (max-width: 640.98px) {
  .song-rows { margin-inline: -8px; }
  .song-row-main {
    grid-template-columns: 24px 44px minmax(0, 1fr) 44px;
    column-gap: 10px;
    padding: 8px;
  }
  .song-actions { right: 8px; }
  .song-album { display: none; }
}

.song-duration {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  text-align: right;
  color: var(--ink-64);
  transition: opacity .12s;
}

.song-row:hover .song-duration,
.song-row:focus-within .song-duration,
.song-row:has(.song-menu-btn[aria-expanded="true"]) .song-duration { /* 菜单浮空期行已失 hover，时长仍须让位给可见的 ⋯ */
  opacity: 0;
}

/* 当前曲反白：文字/标签全换纸色与标签灰 */
.song-row--playing .song-title,
.song-row--playing .song-duration {
  color: var(--paper);
}

.song-row--playing .song-artist,
.song-row--playing .song-row-index-num {
  color: var(--label-grey);
}

/* 行尾 ⋯ 菜单键：时长常态贴右缘，悬停/聚焦时时长淡出、⋯ 原位替换——
   不再为隐形键预留 44px 死区（YTM 同款 reveal-swap） */
.song-actions {
  position: absolute;
  top: 50%;
  right: 10px;
  transform: translateY(-50%);
  display: flex;
  gap: 2px; /* 同 .pl-actions 惯例——两个 24px 尾键贴死命中区会连成一片 */
}

.song-menu-btn {
  color: var(--ink-64);
  opacity: 0;
  pointer-events: none; /* 隐形时不吃点击——此区已还给时长，点击应放行到行播放 */
  transition: opacity .12s, color .2s;
  /* hover 走全局行尾键统一律（墨字+内陷盒环） */
}

.song-row:hover .song-menu-btn,
.song-row:focus-within .song-menu-btn,
.song-menu-btn:focus-visible,
.song-menu-btn[aria-expanded="true"] { /* 菜单浮空期间触发键保持可见——菜单 teleport 到 body，聚焦菜单项时行会失焦 */
  opacity: 1;
  pointer-events: auto;
}

.song-row--playing .song-menu-btn {
  color: var(--label-grey);
}

/* 触屏无 hover——隐形但可点的 ⋯ 键会误触，常显。
   常显后须给时长让位：右 padding 把时长推到 ⋯ 键左侧，
   否则透明底图标永远压在 "3:45" 上 */
@media (hover: none) {
  .song-row-main { padding-right: 44px; }
  .song-menu-btn {
    opacity: 1;
    pointer-events: auto;
  }
}

/* ── 排序模式：工具条 + 拖拽态 + 行尾位移键 ── */
.reorder-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
  border-bottom: var(--hairline-soft);
  flex-shrink: 0;
}
.reorder-bar-hint { flex: 1; }

/* 整行即把手：主区 grab 光标；激活语义已被 onRowActivate 拦住 */
.song-row--reorder .song-row-main {
  cursor: grab;
  grid-template-columns: 48px 44px minmax(0, 1.8fr) minmax(0, 1fr) 56px;
}
@media (max-width: 640.98px) {
  .song-row--reorder .song-row-main {
    grid-template-columns: 48px 44px minmax(0, 1fr) 56px;
  }
}
.song-row--dragging { opacity: .45; }
/* drop 指示线：目标行底缘 accent 发丝——向下拖落在目标行下方（insert-at-index
   语义即目标位）；向上拖时落点在目标行上方，指示线换顶缘否则指错位 */
.song-row--dragover .song-row-main { box-shadow: inset 0 -2px 0 var(--accent-magenta-on-ink); }
.song-row--dragover-above .song-row-main { box-shadow: inset 0 2px 0 var(--accent-magenta-on-ink); }

/* 排序态行首：grip 把手 + 位次数字并排，悬停不再切 ▶（播放已禁用）；
   48px 列宽容 13 图标 + 4 位等宽数字 */
.song-row--reorder .song-row-index { gap: 4px; }
.song-row--reorder .song-row-index-num,
.song-row--reorder:hover .song-row-index-num,
.song-row--reorder:focus-within .song-row-index-num { display: inline; }
.song-row-grip { color: var(--ink-64); flex-shrink: 0; }

/* 排序态行尾：↑↓ 常显（不走 reveal-swap），时长固隐防叠字 */
.song-row--reorder .song-duration { opacity: 0; }
.song-move-btn {
  opacity: 1;
  pointer-events: auto;
  color: var(--ink-64);
  font-family: var(--font-mono);
  font-size: 12px;
}
.song-move-btn:disabled { opacity: .3; cursor: default; }
/* 当前曲墨底反白：grip/位移键跟随 ⋯键同款 label-grey 对比度 */
.song-row--reorder.song-row--playing .song-row-grip,
.song-row--reorder.song-row--playing .song-move-btn { color: var(--label-grey); }

/* 窄屏 hero 单列化：与 watch 页同向（YTM 歌单头双栏→单列折叠） */
@media (max-width: 640.98px) {
  .playlist-hero {
    flex-direction: column;
    align-items: flex-start;
    gap: 12px;
  }
  .playlist-hero-cover-wrap { width: 88px; height: 88px; margin: 4px; }
}

/* 矮视口（横屏手机 ~360px 高）：固定 hero 连封面~140px 吃掉近半屏——
   封面再收一档给行列表让位 */
@media (max-height: 540px) {
  .playlist-hero-cover-wrap { width: 56px; height: 56px; }
}

/* ── 统计脚 ── */
.song-list-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 12px 0;
  flex-wrap: wrap;
  margin-top: auto; /* 内容不满时吃满自由空间把脚钉底缘；溢出归 0 随流可滚到 */
}

/* ── ⋯ 菜单点击捕手（菜单本体走全局 .pg-menu——teleport 出 scoped 域） ── */
.download-menu-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-overlay);
  background: transparent;
}
</style>

<script>
import { computed, ref, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import { useVirtualList } from '../composables/useVirtualList.js'
import { useServerDownloads } from '../composables/useServerDownloads.js'
import { readScrollMem, writeScrollMem, restoreScrollTop } from '../lib/scroll-mem'
import { httpsCover } from '../lib/url'
import PixelIcon from './PixelIcon.vue'
import GlitchText from './GlitchText.vue'
import { formatDuration } from '../lib/format'
import { isVipSong, visibleSongs, isLocalPlaylistId, isSingleSongShellId, isFileTrackId, songSourceTag, songSourceName, songSourceUrl, songCoverUrl, songThumbUrl, coverSizeUrl } from '../lib/song'
import { isEditablePlaylistId, playlistDisplayCover } from '../lib/playlist-edit.js'
import { serverCaps } from '../lib/caps'
import { shareOrCopy, songShareUrl } from '../lib/share'
import { toast, pixelConfirm } from '../lib/feedback'
import { cycleMenuItems } from '../lib/focus-trap'
import { musicApi } from '../api/music.js'
import { apiErrorMessage } from '../api/http'
import { notifyLyricRematch } from '../composables/usePlayer.js'
import { applyMatchResult } from '../lib/external-songs.js'

export default {
  name: 'SongList',
  components: {
    PixelIcon,
    GlitchText
  },
  props: {
    songs: {
      type: Array,
      default: () => []
    },
    currentSong: {
      type: Object,
      default: null
    },
    isPlaying: {
      type: Boolean,
      default: false
    },
    loadingSongs: {
      type: Boolean,
      default: false
    },
    showVipSongs: {
      type: Boolean,
      default: false
    },
    selectedPlaylist: {
      type: Object,
      default: null
    },
    playlistDownloadsRefreshKey: {
      type: Number,
      default: 0
    },
    // 选中远端单是否已在库——hero「收藏歌单」显隐（本地单恒在库，模板侧已挡）
    playlistInLibrary: {
      type: Boolean,
      default: true
    }
  },
  emits: ['play-song', 'play-all', 'play-shuffle', 'play-next', 'add-to-queue', 'add-to-playlist', 'add-songs', 'edit-song', 'edit-playlist', 'collect-playlist', 'remove-from-playlist', 'sync-playlist', 'toggle-vip-songs', 'move-song', 'open-downloads', 'group-by-artist', 'song-meta-updated'],
  setup(props, { emit }) {
    const showDownloadMenu = ref(null)
    const menuPositions = ref({})
    let menuTriggerBtn = null // 最近开菜单的 ⋯键——菜单 emit 的焦点归还锚（edit-song/add-to-playlist）


    // 歌单内筛选词：滑窗代价补丁——窗外行不进 DOM，Cmd+F 覆盖不了；
    // 词绑歌单语境（切单 watch 里随 selectedPlaylist.id 重置）
    const listQuery = ref('')
    const listQueryTrimmed = computed(() => listQuery.value.trim())
    const filterInputEl = ref(null)
    // 清空钮随 v-if 卸载——不接管时焦点落 body（键盘用户漂移）。须等钮移除
    // 后的下一帧再还焦：卸载前先聚焦 input，卸载照样把焦点丢回 body
    const clearListQuery = () => {
      listQuery.value = ''
      nextTick(() => filterInputEl.value?.focus())
    }
    // 命中域与行内三列可见文本同口径（歌名/艺人/专辑）——搜到的保证看得见。
    // 艺人走 ar||artists、专辑走 al||album 双形（远端单/导入壳字段形态不一）
    const matchListQuery = (song, q) =>
      [song?.name,
        (song?.ar || song?.artists || []).map(a => a?.name).filter(Boolean).join(' '),
        song?.al?.name || song?.album?.name]
        .some(v => v && String(v).toLowerCase().includes(q))

    // 两级过滤：vipVisibleSongs = VIP 开关层（谓词与 App.vue 同一份 lib/song.js），
    // filteredSongs 再叠筛选词层。页脚「隐藏 n 首VIP」吃中间层口径，
    // 不把筛选落差算进 VIP 账
    const vipVisibleSongs = computed(() =>
      visibleSongs(props.songs, props.showVipSongs, serverCaps.value)
    )
    const filteredSongs = computed(() => {
      const q = listQueryTrimmed.value.toLowerCase()
      if (!q) return vipVisibleSongs.value
      return vipVisibleSongs.value.filter(s => matchListQuery(s, q))
    })

    // 真虚拟滚动：滑窗渲染替代前缀窗——DOM 恒定 ~视口量级（前缀窗滚到
    // 底是全量同构，万曲单=万行+万封面 img）。行高 60px 均匀（.song-row-
    // main 8px×2 padding + 44px 封面）→ y=i*60 纯算术可算。复位只认歌单
    // 身份：silent 同步/单曲增删换 songs 引用时不回卷（不踢滚动位置）；
    // showVipSongs 过滤开关同理不回卷（长度 watch 自夹窗）。
    // 已签收代价：窗外行不在 DOM——Ctrl+F/读屏只能覆盖已渲段
    // （虚拟化常态代价；此前缀窗同款限制）
    const rowsEl = ref(null)
    const {
      rows: vRows, startIndex: vStartIndex, topPad: vTopPad, bottomPad: vBottomPad,
      bindAnchor: bindVAnchor,
    } = useVirtualList({
      source: filteredSongs,
      rowHeight: 60,
      scrollRoots: () => [rowsEl.value],
      resetWhen: () => props.selectedPlaylist?.id,
    })

    // 离场滚动记忆：点歌进 watch 即整卸——回来还在原行附近，不塌回顶部。
    // 键绑歌单身份（换内容不还原）；spacer 让全量 scrollHeight 首帧就
    // 真实存在——不再需要 ensureRendered 先物化前缀窗，直接还位
    const scrollMemKey = (id = props.selectedPlaylist?.id) => `songs:${id ?? ''}`
    let cancelScrollRestore = null
    let stopPendingRowsWatch = null
    let unmounted = false
    const scheduleScrollRestore = (id) => {
      cancelScrollRestore?.()
      cancelScrollRestore = null
      stopPendingRowsWatch?.()
      stopPendingRowsWatch = null
      const m = readScrollMem(scrollMemKey(id))
      if (!m) return
      const restore = (el) => nextTick(() => {
        if (!unmounted && el.isConnected && String(props.selectedPlaylist?.id ?? '') === String(id ?? '')) {
          cancelScrollRestore = restoreScrollTop(el, m.top)
        }
      })
      if (rowsEl.value) {
        restore(rowsEl.value)
      } else {
        stopPendingRowsWatch = watch(rowsEl, (el) => {
          if (!el) return
          stopPendingRowsWatch?.()
          stopPendingRowsWatch = null
          restore(el)
        })
      }
    }
    onMounted(() => scheduleScrollRestore(props.selectedPlaylist?.id))
    watch(() => props.selectedPlaylist?.id, (nextId, prevId) => {
      if (prevId != null && rowsEl.value) {
        writeScrollMem(scrollMemKey(prevId), { top: rowsEl.value.scrollTop })
      }
      scheduleScrollRestore(nextId)
    })
    onBeforeUnmount(() => {
      unmounted = true
      cancelScrollRestore?.() // 等待窗内卸载即停轮询
      stopPendingRowsWatch?.()
      stopPendingRowsWatch = null
      writeScrollMem(scrollMemKey(), { top: rowsEl.value?.scrollTop ?? 0 })
    })

    // 菜单打开的目标歌曲：从全量 songs 里查（不依赖渲染切片）
    const menuSong = computed(() =>
      props.songs.find(s => String(s.id) === String(showDownloadMenu.value)) || null
    )

    // 本地内存态歌单：local_pl_/saved_queue_ 经镜像链有服务端下载能力，
    // 同步等远端专属能力仍按本谓词隐藏
    const isLocalPlaylist = computed(() =>
      isLocalPlaylistId(props.selectedPlaylist?.id)
    )
    // 单曲分享壳：本地态但语义是"一张曲的分享容器"——不提供移除/服务器下载入口

    const isShareShell = computed(() =>
      isSingleSongShellId(props.selectedPlaylist?.id)
    )

    // 服务端下载子域（composables/useServerDownloads.js）：状态批量映射 +
    // 行级下载/删除/视频补件 + 轮询生命周期（切单/卸载守卫全内置）
    const {
      serverDownloadedStates, serverVideoDownloadedStates, serverDownloadingStates,
      canServerDownload, canServerVideo,
      downloadSongDirect, toggleServerDownload, downloadServerVideo,
    } = useServerDownloads({
      props, closeDownloadMenu: () => closeDownloadMenu(), isLocalPlaylist, isShareShell,
    })

    // 切换下载菜单显示
    const toggleDownloadMenu = (songId, event) => {
      if (showDownloadMenu.value === songId) {
        closeDownloadMenu()
      } else {
        // 切到另一首歌：旧歌的位置缓存即弃，直接删——否则 map 只增不减
        if (showDownloadMenu.value !== null) {
          delete menuPositions.value[showDownloadMenu.value]
        }
        // 计算菜单位置：下方空间不足时翻到按钮上方；右缘锚定触发键右缘
        //（TopNav ⋯/搜索源菜单同口径）——左锚要估宽（实测项宽 ~172 ≠ min-width
        // 160 ≠ 长项 ~200），估不准就劈开长列或留缝；fixed 右锚天然跟手，
        // .pg-menu max-width:calc(100vw-24px) 兜窄屏左溢
        const button = event.target.closest('button')
        menuTriggerBtn = button // ⋯键本体——菜单项要归还焦点时它是活着的锚
        const rect = button.getBoundingClientRect()
        // 菜单高度按实际项数算：实测 .pg-menu-item ≈39px（含发丝分隔），
        // 曲目名头 ≈40px、分组头（pg-menu-head）≈36px。
        // 固定项=播放队列组3项+获取源文件 4 项；「歌曲」组按件计：可编辑单
        //（已选非分享壳）"编辑歌曲"、可分享（非 file_）"分享歌曲"、有源链"回源"；
        // 服务端下载 toggle 一体两面（下载到服务器/删除已下载文件分位渲染）计 1，
        // 有视频流再多"下载视频到服务器"；尾组：外源曲"重新匹配歌词"
        // +可编辑单"从歌单移除"。组头只在其组有可见项时渲染——估高同口径。
        // 注意 menuSong 此刻还是上一次的值（showDownloadMenu 未赋值）——按 songId 直查
        const targetSong = props.songs.find(s => String(s.id) === String(songId))
        const editablePl = !!(props.selectedPlaylist && !isShareShell.value)
        const serverOk = !isShareShell.value && props.selectedPlaylist && canServerDownload(targetSong)
        const songGroupItems = (editablePl ? 1 : 0)              // 编辑歌曲
          + (!isFileTrackId(targetSong?.id) ? 1 : 0)             // 分享歌曲
          + (songSourceUrl(targetSong) ? 1 : 0)                  // 回源
        const itemCount = 4                                      // 队列3 + 获取源文件
          + songGroupItems
          + (serverOk ? 1 : 0)                                   // 服务端下载 toggle
          + (serverOk && canServerVideo(targetSong) ? 1 : 0)     // 下载视频到服务器
          + ((!isShareShell.value && (targetSong?.youtube || targetSong?.bilibili)) ? 1 : 0) // 重新匹配歌词
          + (editablePl ? 1 : 0)                                 // 从歌单移除
        // 播放队列/下载两组恒非空（队列3项、源文件常驻）→ 组头固定计 2；
        //「歌曲」组头随组内项数起落
        const groupHeads = 2 + (songGroupItems > 0 ? 1 : 0)
        const menuHeight = 40 + groupHeads * 36 + itemCount * 39 + 4
        const vw = window.innerWidth
        const vh = window.innerHeight
        const belowFits = rect.bottom + 4 + menuHeight <= vh
        menuPositions.value[songId] = {
          top: (belowFits ? rect.bottom + 4 : Math.max(8, rect.top - menuHeight - 4)) + 'px',
          right: Math.max(8, vw - rect.right) + 'px'
        }
        showDownloadMenu.value = songId
        // 菜单 teleport 到 body——不主动移焦时键盘 Tab 要翻遍整页才到菜单项；
        // 开菜单即聚焦首项（TopNavigation ⋯ 菜单同口径），Esc 归还见 closeOnEscape
        nextTick(() => document.querySelector('.download-menu-overlay .pg-menu-item')?.focus())
      }
    }

    // 「歌曲」组头只在其组有可见项时渲染——估高（toggleDownloadMenu）同口径
    const menuHasSongGroup = computed(() =>
      !!(props.selectedPlaylist && !isShareShell.value)   // 编辑歌曲
      || !isFileTrackId(menuSong.value?.id)               // 分享歌曲
      || !!menuSourceUrl.value                            // 回源
    )

    // 获取菜单位置（右缘锚定触发键右缘——无 left 键）
    const getMenuPosition = (songId) => {
      return menuPositions.value[songId] || { top: '0px', right: '8px' }
    }

    // 关闭菜单：所有关闭路径收口到这里，顺带清位置缓存（只增不减会泄漏）。
    // restoreFocus=true（Esc/遮罩点击解散）：焦点归还 ⋯触发键——菜单散了焦点
    // 不落 body。菜单项激活路径不传——下一跳（弹窗/动作）自己管焦点。
    // wasOpen 前置闸：menuTriggerBtn 缓存常驻——菜单没开时按 Esc 不许偷焦点
    const closeDownloadMenu = (restoreFocus = false) => {
      const wasOpen = showDownloadMenu.value !== null
      if (wasOpen) {
        delete menuPositions.value[showDownloadMenu.value]
      }
      showDownloadMenu.value = null
      if (restoreFocus && wasOpen && menuTriggerBtn?.isConnected) {
        menuTriggerBtn.focus({ preventScroll: true })
      }
    }

    // ⋯ 菜单操作：下一首播放 / 队尾追加 / 分享——先关菜单再派发给父组件
    const playNextFromMenu = () => {
      const song = menuSong.value
      closeDownloadMenu()
      if (song) emit('play-next', song)
    }

    const addToQueueFromMenu = () => {
      const song = menuSong.value
      closeDownloadMenu()
      if (song) emit('add-to-queue', song)
    }

    // 添加到歌单：emit 给 App 统一弹选择器（歌单库与持久化都在 App 侧）。
    // 第二参带 ⋯触发键——menuitem 在菜单卸载时就死了，关窗焦点要还到 ⋯上
    const addToPlaylistFromMenu = () => {
      const song = menuSong.value
      const trigger = menuTriggerBtn
      closeDownloadMenu()
      if (song) emit('add-to-playlist', song, trigger)
    }

    // 编辑：emit 给 App 开 SongFormDialog（表单态/上传编排在 App 侧）。
    // 第二参带 ⋯触发键——menuitem 在菜单卸载时就死了，关窗焦点要还到 ⋯上
    const editFromMenu = () => {
      const song = menuSong.value
      const trigger = menuTriggerBtn
      closeDownloadMenu()
      if (song) emit('edit-song', song, trigger)
    }

    // 从歌单移除：已下载曲目先二次确认（移除会连带删已下载音视频），未下载曲目一键移除；
    // 确认等待窗内锚定 ownerPlaylistId + unmounted，防止切单后误删新歌单里的同 id 曲目
    const removeFromPlaylistFromMenu = async () => {
      const song = menuSong.value
      const ownerPlaylistId = props.selectedPlaylist?.id
      closeDownloadMenu()
      if (!song) return
      if (serverDownloadedStates.value[song.id]) {
        const mediaDesc = serverVideoDownloadedStates.value[song.id] ? '音视频文件' : '音频文件'
        const ok = await pixelConfirm(
          `确定要从歌单移除「${song.name}」吗？该曲已下载的${mediaDesc}将一并删除。`,
          { confirmText: '移除并删除', danger: true }
        )
        if (!ok || unmounted || String(props.selectedPlaylist?.id) !== String(ownerPlaylistId)) return
      }
      emit('remove-from-playlist', song)
    }

    const shareFromMenu = () => {
      const song = menuSong.value
      closeDownloadMenu()
      if (song) shareSong(song)
    }

    // 重新匹配歌词（外源曲词源纠错）：把错配的 neteaseId 否进 excludeIds
    // 让服务端 /match/retry 换绑重跑（无匹配史则空否决集跑首配）。写回走
    // applyMatchResult 整组重建（name/al/匹配证据随行）而非只换
    // neteaseId——错配烘进 al 的专辑名/封面是持久化元信息残留，光换绑
    // 洗不掉。命中/解绑两路都 emit 'song-meta-updated' 让 App 立即落盘：
    // 改的是库 pl.tracks 元素，等下一次歌单写捎带会丢「关页前最后一次
    // 纠错」（服务端 song_match 行已被 retry 覆写，两端同写才算闭环）。
    // 正播的曲再 notifyLyricRematch 让播放器侧补写引用+热重载词
    const rematchInflight = new Set()
    const rematchLyricFromMenu = async () => {
      const song = menuSong.value
      closeDownloadMenu()
      if (!song || rematchInflight.has(song.id)) return
      rematchInflight.add(song.id)
      const ext = song.youtube || song.bilibili
      const durationMs = song.dt || song.duration
      // 点击时刻的绑定即用户否决对象——先定格再发：RTT 窗内别路（自动
      // 首配兜底等）可能已改写 neteaseId；excludeIds 与否决簿同锚此 id
      const prevId = song.neteaseId
      // /match/retry 最坏 ~55s——关菜单后没有任何反馈会像点了死键，先落
      // in-flight 提示；终态（命中/解绑/失败）由下方 toast 接管
      toast('正在重新匹配歌词…', 'info')
      try {
        const matched = await musicApi.retryMatch({
          trackId: song.id,
          title: ext?.title || song.name || '',
          author: ext?.author || '',
          // provider 块只持久化 author/authorClean，没有 artists 字段
          // （见 external-songs.js）——authorClean 是剥 ' - Topic'/'VEVO'
          // 后的真艺人名，一并喂服务端 sourceInfo.artists 打分器
          artists: [ext?.author, ext?.authorClean].filter(Boolean),
          durationSec: Number.isFinite(durationMs) ? Math.round(durationMs / 1000) : undefined,
          excludeIds: prevId != null ? [prevId] : [],
          // 源媒体发布日（epoch ms）回喂——provider 块持久化的时间证据；
          // 缺席/脏值归 undefined 不进 body（与 usePlayer 两处同口径）；
          // qq 槽位与 bv/yt 同轴（qq 曲也走 /match/retry 纠错链）
          publishedAt: ext?.publishedAt || song.qq?.publishedAt || undefined,
        })
        if (matched?.id) {
          // retryMatch 回包已把同层诊断字段并进 matched 返回（matchedBy/
          // score，见 music.js）——extras 直接喂修复器落 provider 块。
          // 持久化通知不受 unmounted 拦截：/match/retry 可跑数十秒，期间切页仍须落盘
          applyMatchResult(song, matched, { matchedBy: matched.matchedBy, matchScore: matched.score })
          emit('song-meta-updated', song)
          if (!unmounted) toast(`词源已重匹配为《${matched.name || matched.id}》`, 'success')
          notifyLyricRematch(song.id, matched.id, prevId, matched)
        } else {
          // 用户显式否决后的空回包按解绑处理而非「没找到」败象：词源与
          // 派生字段回 provider 态——「这不是」是强信号，留错绑不如没绑
          const hadBinding = prevId != null
          applyMatchResult(song, null)
          emit('song-meta-updated', song)
          if (!unmounted) toast(hadBinding ? '已解除错配，暂无更准的词源' : '没找到更准的匹配', 'info')
          notifyLyricRematch(song.id, null, prevId, null)
        }
      } catch (e) {
        if (!unmounted) toast(`重新匹配失败：${apiErrorMessage(e)}`, 'error')
      } finally {
        rematchInflight.delete(song.id)
      }
    }

    // 回源：menuSong 维度的源站 URL 与来源名（菜单项显隐+文案）
    const menuSourceUrl = computed(() => songSourceUrl(menuSong.value))
    const menuSourceName = computed(() => songSourceName(menuSong.value) || '源站')
    const openSourceFromMenu = () => {
      const url = menuSourceUrl.value
      closeDownloadMenu()
      // noreferrer：不给源站带去本站 Referer（自托管实例域名属于用户资产信息）
      if (url) window.open(url, '_blank', 'noopener,noreferrer')
    }

    // 分享歌曲——链形态（?bili/?yt/?qq/?song + view=watch 直达）统一在 lib/share.js
    const shareSong = async (song) => {
      const artistNames = song.ar?.map(artist => artist.name).join(', ') || song.artists?.map(a => a.name).join(', ') || '未知艺术家'
      const shareUrl = songShareUrl(song)

      const result = await shareOrCopy({
        title: `🎵 ${song.name} - ${artistNames}`,
        text: `来听听这首歌：${song.name} - ${artistNames}`,
        url: shareUrl
      })
      if (result === 'copied') toast('分享链接已复制到剪贴板', 'success')
      else if (result === 'failed') toast('分享失败，请手动复制链接', 'error')
    }


    // fixed 菜单不随滚动移动——滚动/翻页时直接关，避免菜单悬空指错歌；
    // resize 同理（菜单位置点击时算死，视口变了即过期）；Escape 同关
    if (typeof window !== 'undefined') {
      // 捕获阶段滚动监听排除菜单自身滚动：矮视口下 .pg-menu 内部可滚，
      // 滚动菜单项不应把菜单当场关闭
      const closeOnScroll = (e) => {
        if (e?.target instanceof Element && e.target.closest('.pg-menu')) return
        closeDownloadMenu()
      }
      const closeOnResize = () => { closeDownloadMenu() }
      const closeOnEscape = (e) => {
        // App onGlobalKeydown（window、setup 同步注册——先于本监听）已消费的
        // Esc 带 defaultPrevented 戳：confirm/弹窗结算的那发按键不再收第二层
        if (e.key !== 'Escape' || e.defaultPrevented) return
        // 菜单优先：开着菜单时 Esc 归菜单；否则收排序态。
        // 焦点归还仅在焦点仍在菜单/触发键内时进行——用户已 Tab 挪出菜单时
        // 不得强拽回 ⋯键（TopNavigation onMenuKeydown 同闸）
        if (showDownloadMenu.value !== null) {
          const ae = document.activeElement
          closeDownloadMenu(ae === menuTriggerBtn || !!ae?.closest?.('.download-menu-overlay'))
          return
        }
        if (reorderMode.value) exitReorderMode()
      }
      window.addEventListener('scroll', closeOnScroll, true)
      window.addEventListener('resize', closeOnResize)
      window.addEventListener('keydown', closeOnEscape)
      onBeforeUnmount(() => {
        window.removeEventListener('scroll', closeOnScroll, true)
        window.removeEventListener('resize', closeOnResize)
        window.removeEventListener('keydown', closeOnEscape)
      })
    }

    // 歌曲 id 类型混用（数字/字符串）——统一 String 比较，否则当前曲高亮会丢
    const isCurrent = (song) => String(song.id) === String(props.currentSong?.id)

    // ── 排序模式 ──
    // 入口闸：单曲分享壳无歌单语义；未入库预览单无持久化落点（与 applyTrackEdit
    // 同口径——做了也只活到下次选单）。模式内渲全量 props.songs 绕开 VIP 过滤
    // 与渐进窗：隐藏曲被排除会错落 trackOrder 尾部，分页窗外行无法被拖——
    // 全量 DOM 是瞬态编辑态的可签收代价（千曲单偏重但功能正确优先）
    const reorderMode = ref(false)
    const dragIndex = ref(-1)
    const dragOverIndex = ref(-1)
    const canReorder = computed(() =>
      !isShareShell.value
      && (isLocalPlaylist.value || props.playlistInLibrary)
      && props.songs.length > 1
    )
    const canEditPlaylist = computed(() =>
      !!props.selectedPlaylist
      && props.playlistInLibrary
      && isEditablePlaylistId(props.selectedPlaylist.id)
    )
    // displayRows 是行渲染的唯一入口——排序态绕过 filteredSongs/虚拟窗
    // （排序需要全量行在位：隐藏曲被排除会错落 trackOrder 尾部，且拖放
    // 的几何语义是全表；全量 DOM 是排序态的已签收瞬时成本——滑窗与全量
    // 等高，进出排序 scrollTop 原位保持）
    const displayRows = computed(() => reorderMode.value ? props.songs : vRows.value)
    // 行号：排序态 index 即全局序；滑窗态补 startIndex 偏移
    const rowNumber = (i) => String((reorderMode.value ? i : vStartIndex.value + i) + 1).padStart(2, '0')

    // 行键：远端单可合法含重复 trackId——裸 song.id 会撞 :key（duplicate-key
    // 告警）。同 id 第 n 次出现给 `id#n` 行键；键随渲染位走，同 id 的两份
    // 行内容等效，换位时按位复用 DOM 与「同 id 同位」的持久化粒度一致
    const displayRowKeys = computed(() => {
      const seen = new Map()
      return displayRows.value.map(s => {
        const k = String(s?.id)
        const n = seen.get(k) ?? 0
        seen.set(k, n + 1)
        return `${k}#${n}`
      })
    })

    // 焦点归还锚：退出排序态（完成/Esc）把焦点还给入口键——键盘用户不落 body。
    // 入口键在排序态被 v-if 卸载、退出后才重挂载：当下 sortBtn 恒 null（旧代码
    // 因此是死路径），须等重渲一帧再聚焦；canReorder 同帧翻 false 时无锚可还
    const sortBtn = ref(null)

    const exitReorderMode = () => {
      const wasActive = reorderMode.value
      reorderMode.value = false
      dragIndex.value = -1
      dragOverIndex.value = -1
      dragSong = null // 程序化退出无 dragend 兜底，拖中快照一并清
      if (wasActive) {
        nextTick(() => sortBtn.value?.focus({ preventScroll: true }))
      }
    }
    // 切单/曲数塌缩自动收态：滞留排序态会让新单继承错位的 displayRows 口径。
    // 筛选词同锚重置——词绑歌单语境，跨单残留会让新单顶着旧词呈「空列表」假象
    watch(() => props.selectedPlaylist?.id, () => { exitReorderMode(); listQuery.value = '' })
    watch(() => props.songs.length <= 1 && reorderMode.value, (collapsed) => {
      if (collapsed) exitReorderMode()
    })
    // 排序态行点击不播放（拖拽与点击共享同一热区，激活语义让位给位移）
    const onRowActivate = (song) => {
      if (!reorderMode.value) emit('play-song', song)
    }

    // HTML5 DnD：MIME 标记隔外来内容 drop（桌面文件/页内文本），曲对象在
    // dragstart 捕获——emit 带行对象引用而非裸 id：同 id 重复行各自锚定
    // （裸 id findIndex 恒中第一份，拖第二份移的会是第一份）；列表被外部
    // 整体替换时旧引用解析落空=no-op（App 侧 indexOf 锚定再保险）
    const MOVE_MIME = 'application/x-meowsync-track-move'
    let dragSong = null
    const isMoveDrag = (e) => !!e.dataTransfer?.types?.includes(MOVE_MIME)
    const onRowDragStart = (index, e) => {
      if (!reorderMode.value) return
      dragIndex.value = index
      dragSong = props.songs[index] || null
      e.dataTransfer.effectAllowed = 'move'
      // Firefox 无 setData 不启拖拽；MIME 标记即 payload
      try { e.dataTransfer.setData(MOVE_MIME, '1') } catch { /* 个别宿主禁写——ref 侧已锚定 */ }
    }
    const onRowDragOver = (index, e) => {
      if (dragIndex.value < 0 || !isMoveDrag(e)) return
      e.preventDefault() // 必须 prevent 才允许 drop
      e.dataTransfer.dropEffect = 'move'
      dragOverIndex.value = index
    }
    const onRowDrop = (index, e) => {
      e.preventDefault()
      const targetRef = displayRows.value[index]
      if (dragSong && targetRef && dragIndex.value !== index) {
        emit('move-song', { dragRef: dragSong, targetRef })
      }
      onRowDragEnd()
    }
    // dragleave 上容器：离开整个行列表（含飘到 footer/工具条死区）清指示线；
    // 行间迁移的 dragleave 由 relatedTarget 仍在容器内过滤掉
    const onRowsDragLeave = (e) => {
      if (dragIndex.value < 0) return
      if (e.relatedTarget && rowsEl.value?.contains(e.relatedTarget)) return
      dragOverIndex.value = -1
    }
    const onRowDragEnd = () => {
      dragIndex.value = -1
      dragOverIndex.value = -1
      dragSong = null
    }
    // 外部整体换表（静默同步/追加撞库等）清在途拖拽态——下标已错位；
    // 自身位移的写也走这里，无碍（drop 时已显式收尾）。
    // fixed ⋯ 菜单同关：目标行随旧表走，留着是指错歌的悬空菜单
    watch(() => props.songs, () => { onRowDragEnd(); closeDownloadMenu() })

    return {
      filteredSongs,
      vipVisibleSongs,
      listQuery,
      listQueryTrimmed,
      filterInputEl,
      clearListQuery,
      menuHasSongGroup,
      displayRows,
      displayRowKeys,
      rowNumber,
      reorderMode,
      canReorder,
      canEditPlaylist,
      dragIndex,
      dragOverIndex,
      sortBtn,
      exitReorderMode,
      onRowActivate,
      onRowDragStart,
      onRowDragOver,
      onRowDrop,
      onRowDragEnd,
      onRowsDragLeave,
      vTopPad,
      vBottomPad,
      bindVAnchor,
      rowsEl,
      menuSong,
      isLocalPlaylist,
      isShareShell,
      formatDuration,
      isVipSong,
      songSourceTag,
      isCurrent,

      showDownloadMenu,
      serverDownloadedStates,
      serverVideoDownloadedStates,
      serverDownloadingStates,
      toggleDownloadMenu,
      playNextFromMenu,
      addToQueueFromMenu,
      addToPlaylistFromMenu,
      removeFromPlaylistFromMenu,
      shareFromMenu,
      rematchLyricFromMenu,
      menuSourceUrl,
      menuSourceName,
      openSourceFromMenu,
      shareSong,
      downloadSongDirect,
      editFromMenu,
      canServerDownload,
      toggleServerDownload,
      downloadServerVideo,
      canServerVideo,
      getMenuPosition,
      closeDownloadMenu,
      cycleMenuItems,
      httpsCover,
      isFileTrackId,
      songCoverUrl,
      songThumbUrl,
      coverSizeUrl,
      playlistDisplayCover
    }
  }
}
</script>
