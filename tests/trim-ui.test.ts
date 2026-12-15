import { describe, expect, it } from 'vitest'
import type { TrimSnap } from '../src/shared/types'
import { resolveTrimRange } from '../src/core/trim'
import {
  clampSeconds,
  defaultTrimOutDir,
  formatSpan,
  formatTimecode,
  formatTrimPlaybackError,
  frameStepSeconds,
  joinPath,
  keyframeErrorText,
  keyframeJumpTolerance,
  nearestKeyframe,
  nudgeSeconds,
  previewTrim,
  resolveTrimOutDir,
  snapKeyframe,
  snapLabel,
  snapTrimEnd,
  snapTrimStart,
  stepToKeyframe,
  TRIM_OUT_SUBDIR,
  TRIM_STEP_SEC,
  trimKeyAction,
  trimStartBlocker,
  type TrimGateInput,
  type TrimPreview
} from '../src/shared/trim-ui'

/** 关键帧按 1.001 秒的间隔排，模拟 59.94fps 相机里常见的非整数 GOP。 */
const KFS = [0, 1.001, 2.002, 3.003, 4.004, 5.005, 6.006, 7.007, 8.008, 9.009]
const asKeyframes = (times: readonly number[]) => times.map((timeSec) => ({ timeSec }))

describe('时间码格式化', () => {
  it('不足 1 小时给 MM:SS.d，60 秒向进位', () => {
    expect(formatTimecode(0)).toBe('00:00.0')
    expect(formatTimecode(3.4)).toBe('00:03.4')
    expect(formatTimecode(59.94)).toBe('00:59.9')
    expect(formatTimecode(60)).toBe('01:00.0')
    expect(formatTimecode(83.25)).toBe('01:23.3')
    expect(formatTimecode(603.07)).toBe('10:03.1')
  })

  it('超过 1 小时带小时位', () => {
    expect(formatTimecode(3600)).toBe('1:00:00.0')
    expect(formatTimecode(3661.25)).toBe('1:01:01.3')
    expect(formatTimecode(7384.4)).toBe('2:03:04.4')
  })

  it('负数 / NaN / Infinity 一律按 0 显示，不产出 -1:-1 这种鬼东西', () => {
    expect(formatTimecode(-3)).toBe('00:00.0')
    expect(formatTimecode(Number.NaN)).toBe('00:00.0')
    expect(formatTimecode(Number.POSITIVE_INFINITY)).toBe('00:00.0')
  })

  it('时长的大白话写法', () => {
    expect(formatSpan(3.44)).toBe('3.4 秒')
    expect(formatSpan(0)).toBe('0.0 秒')
    expect(formatSpan(63.4)).toBe('1 分 03.4 秒')
    expect(formatSpan(60)).toBe('1 分 00.0 秒')
    expect(formatSpan(3600)).toBe('1 小时 00 分')
    expect(formatSpan(3723)).toBe('1 小时 02 分 03 秒')
  })
})

describe('输出目录拼接与默认 _裁剪', () => {
  it('Windows / POSIX 路径都能拼，且不会重复分隔符', () => {
    expect(joinPath('D:\\DJI', '_裁剪')).toBe('D:\\DJI\\_裁剪')
    expect(joinPath('D:\\DJI\\', '_裁剪')).toBe('D:\\DJI\\_裁剪')
    expect(joinPath('/mnt/clips', '_裁剪')).toBe('/mnt/clips/_裁剪')
    expect(joinPath('', '_裁剪')).toBe('_裁剪')
  })

  it('默认输出目录是原片同级的 _裁剪', () => {
    expect(TRIM_OUT_SUBDIR).toBe('_裁剪')
    expect(defaultTrimOutDir('D:\\DJI\\DJI_0001.MP4')).toBe('D:\\DJI\\_裁剪')
    expect(defaultTrimOutDir('/Volumes/SD/a.mov')).toBe('/Volumes/SD/_裁剪')
  })

  it('自定义目录优先，空串回落默认', () => {
    expect(resolveTrimOutDir('D:\\DJI\\a.mp4', '')).toBe('D:\\DJI\\_裁剪')
    expect(resolveTrimOutDir('D:\\DJI\\a.mp4', '   ')).toBe('D:\\DJI\\_裁剪')
    expect(resolveTrimOutDir('D:\\DJI\\a.mp4', 'E:\\裁剪输出')).toBe('E:\\裁剪输出')
  })
})

