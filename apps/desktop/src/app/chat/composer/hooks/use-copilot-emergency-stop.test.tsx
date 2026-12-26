// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $liveCopilotEnabled, $liveCopilotPaused, resetLiveCopilotForTests } from '@/store/live-copilot'
import { $messages } from '@/store/session'

import { markActiveComposer } from '../focus'

import {
  COPILOT_POINTER_PAUSE_PX,
  isIgnorableCopilotPointer,
  pauseLiveCopilot,
  resumeLiveCopilot,
  stopLiveCopilot,
  useCopilotEmergencyStop
} from './use-copilot-emergency-stop'

function actingMessages() {
  $messages.set([
    {
      id: 'a1',
      parts: [{ toolCallId: 'c1', toolName: 'computer_use', type: 'tool-call' }],
      role: 'assistant'
    } as never
  ])
}

beforeEach(() => {
  resetLiveCopilotForTests()
  $liveCopilotEnabled.set(true)
  $messages.set([])
  markActiveComposer('main')
})

afterEach(() => {
  cleanup()
  resetLiveCopilotForTests()
  $messages.set([])
})

describe('useCopilotEmergencyStop', () => {
  it('pauses on Esc while computer_use is acting and haltRuns', () => {
    const haltRun = vi.fn()
    actingMessages()
    renderHook(() => useCopilotEmergencyStop({ haltRun, target: 'main' }))

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))
    })

    expect($liveCopilotPaused.get()).toBe(true)
    expect(haltRun).toHaveBeenCalledTimes(1)
  })

  it('does not pause when Live Copilot is off', () => {
    const haltRun = vi.fn()
    $liveCopilotEnabled.set(false)
    actingMessages()
    renderHook(() => useCopilotEmergencyStop({ haltRun, target: 'main' }))

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))
    })

    expect($liveCopilotPaused.get()).toBe(false)
    expect(haltRun).not.toHaveBeenCalled()
  })

  it('only the active composer haltRuns when two tiles are mounted', () => {
    const mainHalt = vi.fn()
    const tileHalt = vi.fn()
    actingMessages()
    renderHook(() => useCopilotEmergencyStop({ haltRun: mainHalt, target: 'main' }))
    renderHook(() => useCopilotEmergencyStop({ haltRun: tileHalt, target: 'tile:2' }))
    markActiveComposer('tile:2')

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))
    })

    expect(tileHalt).toHaveBeenCalledTimes(1)
    expect(mainHalt).not.toHaveBeenCalled()
  })

  it('ignores jitter and synthetic pointer events', () => {
    expect(isIgnorableCopilotPointer({ isTrusted: true, movementX: 0, movementY: 0 })).toBe(true)
    expect(isIgnorableCopilotPointer({ isTrusted: false, movementX: 40, movementY: 0 })).toBe(true)
    expect(isIgnorableCopilotPointer({ isTrusted: true, movementX: 12, movementY: 3 })).toBe(false)
  })

  it('pauses after a deliberate trusted pointer travel past the threshold', () => {
    const haltRun = vi.fn()
    actingMessages()
    renderHook(() => useCopilotEmergencyStop({ haltRun, target: 'main' }))

    const move = (x: number, y: number, movementX: number, movementY: number) => {
      window.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y, movementX, movementY })
      )
    }

    act(() => {
      move(10, 10, 1, 0)
      move(12, 11, 2, 1)
    })

    expect($liveCopilotPaused.get()).toBe(false)

    act(() => {
      move(12 + COPILOT_POINTER_PAUSE_PX + 4, 11, COPILOT_POINTER_PAUSE_PX + 4, 0)
    })

    expect($liveCopilotPaused.get()).toBe(true)
    expect(haltRun).toHaveBeenCalledTimes(1)
  })

  it('invokes haltRun from the shared pause helper', () => {
    const haltRun = vi.fn()
    pauseLiveCopilot(haltRun)
    expect(haltRun).toHaveBeenCalledTimes(1)
    expect($liveCopilotPaused.get()).toBe(true)
  })

  it('resumes and stops from paused', () => {
    const haltRun = vi.fn()
    $liveCopilotPaused.set(true)

    resumeLiveCopilot()
    expect($liveCopilotPaused.get()).toBe(false)

    $liveCopilotPaused.set(true)
    stopLiveCopilot(haltRun)
    expect($liveCopilotEnabled.get()).toBe(false)
    expect($liveCopilotPaused.get()).toBe(false)
    expect(haltRun).toHaveBeenCalledTimes(1)
  })
})
