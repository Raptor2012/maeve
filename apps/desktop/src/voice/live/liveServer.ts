import {
  discreteDevice,
  listDevices,
  type LlamaServer,
  startLlamaServer,
} from "../engine/llamaServer.ts";

export interface LiveVoiceConfig {
  /** A llama-server build with the realtime endpoint and LFM3-Audio support. */
  readonly llamaServer: string;
  readonly model: string;
  readonly projector: string;
}

/** Starts LFM3-Audio on the GPU for a live conversation; it holds about 2.4 GB of VRAM. */
export async function startLiveServer(config: LiveVoiceConfig): Promise<LlamaServer> {
  const device = discreteDevice(await listDevices(config.llamaServer));
  return startLlamaServer({
    binary: config.llamaServer,
    model: config.model,
    contextSize: 8192,
    threads: 6,
    cpuFallback: false,
    extraArgs: [
      "--mmproj",
      config.projector,
      ...(device ? ["--device", device] : []),
      "--parallel",
      "1",
      "--batch-size",
      "256",
      "--ubatch-size",
      "128",
      "--reasoning",
      "off",
      "--temp",
      "0.6",
    ],
  });
}
