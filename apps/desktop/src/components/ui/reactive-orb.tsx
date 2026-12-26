import './reactive-orb.css'

import { useEffect, useRef } from 'react'

import { createBudgetedLoop } from '@/lib/budgeted-loop'
import type { CopilotOrbState } from '@/lib/copilot-orb-state'
import { cn } from '@/lib/utils'
import { $copilotMicLevel } from '@/store/live-copilot'
import { $voicePlaybackLevel } from '@/store/voice-playback-level'

const PARTICLE_COUNT = 168
const ORB_FPS = 60

export interface ReactiveOrbProps {
  className?: string
  size?: number
  state: CopilotOrbState
}

interface Particle {
  alpha: number
  angle: number
  radius: number
  size: number
  speed: number
  twinkle: number
}

interface OrbColors {
  amber: string
  gold: string
}

interface OrbPaint {
  acting: boolean
  amber: string
  cloud: number
  cx: number
  cy: number
  energy: number
  gold: string
  listening: boolean
  paused: boolean
  playback: number
  radius: number
  reduced: boolean
  size: number
  speaking: boolean
  swirl: number
  thinking: boolean
  time: number
}

const STATE_SWIRL: Record<CopilotOrbState, number> = {
  acting: 1.35,
  idle: 0.28,
  listening: 0.55,
  paused: 0.28,
  speaking: 0.9,
  thinking: 1.8
}

const STATE_BREATH_HZ: Record<CopilotOrbState, number> = {
  acting: 3.4,
  idle: 1.1,
  listening: 1.1,
  paused: 1.1,
  speaking: 1.1,
  thinking: 2.2
}

function prefersReducedMotion(): boolean {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}

function readCssColor(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()

  return value || fallback
}

function readOrbColors(): OrbColors {
  return {
    amber: readCssColor('--theme-primary', '#d4922a'),
    gold: readCssColor('--ui-warm', readCssColor('--theme-primary', '#e8b84a'))
  }
}

function seedParticles(): Particle[] {
  return Array.from({ length: PARTICLE_COUNT }, (_, index) => {
    const t = index / PARTICLE_COUNT

    return {
      alpha: 0.35 + (index % 7) * 0.08,
      angle: t * Math.PI * 2,
      radius: 0.18 + ((index * 17) % 70) / 100,
      size: 0.7 + (index % 5) * 0.35,
      speed: 0.12 + (index % 9) * 0.03,
      twinkle: (index % 11) * 0.4
    }
  })
}

function orbEnergy(state: CopilotOrbState, mic: number, playback: number): number {
  if (state === 'speaking') {
    return playback
  }

  if (state === 'listening') {
    return mic
  }

  return 0.18
}

function paintGlow(ctx: CanvasRenderingContext2D, paint: OrbPaint) {
  const glow = ctx.createRadialGradient(paint.cx, paint.cy, paint.radius * 0.08, paint.cx, paint.cy, paint.radius)
  glow.addColorStop(0, paint.paused ? 'rgba(180, 140, 70, 0.28)' : 'rgba(255, 214, 120, 0.55)')
  glow.addColorStop(0.45, paint.paused ? 'rgba(140, 100, 40, 0.12)' : 'rgba(232, 168, 64, 0.22)')
  glow.addColorStop(1, 'rgba(0, 0, 0, 0)')
  ctx.fillStyle = glow
  ctx.beginPath()
  ctx.arc(paint.cx, paint.cy, paint.radius, 0, Math.PI * 2)
  ctx.fill()
}

function paintRings(ctx: CanvasRenderingContext2D, paint: OrbPaint) {
  if (!paint.speaking || paint.reduced) {
    return
  }

  for (let ring = 0; ring < 3; ring += 1) {
    const wave = ((paint.time * 0.7 + ring * 0.28) % 1) * (0.35 + paint.playback * 0.5)
    ctx.strokeStyle = paint.gold
    ctx.globalAlpha = (1 - wave) * (0.18 + paint.playback * 0.35)
    ctx.lineWidth = Math.max(1, paint.size * 0.012)
    ctx.beginPath()
    ctx.arc(paint.cx, paint.cy, paint.radius * (0.42 + wave), 0, Math.PI * 2)
    ctx.stroke()
  }
}

