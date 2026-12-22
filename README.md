# ClipPress · 轻压影匣

> 给 DJI Action 5 Pro 这类运动相机素材「瘦身 + 分享 + 无损裁剪 + 找回拍摄日期」的本地跨平台工具。
> 全程离线处理，原片只读，不碰云端。

![Version](https://img.shields.io/badge/version-1.2.9-5B4BDB)
![平台](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-2F4A38)
![Electron](https://img.shields.io/badge/Electron-45-47848F)
![License](https://img.shields.io/badge/license-MITNC--1.0-E7D8BC)

[**下载安装包 (Releases)**](../../releases) · [快速上手](#使用流程) · [三层日期恢复](#三层拍摄日期零丢失恢复) · [English](#english)

![ClipPress 批量压制主界面](docs/screenshot-main.png)

---

## 这是什么

运动相机的原片越来越大：Action 5 Pro 一段 4K 素材动辄几百 MB 到几个 GB，塞进 NAS、传给手机、发微信都很痛苦。用常规工具二次压制，又经常把**拍摄日期**弄丢——相册时间线全乱，再也对不上「哪天在哪拍的」。

ClipPress 用一条本地流水线解决四件事：

1. **素材瘦身**：三档开箱即用预设（x265 10bit / 无损直通 / 微信轻量版），支持 CPU 与显卡硬件加速（AMD AMF / NVIDIA NVENC）。
2. **微信分享**：单独产出一份 5 Mbps 以内的 H.264 分享版，朋友圈、群聊不卡。
3. **无损裁剪与封面对齐（1.2.9）**：自带播放器与关键帧吸附，`I`/`O` 设点秒裁，支持自定义输出文件名、导出当前帧 JPG/PNG 与原地设封面。
4. **三层拍摄日期零丢失恢复**：容器层、Apple 元数据层、文件系统层三层同时校验与回写，压制与裁剪后时间线依然精准。

---

## 界面与功能一览

### 1. 批量压制与高级参数手账
主界面直接拖拽视频或文件夹，右侧可展开「高级参数手账」微调视频质量（CRF/QP）、编码器（CPU / 显卡）、色深、分辨率、音频与输出目录规则，并保存为个人预设。

![高级参数手账](docs/screenshot-presets.png)

### 2. 无损裁剪与封面导出（v1.2.9）
- **关键帧级极速裁剪**：`I` / `O` 设起终点，`←/→` 微调 0.1 秒，`Shift+←/→` 跳转关键帧；采用 `-c copy` 无损流复制，完整保留 10bit HEVC、`hvc1` 标签与拍摄日期。
- **自定义命名与封面操作**：支持一键填入拍摄日期前缀、导出当前帧为原画质 `JPG/PNG`，以及标记裁剪封面或原地修改原视频封面。
- **默认安全输出**：留空时输出到原片同级 `_裁剪` 子目录，原片全程只读。（如需非关键帧级精密剪辑或音轨混音，请使用专业非线性剪辑软件。）

![无损裁剪界面](docs/screenshot-trim.png)

### 3. 三层拍摄日期零丢失恢复
视频的「拍摄时间」藏在三个位置，任何一层丢失都会导致手机或 NAS 相册时间线错乱：

| 层级 | 元数据位置 | 常见丢失原因 |
| --- | --- | --- |
| **容器层** | MP4/MOV `creation_time` | 二次压制、剪辑导出、FFmpeg 默认不继承 |
| **Apple 层** | `com.apple.quicktime.creationdate` | 非 Apple 工具重封装时被丢弃 |
| **文件系统层** | 文件创建时间 / 修改时间 | 跨盘复制、下载、解压、同步 |

```mermaid
flowchart LR
  S["只读原片池<br/>(文件名 / 元数据 / mtime)"] --> P["自动配对与日期提取"]
  O["待修复成品"] --> P
  P --> C{"三层日期比对<br/>(ok / mismatch / missing)"}
  C -->|"存在偏差或缺失"| R["无损 Remux 写回<br/>(容器层 + Apple 层)"]
  R --> F["同步文件系统时间"]
  F --> V["临时文件校验<br/>(有效流 + ≥90%体积 + 日期一致)"]
  V -->|"全部通过"| A["原子替换目标文件"]
```

提供两种恢复模式：**自动恢复**（直接解析成品内部元数据或文件名时间戳）与**从原片恢复（双栏配对）**（适合 DJI Mimo 等导出后丢光元数据的成品，左选原片、右选成品按规则自动配对写入）。

![拍摄日期自动恢复](docs/screenshot-recovery.png)

![双栏原片配对恢复](docs/screenshot-mode-b.png)

---

## 三档内置预设

| 预设 | 编码 | 关键参数 | 典型收益 | 适合场景 |
| --- | --- | --- | --- | --- |
| **日常记录 · 高压缩** | libx265 10bit | 视频质量 28 · 原帧率 · 原分辨率 · 音频直通 | 体积约省 **62%**，画质几乎无感损失 | Action 5 Pro / Mac 裁剪后的日常片批量瘦身 |
| **风景原片 · 无损整理** | 无损直通（copy） | 剥离封面附图与冗余流 · `hvc1` + faststart | **0 画质损失**，约 0.3 秒/条 | 高画质风景片入库 NAS 前快速清洗，手机端秒开秒拖 |
| **微信/朋友圈 · 轻量分享** | libx264 8bit | 视频质量 23 · 限速 5 Mbps · AAC 128k | 体积约省 **85%** | 另存一份极轻分享版，随时转发朋友圈不卡顿 |

预设只是起点：编码器、视频质量、位深、帧率、分辨率、音频、输出位置都可以在「微调参数」里逐项修改，改完可存成自己的预设。

---

## 显卡编码（AMD AMF / NVIDIA NVENC）

界面顶部的「CPU｜显卡」开关可以在两种编码方式之间切换（选择会自动记住）：

- **CPU**：`libx265` / `libx264`，压缩率与画质最优，速度取决于处理器性能。
- **显卡**：Windows 上自动检测并启用 AMD AMF（`hevc_amf` / `h264_amf`）或 NVIDIA NVENC（`hevc_nvenc` / `h264_nvenc`），速度显著提升（实测本机 AMD RX 9070 XT 约 9 倍速，同画质体积约为 x265 的 0.85–1.08 倍）。
- **无损直通**不重新编码，与 CPU/显卡开关无关；macOS 暂不接入显卡编码。

| 预设 | CPU 版 | 显卡版（AMD / NVIDIA） |
| --- | --- | --- |
| 日常瘦身 | x265 10bit CRF 28 | H.265 显卡编码，10bit，质量值按显卡曲线自动换算 |
| 风景无损 | copy | copy（无需编码） |
| 微信分享 | x264 8bit CRF 23 · 5 Mbps | H.264 显卡编码（固定 8bit）· 5 Mbps · AAC 128k |

- **启动非阻塞探测**：用 3 帧 640×360 极小测试编码分别验证 HEVC / HEVC 10bit / H.264 可用性，NVIDIA 与 AMD 同时存在时优先 NVIDIA。
- **失败不静默降级**：显卡编码失败时会明确提示对应编码器错误，绝不暗中切回 CPU 拖慢整批队列；所有换算表集中管理于 [`src/shared/gpu-profiles.ts`](src/shared/gpu-profiles.ts)。

---

## 下载与安装

### Windows 10 / 11（x64）

从 [Releases](../../releases) 下载：

- `ClipPress-Setup-<版本>-x64.exe` — 向导安装：**可自定义安装目录**，自动创建桌面快捷方式与开始菜单项；
- `ClipPress-<版本>-win.zip` — 免安装版：解压到任意目录，双击 `ClipPress.exe` 即用。

安装包已内置 `ffmpeg` / `ffprobe`，**无需另外安装 FFmpeg**。

> **Windows 未签名提示**：本项目未购买代码签名证书，首次运行安装包如弹出「Windows 已保护你的电脑」，点击「更多信息」→「仍要运行」即可。

### macOS 13+（Apple Silicon / Intel）

- Apple Silicon（M1/M2/M3/M4）：`ClipPress-<版本>-arm64.dmg`
- Intel：`ClipPress-<版本>-x64.dmg`

> [!IMPORTANT]
> **macOS 未签名：首次打开会被 Gatekeeper 拦下**
>
> 本项目暂未购买 Apple 开发者证书，App 仅做 ad-hoc 签名、未公证，首次打开提示「Apple 无法验证此 App 是否包含恶意软件」属正常现象。
> **macOS 15（Sequoia）起不能仅靠「右键 → 打开」绕过**，请使用以下任一方式：
>
> **方式一（终端一键放行，最省事）**
> ```bash
> xattr -cr /Applications/ClipPress.app
> ```
> 若 App 放在下载目录，把路径替换为实际位置（如 `xattr -cr ~/Downloads/ClipPress.app`）。
>
> **方式二（图形界面）**
> 双击一次 App，弹窗点「完成」；随后打开 **系统设置 → 隐私与安全性 → 安全性**，在底部点「**仍要打开**」确认一次即可。

---

## 使用流程

1. 把视频文件（或整个文件夹）拖进「批量压制」界面；
2. 选择三档预设之一，需要时在「高级参数手账」里微调质量、编码、画面、音频与输出规则；
3. 确认输出目录（默认在源文件旁建 `_output` 子目录，**禁止覆盖原文件**默认开启）；
4. 点「开始批量处理」，可随时停止；
5. 如需切出精彩片段，切到「无损裁剪」页设起终点秒裁；如需补齐导出片日期，到「拍摄日期恢复」页一键检查并写回。

---

## 安全红线

处理素材最怕「越压越丢」，ClipPress 遵循**只增不减、校验后才落盘**的原则：

- **原片只读**：ClipPress 只读取原片，绝不移动、改名、删除原片；所有产物写到输出目录。
- **临时文件校验**：成品先写成目标目录旁的隐藏临时文件（`.xxx.tmp.mp4`），全部校验通过才算数：
  - 临时文件必须存在且非空、包含有效视频流；
  - 无损重封装（日期恢复）时体积不得小于原文件的 90%（防止异常截断）；压制模式则校验编码、`hvc1` 标签、位深与零冗余数据流；
  - 容器层 `creation_time` 与 Apple 拍摄日期必须与目标日期一致。
- **原子替换**：只有校验全部通过，才用 `rename` 原子替换目标文件；任何一步失败都会清理临时文件并报错，绝不留下半成品。
- **纯本地运行**：不联网、不上传，素材只在你自己的磁盘上流转。

---

## 源码开发

环境要求：**Node.js 22.12+ / 24+**，Windows 或 macOS。

```bash
npm install            # 安装依赖（含 electron / electron-builder）
npm run dev            # 开发模式启动（electron-vite HMR）
npm test               # 单元测试（vitest）
npm run typecheck      # TypeScript 类型检查
```

### 准备内置 FFmpeg

打包前须先将 `ffmpeg` / `ffprobe` 放进 `resources/bin/`，脚本会实际校验版本与 `libx265` 10bit 支持：

```bash
node scripts/prepare-ffmpeg.mjs --platform win32         # Windows x64
node scripts/prepare-ffmpeg.mjs --platform darwin-arm64  # macOS Apple Silicon
node scripts/prepare-ffmpeg.mjs --platform darwin-x64    # macOS Intel
# 或直接执行：
npm run prepare:ffmpeg
```

### 生成图标与打包

```bash
npm run icons          # 纯 Node 生成 build/icon.{svg,png,ico,icns}
npm run dist:win       # Windows NSIS 安装包 + zip
npm run dist:mac       # macOS arm64 / x64 dmg
```

发布走 GitHub Actions：推送 `v*` tag（如 `v1.2.9`）自动运行测试 → 三平台构建 → 创建 GitHub Release 并上传安装包；也支持在 Actions 页面手动触发 `workflow_dispatch`。

## FFmpeg 内置与 GPL 说明

- 安装包通过 `electron-builder` 的 `extraResources` 将 `resources/bin/` 映射为应用内 `bin/`，运行时直接从 `process.resourcesPath/bin` 加载，**用户无需自备 FFmpeg**。
- 二进制来源：Windows 默认优先复用环境变量或本地预设路径中的官方静态构建，未命中时自动下载 [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds) 的 **win64 GPL 静态包**；macOS 下载 [martin-riedl FFmpeg builds](https://ffmpeg.martin-riedl.de/) 的 arm64 / amd64 静态包。
- **GPL 合规**：内置 FFmpeg 为 GPL 构建（含 `libx265` 等组件），因此**分发的安装包整体须遵守 GPL 相应义务**。ClipPress 自身源码以 MITNC-1.0 许可（见 [LICENSE](LICENSE)），仅以独立进程调用 FFmpeg，不修改其源码。

## 目录结构

```text
clippress/
├─ src/
│  ├─ core/        # 压制、探测、预设、裁剪、三层日期恢复等纯逻辑（可单测）
│  ├─ main/        # Electron 主进程、IPC、ffmpeg 定位、文件系统时间
│  ├─ preload/     # 安全桥接
│  ├─ renderer/    # 界面（HTML / CSS / TS）
│  └─ shared/      # 主/渲染进程共享类型、GPU 参数档与 API
├─ scripts/
│  ├─ prepare-ffmpeg.mjs   # 下载/复制并校验内置 FFmpeg
│  └─ generate-icons.mjs   # 纯 Node 生成多平台应用图标
├─ docs/                   # 界面截图与文档资源
├─ resources/bin/          # 内置 ffmpeg/ffprobe（git 忽略，打包前生成）
├─ build/                  # 图标等打包资源
├─ tests/                  # vitest 单元测试
└─ electron-builder.yml    # 打包配置
```

---

## English

**ClipPress** is an offline, cross-platform Electron desktop app designed for action-camera footage (such as DJI Action 5 Pro). It handles **batch video compression** (CPU x265/x264 or Windows AMD AMF / NVIDIA NVENC hardware encoding), **keyframe-snapped lossless trimming** (with frame export & cover tagging), and **zero-loss shooting date recovery across three metadata layers**:

1. MP4/MOV container `creation_time`
2. Apple `com.apple.quicktime.creationdate`
3. Filesystem creation & modification timestamps

Every output is written to a hidden temp file and verified (valid video stream, codec/10-bit/`hvc1` tag check, ≥ 90% size guard on lossless remux, exact date match) before atomically replacing the target. Source files are always opened read-only.

### Three Built-in Presets

| Preset | Codec | Notes |
| --- | --- | --- |
| Daily slim | libx265 10-bit, CRF 28 (or GPU equiv.) | ~62% smaller, visually lossless |
| Scenic archive | stream copy | 0 quality loss, strips extra data streams, `hvc1` + faststart |
| WeChat share | libx264 8-bit, CRF 23, max 5 Mbps | ~85% smaller, easy to share |

### Install & Develop

- **Windows 10/11 x64**: Download `ClipPress-Setup-<ver>-x64.exe` or portable `ClipPress-<ver>-win.zip` from [Releases](../../releases).
- **macOS 13+**: Download `ClipPress-<ver>-arm64.dmg` (Apple Silicon) or `ClipPress-<ver>-x64.dmg` (Intel). Because builds are ad-hoc signed, run `xattr -cr /Applications/ClipPress.app` (or allow in *System Settings → Privacy & Security*) on first launch.

```bash
npm install
npm run dev
npm test
node scripts/prepare-ffmpeg.mjs --platform win32   # or darwin-arm64 / darwin-x64
npm run dist:win                                   # or dist:mac on macOS
```

## License

[MITNC-1.0](LICENSE) © lightrivers

内置 FFmpeg 二进制为 GPL 许可，详见上文「FFmpeg 内置与 GPL 说明」。
