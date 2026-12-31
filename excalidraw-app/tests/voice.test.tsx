import { Blob as NodeBlob } from "node:buffer";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";

import { VoiceInput } from "../rewire/VoiceInput";
import {
  captureVoice,
  packVoice,
  uploadVoice,
  voiceBytes,
} from "../rewire/voice";

beforeEach(() => {
  // jsdom's Blob lacks arrayBuffer(). Use a real, sliceable Blob.
  vi.stubGlobal("Blob", NodeBlob);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shows the five-hour limit and stops only at the deadline", async () => {
  vi.useFakeTimers();
  const stop = vi.fn();
  const track = { stop: vi.fn(), addEventListener: vi.fn() };
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async () => ({
        getTracks: () => [track],
        getAudioTracks: () => [track],
      }),
    },
  });
  vi.stubGlobal(
    "AudioContext",
    class {
      sampleRate = 16000;
      audioWorklet = { addModule: vi.fn() };
      resume = async () => {};
      close = async () => {};
      createMediaStreamSource = () => ({
        connect: (node: AudioNode) => node,
        disconnect: vi.fn(),
      });
    },
  );
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      port = { postMessage: stop, close: vi.fn() };
      disconnect = vi.fn();
      connect = vi.fn();
    },
  );
  const { unmount } = render(
    <VoiceInput
      value={null}
      onChange={vi.fn()}
      onBusy={vi.fn()}
      notice={vi.fn()}
    />,
  );
  await act(async () => {
    fireEvent.click(screen.getByTitle("语音输入 · 最长 5 小时，提交时上传"));
  });
  const timer = screen.getByRole("timer");
  expect(timer).toHaveAttribute("title", "最长录制 5 小时");
  act(() => vi.advanceTimersByTime(61000));
  expect(timer).toHaveTextContent("1:01 / 5:00:00");
  act(() => vi.advanceTimersByTime(18000000 - 61001));
  expect(timer).toHaveTextContent("4:59:59 / 5:00:00");
  expect(stop).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(stop).toHaveBeenCalledWith("stop");
  unmount();
  expect(track.stop).toHaveBeenCalledTimes(1);
});

function recording(samples: number) {
  const buffer = captureVoice(window);
  for (let left = samples; left > 0; left -= 4096) {
    buffer.append(new Int16Array(Math.min(left, 4096)).fill(8192));
  }
  return buffer.finish(() => true);
}

it("retains the 300 ms minimum and rejects silence", async () => {
  await expect(recording(4799)).rejects.toThrow("录音太短");
  expect(voiceBytes(await recording(4800))).toBe(9644);
  const empty = captureVoice(window);
  empty.append(new Int16Array(4800));
  await expect(empty.finish(() => true)).rejects.toThrow("没有录到声音");
});

it.each([1, 61, 120])(
  "keeps %i s at 16 kHz and uploads the same WAV as the preview",
  async (seconds) => {
    const voice = await recording(seconds * 16000);
    const total = 44 + seconds * 32000;
    expect(voice.seconds).toBe(seconds);
    expect(voiceBytes(voice)).toBe(total);
    const wav = Buffer.from(await voice.wav.arrayBuffer());
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.readUInt32LE(40)).toBe(total - 44);
    const chunks: Buffer[] = [];
    const count = Math.ceil(total / 512000);
    vi.stubGlobal("fetch", async (url: string, { body }: { body: string }) => {
      expect(url).toBe(`/api/canvas/turns/test/voice/${chunks.length}`);
      const chunk = Buffer.from(JSON.parse(body).data, "base64");
      expect(chunk.length).toBe(
        Math.min(512000, total - chunks.length * 512000),
      );
      chunks.push(chunk);
      return {
        ok: true,
        json: async () => ({
          id: "test",
          status: "running",
          phase: chunks.length === count ? "transcribing" : "uploading",
        }),
      };
    });
    const progress = vi.fn();
    await uploadVoice(window, "board", "test", voice, () => true, progress);
    expect(progress).toHaveBeenLastCalledWith(`上传语音 ${count}/${count}`);
    expect(Buffer.concat(chunks).equals(wav)).toBe(true);
  },
);

it("converts all five hours to 8 kHz, keeps the last sample and rejects one extra sample", async () => {
  const minute = new Blob([new Int16Array(60 * 16000).fill(1200)]);
  const pcm = new Blob(Array(300).fill(minute));
  await expect(
    packVoice(window, new Blob([pcm, new Int16Array(1)]), []),
  ).rejects.toThrow("超出上限");
  const voice = await packVoice(window, pcm, [1]);
  expect(voice.seconds).toBe(18000);
  expect(voiceBytes(voice)).toBe(288000044);
  const head = Buffer.from(await voice.wav.slice(0, 44).arrayBuffer());
  expect(head.readUInt32LE(24)).toBe(8000);
  expect(head.readUInt32LE(28)).toBe(16000);
  expect(head.readUInt32LE(40)).toBe(288000000);
  expect(
    Buffer.from(await voice.wav.slice(-2).arrayBuffer()).readInt16LE(),
  ).toBe(1200);
  expect(() =>
    voiceBytes({ ...voice, wav: new Blob([voice.wav, new Int16Array(1)]) }),
  ).toThrow("录音无效");
}, 60000);
