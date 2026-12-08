import { NULL_FILE_TIMES, type FileTimesAdapter } from './compress'
import { analyzeModeAFile, recoverAItem } from './recovery'
import type { TrimDateRestore } from './trim'
import { DEFAULT_TOOLS, type ToolPaths } from './tools'

export interface ModeADateRestoreOptions {
  tools?: ToolPaths
  fileTimes?: FileTimesAdapter
  /** 与模式 A 一致：内部日期与文件修改时间相同且存在文件名时间戳时，优先用文件名 */
  preferFilenameIfEqual?: boolean
}

/**
 * 裁剪后的拍摄日期恢复（模式 A 的复用，不重写逻辑）：
 * 1. `resolve`：用 `analyzeModeAFile` 读成品内部日期 / 文件名时间戳，得到目标时间；
 * 2. `apply`：用 `recoverAItem` 走原有路径——三层日期齐全时只同步系统时间（0.01 秒），
 *    容器日期缺失时才用 `-c copy` 无损重封装补写，绝不重编码。
 *
 * 一期只把这个适配器接到主进程的 `trim:start`（`restoreDate: true` 才会触发），
 * 界面开关由后续交付物实现。
 */
export function modeADateRestore(options: ModeADateRestoreOptions = {}): TrimDateRestore {
  const tools = options.tools ?? DEFAULT_TOOLS
  const fileTimes = options.fileTimes ?? NULL_FILE_TIMES
  const analyze = (filePath: string) =>
    analyzeModeAFile({
      filePath,
      tools,
      preferFilenameIfEqual: options.preferFilenameIfEqual !== false
    })

  return {
    async resolve(outPath: string): Promise<number | null> {
      const item = await analyze(outPath)
      return item.targetDate
    },
    async apply(outPath: string, dateMs: number): Promise<{ ok: boolean; error: string }> {
      const item = await analyze(outPath)
      // 目标时间以调用方为准（裁剪前已确认过原片日期），其余判断沿用模式 A 的结果
      item.targetDate = dateMs
      item.checked = true
      const result = await recoverAItem(item, { tools, fileTimes })
      return { ok: result.ok, error: result.error }
    },
    async syncSystemTime(
      outPath: string,
      dateMs: number,
      creationMs?: number
    ): Promise<{ ok: boolean; error: string }> {
      // 只对齐文件时间，不动容器：带封面的成品落盘后用它收尾，绝不会触发重封装
      // 不传 creationMs 时保持旧调用形状（两个参数），第三方适配器实现不受影响
      const sync =
        creationMs == null
          ? await fileTimes.syncFileTimes(outPath, dateMs)
          : await fileTimes.syncFileTimes(outPath, dateMs, creationMs)
      return { ok: Boolean(sync.ok), error: sync.ok ? '' : `系统时间同步失败：${sync.error || '未知原因'}` }
    }
  }
}
