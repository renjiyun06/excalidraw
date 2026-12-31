// Shared by the browser and gateway. Mono PCM16 with a canonical WAV header.
export function voiceLimits(maxSeconds = 5 * 3600) {
  const rate = 16000;
  const lowRate = 8000;
  const header = 44;
  const block = 512000;
  if (
    !Number.isSafeInteger(maxSeconds) ||
    maxSeconds <= 0 ||
    maxSeconds > 18000
  ) {
    throw new RangeError("Invalid canvas voice duration");
  }
  const maxSamples = rate * maxSeconds;
  const minSamples = rate * 0.3;
  const minBytes = header + lowRate * 0.3 * 2;
  const maxBytes = Math.min(500000000, header + maxSamples * 2);
  return {
    maxSeconds,
    rate,
    lowRate,
    header,
    block,
    minSamples,
    maxSamples,
    minBytes,
    maxBytes,
    maxBlocks: Math.ceil(maxBytes / block),
    // A size declaration alone cannot distinguish the two sample rates.
    acceptsBytes: (size, hz = 0) =>
      Number.isSafeInteger(size) &&
      size >= minBytes &&
      size <= maxBytes &&
      size % 2 === 0 &&
      (hz === 0 ||
        ((hz === rate || hz === lowRate) &&
          size >= header + hz * 0.3 * 2 &&
          size <= header + hz * maxSeconds * 2)),
  };
}
