// Turns microphone audio into 16 kHz mono 16-bit PCM and posts it to the page
// in 100 ms pieces. Used when captions come from the local speech service.
class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.step = sampleRate / 16000 // input samples per output sample
    this.pos = 0                   // read position within the current block
    this.last = 0                  // last sample of the previous block
    this.out = new Int16Array(1600)
    this.n = 0
  }

  push(v) {
    const s = Math.max(-1, Math.min(1, v))
    this.out[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff
    if (this.n === this.out.length) {
      const buf = this.out.buffer
      this.port.postMessage(buf, [buf])
      this.out = new Int16Array(1600)
      this.n = 0
    }
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0]
    if (!ch) return true
    if (this.step === 1) {
      for (let i = 0; i < ch.length; i++) this.push(ch[i])
      return true
    }
    // Linear resampling for browsers that ignore the requested 16 kHz rate.
    while (this.pos < ch.length) {
      const i = Math.floor(this.pos)
      const a = i === 0 ? this.last : ch[i - 1]
      const frac = this.pos - i
      this.push(a + (ch[i] - a) * frac)
      this.pos += this.step
    }
    this.pos -= ch.length
    this.last = ch[ch.length - 1]
    return true
  }
}
registerProcessor('pcm-capture', PcmCapture)
