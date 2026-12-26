import { type MutableRefObject, type RefObject, useCallback } from 'react'

import { haltPlaybackForBargeIn } from '@/lib/copilot-barge-in'
import { parkQueuedPrompts } from '@/store/composer-queue'

interface UseComposerHaltRunOptions {
  activeQueueSessionKeyRef: RefObject<null | string>
  announceComposer: (text: string) => void
  busy: boolean
  cancelVoicePendingRef: MutableRefObject<(() => void) | undefined>
  dropHeldEnterRef: MutableRefObject<(() => void) | undefined>
  onCancel: () => Promise<void> | void
  sessionLoading: boolean
  stopAnnouncement: string
}

/** Stop/Esc halt: park the queue, cut TTS when barge-in is armed, then cancel the run. */
export function useComposerHaltRun({
  activeQueueSessionKeyRef,
  announceComposer,
  busy,
  cancelVoicePendingRef,
  dropHeldEnterRef,
  onCancel,
  sessionLoading,
  stopAnnouncement
}: UseComposerHaltRunOptions) {
  return useCallback(() => {
    if (sessionLoading) {
      return
    }

    // Stop/Esc also cut TTS when voice.barge_in is armed, alongside conversation barge-in.
    haltPlaybackForBargeIn(busy)
    announceComposer(stopAnnouncement)
    parkQueuedPrompts(activeQueueSessionKeyRef.current ?? '')
    dropHeldEnterRef.current?.()
    cancelVoicePendingRef.current?.()

    return onCancel()
  }, [
    activeQueueSessionKeyRef,
    announceComposer,
    busy,
    cancelVoicePendingRef,
    dropHeldEnterRef,
    onCancel,
    sessionLoading,
    stopAnnouncement
  ])
}
