// oxlint-disable effecttsgo/node-builtin-import -- Checks model files on disk before the engine starts.

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { VoiceEngineConfig } from "@t3tools/shared/voiceEngineProtocol";

import type { LiveVoiceConfig } from "./live/liveServer.ts";

/** `<voice dir>/models.json` overrides any of these; paths default to the starter-pack layout. */
export interface VoiceModelPaths {
  readonly speechToText: string;
  readonly cleanupModel?: string | undefined;
  readonly cleanupDraft?: string | undefined;
  readonly llamaServer?: string | undefined;
  readonly voiceModel: string;
  readonly voice: string;
  /** Live conversation: LFM3-Audio and a llama-server build with the realtime endpoint. */
  readonly liveModel?: string | undefined;
  readonly liveProjector?: string | undefined;
  readonly liveServer?: string | undefined;
}

const executable = (platform: NodeJS.Platform, name: string) =>
  platform === "win32" ? `${name}.exe` : name;

function defaultVoiceModelPaths(
  voiceDirectory: string,
  platform: NodeJS.Platform,
): VoiceModelPaths {
  const models = NodePath.join(voiceDirectory, "models");
  return {
    speechToText: NodePath.join(models, "parakeet-unified-en-0.6b"),
    cleanupModel: NodePath.join(models, "gemma-4-E4B_q4_0-it.gguf"),
    cleanupDraft: NodePath.join(models, "mtp-gemma-4-E4B-it.gguf"),
    llamaServer: NodePath.join(models, "llama", executable(platform, "llama-server")),
    voiceModel: NodePath.join(models, "phonon-31m-en-maeve"),
    voice: "Maeve",
    liveModel: NodePath.join(models, "lfm3-audio-2b", "LFM3-Audio-2B-Q8_0.gguf"),
    liveProjector: NodePath.join(models, "lfm3-audio-2b", "mmproj-LFM3-Audio-2B-Q8_0.gguf"),
    liveServer: NodePath.join(models, "llama-live", executable(platform, "llama-server")),
  };
}

function readModelPaths(voiceDirectory: string, platform: NodeJS.Platform): VoiceModelPaths {
  const paths = defaultVoiceModelPaths(voiceDirectory, platform);
  try {
    const override = JSON.parse(
      NodeFS.readFileSync(NodePath.join(voiceDirectory, "models.json"), "utf8"),
    ) as Partial<VoiceModelPaths>;
    return { ...paths, ...override };
  } catch {
    return paths;
  }
}

/** Live conversation is offered only when its model and server build are installed. */
export function resolveLiveVoiceConfig(
  voiceDirectory: string,
  platform: NodeJS.Platform,
): LiveVoiceConfig | undefined {
  const { liveModel, liveProjector, liveServer } = readModelPaths(voiceDirectory, platform);
  const all = [liveModel, liveProjector, liveServer];
  if (!all.every((path) => path !== undefined && NodeFS.existsSync(path))) return undefined;
  return { llamaServer: liveServer!, model: liveModel!, projector: liveProjector! };
}

/** The first path that can really be run: files inside app.asar exist but cannot be spawned. */
export function spawnableFile(candidates: readonly string[]): string | undefined {
  return candidates.find(
    (candidate) => !/\.asar([\\/]|$)/.test(candidate) && NodeFS.existsSync(candidate),
  );
}

export type VoiceModelResolution =
  | { readonly ok: true; readonly config: VoiceEngineConfig }
  | { readonly ok: false; readonly missing: readonly string[] };

export function resolveVoiceEngineConfig(input: {
  readonly voiceDirectory: string;
  readonly platform: NodeJS.Platform;
  /** The bundled t3-maeve-tts helper. */
  readonly speechBinary: string | undefined;
}): VoiceModelResolution {
  const paths = readModelPaths(input.voiceDirectory, input.platform);
  const exists = (path: string | undefined) => path !== undefined && NodeFS.existsSync(path);
  const missing = [
    ...(exists(NodePath.join(paths.speechToText, "encoder.int8.onnx")) ? [] : ["speech to text"]),
    ...(exists(NodePath.join(paths.voiceModel, "config.json")) ? [] : ["Maeve's voice"]),
    ...(exists(input.speechBinary) ? [] : ["the speech helper"]),
  ];
  if (missing.length > 0) return { ok: false, missing };
  const cleanup =
    exists(paths.cleanupModel) && exists(paths.llamaServer)
      ? {
          llamaServer: paths.llamaServer!,
          model: paths.cleanupModel!,
          draftModel: exists(paths.cleanupDraft) ? paths.cleanupDraft : undefined,
        }
      : undefined;
  return {
    ok: true,
    config: {
      speechToText: { modelDir: paths.speechToText, threads: 8 },
      cleanup,
      speech: {
        binary: input.speechBinary!,
        modelDir: paths.voiceModel,
        voice: paths.voice,
        threads: 4,
      },
    },
  };
}

/** What the local server needs to run voice for phones, or undefined without voice. */
export function resolveHostVoiceEnv(input: {
  readonly voiceDirectory: string;
  readonly platform: NodeJS.Platform;
  readonly binaryCandidates: readonly string[];
  readonly workerPath: string;
}): string | undefined {
  const models = resolveVoiceEngineConfig({
    voiceDirectory: input.voiceDirectory,
    platform: input.platform,
    speechBinary: spawnableFile(input.binaryCandidates),
  });
  if (!models.ok) return undefined;
  // No cleanup model: the desktop already holds one on the GPU, and phones want the quickest text.
  const { speechToText, speech } = models.config;
  return JSON.stringify({ workerPath: input.workerPath, config: { speechToText, speech } });
}
