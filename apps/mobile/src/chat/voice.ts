import { useCallback, useEffect, useRef, useState } from 'react';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState
} from 'expo-audio';
import type { VoiceClip } from './media';
import { downsample, meterToLevel } from './waveform';

export { downsample, meterToLevel };

export type RecorderPhase = 'idle' | 'recording' | 'stopping';

/**
 * Voice note recording (AAC in M4A) with live levels for the waveform. Stops by itself at the limit.
 * Audio stays on the phone until it is sent.
 */
export function useVoiceRecorder(maxSeconds: number) {
  const recorder = useAudioRecorder({ ...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true });
  const state = useAudioRecorderState(recorder, 100);
  const levels = useRef<number[]>([]);
  const [phase, setPhase] = useState<RecorderPhase>('idle');
  const [live, setLive] = useState<number[]>([]);
  const limitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Read by callbacks that outlive the render that made them (the limit timer).
  const active = useRef(false);

  useEffect(() => {
    if (phase !== 'recording' || !state.isRecording) return;
    levels.current.push(meterToLevel(state.metering));
    if (levels.current.length % 3 === 0) setLive(levels.current.slice(-30));
  }, [state.durationMillis, state.isRecording, state.metering, phase]);

  const clearLimit = () => {
    if (limitTimer.current) clearTimeout(limitTimer.current);
    limitTimer.current = null;
  };

  /** Starts recording; `onLimit` runs when the note reaches the longest allowed length. */
  const start = useCallback(
    async (onLimit?: () => void): Promise<boolean> => {
      if (active.current) return true;
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) return false;
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      levels.current = [];
      setLive([]);
      await recorder.prepareToRecordAsync();
      recorder.record();
      active.current = true;
      setPhase('recording');
      clearLimit();
      limitTimer.current = setTimeout(() => {
        limitTimer.current = null;
        onLimit?.();
      }, maxSeconds * 1000);
      return true;
    },
    [recorder, maxSeconds]
  );

  const finish = useCallback(
    async (keep: boolean): Promise<VoiceClip | null> => {
      clearLimit();
      if (!active.current) return null;
      active.current = false;
      setPhase('stopping');
      const durationMs = recorder.getStatus().durationMillis;
      try {
        await recorder.stop();
      } finally {
        await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
        setPhase('idle');
      }
      const uri = recorder.uri;
      if (!keep || !uri || durationMs < 500) return null;
      return { uri, durationMs: Math.min(durationMs, maxSeconds * 1000), waveform: downsample(levels.current, 40) };
    },
    [recorder, maxSeconds]
  );

  // Leaving the screen mid-recording stops the microphone and keeps nothing.
  useEffect(
    () => () => {
      clearLimit();
      if (active.current) {
        active.current = false;
        try {
          void recorder.stop().catch(() => {});
        } catch {
          // already released
        }
        void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
      }
    },
    [recorder]
  );

  return { phase, durationMs: state.durationMillis, levels: live, start, stop: () => finish(true), cancel: () => finish(false) };
}
