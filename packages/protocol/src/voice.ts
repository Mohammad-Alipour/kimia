export type VoiceMode = 'dictate' | 'voice';

export type VoicePhase = 'idle' | 'starting' | 'listening' | 'stopping' | 'error';

export interface VoiceSnapshot {
  phase: VoicePhase;
  mode: VoiceMode;
  sessionText: string;
  level: number;
  error: string | null;
  cancelled: boolean;
}

export interface VoiceCapabilityStatus {
  supported: boolean;
  binaryPresent: boolean;
  localeSupported: boolean;
  recognizerAvailable: boolean;
  onDeviceSupported: boolean;
  speechAuth: string;
  micAuth: string;
  locale: string;
  reason: string | null;
}
