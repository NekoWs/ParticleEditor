export const SPECTRAL_ORBIT_SOURCE = `func setup() {
  let total = clamp(int(particleCount), 120, 6000)
  let ribbonCount = floor(total * 0.72)
  let coreCount = floor(total * 0.19)
  for (let i = 0; i < total; i++) {
    let p = this.spawn({ glow: true })
    p.noise = hash(72, i)
    if (i < ribbonCount) {
      p.group = 0
      p.lane = (i % 4) / 3
      p.u = floor(i / 4) / ceil(ribbonCount / 4)
    } else if (i < ribbonCount + coreCount) {
      p.group = 1
      p.u = (i - ribbonCount + 0.5) / coreCount
      p.theta = (i - ribbonCount) * PI * (3 - sqrt(5))
    } else {
      p.group = 2
      p.u = hash(91, i)
    }
  }
}

func process() {
  let loop = TAU * this.time / this.duration
  let spin = spinSpeed * DEG2RAD * this.time / 1000
  for (const p of this.particles) {
    let shade = rgb(0,0,0)
    let opacity = 1
    if (p.group == 0) {
      let theta = TAU * p.u
      let phase = 3 * theta + p.lane * 1.5 - loop
      let crest = 0.5 + 0.5 * cos(phase)
      let flare = bezier(0.1, 0.25, 1.1, 1, crest)
      let ring = radius * (0.73 + 0.18 * cos(2 * theta + loop) + 0.12 * p.lane)
      let elevation = radius * wave * sin(phase) + (p.lane - 0.5) * radius * 0.19
      p.pos = polar(ring, theta + spin, elevation).rotateZ(0.32)
      shade = mix(hsv(hue + 0.22 * p.lane, 0.88, 0.72), hsv(hue - 0.10, 0.46, 1), flare)
      opacity = 0.33 + 0.54 * flare
      p.scale = pointSize * (0.34 + 0.78 * flare)
    } else if (p.group == 1) {
      let core = radius * (0.035 + 0.20 * sqrt(p.noise))
      p.pos = spherical(core, p.theta - spin * 2, asin(1 - 2 * p.u))
      shade = mix(rgb(1,0.18,0.15), hsv(0.13, 0.49, 1), p.noise)
      opacity = 0.35 + 0.48 * p.noise
      p.scale = pointSize * (0.36 + 0.58 * p.noise)
    } else {
      let drift = radius * (0.60 + 0.83 * p.noise)
      p.pos = polar(drift, TAU * p.u - spin, radius * 0.31 * sin(p.noise * TAU + loop)).rotateZ(0.32)
      shade = hsv(hue + 0.16 * p.noise, 0.55, 0.92)
      opacity = 0.15 + 0.12 * sin(TAU * p.u + loop)
      p.scale = pointSize * (0.28 + 0.30 * p.noise)
    }
    p.color = [shade.r, shade.g, shade.b, opacity]
  }
}`;