function paintParticles(ctx: CanvasRenderingContext2D, particles: Particle[], paint: OrbPaint) {
  ctx.globalAlpha = 1

  for (const particle of particles) {
    if (!paint.reduced) {
      particle.angle += particle.speed * paint.swirl * 0.016
      particle.twinkle += 0.04
    }

    const orbit = paint.cloud * particle.radius * (paint.thinking ? 0.78 : 1)
    const wobble = paint.reduced ? 0 : Math.sin(particle.twinkle) * paint.radius * 0.03
    const x = paint.cx + Math.cos(particle.angle) * (orbit + wobble)
    const y = paint.cy + Math.sin(particle.angle * (paint.thinking ? 1.08 : 1)) * (orbit + wobble)
    const sparkle = 0.45 + paint.energy * 0.55 + (paint.reduced ? 0 : Math.sin(particle.twinkle) * 0.15)

    ctx.globalAlpha = paint.paused ? particle.alpha * 0.35 : Math.min(1, particle.alpha * sparkle)
    ctx.fillStyle = paint.acting ? paint.amber : paint.gold
    ctx.beginPath()
    ctx.arc(
      x,
      y,
      particle.size * (paint.size / 88) * (paint.speaking ? 1 + paint.playback * 0.4 : 1),
      0,
      Math.PI * 2
    )
    ctx.fill()
  }
}

function paintCore(ctx: CanvasRenderingContext2D, paint: OrbPaint) {
  ctx.globalAlpha = paint.paused ? 0.45 : 0.9
  const core = ctx.createRadialGradient(paint.cx, paint.cy, 0, paint.cx, paint.cy, paint.radius * (0.22 + paint.energy * 0.08))
  core.addColorStop(0, paint.paused ? 'rgba(196, 150, 72, 0.7)' : 'rgba(255, 236, 180, 0.95)')
  core.addColorStop(1, 'rgba(232, 168, 64, 0)')
  ctx.fillStyle = core
  ctx.beginPath()
  ctx.arc(paint.cx, paint.cy, paint.radius * 0.28, 0, Math.PI * 2)
  ctx.fill()
}

function paintPausedRing(ctx: CanvasRenderingContext2D, paint: OrbPaint) {
  if (!paint.paused) {
    return
  }

  ctx.globalAlpha = 0.7
  ctx.strokeStyle = paint.amber
  ctx.lineWidth = Math.max(1.5, paint.size * 0.02)
  ctx.beginPath()
  ctx.arc(paint.cx, paint.cy, paint.radius * 0.78, 0, Math.PI * 2)
  ctx.stroke()
}

function paintOrb(
  ctx: CanvasRenderingContext2D,
  particles: Particle[],
  state: CopilotOrbState,
  mic: number,
  playback: number,
  time: number,
  reduced: boolean,
  size: number,
  colors: OrbColors
) {
  const radius = size * 0.46
  const energy = orbEnergy(state, mic, playback)
  const breath = reduced ? 0 : Math.sin(time * STATE_BREATH_HZ[state]) * 0.04
  const paint: OrbPaint = {
    acting: state === 'acting',
    amber: colors.amber,
    cloud: radius * (0.72 + breath + (state === 'listening' ? mic * 0.16 : 0) + (state === 'speaking' ? playback * 0.22 : 0)),
    cx: size / 2,
    cy: size / 2,
    energy,
    gold: colors.gold,
    listening: state === 'listening',
    paused: state === 'paused',
    playback,
    radius,
    reduced,
    size,
    speaking: state === 'speaking',
    swirl: STATE_SWIRL[state],
    thinking: state === 'thinking',
    time
  }

  ctx.clearRect(0, 0, size, size)
  paintGlow(ctx, paint)
  paintRings(ctx, paint)
  paintParticles(ctx, particles, paint)
  paintCore(ctx, paint)
  paintPausedRing(ctx, paint)
  ctx.globalAlpha = 1
}

/** High-DPI golden particle orb. Reads RMS from stores inside the paint loop so parents stay still. */
export function ReactiveOrb({ className, size = 88, state }: ReactiveOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const stateRef = useRef(state)
  stateRef.current = state

  useEffect(() => {
    const canvas = canvasRef.current

    if (!canvas) {
      return
    }

    const ctx = canvas.getContext('2d')

    if (!ctx) {
      return
    }

    const particles = seedParticles()
    const reduced = prefersReducedMotion()
    const colors = readOrbColors()
    const dpr = Math.max(1, window.devicePixelRatio || 1)
    canvas.width = Math.round(size * dpr)
    canvas.height = Math.round(size * dpr)
    canvas.style.width = `${size}px`
    canvas.style.height = `${size}px`
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const draw = (now: number) => {
      paintOrb(
        ctx,
        particles,
        stateRef.current,
        $copilotMicLevel.get(),
        $voicePlaybackLevel.get(),
        now / 1000,
        reduced,
        size,
        colors
      )
    }

    draw(0)

    if (reduced) {
      return () => {
        ctx.clearRect(0, 0, size, size)
      }
    }

    const loop = createBudgetedLoop(draw, { fps: ORB_FPS })

    return () => {
      loop.dispose()
      ctx.clearRect(0, 0, size, size)
    }
  }, [size])

  return (
    <span
      aria-hidden
      className={cn('reactive-orb', className)}
      data-slot="reactive-orb"
      data-state={state}
      style={{ height: size, width: size }}
    >
      <canvas className="reactive-orb-canvas" ref={canvasRef} />
    </span>
  )
}
