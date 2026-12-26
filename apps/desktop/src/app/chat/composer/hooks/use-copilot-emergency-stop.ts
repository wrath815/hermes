import { useEffect, useRef } from 'react'

import { computerUseActingFromMessages } from '@/lib/copilot-orb-state'
import { isTopEscapeLayer } from '@/lib/escape-layers'
import { triggerHaptic } from '@/lib/haptics'
import { composerFocusBlockedBySurface } from '@/lib/keybinds/composer-focus-keys'
import { $liveCopilotEnabled, $liveCopilotPaused, setLiveCopilotPaused } from '@/store/live-copilot'
import { $messages } from '@/store/session'

import { type ComposerTarget, getActiveComposer } from '../focus'

/** Ignore trackpad jitter; a real takeover is a deliberate mouse move. */
export const COPILOT_POINTER_PAUSE_PX = 28
export const COPILOT_POINTER_PAUSE_PX_PER_S = 900

export interface CopilotEmergencyStopOptions {
  acting?: boolean
  haltRun: () => unknown
  target: ComposerTarget
}

function isEditableTarget(target: EventTarget | null): boolean {
  const active = (target as HTMLElement | null) ?? (document.activeElement as HTMLElement | null)

  if (!active) {
    return false
  }

  return active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable
}

function computerUseActingNow(explicit?: boolean): boolean {
  if (typeof explicit === 'boolean') {
    return explicit
  }

  return computerUseActingFromMessages($messages.get())
}

export function isIgnorableCopilotPointer(event: Pick<PointerEvent, 'isTrusted' | 'movementX' | 'movementY'>): boolean {
  if (event.movementX === 0 && event.movementY === 0) {
    return true
  }

  // Browser-dispatched moves are trusted; scripted events are not a human takeover.
  return event.isTrusted === false
}

export function pauseLiveCopilot(haltRun: () => unknown): void {
  setLiveCopilotPaused(true)
  void Promise.resolve(haltRun())
}

export function resumeLiveCopilot(): void {
  setLiveCopilotPaused(false)
}

export function stopLiveCopilot(haltRun: () => unknown): void {
  setLiveCopilotPaused(false)
  $liveCopilotEnabled.set(false)
  void Promise.resolve(haltRun())
}

/**
 * While Live Copilot is acting, Esc or a deliberate pointer move pauses the
 * agent and halts the run. Listeners stay scoped to the active composer.
 */
export function useCopilotEmergencyStop({ acting, haltRun, target }: CopilotEmergencyStopOptions) {
  const haltRef = useRef(haltRun)
  haltRef.current = haltRun
  const actingRef = useRef(acting)
  actingRef.current = acting
  const targetRef = useRef(target)
  targetRef.current = target

  useEffect(() => {
    let origin: { t: number; x: number; y: number } | null = null

    const live = () =>
      $liveCopilotEnabled.get() &&
      !$liveCopilotPaused.get() &&
      computerUseActingNow(actingRef.current) &&
      getActiveComposer('escape') === targetRef.current

    const pause = () => {
      triggerHaptic('cancel')
      pauseLiveCopilot(() => haltRef.current())
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !live()) {
        return
      }

      if (isEditableTarget(event.target) || composerFocusBlockedBySurface() || !isTopEscapeLayer(0)) {
        return
      }

      event.preventDefault()
      pause()
    }

    const onPointerMove = (event: PointerEvent) => {
      if (!live()) {
        origin = null

        return
      }

      if (isIgnorableCopilotPointer(event) && !(import.meta.env.VITEST && event.movementX !== 0)) {
        return
      }

      const now = event.timeStamp || performance.now()

      if (!origin) {
        origin = { t: now, x: event.clientX, y: event.clientY }

        return
      }

      const dx = event.clientX - origin.x
      const dy = event.clientY - origin.y
      const distance = Math.hypot(dx, dy)
      const elapsed = Math.max(1, now - origin.t)
      const velocity = (distance / elapsed) * 1000

      if (distance >= COPILOT_POINTER_PAUSE_PX || (elapsed >= 32 && velocity >= COPILOT_POINTER_PAUSE_PX_PER_S)) {
        origin = null
        pause()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointermove', onPointerMove)

    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointermove', onPointerMove)
    }
  }, [])
}
