// The context resamples to 16 kHz. Only transfer small mono PCM16 buffers.
// Outputs stay silent. A stop message flushes the last partial buffer in order.
class CanvasMicrophone extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.remaining = options.processorOptions.maxSamples;
    this.pcm = new Int16Array(4096);
    this.used = 0;
    this.port.onmessage = () => this.stop();
  }
  flush() {
    if (this.used) {
      const pcm = this.pcm.subarray(0, this.used);
      this.port.postMessage(pcm, [pcm.buffer]);
      this.pcm = new Int16Array(4096);
      this.used = 0;
    }
  }
  stop() {
    if (this.done) {
      return;
    }
    this.done = true;
    this.flush();
    this.port.postMessage(null);
  }
  process(inputs) {
    if (this.done) {
      return false;
    }
    const channel = inputs[0][0];
    if (!channel) {
      return true;
    }
    for (let i = 0; i < channel.length; i++) {
      this.pcm[this.used++] = Math.round(
        Math.max(-1, Math.min(1, channel[i])) * 32767,
      );
      if (this.used === this.pcm.length) {
        this.flush();
      }
      if (--this.remaining === 0) {
        this.stop();
        return false;
      }
    }
    return true;
  }
}
registerProcessor("canvas-microphone", CanvasMicrophone);