describe('微调与关键帧跳转', () => {
  it('←/→ 每次 0.1 秒，结果不夹带浮点尾巴', () => {
    expect(TRIM_STEP_SEC).toBe(0.1)
    expect(nudgeSeconds(0.2, 0.1, 20)).toBe(0.3)
    expect(nudgeSeconds(0.3, -0.1, 20)).toBe(0.2)
    expect(nudgeSeconds(0.05, -0.1, 20)).toBe(0)
    expect(nudgeSeconds(19.95, 0.1, 20)).toBe(20)
  })

  it('时钟夹取：未知时长只保证非负，已知时长夹到片尾', () => {
    expect(clampSeconds(-5, 20)).toBe(0)
    expect(clampSeconds(25, 20)).toBe(20)
    expect(clampSeconds(25, 0)).toBe(25)
    expect(clampSeconds(Number.NaN, 20)).toBe(0)
  })

  it('跳到上/下一个关键帧，到底返回 null', () => {
    expect(stepToKeyframe(KFS, 2.5, 'next')).toBe(3.003)
    expect(stepToKeyframe(KFS, 2.5, 'prev')).toBe(2.002)
    // 正好站在关键帧上时不要原地跳
    expect(stepToKeyframe(KFS, 3.003, 'next')).toBe(4.004)
    expect(stepToKeyframe(KFS, 3.003, 'prev')).toBe(2.002)
    expect(stepToKeyframe(KFS, 9.5, 'next')).toBeNull()
    expect(stepToKeyframe(KFS, 0, 'prev')).toBeNull()
    expect(stepToKeyframe([], 3, 'next')).toBeNull()
  })

  /**
   * 回归：`<video>.currentTime` 会被吸到帧边界，实测 59.94fps 的 DJI 片在关键帧 8.341667s 上
   * 读回 8.342s（晚 0.00033s）。阈值若取 1e-4，「上一个关键帧」会跳回脚踩的这一帧、看起来没反应。
   */
  it('关键帧跳转容差按帧长算：currentTime 比关键帧晚半帧也不会原地跳', () => {
    const kfs = [0, 4.170833, 8.341667, 12.5125, 16.683333]
    const fps5994 = 60000 / 1001
    const tol = keyframeJumpTolerance(fps5994)
    expect(tol).toBeGreaterThan(0.000333)
    expect(tol).toBeCloseTo(0.0334, 3)
    expect(stepToKeyframe(kfs, 8.342, 'prev', tol)).toBe(4.170833)
    expect(stepToKeyframe(kfs, 8.342, 'next', tol)).toBe(12.5125)
    // 站在最后一个关键帧上继续往后跳 → 到头
    expect(stepToKeyframe(kfs, 16.6835, 'next', tol)).toBeNull()
    // 旧实现（1e-4）在这个数据上会错误地跳回 8.341667 自己
    expect(stepToKeyframe(kfs, 8.342, 'prev', 1e-4)).toBe(8.341667)
  })

  it('容差换算：帧率未知/非法时回落到 0.02 秒，低帧率按 2 帧算', () => {
    expect(keyframeJumpTolerance(0)).toBe(0.02)
    expect(keyframeJumpTolerance(Number.NaN)).toBe(0.02)
    expect(keyframeJumpTolerance(25)).toBe(0.08)
    expect(keyframeJumpTolerance(30)).toBeCloseTo(0.0667, 3)
    expect(keyframeJumpTolerance(50)).toBe(0.04)
    // 高帧率下一帧很短，但阈值有 0.02 秒下限（够覆盖帧边界吸附的误差）
    expect(keyframeJumpTolerance(120)).toBe(0.02)
    expect(keyframeJumpTolerance(240)).toBe(0.02)
  })

  it('吸附方向：prev 取向前最近，next 取向后最近', () => {
    expect(snapKeyframe(KFS, 2.5, 'prev')).toBe(2.002)
    expect(snapKeyframe(KFS, 2.5, 'next')).toBe(3.003)
    expect(snapKeyframe(KFS, 2.002, 'prev')).toBe(2.002)
    expect(snapKeyframe(KFS, 2.002, 'next')).toBe(2.002)
    expect(snapKeyframe(KFS, -1, 'prev')).toBeNull()
    expect(snapKeyframe(KFS, 100, 'next')).toBeNull()
  })
})

