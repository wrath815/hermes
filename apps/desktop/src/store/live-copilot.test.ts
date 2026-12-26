import { afterEach, describe, expect, it } from 'vitest'

import * as liveCopilot from './live-copilot'
import {
  $liveCopilotEnabled,
  $liveCopilotPaused,
  registerCopilotHalt,
  requestCopilotHalt,
  resetLiveCopilotForTests,
  setLiveCopilotEnabled,
  setLiveCopilotPaused
} from './live-copilot'

afterEach(() => {
  resetLiveCopilotForTests()
})

describe('live copilot store', () => {
  it('does not keep a renderer computer_use input generation atom', () => {
    expect('computerUseInputGeneration' in liveCopilot).toBe(false)
    expect('invalidateComputerUseInput' in liveCopilot).toBe(false)
    expect('$computerUseInputGeneration' in liveCopilot).toBe(false)
  })

  it('clears pause when Live Copilot is turned off', () => {
    setLiveCopilotEnabled(true)
    setLiveCopilotPaused(true)
    setLiveCopilotEnabled(false)

    expect($liveCopilotEnabled.get()).toBe(false)
    expect($liveCopilotPaused.get()).toBe(false)
  })

  it('halts through the registered composer handler', () => {
    let halted = 0
    const stop = registerCopilotHalt(() => {
      halted += 1
    })

    requestCopilotHalt()
    expect(halted).toBe(1)
    stop()
  })
})
