// Push-to-talk capture, on the audio thread: hands the microphone's samples to
// the bar in blocks of about a tenth of a second. Nothing is kept here.

/* global AudioWorkletProcessor, registerProcessor */

const BLOCK = 1600;

class BungeeCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(BLOCK);
    this.n = 0;
    this.port.onmessage = (e) => {
      if (e.data !== 'flush') return;
      if (this.n > 0) this.port.postMessage(this.buf.slice(0, this.n));
      this.n = 0;
      this.port.postMessage('flushed');
    };
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === BLOCK) {
        this.port.postMessage(this.buf.slice(0));
        this.n = 0;
      }
    }
    return true;
  }
}

registerProcessor('bungee-capture', BungeeCapture);