describe('拖动手柄：起点 / 终点都吸到最近关键帧', () => {
  it('nearestKeyframe 不限方向；等距时起点取更早、终点取更晚', () => {
    expect(nearestKeyframe(KFS, 2.5)).toBe(2.002)
    expect(nearestKeyframe(KFS, 2.5025, 'early')).toBe(2.002)
    expect(nearestKeyframe(KFS, 2.5025, 'late')).toBe(3.003)
    expect(nearestKeyframe([], 3)).toBeNull()
    expect(nearestKeyframe([0, Number.NaN, 2], 1.2)).toBe(2)
  })

  it('起点：最近关键帧在前后都可以；越界时退到终点前最后一个关键帧', () => {
    expect(snapTrimStart(KFS, 2.4, 8, 20)).toBe(2.002)
    expect(snapTrimStart(KFS, 2.6, 8, 20)).toBe(3.003)
    expect(snapTrimStart([], 4.4, 8, 20)).toBe(4.4)
    expect(snapTrimStart(KFS, 8.5, 8.2, 20)).toBe(8.008)
    // 起点不能越过终点；没有更早的关键帧时退到文件头
    expect(snapTrimStart([], 9, 8, 20)).toBe(0)
  })

  it('终点：吸最近关键帧；拖到片尾保留片尾，避免丢掉最后一个 GOP', () => {
    expect(snapTrimEnd(KFS, 8.4, 2, 20)).toBe(8.008)
    expect(snapTrimEnd(KFS, 8.6, 2, 20)).toBe(9.009)
    expect(snapTrimEnd(KFS, 20, 2, 20)).toBe(20)
    expect(snapTrimEnd([], 20, 2, 20)).toBe(20)
    // 终点必须晚于起点
    expect(snapTrimEnd([0, 1, 2, 3], 1.1, 1.5, 3)).toBe(2)
  })
})

