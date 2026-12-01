import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import type { AppSettings, Preset } from '../shared/types'
import {
  clonePresets,
  loadPresetsFromFile,
  savePresetsToFile
} from '../core/presets'

export const DEFAULT_SETTINGS: AppSettings = {
  outputMode: 'source',
  customDir: '',
  subdir: '_output',
  suffix: '_REC',
  includeSubdir: true,
  openFolder: true,
  preferFilename: true,
  lastManualDate: '',
  accel: 'cpu'
}

function userDataFile(name: string): string {
  return path.join(app.getPath('userData'), name)
}

export class Store {
  private presets: Preset[]
  private settings: AppSettings
  private settingsPath: string
  private presetsPath: string

  constructor() {
    this.presetsPath = userDataFile('presets.json')
    this.settingsPath = userDataFile('settings.json')
    fs.mkdirSync(app.getPath('userData'), { recursive: true })
    const loaded = loadPresetsFromFile(this.presetsPath)
    this.presets = loaded.presets
    if (loaded.repaired) this.savePresets()
    this.settings = this.loadSettings()
  }

  private loadSettings(): AppSettings {
    try {
      if (!fs.existsSync(this.settingsPath)) return { ...DEFAULT_SETTINGS }
      const raw = JSON.parse(fs.readFileSync(this.settingsPath, 'utf-8')) as Partial<AppSettings>
      return {
        ...DEFAULT_SETTINGS,
        ...raw,
        outputMode: raw.outputMode === 'custom' ? 'custom' : 'source',
        subdir: String(raw.subdir || DEFAULT_SETTINGS.subdir),
        suffix: String(raw.suffix ?? DEFAULT_SETTINGS.suffix),
        includeSubdir: raw.includeSubdir !== false,
        openFolder: raw.openFolder !== false,
        preferFilename: raw.preferFilename !== false,
        accel: raw.accel === 'gpu' ? 'gpu' : 'cpu'
      }
    } catch {
      return { ...DEFAULT_SETTINGS }
    }
  }

  getPresets(): Preset[] {
    return JSON.parse(JSON.stringify(this.presets)) as Preset[]
  }

  savePresets(presets?: Preset[]): Preset[] {
    if (presets) this.presets = JSON.parse(JSON.stringify(presets)) as Preset[]
    savePresetsToFile(this.presetsPath, this.presets)
    return this.getPresets()
  }

  resetPresets(): Preset[] {
    this.presets = clonePresets()
    this.savePresets()
    return this.getPresets()
  }

  getSettings(): AppSettings {
    return { ...this.settings }
  }

  saveSettings(patch: Partial<AppSettings>): AppSettings {
    this.settings = { ...this.settings, ...patch }
    const tmp = `${this.settingsPath}.tmp`
    fs.writeFileSync(tmp, `${JSON.stringify(this.settings, null, 2)}\n`, 'utf-8')
    fs.renameSync(tmp, this.settingsPath)
    return this.getSettings()
  }

  get paths(): { presets: string; settings: string } {
    return { presets: this.presetsPath, settings: this.settingsPath }
  }
}
