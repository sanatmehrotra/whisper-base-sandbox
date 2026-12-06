class MicrophoneCapture extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.limit = sampleRate * processorOptions.maxSeconds;
    this.blocks = [];
    this.length = 0;
    this.stopped = false;
    this.port.onmessage = ({ data }) => {
      if (data !== 'stop' || this.stopped) return;
      this.stopped = true;
      const captured = new Float32Array(this.length);
      let offset = 0;
      for (const block of this.blocks) {
        const used = Math.min(block.length, captured.length - offset);
        captured.set(block.subarray(0, used), offset);
        offset += used;
      }
      this.blocks.length = 0;
      this.port.postMessage(captured, [captured.buffer]);
    };
  }

  process(inputs) {
    if (this.stopped) return false;
    const channel = inputs[0][0];
    const count = Math.min(channel?.length ?? 0, this.limit - this.length);
    for (let cursor = 0; cursor < count;) {
      const offset = this.length % sampleRate;
      if (!offset) this.blocks.push(new Float32Array(sampleRate));
      const size = Math.min(count - cursor, sampleRate - offset);
      this.blocks.at(-1).set(channel.subarray(cursor, cursor + size), offset);
      this.length += size;
      cursor += size;
    }
    return true;
  }
}

registerProcessor('microphone-capture', MicrophoneCapture);
