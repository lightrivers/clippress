# ClipPress · 轻压影匣

> 给 DJI Action 5 Pro 这类运动相机素材「瘦身 + 分享 + 找回拍摄日期」的本地小工具。
> 全程离线处理，原片只读，不碰云端。

![平台](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-2F4A38)
![Electron](https://img.shields.io/badge/Electron-45-47848F)
![License](https://img.shields.io/badge/license-MITNC--1.0-E7D8BC)

---

## 这是什么

运动相机的原片越来越大：Action 5 Pro 一段 4K 素材动辄几百 MB 到几个 GB，塞进 NAS、传给手机、发微信都很痛苦。用常规工具二次压制，又经常把**拍摄日期**弄丢——相册时间线全乱，再也对不上「哪天在哪拍的」。

ClipPress 用一条本地流水线解决三件事：

1. **素材瘦身**：按场景选三档预设，x265 10bit / 无损直通 / 微信轻量版，一键批量压。
2. **微信分享**：单独产出一份 5 Mbps 以内的 H.264 分享版，朋友圈、群聊不卡。
3. **三层拍摄日期零丢失恢复**：容器层、Apple 元数据层、文件系统层三层同时校验与回写，压制后日期依然精准。

## 1.2.0 · 交互与信息层级重做

- **配置条只留关键信息**：编码、色深、分辨率、帧率、音频五个芯片；五个科普 `?` 收进一个「参数说明」浮层。
- **视频质量成为最重要的设置**：滑块两端标明「更清晰 · 文件更大」/「更省空间 · 更糊」，右侧显示「28 · 推荐」。
- **高级参数按重要度重排**：视频质量 → 编码 → 画面 → 音频 → 输出 → 其他；音频与编码分组不再混在一起。
- **文案换成用户语言**：无损直通、自动恢复、双栏配对（Mimo）、添加文件、实际入点……内部术语只留在悬停提示里。
- **队列卡显示原素材信息**：分辨率、帧率、编码、色深、时长、码率与拍摄日期，右上方直接看「原体积 → 预计成品」。
- **安全提示不再常驻**：默认输出到 `_output` 子目录；只有关闭「禁止覆盖原文件」并真的会覆盖原片时，开始前才逐个列出文件确认。
- **用户输出设置真正持久化**：切换预设、重启、升级都不会再改写你设的子目录、后缀与覆盖保护（修复 `_REC` 被反复加回来的问题）。
- 拍摄日期恢复与无损裁剪页补齐「清空」和单条移除，裁剪读数精简为当前位置 / 入点 / 出点 / 裁剪后时长。

## 三档预设

| 预设 | 编码 | 关键参数 | 典型收益 | 适合场景 |
| --- | --- | --- | --- | --- |
| **日常瘦身** | libx265 10bit | 视频质量 28 · 原帧率 · 原分辨率 · 音频直通 | 体积约省 **62%**，画质几乎无感损失 | Action 5 Pro / Mac 裁剪后的日常片批量瘦身 |
| **风景无损** | 无损直通（copy） | 剥离封面附图与冗余流 · `hvc1` + faststart | **0 画质损失**，约 0.3 秒/条 | 高画质风景片入库群晖前快速清洗，手机端秒开秒拖 |
| **微信分享** | libx264 8bit | 视频质量 23 · 限速 5 Mbps · AAC 128k | 体积约省 **85%** | 另存一份极轻分享版，随时转发朋友圈不卡顿 |

预设只是起点：编码器、视频质量、位深、帧率、分辨率、音频、输出位置都可以在「微调参数」里逐项改，改完可存成自己的预设。

## 显卡编码（AMD AMF / NVIDIA NVENC）

界面顶部的「CPU｜显卡」开关可以在两种编码方式之间切换（选择会记进设置，下次启动保持）：

- **CPU**：libx265 / libx264，画质和体积最好，速度取决于 CPU；
- **显卡**：Windows 上自动使用 AMD AMF（`hevc_amf` / `h264_amf`）或 NVIDIA NVENC（`hevc_nvenc` / `h264_nvenc`），速度通常快好几倍，同画质下体积稍大；
- **无损直通**（风景原片预设）不重新编码，与显卡无关。

| 预设 | CPU 版 | 显卡版（AMD / NVIDIA） |
| --- | --- | --- |
| 日常瘦身 | x265 10bit CRF 28 | H.265 显卡编码，10bit，质量值由显卡参数表换算 |
| 风景无损 | copy | copy（无需编码） |
| 微信分享 | x264 8bit CRF 23 · 5 Mbps | H.264 显卡编码（固定 8bit）· 5 Mbps · AAC 128k |

细节：

- **检测**：启动后主进程用 3 帧 640×360 的极小测试编码，分别验证 HEVC / HEVC 10bit / H.264 是否可用；检测不阻塞窗口显示，结果通过 IPC 通知界面。NVIDIA 与 AMD 同时可用时优先 NVIDIA。macOS 暂不接入显卡编码。
- **质量滑块**：界面仍是同一个 15~36 的 CRF 数字；AMD 不限速时换算成 `-qp_i/-qp_p`，限速时用 `vbr_peak` + 目标码率（实测本机 AMF 只给 `maxrate` 不会真正限速），NVIDIA 换算成 `-cq` + `-rc vbr`。两边数字含义接近但不完全等值。
- **10bit**：H.265 显卡编码可选 10bit（`p010le` / `main10`）；所有 H.264（CPU / 显卡）固定 8bit。HEVC 成品统一打 `hvc1`。
- **失败不降级**：显卡编码失败时会给出带具体编码器名的中文错误（如「显卡编码失败（hevc_amf）：…，可在「微调参数」里改用 CPU 编码」），**不会**自动改用 CPU 重压；显卡解码失败后的软件解码重试仍然保留，两件事互不影响。
- **参数集中管理**：所有显卡参数（质量换算、速度档、10bit、限速、预设推荐值、体积倍率）集中在 [`src/shared/gpu-profiles.ts`](src/shared/gpu-profiles.ts)，已按 2026-12-01 本机 AMD RX 9070 XT 实测校准：AMF QP = CRF + 7、NVENC CQ = CRF + 5，同画质体积约为 x265 的 0.85–1.08 倍，速度约 9 倍。

## 三层拍摄日期零丢失恢复

视频的「拍摄时间」其实藏在三个地方，任何一层丢了，相册时间线就会错：

| 层 | 位置 | 丢失原因 |
| --- | --- | --- |
| **容器层** | MP4/MOV `creation_time` | 二次压制、剪辑导出、ffmpeg 默认不继承 |
| **Apple 层** | `com.apple.quicktime.creationdate` | 非 Apple 工具重写文件时被丢弃 |
| **文件系统层** | 文件创建时间 / 修改时间 | 复制、下载、解压、跨盘移动 |

恢复流程：

1. 扫描**只读原片池**与**成品目录**，按文件名、时长、分辨率自动配对；
2. 逐层比对原片与成品的日期，界面用 `ok / mismatch / missing` 标出每一层状态；
3. 对不上的成品做**无损 remux**（不重新编码，画质零损失）写回容器层与 Apple 层；
4. 同步文件系统时间，最后**原子替换**目标文件。

> 设计原则：宁可报错，也不猜。三层都能对上才算「恢复完成」。

## 无损裁剪（1.1）

- 顶部第三个页签「无损裁剪」：选中列表里一条视频，播放器打开后设入点 `I` / 出点 `O`，点「开始无损裁剪」。
- 切点会**吸附到最近关键帧**（默认「向前吸附」，可切「向后吸附」），最多相差约 1 秒；这是 `-c copy` 无损裁剪，不重新编码，10bit HEVC / `hvc1` / 拍摄日期都保留。
- `←/→` 微调 0.1 秒，`Shift+←/→` 跳到上一个/下一个关键帧；成品默认放在原片同级的 `_裁剪` 目录，命名 `<原名>_裁剪.mp4`，重名自动加序号。
- 裁剪完默认按「自动恢复」补齐拍摄日期（可在界面上关掉）；原片全程只读。
- 不做 smart cut（非关键帧精确切）、波形和缩略图时间轴——需要精确到帧的剪辑请用专业剪辑软件。

## 界面截图

> 以下截图来自本机 Windows 11 实际运行（1060×700 窗口，1.5× 缩放截屏）。

![主界面](docs/screenshot-main.png)

![拍摄日期恢复](docs/screenshot-recovery.png)

![双栏原片配对](docs/screenshot-mode-b.png)

![高级参数抽屉](docs/screenshot-presets.png)

## 下载与安装

### Windows 10 / 11（x64）

从 [Releases](../../releases) 下载：

- `ClipPress-Setup-<版本>-x64.exe` — 向导安装：**可自定义安装目录**，自动创建桌面快捷方式与开始菜单项；
- `ClipPress-<版本>-win.zip` — 免安装版：解压到任意目录，双击 `ClipPress.exe` 即用（启动比旧的单文件便携版快，不需要每次自解压）。

安装包已内置 ffmpeg / ffprobe，**无需另外安装 FFmpeg**。

> **Windows 未签名提示**：本项目未购买代码签名证书，首次运行安装包会弹「Windows 已保护你的电脑」——点「更多信息」→「仍要运行」即可，不是病毒。

### macOS 13+（Apple Silicon / Intel）

- Apple Silicon（M1/M2/M3/M4）：`ClipPress-<版本>-arm64.dmg`
- Intel：`ClipPress-<版本>-x64.dmg`

> [!IMPORTANT]
> **macOS 未签名：首次打开会被 Gatekeeper 拦下**
>
> 本项目暂未购买 Apple 开发者证书，App 只做了 **ad-hoc 签名**、没有公证，所以首次打开会提示「Apple 无法验证此 App 是否包含恶意软件」，这是**正常现象**。
> **macOS 15（Sequoia）起已经不能用「右键 → 打开」绕过**，请用下面两种方式之一：
>
> **方式一（终端一键放行，最省事）**
> ```bash
> xattr -cr /Applications/ClipPress.app
> ```
> 回车后不会输出内容，属正常。命令只是清掉 App 的 quarantine 隔离标记，然后正常双击启动即可。
>
> **方式二（图形界面）**
> 双击一次 App，弹窗点「完成」；再打开 **系统设置 → 隐私与安全性 → 安全性**，在底部点「**仍要打开**」，确认一次。之后双击就能正常启动。
>
> 如果 App 放在别处，把路径换成实际位置，例如：
> ```bash
> xattr -cr ~/Downloads/ClipPress.app
> ```

## 使用流程

1. 把视频文件（或整个文件夹）拖进主界面；
2. 选择三档预设之一，需要时在「微调参数」里改视频质量、编码、画面、音频与输出；
3. 确认输出目录（默认在源文件旁建子目录，不会覆盖原片）；
4. 点「开始批量处理」，可随时停止；
5. 处理完到「拍摄日期恢复」页，查看日期状态，一键恢复。

## 安全红线

处理素材最怕「越压越丢」，所以这里的原则是**只增不减、校验后才落盘**：

- **原片只读**：ClipPress 只读取原片，绝不移动、改名、删除原片；所有产物写到输出目录。
- **临时文件校验**：成品先写成目标目录旁的隐藏临时文件（`.xxx.tmp.mp4`），校验通过才算数：
  - 临时文件必须存在且非空、含有效视频流；
  - 无损重封装（日期恢复）时体积不得小于原文件的 90%（防止重封装异常产出残片）；压制模式则校验有效视频流、编码/位深/hvc1 与零冗余 data 流；
  - 容器层 `creation_time` 与 Apple 拍摄日期必须与目标日期一致。
- **原子替换**：只有校验全部通过，才用 `rename` 原子替换目标文件；任何一步失败都会删除临时文件并报错，绝不留下半成品。
- **本地处理**：不联网、不上传，素材只在你自己的磁盘上流转。

## 源码开发

环境要求：**Node.js 24+**，Windows 或 macOS。

```bash
npm install            # 安装依赖（含 electron / electron-builder）
npm run dev            # 开发模式启动（electron-vite HMR）
npm test               # 单元测试（vitest）
npm run typecheck      # TypeScript 类型检查
```

### 准备内置 FFmpeg

打包前必须先把 ffmpeg / ffprobe 放进 `resources/bin/`，脚本会校验版本与 libx265 10bit 能力：

```bash
# Windows
node scripts/prepare-ffmpeg.mjs --platform win32
# macOS Apple Silicon
node scripts/prepare-ffmpeg.mjs --platform darwin-arm64
# macOS Intel
node scripts/prepare-ffmpeg.mjs --platform darwin-x64

# 等价写法
npm run prepare:ffmpeg
```

### 生成图标

```bash
npm run icons          # = node scripts/generate-icons.mjs
```

纯 Node 实现（不依赖 sharp），生成 `build/icon.svg / icon.png / icon.ico / icon.icns`。

### 打包

```bash
# Windows（在 Windows 上执行）：NSIS 安装包 + zip
npm run dist:win
# → release/<version>/ClipPress-Setup-<version>-x64.exe
# → release/<version>/ClipPress-<version>-win.zip

# macOS（在 macOS 上执行）：按架构分别出 dmg
npm run dist:mac
# → release/<version>/ClipPress-<version>-arm64.dmg
# → release/<version>/ClipPress-<version>-x64.dmg
```

发布走 GitHub Actions：push 一个 `v*` tag（如 `v1.0.0`）即自动测试 → 三平台打包 → 创建 GitHub Release 并上传所有 exe / dmg；也可在 Actions 页面手动 `workflow_dispatch` 只跑打包、产物留在 Artifacts。

## FFmpeg 内置与 GPL 说明

- 安装包通过 electron-builder 的 `extraResources` 把 `resources/bin/` 映射为应用内的 `bin/`，运行时直接从 `process.resourcesPath/bin` 加载，**用户无需自备 FFmpeg**。
- 来源：
  - Windows：优先复制本机 `D:\AIWorkSpace\tools\ffmpeg\bin` 的官方 essentials 构建；本机没有时自动下载 [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds) 的 **win64 GPL 静态包**。
  - macOS：下载 [martin-riedl FFmpeg builds](https://ffmpeg.martin-riedl.de/) 的 arm64 / amd64 静态构建。
- 所有来源在落盘前都会实际运行校验：`ffmpeg -version`、`ffprobe -version`、`ffmpeg -h encoder=libx265` 必须包含 `yuv420p10le`，否则脚本以非 0 退出，绝不把坏二进制打进安装包。
- **GPL 合规**：内置的 ffmpeg 是 GPL 构建（包含 libx265 等 GPL 组件），因此**分发的安装包整体需遵守 GPL 的相应义务**。ClipPress 自身代码以 MITNC-1.0 许可（见 [LICENSE](LICENSE)），仅以独立进程方式调用 ffmpeg，不修改其源码。FFmpeg 源码与构建脚本见上方链接。

## 目录结构

```
clippress/
├─ src/
│  ├─ core/        # 压制、探测、预设、日期恢复等纯逻辑（可单测）
│  ├─ main/        # Electron 主进程、IPC、ffmpeg 定位、文件时间
│  ├─ preload/     # 安全桥接
│  ├─ renderer/    # 界面（HTML/CSS/TS）
│  └─ shared/      # 主/渲染进程共享类型与 API
├─ scripts/
│  ├─ prepare-ffmpeg.mjs   # 下载/复制并校验内置 FFmpeg
│  └─ generate-icons.mjs   # 纯 Node 生成 svg/png/ico/icns
├─ resources/bin/          # 内置 ffmpeg/ffprobe（git 忽略，打包前生成）
├─ build/                  # 图标等打包资源
├─ tests/                  # vitest 单测
└─ electron-builder.yml    # 打包配置
```

---

## English

**ClipPress** is a local, offline Electron app that slims down action-camera footage (DJI Action 5 Pro and friends), makes a WeChat-friendly share copy, and — most importantly — **recovers shooting dates across three metadata layers with zero loss**: the MP4/MOV container `creation_time`, Apple's `com.apple.quicktime.creationdate`, and the filesystem creation/modification times. Every output is validated in a hidden temp file (valid video stream, codec/tag checks, ≥ 90% size guard on lossless remux, dates matching) before an atomic rename replaces the target. Originals are always opened read-only.

Three presets:

| Preset | Codec | Notes |
| --- | --- | --- |
| Daily slim | libx265 10-bit, CRF 28 | ~62% smaller, visually lossless |
| Scenic archive | stream copy | 0 quality loss, strips 720p extras, `hvc1` + faststart |
| WeChat share | libx264 8-bit, CRF 23, max 5 Mbps | ~85% smaller, ready to forward |

### Install

- **Windows 10/11 x64** — `ClipPress-Setup-<version>-x64.exe` (wizard, custom install dir + desktop shortcut) or `ClipPress-<version>-win.zip` (portable: unzip and run `ClipPress.exe`).
- **macOS 13+** — `ClipPress-<version>-arm64.dmg` (Apple Silicon) or `ClipPress-<version>-x64.dmg` (Intel). The app is **unsigned / not notarized**: on first launch, right-click the app → **Open** → **Open** again, or run `xattr -cr /Applications/ClipPress.app` in Terminal.

FFmpeg and ffprobe are bundled — no separate installation needed. The bundled FFmpeg is a **GPL build** (includes libx265); redistributing the installers therefore carries GPL obligations. ClipPress itself is MITNC-1.0-licensed and invokes FFmpeg as a separate process.

### Develop

```bash
npm install
npm run dev
npm test
node scripts/prepare-ffmpeg.mjs --platform win32   # or darwin-arm64 / darwin-x64
npm run dist:win                                   # on Windows
npm run dist:mac                                   # on macOS
```

## License

[MITNC-1.0](LICENSE) © lightrivers

内置 FFmpeg 二进制为 GPL 许可，详见上文「FFmpeg 内置与 GPL 说明」。
