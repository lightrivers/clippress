export interface HelpEntry {
  title: string
  body: string
  tip?: string
  shortcut?: string
}

export interface PopoverEntry {
  title: string
  points: string[]
}

export const HELP: Record<string, HelpEntry> = {
  dropzone: {
    title: '随时随地拖放导入',
    body: '直接把 SD 卡视频、文件夹或 Mac 修剪后的视频拖进窗口即可。程序会自动过滤无用的 .LRF 手机缓存文件，且绝不修改源文件。',
    shortcut: '快捷键：Ctrl/⌘ + O'
  },
  preset_daily: {
    title: '预设 1：日常记录 · 高压缩',
    body: '针对 Action 5 Pro 35Mbps 原片与 Mac 空格裁剪片。实测体积缩小约 62%（235MB → 88MB），VMAF 88+ 肉眼几乎看不出画质区别。',
    tip: '开启了「防误二压保护」，会自动跳过 Mimo 导出的低码率 H.264 视频。'
  },
  preset_archive: {
    title: '预设 2：风景原片 · 无损整理',
    body: '零重编码，0.3 秒处理一条！专门剥离大疆自带的 720p 封面附图和 djmd/dbgi 冗余数据流，写入 hvc1 与 faststart 让群晖手机端秒开秒拖。',
    tip: '适合你打算原画质留底、不压制直接入库 NAS 的风景片。'
  },
  preset_wechat: {
    title: '预设 3：微信/朋友圈 · 轻量分享',
    body: '转成通用 H.264 8bit 并把峰值码率控制在 5Mbps，55 秒片子约 34MB，同时保持一份在 NAS 分享子目录里随手转发朋友圈。',
    tip: '如果片子太长想压进 25MB 微信直传限制，打开「微调参数」把帧率切为「减半」（50→25fps）。'
  },
  inspector_toggle: {
    title: '高级参数调校抽屉',
    body: '平时无需展开，三档预设已经过实机基准校验。需要微调视频质量、帧率、分辨率、音频或输出位置时再展开。改完参数后，每条视频的预估体积会在后台重新试压计算。',
    shortcut: '快捷键：I'
  },
  output_mode: {
    title: '输出位置与防覆盖',
    body: '默认在原视频旁边新建子目录（如 _output）并加后缀（如 _REC），不会覆盖原片。开启「禁止覆盖原文件」时，万一输出路径和某个原片同名，程序会自动改成「名字 (1)」；关闭后若真的会覆盖原片，开始前会逐个列出文件让你确认。',
    tip: '子目录留空表示输出到原片同一文件夹；只有关闭覆盖保护时才允许。'
  },
  open_output: {
    title: '完成后打开输出文件夹',
    body: '批量任务全部完成后自动弹出文件管理器定位到输出目录，方便你直接把整理好的视频拖进群晖 NAS 或发给朋友。'
  },
  anti_reencode: {
    title: '防误二压保护',
    body: '如果队列里混入了 Mimo 导出片或低于 20Mbps 的 H.264 成品，系统会自动标黄并取消勾选，避免「压完画质糊了体积反而变大」。',
    tip: '如果你确信要压成微信分享版，切换到预设 3 或手动打勾即可。'
  },
  preserve_meta: {
    title: '三层拍摄日期全保留',
    body: '压制时同步写入标准 UTC creation_time、苹果/群晖识别的 +08:00 时区标签，以及 Windows/Mac 系统文件创建时间与修改时间。'
  },
  encoder: {
    title: '编码器选择',
    body: 'H.265 · CPU（libx265）压缩率最高且保留 10bit；H.264 · CPU（libx264）兼容性最强但仅限 8bit；H.265/H.264 · 显卡走 AMD AMF 或 NVIDIA NVENC，速度快约 9 倍、同画质体积基本持平；无损直通完全不重编码，秒完成。'
  },
  gpu_encoder: {
    title: '显卡编码（AMD AMF / NVIDIA NVENC）',
    body: '由显卡芯片完成 H.265 / H.264 编码：本机 AMD 实测比 CPU 快约 9 倍，同画质下体积基本持平（2026-12-01 实测，同画质体积 0.997 倍）。H.264 显卡编码只有 8bit；H.265 显卡编码可以出 10bit（界面上的色深仍照常可选）。微信档的显卡 H.264 与 CPU 互有胜负，特别在意画质时切回 CPU 更稳。'
  },
  accel_switch: {
    title: 'CPU / 显卡 切换',
    body: 'CPU 画质更稳、压得慢，适合归档和慢慢压；显卡快约 9 倍、同画质下体积基本持平，适合先把一整批素材快速瘦身。切换只影响这一批的编码方式，原片始终只读。'
  },
  accel_unavailable: {
    title: '显卡编码暂不可用',
    body: '还没有检测到可用的 AMD AMF 或 NVIDIA NVENC 编码器（可能仍在检测）。现在只能使用 CPU 编码：画质和体积更好，只是速度慢一些。'
  },
  gpu_status: {
    title: '显卡编码状态',
    body: '正在检测显卡编码能力。检测通过 3 帧极小测试编码完成，不会改动任何视频文件。'
  },
  bit_depth: {
    title: '色深 10bit vs 8bit',
    body: '实测 H.265 下 10bit 与 8bit 体积完全打平、速度几乎不慢，但 10bit 能彻底消除日落、晚霞和夜景天空的色彩断层。显卡 H.265 同样可选 10bit；所有 H.264（CPU / 显卡）都固定 8bit。'
  },
  crf: {
    title: '视频质量（15~36）',
    body: '数字越小越清晰、文件越大；数字越大越省空间、画面越糊。Action 5 Pro 日常记录推荐 28（省约 62%）；风景轻压推荐 25~26；不建议超过 30。切到显卡编码后仍是同一个数字，程序内部会换算成显卡编码器的质量参数，所以两边含义接近但不完全等值。'
  },
  maxrate: {
    title: '峰值码率上限',
    body: '用于微信分享或网络传输控体积。建议勾选 5 Mbps；日常压缩保留不勾选，让编码器在复杂场景自由分配码率。'
  },
  fps: {
    title: '帧率 / 分辨率 / 速度',
    body: '帧率：原片 50fps 想再瘦身选「减半」（50→25、60→30，每两帧留一帧，动作依然均匀）；不要从 50fps 选 30fps，会不均匀抽帧、看着卡顿。分辨率：「1080p」「720p」是宽度上限 1920 / 1280，高度按原比例算（4:3 素材选 1080p 输出 1920×1440），本来就更小的视频保持原样、不会放大。速度：medium 画质与耗时最均衡；veryfast / fast 更快但同画质下体积略大；slow 耗时约翻倍、只再省约 3%。'
  },
  speed: {
    title: '编码速度 preset',
    body: 'medium 是画质与耗时最佳甜点。5900X 跑 1080p50 约 40~80fps；选 slow 耗时翻倍但仅省约 3% 体积。'
  },
  mode_a: {
    title: '自动恢复',
    body: '适合 Mac 空格键修剪、Shutter Encoder 剪辑后仅系统日期变成当天的文件。优先读视频内部时间；内部时间正常时 0.01 秒直接同步系统时间，读不到时再用文件名里的日期。'
  },
  mode_b: {
    title: '双栏配对（Mimo）',
    body: '适合 Mimo 跨天导出后内部日期和文件名都不可用的情况。左边放 SD 卡原片（只读），右边放成品，按同名 / 去掉 _D 前缀 / 日期序号自动配对。'
  },
  prefer_filename: {
    title: '文件名里的日期优先',
    body: '很多剪辑软件导出时会顺手把视频内部时间和系统修改时间都改成今天。开启此项后，只要文件名还有 YYYYMMDD_HHMMSS，就优先按文件名找回原拍摄日期。'
  },
  readonly_badge: {
    title: '原片文件夹只读',
    body: '左侧原片文件夹在全流程中只做 ffprobe 只读探测，不会写、改、重命名或删除；右侧成品会先写到临时文件，校验通过后才替换成品。'
  },
  manual_date: {
    title: '手动指定拍摄日期',
    body: '当某条成品既没内部头也没原片时，可直接手动填入记忆中的拍摄时间（如 2026-11-24 16:39:11），一键补齐三层日期。'
  },
  manual_source: {
    title: '手动指定配对原片',
    body: '针对完全重命名的成品或一对多冲突，点击即可从左侧只读原片池里人工指派对应原片，提取最准确的拍摄时间。'
  },
  start_compress: {
    title: '开始批量处理',
    body: '调用 ffmpeg 在后台逐条处理并写入临时文件校验，绝不覆盖原视频。完成后自动同步系统文件创建时间与修改时间。',
    shortcut: '快捷键：Ctrl/⌘ + Enter'
  },
  trim_snap: {
    title: '切点会被吸到最近关键帧，最多差约 1 秒',
    body: '无损裁剪不重新编码，只能在关键帧上「下刀」。所以你设的入点会被吸到最近的关键帧：选「吸附上一个」往前贴（多留一点画面），选「吸附下一个」往后贴（入点前的画面就不要了）。界面上的「吸附后实际入点 / 时长」就是真正会裁出来的结果。',
    tip: '关键帧一般每秒一个，所以切点最多和你想的位置相差约 1 秒；个别机型间隔更长一点，界面按这条片子的真实关键帧算。'
  },
  trim_noloss: {
    title: '这是无损裁剪，不重新编码',
    body: '裁剪只是把原片的视频流、音频流按区间原样搬进一个新文件（流拷贝），画质、色深、帧率、拍摄日期全都不变，几秒钟就能完成，原片自始至终只读不动。',
    tip: '代价就是切点必须落在关键帧上，做不到任意帧的精准剪切。'
  },
  trim_set_in_out: {
    title: '设入点 / 出点',
    body: '把播放头拖到想开始的位置按「设入点」，再拖到想结束的位置按「设出点」。裁剪区间就是这一段：入点会被吸到关键帧，出点不吸附、原样保留。',
    shortcut: '快捷键：I 设入点、O 设出点'
  },
  trim_nudge: {
    title: '0.1 秒微调',
    body: '觉得切点差一点点，用 ←/→ 每次挪 0.1 秒；想按关键帧跳就按 Shift + ←/→，一步跳到上一个 / 下一个关键帧。站在某个关键帧上时不会「原地跳」，会直接去相邻的那个。',
    shortcut: '快捷键：← / → 微调，Shift + ← / → 跳关键帧'
  },
  trim_restore_date: {
    title: '恢复拍摄日期',
    body: '默认勾选：裁完之后按成品自带的内部日期或文件名，把视频时间、苹果时区标签、系统文件时间这三层拍摄日期补齐，导进群晖 Photos 或 Mac 相册时间线不会乱。',
    tip: '原片本来就没有日期时这一步会自动跳过，不影响裁剪成品。'
  },
  trim_outdir: {
    title: '输出目录',
    body: '默认放在原片同级的 _裁剪 文件夹里，文件名加「_裁剪」后缀；重名会自动顺延 _2、_3，绝不覆盖原片或上一次的成品。也可以点「浏览…」换到别的文件夹。'
  },
  trim_start: {
    title: '开始无损裁剪',
    body: '只裁剪选中这一条。ffmpeg 没检测到、正在压片 / 恢复 / 试压时按钮会禁用并说明原因；裁剪过程中也不能开始压片，两边互斥。',
    shortcut: '快捷键：Ctrl/⌘ + Enter'
  }
}