describe('吸附预览（界面实时显示的实际入点 / 时长）', () => {
  it('prev：入点被拉回到前一个关键帧，时长按实际入点算', () => {
    const preview = previewTrim({ startSec: 2.5, endSec: 8, snap: 'prev', keyframes: KFS, durationSec: 20 })
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.startSec).toBe(2.002)
    expect(preview.requestedStartSec).toBe(2.5)
    expect(preview.endSec).toBe(8)
    expect(preview.durationSec).toBeCloseTo(5.998, 6)
    expect(preview.snapped).toBe(true)
    expect(preview.keyframeSec).toBe(2.002)
    expect(preview.shiftSec).toBeCloseTo(-0.498, 3)
  })

  it('next：入点被推到后一个关键帧（会丢掉入点前的画面）', () => {
    const preview = previewTrim({ startSec: 2.5, endSec: 8, snap: 'next', keyframes: KFS, durationSec: 20 })
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.startSec).toBe(3.003)
    expect(preview.durationSec).toBeCloseTo(4.997, 6)
    expect(preview.shiftSec).toBeCloseTo(0.503, 3)
  })

  it('正好落在关键帧上时 snapped 为 false，时长不变', () => {
    const preview = previewTrim({ startSec: 3.003, endSec: 8, snap: 'prev', keyframes: KFS, durationSec: 20 })
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.snapped).toBe(false)
    expect(preview.durationSec).toBeCloseTo(4.997, 6)
  })

  it('出点超出源时长时夹到时长', () => {
    const preview = previewTrim({ startSec: 0, endSec: 99, snap: 'prev', keyframes: KFS, durationSec: 20 })
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.endSec).toBe(20)
    expect(preview.durationSec).toBe(20)
  })

  it('入点没命中关键帧且更早时，回落到文件头 0', () => {
    const preview = previewTrim({
      startSec: 0.4,
      endSec: 8,
      snap: 'prev',
      keyframes: [1.001, 2.002],
      durationSec: 20
    })
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.startSec).toBe(0)
    expect(preview.keyframeSec).toBeNull()
    expect(preview.snapped).toBe(true)
  })

  it('非法区间给出中文原因', () => {
    const cases: Array<[Parameters<typeof previewTrim>[0], string]> = [
      [
        { startSec: Number.NaN, endSec: 8, snap: 'prev', keyframes: KFS, durationSec: 20 },
        '入点/出点必须是数字'
      ],
      [{ startSec: -1, endSec: 8, snap: 'prev', keyframes: KFS, durationSec: 20 }, '入点不能小于 0'],
      [{ startSec: 0, endSec: 0, snap: 'prev', keyframes: KFS, durationSec: 20 }, '出点必须大于 0'],
      [{ startSec: 5, endSec: 4, snap: 'prev', keyframes: KFS, durationSec: 20 }, '出点必须大于入点'],
      [
        { startSec: 9.5, endSec: 20, snap: 'next', keyframes: KFS, durationSec: 20 },
        '入点之后没有可用的关键帧（可能已在最后一个 GOP 内），请改用「向前吸附」'
      ],
      [
        { startSec: 2.5, endSec: 2.9, snap: 'next', keyframes: KFS, durationSec: 20 },
        '吸附后的入点已超过出点，请把出点调后或改用「向前吸附」'
      ]
    ]
    for (const [input, reason] of cases) {
      const preview = previewTrim(input)
      expect(preview.ok).toBe(false)
      if (preview.ok) continue
      expect(preview.reason).toBe(reason)
    }
  })
})

/**
 * 界面预览必须和引擎算得一模一样，否则「界面上显示的时长」和「实际裁出来的时长」会打架。
 * 这里把同一批输入同时喂给 `previewTrim()` 与 `core/trim.ts` 的 `resolveTrimRange()`。
 */
describe('界面预览与引擎 resolveTrimRange 等价', () => {
  const snaps: TrimSnap[] = ['prev', 'next']
  const starts = [-0.5, 0, 0.05, 0.4, 1.001, 1.5, 2.002, 2.5, 3.003, 9.009, 9.5, 12]
  const ends = [0, 2, 4.2, 8, 9.009, 20, 30]
  const durations = [0, 20]

  it('同一输入下两边的入点 / 出点 / 时长 / 吸附标记 / 报错文案完全一致', () => {
    let checked = 0
    for (const snap of snaps) {
      for (const startSec of starts) {
        for (const endSec of ends) {
          for (const durationSec of durations) {
            const ui = previewTrim({ startSec, endSec, snap, keyframes: KFS, durationSec })
            let engine: ReturnType<typeof resolveTrimRange> | null = null
            let engineError = ''
            try {
              engine = resolveTrimRange({
                startSec,
                endSec,
                snap,
                keyframes: asKeyframes(KFS),
                durationSec
              })
            } catch (err) {
              engineError = (err as Error).message
            }
            const context = JSON.stringify({ snap, startSec, endSec, durationSec })
            checked += 1
            if (ui.ok) {
              expect(engineError, context).toBe('')
              expect(engine, context).not.toBeNull()
              const values = engine as ReturnType<typeof resolveTrimRange>
              expect(values.startSec, context).toBe(ui.startSec)
              expect(values.endSec, context).toBe(ui.endSec)
              expect(values.durationSec, context).toBe(ui.durationSec)
              expect(values.snapped, context).toBe(ui.snapped)
              expect(values.keyframeSec, context).toBe(ui.keyframeSec)
            } else {
              expect(ui.reason, context).toBe(engineError)
            }
          }
        }
      }
    }
    expect(checked).toBe(snaps.length * starts.length * ends.length * durations.length)
  })
})

