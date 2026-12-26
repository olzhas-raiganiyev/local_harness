// Звук с микрофона → 16-битные отсчёты кусками по 64 мс. Живёт в звуковом потоке: занятое окно его не тормозит.
const SIZE = 1024;

class Mic extends AudioWorkletProcessor {
  part = new Int16Array(SIZE);
  filled = 0;

  process([input]) {
    for (const x of input[0] ?? []) {
      this.part[this.filled++] = Math.max(-1, Math.min(1, x)) * 32767;
      if (this.filled < SIZE) continue;
      this.port.postMessage(this.part, [this.part.buffer]);
      this.part = new Int16Array(SIZE);
      this.filled = 0;
    }
    return true;
  }
}
registerProcessor("mic", Mic);