export const POPOVERS: Record<string, PopoverEntry> = {
  param_notes: {
    title: '这五个参数，一句话看懂',
    points: [
      '10bit：H.265 直接保留 10bit，天空、晚霞和夜景的渐变不容易出现色阶断层，体积几乎不变。',
      '25fps / 减半：50fps 想瘦身就选「减半」，每两帧留一帧正好均匀；不要从 50fps 选 30fps，会不均匀抽帧。',
      '防误二压：Mimo 导出的低码率 H.264 成品再压一次会糊，程序会自动标黄并默认不勾选。',
      '三层日期：视频内部时间、苹果/群晖时区标签、系统文件时间三层一起写，导进相册时间线才不会乱。',
      '无损整理：不重新编码，只剥离封面附图和冗余数据流，并让手机端可以快速拖动进度条。'
    ]
  },
  why_10bit: {
    title: '为什么 H.265 直接留 10bit？',
    points: [
      '实测 54.8 秒日落原片：x265 10bit CRF 28 产片 88.30 MB，8bit 产片 88.16 MB，体积几乎完全一样。',
      '8bit 在天空渐变、灯牌光晕或后期轻微拉色时容易出现一道道「色阶断层」，10bit 丝滑过渡且几乎不慢。',
      '群晖 DS923+ 手机端 Synology Photos 原生硬解 HEVC Main 10 (hvc1)，播放无压力。'
    ]
  },
  why_half_fps: {
    title: '为什么 50fps 控体积只选「减半 25fps」，绝不选 30fps？',
    points: [
      '50 ÷ 25 = 整数 2，ffmpeg 可以精准均匀地每隔 1 帧保留 1 帧，画面依然顺滑。',
      '50 强行转 30 不是整数倍，会出现「3 帧取 2 帧」的周期性微抖动，横移镜头明显卡顿。',
      '只有 60fps 原片才考虑降到 30fps。'
    ]
  },
  what_is_3layer_time: {
    title: '什么是拍摄日期「三层全对齐」？',
    points: [
      '第 1 层 · 容器 UTC 头 (creation_time)：标准 MP4/MOV 内部时间戳，Shutter Encoder / 剪辑软件主要看它。',
      '第 2 层 · 苹果/群晖时区标签 (com.apple.quicktime.creationdate)：带 +08:00 时区，群晖 Photos 和 Mac 相册靠它排时间线。',
      '第 3 层 · 文件系统时间 (Windows 创建/修改日期)：资源管理器与 Finder 排序、按日期拷贝靠它。'
    ]
  },
  why_anti_reencode: {
    title: '为什么需要「防误二压保护」？',
    points: [
      'Action 5 Pro 刚导出时码率高达 35 Mbps，压缩空间巨大（可省 62%）。',
      '但 DJI Mimo 剪完导出的视频已经是 ~11 Mbps 的 H.264 成品。如果再套用高压缩预设重编一次，画质会明显发糊，体积却省不了多少。',
      '开启保护后，工具会自动把这类成品标黄并默认不勾选，除非你主动切到「微信 5M 分享」或手动打勾。'
    ]
  },
  what_is_faststart: {
    title: '无损整理到底整理了什么？',
    points: [
      'Action 5 Pro 原片里藏着 1 条 720p MJPEG 封面附图流和 3 条大疆陀螺仪/调试 data 流（djmd/dbgi/tmcd）。',
      '「风景原片 · 无损整理」用 -c copy 0 重编码剥离这几条冗余流（省约 4MB），打上 hvc1 标签让 Apple 生态原生识别，再把索引 moov atom 移到文件头（faststart），NAS 远程拖动进度条秒开。'
    ]
  },
  trim_why_keyframe: {
    title: '为什么切点一定要吸到关键帧？',
    points: [
      '视频的压缩格式里，关键帧（I 帧）是能独立解码的完整画面，中间帧要靠前后帧推算出来。一般每秒一个关键帧。',
      '无损裁剪只是把压缩好的数据包整段复制，不重新编码，所以起点必须落在关键帧上，否则播放器一开头就是花屏。',
      '「吸附上一个」= 切点往前贴，多留一点画面，绝不丢你想保留的内容；「吸附下一个」= 往后贴，入点前的画面就不要了。',
      '界面会实时显示吸附后的实际入点和时长，裁之前就知道结果；最多和你想的位置差约 1 秒。'
    ]
  }
}

