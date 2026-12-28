import { explain, request } from "./api";

import type { Result } from "./api";

export const maxSeconds = 60;
const rate = 16000;
const block = 512000;

export type Voice = {
  wav: Uint8Array<ArrayBuffer>;
  seconds: number;
  waveform: number[];
};

// Decode the complete native recording (WebM or MP4) at the relay's sample rate.
// Send and preview the same mono, little-endian, 16-bit PCM file.
export async function decodeVoice(
  win: Window & typeof globalThis,
  recording: Blob,
): Promise<Voice> {
  const decoder = new win.OfflineAudioContext(1, 1, rate);
  const audio = await decoder.decodeAudioData(await recording.arrayBuffer());
  const size = Math.min(audio.length, rate * maxSeconds);
  if (size < rate * 0.3 || audio.sampleRate !== rate) {
    throw new Error("录音太短，请重新录制");
  }
  const wav = new Uint8Array(44 + size * 2);
  const data = new DataView(wav.buffer);
  const label = (pos: number, word: string) => {
    for (let i = 0; i < word.length; i++) {
      wav[pos + i] = word.charCodeAt(i);
    }
  };
  label(0, "RIFF");
  data.setUint32(4, wav.length - 8, true);
  label(8, "WAVEfmt ");
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, rate, true);
  data.setUint32(28, rate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  label(36, "data");
  data.setUint32(40, size * 2, true);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) =>
    audio.getChannelData(i),
  );
  // Summarize the whole clip while encoding it. Only the WAV is uploaded.
  const energy = new Array<number>(16).fill(0);
  let peak = 0;
  for (let i = 0; i < size; ++i) {
    let sample = 0;
    for (const channel of channels) {
      sample += channel[i];
    }
    sample = Math.max(-1, Math.min(1, sample / channels.length));
    energy[Math.floor((i * energy.length) / size)] += sample * sample;
    peak = Math.max(peak, Math.abs(sample));
    data.setInt16(44 + 2 * i, Math.round(sample * 32767), true);
  }
  if (peak < 0.0001) {
    throw new Error("没有录到声音，请检查麦克风后重录");
  }
  const loudest = Math.max(...energy);
  const waveform = energy.map((sum) => Math.sqrt(sum / loudest));
  return { wav, seconds: size / rate, waveform };
}

// The board and each block fit independently under the existing 960 KiB limit.
export async function uploadVoice(
  win: Window,
  board: string,
  id: string,
  { wav }: Voice,
  current: () => boolean,
  progress: (value: string) => void,
) {
  for (let offset = 0; offset < wav.length && current(); offset += block) {
    const index = offset / block;
    progress(`上传语音 ${index + 1}/${Math.ceil(wav.length / block)}`);
    const end = Math.min(offset + block, wav.length);
    let binary = "";
    for (let pos = offset; pos < end; pos += 8192) {
      binary += String.fromCharCode(
        ...wav.subarray(pos, Math.min(pos + 8192, end)),
      );
    }
    const reply = await request<Result>(
      win,
      `turns/${id}/voice/${index}`,
      board,
      {
        data: win.btoa(binary),
      },
    );
    if (
      reply.id !== id ||
      reply.status !== "running" ||
      reply.phase !== (end === wav.length ? "transcribing" : "uploading")
    ) {
      throw new Error(
        explain(reply.status === "running" ? "invalid-voice" : reply.status),
      );
    }
  }
}
