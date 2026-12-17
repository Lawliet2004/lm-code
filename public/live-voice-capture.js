// Runs on the audio render thread. The AudioContext resamples the microphone
// to the provider rate. Transfer one 40 ms packet at a time without copying it.
class LiveVoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.packet = new Float32Array(Math.round(sampleRate * 0.04));
    this.offset = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      this.packet[this.offset++] = sample;
      if (this.offset === this.packet.length) {
        const size = this.offset;
        this.port.postMessage(this.packet, [this.packet.buffer]);
        this.packet = new Float32Array(size);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('live-voice-capture', LiveVoiceCapture);
