import { stopVoicePlayback } from '@/lib/voice-playback'
import { $voicePlayback } from '@/store/voice-playback'
import { $bargeInEnabled } from '@/store/voice-prefs'

/**
 * Stop/Esc cut TTS when `voice.barge_in` is armed, alongside the existing
 * voice-conversation barge-in monitor. This does not replace that monitor.
 */
export function haltPlaybackForBargeIn(busy: boolean): boolean {
  if (!$bargeInEnabled.get()) {
    return false
  }

  if ($voicePlayback.get().status !== 'speaking' && !busy) {
    return false
  }

  stopVoicePlayback()

  return true
}
