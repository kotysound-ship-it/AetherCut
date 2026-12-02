import fs from "node:fs";

/** 소리 확인용 짧은 "삐-" 소리(WAV)를 만든다. 외부 음원을 쓰지 않으므로 저작권 문제가 없다. */
export function writeTestTone(file: string, seconds = 5, sampleRate = 48000): void {
  const n = seconds * sampleRate;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    // 1.5초마다(컷이 바뀔 때마다) 0.15초 동안 440Hz 소리
    const on = t % 1.5 < 0.15;
    const v = on ? Math.sin(2 * Math.PI * 440 * t) * 0.3 : 0;
    data.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, data]));
}
