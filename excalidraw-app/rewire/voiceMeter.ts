// Prepare Web Audio during the click, before the microphone permission prompt.
// Monitoring shares the recorder's stream and never connects to the speakers.
export function createVoiceMeter(
  win: Window & typeof globalThis,
  element: () => HTMLSpanElement | null,
) {
  let context: AudioContext;
  try {
    context = new win.AudioContext();
  } catch {
    return undefined;
  }

  let timer: number | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  const close = () => {
    win.clearInterval(timer);
    source?.disconnect();
    source = undefined;
    if (context.state !== "closed") {
      void context.close().catch(() => {});
    }
  };

  return {
    close,
    connect(stream: MediaStream) {
      try {
        source = context.createMediaStreamSource(stream);
        const analyser = context.createAnalyser();
        analyser.fftSize = 2048;
        source.connect(analyser);
        if (context.state === "suspended") {
          void context.resume().catch(() => {});
        }
        const samples = new Float32Array(analyser.fftSize);
        const history = new Float32Array(40);
        const reduced = win.matchMedia(
          "(prefers-reduced-motion: reduce)",
        ).matches;
        let lastSound = win.performance.now();

        const sample = () => {
          const meter = element();
          const svg = meter?.querySelector("svg");
          const path = svg?.firstElementChild;
          if (!meter || !svg || !path) {
            return;
          }
          if (context.state !== "running") {
            meter.removeAttribute("data-signal");
            meter.removeAttribute("aria-valuenow");
            meter.setAttribute("aria-valuetext", "无法显示音量");
            return;
          }

          analyser.getFloatTimeDomainData(samples);
          let power = 0;
          for (const amplitude of samples) {
            power += amplitude * amplitude;
          }
          // Map RMS from -60 to -10 dBFS to a compact, readable display.
          const db = 10 * Math.log10(power / samples.length);
          const level = Math.max(0, Math.min(1, (db + 60) / 50));
          const now = win.performance.now();
          if (level > 0) {
            lastSound = now;
          }
          const quiet = now - lastSound >= 2000;
          const percent = Math.round(level * 100);
          meter.dataset.signal = quiet ? "quiet" : "live";
          meter.setAttribute("aria-valuenow", String(percent));
          meter.setAttribute(
            "aria-valuetext",
            quiet ? "没有检测到声音" : `输入音量 ${percent}%`,
          );

          // Keep only the recent envelope. Draw in CSS pixels so a narrow
          // toolbar shows fewer samples at the same bar thickness.
          history.copyWithin(0, 1);
          history[history.length - 1] = level;
          const width = svg.clientWidth;
          const center = svg.clientHeight / 2;
          const count = Math.min(history.length, Math.floor(width / 4));
          let d = "";
          for (let i = 0; i < count; i++) {
            const value = reduced ? level : history[history.length - count + i];
            const radius = Math.max(0.25, Math.round(value * (center - 2)));
            const x = Math.round(((i + 0.5) * width) / count);
            d += `M${x} ${center - radius}v${radius * 2}`;
          }
          path.setAttribute("d", d);
        };
        timer = win.setInterval(sample, reduced ? 100 : 40);
      } catch {
        // The browser can still record if it cannot monitor the stream.
        close();
      }
    },
  };
}