describe('快捷键映射', () => {
  it('I / O 设点，Shift 无关', () => {
    expect(trimKeyAction({ key: 'i' })).toBe('set-in')
    expect(trimKeyAction({ key: 'I' })).toBe('set-in')
    expect(trimKeyAction({ key: 'I', shiftKey: true })).toBe('set-in')
    expect(trimKeyAction({ key: 'o' })).toBe('set-out')
    expect(trimKeyAction({ key: 'O' })).toBe('set-out')
  })

  it('←/→ 微调 0.1 秒，Shift+←/→ 跳关键帧', () => {
    expect(trimKeyAction({ key: 'ArrowLeft' })).toBe('step-back')
    expect(trimKeyAction({ key: 'ArrowRight' })).toBe('step-forward')
    expect(trimKeyAction({ key: 'ArrowLeft', shiftKey: true })).toBe('kf-prev')
    expect(trimKeyAction({ key: 'ArrowRight', shiftKey: true })).toBe('kf-next')
  })

  it(',/。 逐帧微调：一帧 = 1/fps，fps 未知按 30 兜底', () => {
    expect(trimKeyAction({ key: ',' })).toBe('frame-back')
    expect(trimKeyAction({ key: '.' })).toBe('frame-forward')
    // 中文输入法下的全角逗号 / 句号也认
    expect(trimKeyAction({ key: '，' })).toBe('frame-back')
    expect(trimKeyAction({ key: '。' })).toBe('frame-forward')
    expect(trimKeyAction({ key: ',', shiftKey: true })).toBe('frame-back')
    expect(trimKeyAction({ key: '.', shiftKey: true })).toBe('frame-forward')
    expect(trimKeyAction({ key: ',' }, { editable: true })).toBeNull()
    expect(trimKeyAction({ key: '.' }, { editable: true })).toBeNull()
    expect(trimKeyAction({ key: '.', ctrlKey: true })).toBeNull()

    expect(frameStepSeconds(25)).toBeCloseTo(0.04, 6)
    expect(frameStepSeconds(59.94)).toBeCloseTo(1 / 59.94, 6)
    expect(frameStepSeconds(0)).toBeCloseTo(1 / 30, 6)
    expect(frameStepSeconds(Number.NaN)).toBeCloseTo(1 / 30, 6)
    // 一帧步进不会被四舍五入成 0
    expect(frameStepSeconds(1000)).toBeGreaterThan(0)
  })

  it('空格播放/暂停，输入框里不抢键，带修饰键的组合键放过', () => {
    expect(trimKeyAction({ key: ' ' })).toBe('toggle-play')
    expect(trimKeyAction({ key: ' ' }, { editable: true })).toBeNull()
    expect(trimKeyAction({ key: 'i' }, { editable: true })).toBeNull()
    expect(trimKeyAction({ key: 'i', ctrlKey: true })).toBeNull()
    expect(trimKeyAction({ key: 'o', metaKey: true })).toBeNull()
    expect(trimKeyAction({ key: 'ArrowRight', altKey: true })).toBeNull()
    expect(trimKeyAction({ key: 'Enter', ctrlKey: true })).toBeNull()
    expect(trimKeyAction({ key: 'x' })).toBeNull()
  })
})

