import { MediaProbe, parseProbeJson } from '../src/core/probe'

export function makeProbe(overrides: Record<string, unknown> = {}): MediaProbe {
  const base = {
    streams: [
      {
        index: 0,
        codec_type: 'video',
        codec_name: 'hevc',
        profile: 'Main 10',
        codec_tag_string: 'hvc1',
        pix_fmt: 'yuv420p10le',
        width: 1920,
        height: 1080,
        avg_frame_rate: '50/1',
        r_frame_rate: '50/1',
        bit_rate: '35000000',
        duration: '10.0',
        color_primaries: 'bt709',
        color_transfer: 'bt709',
        color_space: 'bt709',
        color_range: 'tv',
        tags: { creation_time: '2026-11-24T08:39:11.000000Z' }
      },
      {
        index: 1,
        codec_type: 'audio',
        codec_name: 'aac',
        tags: { creation_time: '2026-11-24T08:39:11.000000Z' }
      }
    ],
    format: {
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
      duration: '10.0',
      size: '45000000',
      bit_rate: '36000000',
      tags: {
        creation_time: '2026-11-24T08:39:11.000000Z',
        encoder: 'DJI OsmoAction5 Pro'
      }
    }
  }
  const probe = parseProbeJson('/tmp/source.MP4', JSON.stringify(base))
  Object.assign(probe, overrides)
  if (overrides.formatTags) probe.formatTags = overrides.formatTags as Record<string, string>
  return probe
}

export function probeJsonWith(overrides: Record<string, unknown> = {}): string {
  const probe = makeProbe(overrides)
  const streams = probe.streams.map((s) => ({ ...s, disposition: s.disposition ?? {} }))
  return JSON.stringify({
    streams,
    format: {
      format_name: probe.formatName,
      duration: String(probe.duration),
      size: String(probe.size),
      bit_rate: String(probe.bitRate),
      tags: probe.formatTags
    }
  })
}