export const GUIDE_CARDS = [
  {
    badge: '场景 1 · 日常省心',
    title: 'Mac 空格键裁剪后批量瘦身',
    steps: [
      '用 Mac Finder 空格键删废片、掐头去尾（优先选「替换原件」）',
      '把剪好的 35Mbps 原片拖入「批量压制」',
      '选「预设 1：日常记录 · 高压缩」，点开始压制即可省 62% 空间且保住拍摄日期'
    ]
  },
  {
    badge: '场景 2 · 风景留底',
    title: '高画质不重编码入库群晖 + 随手发微信',
    steps: [
      '想原画质留底：把风景片拖进来选「预设 2：风景原片 · 无损整理」，0.3 秒/条清洗并加 faststart',
      '想发朋友圈：同一批片子再选一次「预设 3：微信轻量分享」，另存一份 5M 小片放分享目录'
    ]
  },
  {
    badge: '场景 3 · 旅途剪辑',
    title: 'DJI Mimo 导出片：直接存 NAS，别二压！',
    steps: [
      'Mimo 导出片已经是 8bit H.264 成品，拖进工具会被自动标黄防止误压',
      '如果跨天导出丢失了拍摄日期：先保留 SD 卡原片，切到「拍摄日期恢复 → 双栏配对（Mimo）」救回日期'
    ]
  },
  {
    badge: '场景 4 · 后期补救',
    title: 'Shutter Encoder 剪完系统日期变今天？',
    steps: [
      'Shutter Encoder 保留了视频内部拍摄时间，只是 Windows/Mac 文件日期变成当天',
      '切到「拍摄日期恢复 → 自动恢复」，扫描后工具会直接同步系统时间，不用重新编码'
    ]
  }
]

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * 显卡检测结果是运行时才知道的（检测到哪些编码器、能否 10bit），
 * 所以状态徽章的 ⓘ 说明用这个入口动态覆盖 HELP 里的同 key 文案。
 */
