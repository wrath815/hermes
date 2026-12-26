import type { ReadableAtom } from 'nanostores'
import { useEffect } from 'react'

import type { CopilotVoiceStatus } from '@/lib/copilot-orb-state'
import { publishCopilotMicLevel, publishCopilotVoice, registerCopilotHalt } from '@/store/live-copilot'

import type { ComposerTarget } from '../focus'

import { useCopilotEmergencyStop } from './use-copilot-emergency-stop'

interface ComposerLiveCopilotConversation {
  micLevelStore: ReadableAtom<number>
  muted: boolean
  status: CopilotVoiceStatus
}

interface UseComposerLiveCopilotOptions {
  conversation: ComposerLiveCopilotConversation
  haltRun: () => unknown
  target: ComposerTarget
  voiceConversationActive: boolean
}

/**
 * Live Copilot seams for one composer: halt registration, voice/mic publish,
 * and emergency stop. Stop/Esc TTS cut stays on the composer's halt path.
 */
export function useComposerLiveCopilot({
  conversation,
  haltRun,
  target,
  voiceConversationActive
}: UseComposerLiveCopilotOptions) {
  useEffect(() => registerCopilotHalt(haltRun), [haltRun])

  useEffect(() => {
    publishCopilotVoice({
      active: voiceConversationActive,
      muted: conversation.muted,
      status: conversation.status
    })
  }, [conversation.muted, conversation.status, voiceConversationActive])

  useEffect(() => {
    publishCopilotMicLevel(conversation.micLevelStore.get())

    return conversation.micLevelStore.subscribe(publishCopilotMicLevel)
  }, [conversation.micLevelStore])

  useCopilotEmergencyStop({ haltRun, target })
}
