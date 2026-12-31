import { voiceLimits } from "../../rewire-server/voice-limits.mjs";

import { explain, request } from "./api";

import type { Result } from "./api";

const limits = voiceLimits();
const {
  maxSeconds,
  rate,
  lowRate,
  header,
  block,
  minSamples,
  maxSamples,
  maxBytes,
  acceptsBytes,
} = limits;
export { maxSeconds, rate, maxSamples };
export const durationLabel =
  maxSeconds % 3600 === 0 ? `${maxSeconds / 3600} 小时` : `${maxSeconds} 秒`;

export type Voice = {
  wav: Blob;
  sampleRate: number;
  seconds: number;
  waveform: number[];
};

export function voiceBytes({ wav, sampleRate }: Voice) {
  if (!acceptsBytes(wav.size, sampleRate)) {
    throw new Error(explain("invalid-voice"));
  }
  return wav.size;
}

function wavHeader(size: number, hz: number) {
  const data = new DataView(new ArrayBuffer(header));
  data.setUint32(0, 0x52494646); // RIFF
  data.setUint32(4, size + header - 8, true);
  data.setUint32(8, 0x57415645); // WAVE
  data.setUint32(12, 0x666d7420); // fmt
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, hz, true);
  data.setUint32(28, hz * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  data.setUint32(36, 0x64617461); // data
  data.setUint32(40, size, true);
  return data.buffer;
}

// Keep the high quality original in browser-backed blobs. Only materialize
// small windows of it when the complete clip needs to be converted to 8 kHz.
export async function packVoice(
  win: Pick<typeof globalThis, "Blob">,
  pcm: Blob,
  waveform: number[],
  current = () => true,
): Promise<Voice> {
  const samples = pcm.size / 2;
  if (samples < minSamples) {
    throw new Error("录音太短，请重新录制");
  }
  if (!Number.isInteger(samples) || samples > maxSamples) {
    throw new Error("录音超出上限，请重新录制");
  }
  const hz = header + pcm.size > maxBytes ? lowRate : rate;
  const parts: Blob[] = [];
  if (hz === rate) {
    parts.push(pcm);
  } else {
    const windowBytes = 1024 * 1024;
    for (let p = 0; p < pcm.size; p += windowBytes) {
      if (!current()) {
        throw new Error("已取消");
      }
      const input = new Int16Array(
        await pcm.slice(p, p + windowBytes).arrayBuffer(),
      );
      const output = new Int16Array(Math.ceil(input.length / 2));
      for (let i = 0; i < input.length; i += 2) {
        output[i / 2] = Math.round((input[i] + (input[i + 1] ?? input[i])) / 2);
      }
      parts.push(new win.Blob([output]));
    }
  }
  const size = parts.reduce((sum, part) => sum + part.size, 0);
  if (!acceptsBytes(header + size, hz)) {
    throw new Error(explain("invalid-voice"));
  }
  const wav = new win.Blob([wavHeader(size, hz), ...parts], {
    type: "audio/wav",
  });
  return { wav, seconds: size / (2 * hz), sampleRate: hz, waveform };
}

export function captureVoice(win: Pick<typeof globalThis, "Blob">) {
  const parts: Blob[] = [];
  const group: Int16Array<ArrayBuffer>[] = [];
  const energy: number[] = [];
  let peak = 0;
  const flush = () => {
    if (group.length) {
      parts.push(new win.Blob(group));
      group.length = 0;
    }
  };
  return {
    append(pcm: Int16Array<ArrayBuffer>) {
      let sum = 0;
      for (let i = 0; i < pcm.length; i++) {
        sum += pcm[i] * pcm[i];
        peak = Math.max(peak, Math.abs(pcm[i]));
      }
      energy.push(sum / pcm.length);
      group.push(pcm);
      if (group.length === 64) {
        flush();
      }
    },
    async finish(current: () => boolean) {
      flush();
      if (peak < 4) {
        throw new Error("没有录到声音，请检查麦克风后重录");
      }
      const bars = new Array<number>(16).fill(0);
      energy.forEach((sum, i) => {
        bars[Math.floor((i * bars.length) / energy.length)] += sum;
      });
      const loudest = Math.max(...bars);
      const pcm = new win.Blob(parts);
      parts.length = 0;
      return packVoice(
        win,
        pcm,
        bars.map((sum) => Math.sqrt(sum / loudest)),
        current,
      );
    },
  };
}

// The board and each block fit independently under the existing 960 KiB limit.
export async function uploadVoice(
  win: Window,
  board: string,
  id: string,
  voice: Voice,
  current: () => boolean,
  progress: (value: string) => void,
) {
  const size = voiceBytes(voice);
  for (let offset = 0; offset < size && current(); offset += block) {
    const index = offset / block;
    progress(`上传语音 ${index + 1}/${Math.ceil(size / block)}`);
    const end = Math.min(offset + block, size);
    const bytes = new Uint8Array(
      await voice.wav.slice(offset, end).arrayBuffer(),
    );
    if (!current()) {
      return;
    }
    let binary = "";
    for (let pos = 0; pos < bytes.length; pos += 8192) {
      binary += String.fromCharCode(...bytes.subarray(pos, pos + 8192));
    }
    const reply = await request<Result>(
      win,
      `turns/${id}/voice/${index}`,
      board,
      { data: win.btoa(binary) },
    );
    if (
      reply.id !== id ||
      reply.status !== "running" ||
      reply.phase !== (end === size ? "transcribing" : "uploading")
    ) {
      throw new Error(
        explain(reply.status === "running" ? "invalid-voice" : reply.status),
      );
    }
  }
}
