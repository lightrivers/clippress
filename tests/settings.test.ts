import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, mergeSettings } from '../src/shared/settings'

describe('配置持久化（settings.json）', () => {
  it('缺省文件用出厂默认值；旧版本缺失的新键补默认', () => {
    expect(mergeSettings(null)).toEqual(DEFAULT_SETTINGS)
    const legacy = {
      outputMode: 'custom' as const,
      customDir: 'D:\\out',
      subdir: '_mine',
      suffix: '_MY',
      includeSubdir: false,
      openFolder: false,
      preferFilename: false,
      lastManualDate: '2026-11-24 16:39:11',
      accel: 'gpu' as const
    }
    const merged = mergeSettings(legacy)
    expect(merged.suffix).toBe('_MY')
    expect(merged.protectOriginal).toBe(true)
  })

  it('用户删掉后缀后不会被默认值打回来（空串也是有效值）', () => {
    const saved = mergeSettings({ suffix: '', subdir: '' })
    expect(saved.suffix).toBe('')
    expect(saved.subdir).toBe('')
    // 模拟重启：从磁盘 JSON 读回再合并
    expect(mergeSettings(JSON.parse(JSON.stringify(saved))).suffix).toBe('')
  })

  it('改后缀 → 切预设 → 重启：后缀始终是用户改过的值', () => {
    const settings = mergeSettings(null)
    const changed = mergeSettings({ ...settings, suffix: '_REC_MINE' })
    // 切换预设只会换 CompressParams；输出设置不参与，重启时只做键补齐
    const afterPresetSwitch = mergeSettings({ ...changed })
    const afterRestart = mergeSettings(JSON.parse(JSON.stringify(afterPresetSwitch)))
    expect(afterRestart.suffix).toBe('_REC_MINE')
    expect(afterRestart.subdir).toBe('_output')
  })

  it('关闭覆盖保护会被保留，非法枚举回退默认', () => {
    const saved = mergeSettings({ protectOriginal: false })
    expect(saved.protectOriginal).toBe(false)
    const bad = mergeSettings({
      outputMode: 'wat' as never,
      accel: 'tpu' as never
    })
    expect(bad.outputMode).toBe('source')
    expect(bad.accel).toBe('cpu')
  })
})
