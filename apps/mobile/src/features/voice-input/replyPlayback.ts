import { createAudioPlayer } from "expo-audio";
import { File, Paths } from "expo-file-system";
import * as Speech from "expo-speech";

import {
  acquireAudioSession,
  activateAudioSession,
  disposeAudioPlayer,
  releaseAudioSession,
} from "../../lib/audioSession";
import { ENVELOPE_STEP_SECONDS, speechEnvelope } from "./speechEnvelope";

const WAV_SAMPLE_RATE = 24_000;
const WAV_BYTES_PER_SECOND = WAV_SAMPLE_RATE * 2;
const PLAYBACK_GRACE_MS = 3_000;

let stopCurrent: (() => void) | undefined;
let nextFile = 1;
let speaking: { readonly startedAt: number; readonly levels: Float32Array } | undefined;

/** How loud Maeve is right now, 0..1, or null when no host reply is playing. */
export function replySpeechLevel(): number | null {
  if (!speaking) return null;
  const step = Math.floor((performance.now() - speaking.startedAt) / 1000 / ENVELOPE_STEP_SECONDS);
  return speaking.levels[step] ?? 0;
}

/** Plays one base64 WAV to its end, or until `stopReplyAudio`. */
export async function playReplyAudio(wavBase64: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const file = new File(Paths.cache, `voice-reply-${nextFile++}.wav`);
  let player: ReturnType<typeof createAudioPlayer> | undefined;
  let finishPlayback: (() => void) | undefined;
  const session = acquireAudioSession("playback", () => finishPlayback?.());
  try {
    file.create({ overwrite: true });
    await file.write(wavBase64, { encoding: "base64" });
    signal?.throwIfAborted();
    if (!(await activateAudioSession(session))) return;
    signal?.throwIfAborted();
    const activePlayer = createAudioPlayer({ uri: file.uri }, { updateInterval: 250 });
    player = activePlayer;
    const seconds = (wavBase64.length * 0.75) / WAV_BYTES_PER_SECOND;
    await new Promise<void>((resolve, reject) => {
      // A player that never reports its end must not hold the rest of the reply back.
      const finish = () => {
        clearTimeout(watchdog);
        subscription.remove();
        signal?.removeEventListener("abort", finish);
        if (stopCurrent === finish) {
          stopCurrent = undefined;
          speaking = undefined;
        }
        resolve();
      };
      const watchdog = setTimeout(finish, seconds * 1000 + PLAYBACK_GRACE_MS);
      const subscription = activePlayer.addListener("playbackStatusUpdate", (status) => {
        if (status.didJustFinish) finish();
      });
      finishPlayback = finish;
      stopCurrent = finish;
      signal?.addEventListener("abort", finish, { once: true });
      try {
        speaking = {
          startedAt: performance.now(),
          levels: speechEnvelope(wavBase64, WAV_SAMPLE_RATE),
        };
        activePlayer.play();
      } catch (error) {
        reject(error);
        finish();
      }
    });
  } finally {
    finishPlayback = undefined;
    if (player) disposeAudioPlayer(player);
    await releaseAudioSession(session).catch(() => undefined);
    try {
      if (file.exists) file.delete();
    } catch {}
  }
}

export function speakWithPhoneVoice(text: string, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      signal?.removeEventListener("abort", stop);
      resolve();
    };
    const stop = () => void Speech.stop().then(finish, finish);
    signal?.addEventListener("abort", stop, { once: true });
    Speech.speak(text, { onDone: finish, onStopped: finish, onError: finish });
  });
}

export function stopReplyAudio(): void {
  stopCurrent?.();
  void Speech.stop();
}
