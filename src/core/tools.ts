import type { GpuVendor } from '../shared/types'

export interface ToolPaths {
  ffmpeg: string
  ffprobe: string
  /** 启动时检测到的显卡厂商；未检测/不可用时为空。命令构建据此选择 AMF / NVENC。 */
  gpuVendor?: GpuVendor | null
}

export const DEFAULT_TOOLS: ToolPaths = {
  ffmpeg: 'ffmpeg',
  ffprobe: 'ffprobe'
}