describe('开始裁剪按钮的禁用原因', () => {
  const okPreview: TrimPreview = {
    ok: true,
    requestedStartSec: 2.5,
    startSec: 2.002,
    endSec: 8,
    durationSec: 5.998,
    snapped: true,
    keyframeSec: 2.002,
    shiftSec: -0.498
  }
  const base: TrimGateInput = {
    ffmpeg: { ready: true, pending: false },
    compressRunning: false,
    recoveryRunning: false,
    estimateRunning: false,
    trimRunning: false,
    hasSelection: true,
    keyframesReady: true,
    preview: okPreview
  }

  it('全部就绪时返回空串（可以开始）', () => {
    expect(trimStartBlocker(base)).toBe('')
  })

  it('ffmpeg 未就绪 / pending 时给出中文提示', () => {
    expect(trimStartBlocker({ ...base, ffmpeg: null })).toBe('正在检测 ffmpeg…')
    expect(trimStartBlocker({ ...base, ffmpeg: { ready: true, pending: true } })).toBe(
      '正在检测 ffmpeg，请稍候再开始'
    )
    expect(trimStartBlocker({ ...base, ffmpeg: { ready: false, pending: false } })).toBe(
      '未检测到可用的 ffmpeg，裁剪已禁用'
    )
  })

  it('压片 / 恢复 / 试压运行中禁用，并说明原因', () => {
    expect(trimStartBlocker({ ...base, compressRunning: true })).toBe(
      '正在批量压制，等这一批结束后再裁剪'
    )
    expect(trimStartBlocker({ ...base, recoveryRunning: true })).toBe(
      '正在恢复拍摄日期，等它结束后再裁剪'
    )
    expect(trimStartBlocker({ ...base, estimateRunning: true })).toBe(
      '正在抽样试压估算体积，等它结束后再裁剪'
    )
  })

  it('裁剪中、没选片、关键帧没读完、区间不合法时禁用', () => {
    expect(trimStartBlocker({ ...base, trimRunning: true })).toBe(
      '正在裁剪，请等这一条结束或先点「停止」'
    )
    expect(trimStartBlocker({ ...base, hasSelection: false })).toBe('先在左侧列表中选中一条视频')
    expect(trimStartBlocker({ ...base, keyframesReady: false })).toBe('正在读取关键帧，请稍候')
    expect(trimStartBlocker({ ...base, preview: { ok: false, reason: '出点必须大于入点' } })).toBe(
      '出点必须大于入点'
    )
  })

  it('关键帧读取失败时把真实原因说出来，而不是永远「正在读取」', () => {
    const blocked = trimStartBlocker({
      ...base,
      keyframesReady: false,
      keyframesError: '关键帧探测失败：moov atom not found'
    })
    // 引擎原因本身已带「关键帧…」前缀，不要再叠一层「读取关键帧失败」
    expect(blocked).toBe('关键帧探测失败：moov atom not found')
    // 有错误时优先显示错误，不再退回「正在读取关键帧」
    expect(blocked).not.toBe('正在读取关键帧，请稍候')
    // 引擎给的是裸原因时补上前缀
    expect(
      trimStartBlocker({ ...base, keyframesReady: false, keyframesError: 'ffprobe 超时' })
    ).toBe('读取关键帧失败：ffprobe 超时')
    expect(keyframeErrorText('')).toBe('')
    expect(keyframeErrorText('   ')).toBe('')
    expect(keyframeErrorText('关键帧探测失败：x')).toBe('关键帧探测失败：x')
    expect(keyframeErrorText('没读到关键帧')).toBe('读取关键帧失败：没读到关键帧')
  })

  it('吸附方向有对应的大白话标签', () => {
    expect(snapLabel('prev')).toContain('向前吸附')
    expect(snapLabel('next')).toContain('向后吸附')
  })

  it('播放器错误诊断按真实原因归因，不再误报 dev 模式或 file:// 拦截', () => {
    const cases = [
      formatTrimPlaybackError({ errorCode: 2 }),
      formatTrimPlaybackError({ errorCode: 3, codec: 'hevc', bitDepth: 10 }),
      formatTrimPlaybackError({ errorCode: 4, codec: 'mpeg2video', errorMessage: 'open failed' }),
      formatTrimPlaybackError({ noVideoTrack: true, codec: 'hevc', bitDepth: 10 }),
      formatTrimPlaybackError({ codec: 'hevc', bitDepth: 10, previewError: '原视频文件不存在' })
    ]
    for (const msg of cases) {
      expect(msg).not.toContain('开发服务器模式')
      expect(msg).not.toContain('file://')
      expect(msg).not.toContain('npm run build')
    }
    expect(cases[1]).toContain('HEVC 10bit')
    expect(cases[4]).toContain('原视频文件不存在')
  })
})
