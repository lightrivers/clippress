import type { AppSettings } from './types'

/**
 * 出厂默认设置。输出相关的键只在这里兜底：用户改过的值必须原样保留，
 * 切换预设、升级版本都不能把它们改回默认（用户点名：删掉的后缀又被打回来）。
 */
export const DEFAULT_SETTINGS: AppSettings = {
  outputMode: 'source',
  customDir: '',
  subdir: '_output',
  suffix: '_REC',
  includeSubdir: true,
  openFolder: true,
  preferFilename: true,
  lastManualDate: '',
  accel: 'cpu',
  protectOriginal: true
}

/** 只补缺失的键，已有值（包括空后缀）一律保留。 */
export function mergeSettings(raw: Partial<AppSettings> | null | undefined): AppSettings {
  const input = raw ?? {}
  return {
    ...DEFAULT_SETTINGS,
    ...input,
    outputMode: input.outputMode === 'custom' ? 'custom' : 'source',
    customDir: typeof input.customDir === 'string' ? input.customDir : DEFAULT_SETTINGS.customDir,
    // 子目录允许为空（表示输出到原片同一文件夹），所以不能用 `||` 回退
    subdir: input.subdir == null ? DEFAULT_SETTINGS.subdir : String(input.subdir),
    suffix: input.suffix == null ? DEFAULT_SETTINGS.suffix : String(input.suffix),
    includeSubdir: input.includeSubdir !== false,
    openFolder: input.openFolder !== false,
    preferFilename: input.preferFilename !== false,
    lastManualDate:
      typeof input.lastManualDate === 'string' ? input.lastManualDate : DEFAULT_SETTINGS.lastManualDate,
    accel: input.accel === 'gpu' ? 'gpu' : 'cpu',
    protectOriginal: input.protectOriginal !== false
  }
}