export function setDynamicHelp(key: string, entry: HelpEntry | null): void {
  if (entry) HELP[key] = entry
  else delete HELP[key]
}

export function initHelpEngine(): { hideTip: () => void; hidePopover: () => void } {
  const tipEl = document.getElementById('rk-global-tooltip') as HTMLDivElement
  const popEl = document.getElementById('rk-global-popover') as HTMLDivElement
  let hideTimer = 0
  let showTimer = 0
  let activeTipTarget: Element | null = null
  let activePopKey: string | null = null

  function positionBox(box: HTMLElement, rect: DOMRect, preferTop: boolean): void {
    box.style.visibility = 'hidden'
    box.classList.add('is-open')
    const bw = box.offsetWidth || 260
    const bh = box.offsetHeight || 90
    const vw = window.innerWidth
    const vh = window.innerHeight
    const pad = 10
    let left = rect.left + rect.width / 2 - bw / 2
    left = Math.max(pad, Math.min(vw - bw - pad, left))
    let top = preferTop ? rect.top - bh - 10 : rect.bottom + 10
    if (preferTop && top < pad) top = rect.bottom + 10
    else if (!preferTop && top + bh > vh - pad) top = Math.max(pad, rect.top - bh - 10)
    box.style.left = `${Math.round(left)}px`
    box.style.top = `${Math.round(top)}px`
    box.style.visibility = 'visible'
  }

  function showTip(el: Element): void {
    const key = el.getAttribute('data-tip') || ''
    const info = HELP[key]
    if (!info) return
    let html = `<div class="rk-tip-title">${escapeHtml(info.title)}</div>`
    html += `<div class="rk-tip-body">${escapeHtml(info.body)}</div>`
    if (info.tip) html += `<div class="rk-tip-extra">${escapeHtml(info.tip)}</div>`
    if (info.shortcut) html += `<div class="rk-tip-shortcut">${escapeHtml(info.shortcut)}</div>`
    tipEl.innerHTML = html
    positionBox(tipEl, el.getBoundingClientRect(), true)
  }

  function hideTip(): void {
    window.clearTimeout(showTimer)
    window.clearTimeout(hideTimer)
    tipEl.classList.remove('is-open')
    activeTipTarget = null
  }

  function showPopover(el: Element): void {
    const key = el.getAttribute('data-popover') || ''
    const data = POPOVERS[key]
    if (!data) return
    if (activePopKey === key && popEl.classList.contains('is-open')) {
      hidePopover()
      return
    }
    activePopKey = key
    const listHtml = data.points.map((pt) => `<li>${escapeHtml(pt)}</li>`).join('')
    popEl.innerHTML =
      `<div class="rk-pop-head"><span>${escapeHtml(data.title)}</span>` +
      '<button type="button" class="rk-pop-close" aria-label="关闭">×</button></div>' +
      `<ul class="rk-pop-list">${listHtml}</ul>`
    popEl.querySelector('.rk-pop-close')?.addEventListener('click', hidePopover)
    positionBox(popEl, el.getBoundingClientRect(), false)
  }

  function hidePopover(): void {
    popEl.classList.remove('is-open')
    activePopKey = null
  }

  document.addEventListener('mouseover', (event) => {
    const target = (event.target as Element | null)?.closest?.('[data-tip]')
    if (!target) return
    if (target === activeTipTarget) return
    activeTipTarget = target
    window.clearTimeout(hideTimer)
    window.clearTimeout(showTimer)
    const delay = target.classList.contains('tip-term') ? 140 : 280
    showTimer = window.setTimeout(() => {
      if (activeTipTarget === target) showTip(target)
    }, delay)
  })

  document.addEventListener('mouseout', (event) => {
    const target = (event.target as Element | null)?.closest?.('[data-tip]')
    if (!target) return
    const related = (event as MouseEvent).relatedTarget as Node | null
    if (related && target.contains(related)) return
    if (target === activeTipTarget) {
      window.clearTimeout(showTimer)
      hideTimer = window.setTimeout(hideTip, 90)
    }
  })

  document.addEventListener('click', (event) => {
    const target = event.target as Node | null
    const element = target instanceof Element ? target : null
    const popBtn = element?.closest?.('[data-popover]')
    if (popBtn) {
      event.stopPropagation()
      hideTip()
      showPopover(popBtn)
      return
    }
    if (popEl.classList.contains('is-open') && target && !popEl.contains(target)) hidePopover()
    if (activeTipTarget) hideTip()
  })

  window.addEventListener('scroll', hideTip, true)
  window.addEventListener('resize', () => {
    hideTip()
    hidePopover()
  })

  return { hideTip, hidePopover }
}
