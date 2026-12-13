// Use robust chromaticity of distributed mid-tones in a downsampled RGB
// preview. This is a suggestion, never an unattended white-balance loop.
const median = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)]
export function scenePatch(data: Uint8ClampedArray, width: number) {
  const height = data.length / 4 / width
  const zones = Array.from({ length: 24 }, () => ({ red: [] as number[], blue: [] as number[] }))
  const luma: number[] = []
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2]
    const lo = Math.min(r, g, b),
      hi = Math.max(r, g, b)
    if (lo < 40 || hi > 229 || hi / lo > 1.36) continue
    const x = (i / 4) % width,
      y = Math.floor(i / 4 / width)
    const zone = zones[Math.floor((y * 4) / height) * 6 + Math.floor((x * 6) / width)]
    zone.red.push(r / g)
    zone.blue.push(b / g)
    luma.push(g)
  }
  const samples = zones.filter((z) => z.red.length >= ((width * height) / 24) * 0.045)
  if (samples.length < 8 || luma.length < width * height * 0.1 || Math.max(...luma) - Math.min(...luma) < 24)
    throw Error('Too few neutral tones. Try Spot or Manual.')
  const ratios = [samples.map((z) => median(z.red)), samples.map((z) => median(z.blue))]
  const [r, b] = ratios.map((a) => {
    const m = median(a)
    if (median(a.map((v) => Math.abs(v - m))) > 0.075 || Math.abs(m - 1) > 0.22)
      throw Error('Lighting or colors vary too much. Use Spot or Manual.')
    return m
  })
  return [128 * r, 128, 128 * b]
}

// Display-referred only. No inference about sensor clipping, T-stops or RAW.
export function exposureMeter(pixels: Uint8ClampedArray, width: number) {
  const levels: number[] = []
  const height = pixels.length / 4 / width
  for (let i = 0; i < pixels.length; i += 4) {
    const x = (i / 4) % width,
      y = Math.floor(i / 4 / width)
    if (x < 0.05 * width || x >= 0.95 * width || y < 0.05 * height || y >= 0.95 * height) continue
    const luma = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]
    levels.push(luma)
    if (x > 0.25 * width && x < 0.75 * width && y > 0.25 * height && y < 0.75 * height) levels.push(luma)
  }
  levels.sort((a, b) => a - b)
  const pick = (p: number) => levels[Math.floor(levels.length * p)]
  if (!levels.length || pick(0.95) - pick(0.05) < 15 || pick(0.98) < 18 || pick(0.02) > 237)
    throw Error('Too little image detail to meter exposure.')
  return [pick(0.5), pick(0.95), levels.filter((v) => v >= 248).length / levels.length]
}

export function exposureSuggestion(samples: number[][], iris: number) {
  if (samples.length !== 3 || !Number.isFinite(iris) || iris < 0 || iris > 1)
    throw Error('Refresh the iris reading.')
  const med = samples.map((s) => s[0]),
    high = samples.map((s) => s[1])
  if (Math.max(...med) - Math.min(...med) > 7 || Math.max(...high) - Math.min(...high) > 12)
    throw Error('The scene changed. Hold still and meter again.')
  const middle = median(med),
    highlights = median(high),
    clipped = median(samples.map((s) => s[2]))
  const step =
    clipped > 0.045
      ? -0.04
      : highlights > 240
        ? Math.min(0, (110 - middle) / 800)
        : Math.abs(middle - 110) < 10
          ? 0
          : (110 - middle) / 800
  const next = Math.min(1, Math.max(0, iris + Math.max(-0.06, Math.min(0.06, step))))
  return {
    value: Math.round(next * 2048) / 2048,
    light: Math.round(middle / 2.55),
    clipping: Math.round(clipped * 100),
    limited: next === iris && step !== 0,
  }
}
