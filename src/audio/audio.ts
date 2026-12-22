import { clamp, lerp } from '../gen/random'

export type Surface = 'leaves' | 'trail' | 'wood' | 'shore'

/** Lifts the quiet synthesised mix to an ordinary listening level; footsteps still peak around half scale. */
const LEVEL = 2

/** All sound is synthesised: no samples, no licences, nothing to download. */
class Audio {
  private ctx: AudioContext | null = null
  private master!: GainNode
  private wet!: GainNode
  private noise!: AudioBuffer
  private wind!: { gain: GainNode; filter: BiquadFilterNode }
  private rustle!: { gain: GainNode; filter: BiquadFilterNode }
  private water!: GainNode
  private pad!: GainNode
  private birdAt = 3
  private volume = 0.8
  private t = 0

  /** Must be called from a user gesture. */
  start() {
    if (this.ctx) return void this.ctx.resume()
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    const ctx = (this.ctx = new Ctx())
    this.master = ctx.createGain()
    this.master.gain.value = 0
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = -16
    comp.ratio.value = 3
    this.master.connect(comp).connect(ctx.destination)

    // Forest reverb: diffuse, dark, no slap.
    const ir = ctx.createBuffer(2, ctx.sampleRate * 2.6, ctx.sampleRate)
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c)
      let lp = 0
      for (let i = 0; i < d.length; i++) {
        const t = i / ctx.sampleRate
        const k = Math.exp(-t * 2.4) * clamp(t * 40)
        lp += (Math.random() * 2 - 1 - lp) * lerp(0.6, 0.1, clamp(t))
        d[i] = lp * k
      }
    }
    const conv = ctx.createConvolver()
    conv.buffer = ir
    this.wet = ctx.createGain()
    this.wet.gain.value = 0.5
    this.wet.connect(conv).connect(this.master)

    this.noise = ctx.createBuffer(2, ctx.sampleRate * 7, ctx.sampleRate)
    for (let c = 0; c < 2; c++) {
      const d = this.noise.getChannelData(c)
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
    }

    this.wind = this.bed('lowpass', 260, 0.4, 0.42)
    this.rustle = this.bed('bandpass', 3400, 0.5, 1.31)
    this.water = this.bed('bandpass', 620, 1.1, 0.77).gain

    // A held chord far under everything, swelling only when something is wrong.
    this.pad = ctx.createGain()
    this.pad.gain.value = 0
    this.pad.connect(this.wet)
    for (const [f, d] of [[73.42, -4], [110, 3], [146.83, 5], [174.61, -6], [220, 2]]) {
      const o = ctx.createOscillator()
      o.type = 'triangle'
      o.frequency.value = f
      o.detune.value = d
      const g = ctx.createGain()
      g.gain.value = 0.16
      o.connect(g).connect(this.pad)
      o.start()
    }
    this.setVolume(this.volume)
  }

  private bed(type: BiquadFilterType, freq: number, q: number, rate: number) {
    const ctx = this.ctx!
    const src = ctx.createBufferSource()
    src.buffer = this.noise
    src.loop = true
    src.playbackRate.value = rate
    const filter = ctx.createBiquadFilter()
    filter.type = type
    filter.frequency.value = freq
    filter.Q.value = q
    const gain = ctx.createGain()
    gain.gain.value = 0
    src.connect(filter).connect(gain).connect(this.master)
    src.start()
    return { gain, filter }
  }

  setVolume(v: number) {
    this.volume = v
    if (this.ctx) this.master.gain.setTargetAtTime(v * LEVEL, this.ctx.currentTime, 0.6)
  }

  suspend() {
    if (this.ctx) this.master.gain.setTargetAtTime(this.volume * LEVEL * 0.18, this.ctx.currentTime, 0.4)
  }
  resume() {
    this.setVolume(this.volume)
  }

  update(dt: number, s: { gust: number; canopy: number; lake: number; day: number; unease: number }) {
    const ctx = this.ctx
    if (!ctx) return
    this.t += dt
    const at = ctx.currentTime
    this.wind.gain.gain.setTargetAtTime(0.12 + s.gust * 0.16, at, 0.5)
    this.wind.filter.frequency.setTargetAtTime(190 + s.gust * 320, at, 0.5)
    this.rustle.gain.gain.setTargetAtTime((0.004 + s.gust ** 2 * 0.055) * (0.4 + s.canopy * 0.8), at, 0.35)
    this.rustle.filter.frequency.setTargetAtTime(2800 + s.gust * 1700, at, 0.4)
    this.water.gain.setTargetAtTime(s.lake * (0.028 + 0.022 * Math.sin(this.t * 1.1) * Math.sin(this.t * 0.37)), at, 0.4)
    this.pad.gain.setTargetAtTime(s.unease * 0.075, at, 2.5)
    this.birdAt -= dt
    if (this.birdAt < 0) {
      this.birdAt = lerp(2.5, 11, Math.random())
      if (s.day > 0.5) this.bird()
      else if (Math.random() < 0.35) this.owl()
    }
  }

  private pan(v: number, wet = 0.6) {
    const ctx = this.ctx!
    const p = ctx.createStereoPanner()
    p.pan.value = v
    p.connect(this.master)
    const s = ctx.createGain()
    s.gain.value = wet
    p.connect(s).connect(this.wet)
    return p
  }

  private bird() {
    const ctx = this.ctx!
    const out = this.pan(Math.random() * 1.8 - 0.9, 1.4)
    const far = lerp(0.006, 0.028, Math.random() ** 2)
    const kind = Math.random()
    const base = kind < 0.4 ? lerp(3600, 4700, Math.random()) : lerp(2300, 3200, Math.random())
    const n = kind < 0.4 ? 2 + ((Math.random() * 3) | 0) : 5 + ((Math.random() * 6) | 0)
    let t = ctx.currentTime + 0.05
    for (let i = 0; i < n; i++) {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      const len = kind < 0.4 ? 0.16 : lerp(0.05, 0.09, Math.random())
      const f = base * (kind < 0.4 ? (i % 2 ? 0.8 : 1) : lerp(0.85, 1.25, Math.random()))
      o.frequency.setValueAtTime(f * 1.08, t)
      o.frequency.exponentialRampToValueAtTime(f * 0.94, t + len)
      g.gain.setValueAtTime(0, t)
      g.gain.linearRampToValueAtTime(far, t + len * 0.2)
      g.gain.exponentialRampToValueAtTime(0.0001, t + len)
      o.connect(g).connect(out)
      o.start(t)
      o.stop(t + len + 0.02)
      t += len + (kind < 0.4 ? 0.07 : lerp(0.02, 0.06, Math.random()))
    }
  }

  private owl() {
    const ctx = this.ctx!
    const out = this.pan(Math.random() * 1.4 - 0.7, 2)
    for (const [d, l] of [[0, 0.34], [0.62, 0.12], [0.8, 0.12], [1.0, 0.62]]) {
      const t = ctx.currentTime + 0.05 + d
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.frequency.setValueAtTime(342, t)
      o.frequency.linearRampToValueAtTime(328, t + l)
      g.gain.setValueAtTime(0, t)
      g.gain.linearRampToValueAtTime(0.026, t + 0.06)
      g.gain.linearRampToValueAtTime(0, t + l)
      o.connect(g).connect(out)
      o.start(t)
      o.stop(t + l + 0.05)
    }
  }

  private burst(at: number, len: number, gain: number, type: BiquadFilterType, freq: number, q: number, out: AudioNode, attack = 0.004) {
    const ctx = this.ctx!
    const s = ctx.createBufferSource()
    s.buffer = this.noise
    const f = ctx.createBiquadFilter()
    f.type = type
    f.frequency.value = freq
    f.Q.value = q
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, at)
    g.gain.linearRampToValueAtTime(gain, at + attack)
    g.gain.exponentialRampToValueAtTime(0.0001, at + len)
    s.connect(f).connect(g).connect(out)
    s.start(at, Math.random() * 6, len + 0.05)
  }

  step(surface: Surface, foot: number, effort: number) {
    const ctx = this.ctx
    if (!ctx) return
    const out = this.pan(foot * 0.13, surface === 'wood' ? 0.35 : 0.12)
    const t = ctx.currentTime
    const v = lerp(0.75, 1.1, Math.random()) * effort
    if (surface === 'wood') {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      const f = lerp(88, 118, Math.random())
      o.frequency.setValueAtTime(f * 1.5, t)
      o.frequency.exponentialRampToValueAtTime(f, t + 0.05)
      g.gain.setValueAtTime(0.32 * v, t)
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.17)
      o.connect(g).connect(out)
      o.start(t)
      o.stop(t + 0.2)
      this.burst(t, 0.05, 0.16 * v, 'bandpass', 900, 1.2, out)
      this.burst(t + 0.11, 0.05, 0.05 * v, 'bandpass', 1500, 1, out)
      return
    }
    // Heel, then the ball of the foot rolling through.
    this.burst(t, 0.13, 0.24 * v, 'lowpass', surface === 'shore' ? 380 : 240, 0.7, out)
    const crisp = surface === 'leaves' ? 1 : surface === 'trail' ? 0.45 : 0.3
    const bits = surface === 'leaves' ? 9 : 5
    for (let i = 0; i < bits; i++) {
      const d = Math.random() ** 1.4 * 0.24
      this.burst(t + d, lerp(0.012, 0.05, Math.random()), crisp * v * lerp(0.025, 0.12, Math.random()), 'bandpass', lerp(1700, 6200, Math.random()), 0.9, out, 0.002)
    }
    this.burst(t + 0.06, 0.18, 0.055 * crisp * v, 'highpass', 2600, 0.4, out, 0.05)
  }

  click() {
    const ctx = this.ctx
    if (!ctx) return
    const out = this.pan(0, 0.9)
    const t = ctx.currentTime
    this.burst(t, 0.012, 0.7, 'bandpass', 2600, 2.2, out, 0.001)
    this.burst(t + 0.034, 0.03, 0.55, 'bandpass', 1250, 2.8, out, 0.001)
    this.burst(t + 0.034, 0.7, 0.10, 'lowpass', 180, 0.5, out, 0.01)
  }

  chime(n: number) {
    const ctx = this.ctx
    if (!ctx) return
    const root = [293.66, 349.23, 392, 440, 587.33][n % 5]
    for (const [k, g0, l] of [[1, 0.05, 4.5], [2.003, 0.018, 3], [2.98, 0.008, 1.8]]) {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      const t = ctx.currentTime + 0.05
      o.frequency.value = root * k
      g.gain.setValueAtTime(0, t)
      g.gain.linearRampToValueAtTime(g0, t + 0.012)
      g.gain.exponentialRampToValueAtTime(0.0001, t + l)
      o.connect(g).connect(this.wet)
      o.start(t)
      o.stop(t + l + 0.1)
    }
  }
}

export const audio = new Audio()
