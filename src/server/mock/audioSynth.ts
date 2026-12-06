/**
 * Synthesizes a lightweight deterministic WAV data URL so mock audio replies
 * play cleanly in any browser <audio> element without external media files.
 */
export function buildMockAudioDataUrl(variant: "receipt" | "clarifier" | "redirect" | "status"): string {
  const sampleRate = 8000;
  const tones: Record<typeof variant, number[]> = {
    receipt: [523.25, 659.25, 783.99],
    clarifier: [440, 554.37],
    redirect: [493.88, 440],
    status: [587.33, 739.99, 880],
  };

  const freqs = tones[variant];
  const noteDuration = 0.22;
  const totalSamples = Math.floor(sampleRate * noteDuration * freqs.length);
  const buffer = Buffer.alloc(44 + totalSamples * 2);

  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + totalSamples * 2, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(totalSamples * 2, 40);

  const samplesPerNote = Math.floor(sampleRate * noteDuration);
  for (let i = 0; i < totalSamples; i++) {
    const noteIdx = Math.min(freqs.length - 1, Math.floor(i / samplesPerNote));
    const freq = freqs[noteIdx] ?? 440;
    const localIdx = i % samplesPerNote;
    const envelope = Math.min(1, localIdx / 200) * Math.min(1, (samplesPerNote - localIdx) / 300);
    const val = Math.sin((2 * Math.PI * freq * i) / sampleRate) * envelope * 0.25;
    buffer.writeInt16LE(Math.round(val * 32767), 44 + i * 2);
  }

  return `data:audio/wav;base64,${buffer.toString("base64")}`;
}
