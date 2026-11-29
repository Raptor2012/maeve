import { SAMPLE_RATE } from "@t3tools/client-runtime/voice-input/turnTaking";
import {
  AudioModule,
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
} from "expo-audio";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import {
  acquireAudioSession,
  activateAudioSession,
  releaseAudioSession,
} from "../../lib/audioSession";

export async function openVoiceMicrophone(
  onPcm: (pcm: Uint8Array<ArrayBuffer>) => void,
  {
    signal,
    requestPermission = true,
  }: {
    readonly signal?: AbortSignal;
    readonly requestPermission?: boolean;
  } = {},
) {
  signal?.throwIfAborted();
  const permission = await (requestPermission
    ? requestRecordingPermissionsAsync()
    : getRecordingPermissionsAsync());
  signal?.throwIfAborted();
  if (!permission.granted) throw new Error(m(msg("Microphone access is required.")));

  const session = acquireAudioSession("recording");
  let closed = false;
  let closeStream: (() => void) | undefined;
  const close = () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", close);
    try {
      closeStream?.();
    } catch {
    } finally {
      closeStream = undefined;
      void releaseAudioSession(session).catch(() => {});
    }
  };
  try {
    const activated = await activateAudioSession(session);
    signal?.throwIfAborted();
    if (!activated) throw new Error(m(msg("The microphone is busy.")));
    const stream = new AudioModule.AudioStream({
      sampleRate: SAMPLE_RATE,
      channels: 1,
      encoding: "int16",
    });
    const subscription = stream.addListener("audioStreamBuffer", (buffer) => {
      if (!signal?.aborted) onPcm(new Uint8Array(buffer.data));
    });
    closeStream = () => {
      subscription.remove();
      try {
        stream.stop();
      } finally {
        stream.release();
      }
    };
    await stream.start();
    signal?.throwIfAborted();
    if (stream.sampleRate !== SAMPLE_RATE || stream.channels !== 1)
      throw new Error(m(msg("The microphone does not support 16 kHz mono audio.")));
    signal?.addEventListener("abort", close, { once: true });
    return close;
  } catch (error) {
    close();
    throw error;
  }
}
