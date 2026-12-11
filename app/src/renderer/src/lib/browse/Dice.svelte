<script lang="ts">
  // A 3D die for the "Random" card. It shows a random face each time the
  // page opens. Moving the mouse over the card turns it with the mouse; a
  // quick flick sets it spinning, and it slows down and settles on a face.

  let { size }: { size?: number } = $props()

  /** Pip positions on a 3×3 grid (1-9, reading order). */
  const PIPS: Record<number, number[]> = {
    1: [5],
    2: [3, 7],
    3: [3, 5, 7],
    4: [1, 3, 7, 9],
    5: [1, 3, 5, 7, 9],
    6: [1, 3, 4, 6, 7, 9]
  }
  // Each face sits on its side of the cube.
  const PLACE: Record<number, string> = {
    1: 'rotateY(0deg)',
    6: 'rotateY(180deg)',
    3: 'rotateY(90deg)',
    4: 'rotateY(-90deg)',
    2: 'rotateX(90deg)',
    5: 'rotateX(-90deg)'
  }

  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

  // Orientation is a quaternion [w, x, y, z] in screen space (CSS axes: x
  // right, y down, z toward the viewer), so the die always turns the way the
  // mouse moves, however it is already turned.
  type Quat = [number, number, number, number]
  const mul = (a: Quat, b: Quat): Quat => [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]
  ]
  const norm = (q: Quat): Quat => {
    const l = Math.hypot(...q) || 1
    return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]
  }
  /** Rotation by the vector `w` (axis × angle in radians). */
  function turn(wx: number, wy: number, wz: number): Quat {
    const angle = Math.hypot(wx, wy, wz)
    if (angle < 1e-9) return [1, 0, 0, 0]
    const s = Math.sin(angle / 2) / angle
    return [Math.cos(angle / 2), wx * s, wy * s, wz * s]
  }
  function slerp(a: Quat, b: Quat, t: number): Quat {
    let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]
    if (dot < 0) {
      b = [-b[0], -b[1], -b[2], -b[3]]
      dot = -dot
    }
    return norm([0, 1, 2, 3].map((i) => a[i] + (b[i] - a[i]) * t) as Quat)
  }
  /** Quaternion for a rotation matrix (Shepperd's method, safe for half turns). */
  function fromMatrix(m: number[][]): Quat {
    const tr = m[0][0] + m[1][1] + m[2][2]
    if (tr > 0) {
      const s = Math.sqrt(tr + 1) * 2
      return norm([s / 4, (m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s])
    }
    if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
      const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2
      return norm([(m[2][1] - m[1][2]) / s, s / 4, (m[0][1] + m[1][0]) / s, (m[0][2] + m[2][0]) / s])
    }
    if (m[1][1] > m[2][2]) {
      const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2
      return norm([(m[0][2] - m[2][0]) / s, (m[0][1] + m[1][0]) / s, s / 4, (m[1][2] + m[2][1]) / s])
    }
    const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2
    return norm([(m[1][0] - m[0][1]) / s, (m[0][2] + m[2][0]) / s, (m[1][2] + m[2][1]) / s, s / 4])
  }
  /** The 24 ways a cube can sit square to its axes. */
  const SQUARE: Quat[] = (() => {
    const out: Quat[] = []
    const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
    for (const p of perms) {
      for (let s = 0; s < 8; s++) {
        const m = [0, 1, 2].map((r) => [0, 1, 2].map((c) => (c === p[r] ? (s >> r) & 1 ? -1 : 1 : 0)))
        const det =
          m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
          m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
          m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
        if (det > 0) out.push(fromMatrix(m))
      }
    }
    return out
  })()
  /** A slight view from above and the side, so three faces show. */
  const VIEW: Quat = mul(turn((-16 * Math.PI) / 180, 0, 0), turn(0, (22 * Math.PI) / 180, 0))
  /** The square orientation (seen from the view) nearest to `q`. */
  function nearest(q: Quat): Quat {
    let best = q
    let bestDot = -1
    for (const s of SQUARE) {
      const c = mul(VIEW, s)
      const dot = Math.abs(c[0] * q[0] + c[1] * q[1] + c[2] * q[2] + c[3] * q[3])
      if (dot > bestDot) {
        bestDot = dot
        best = c
      }
    }
    return best
  }
  /** CSS matrix3d (column-major) for a quaternion. */
  function css(q: Quat): string {
    const [w, x, y, z] = q
    const m = [
      1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y), 0,
      2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x), 0,
      2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y), 0,
      0, 0, 0, 1
    ]
    return `matrix3d(${m.map((v) => v.toFixed(5)).join(',')})`
  }

  let q = $state<Quat>(mul(VIEW, SQUARE[Math.floor(Math.random() * SQUARE.length)]))
  /** Spin (radians per frame at 60 fps) about the screen axes. */
  let wx = 0
  let wy = 0
  let frame = 0
  let last = 0

  /** How strongly mouse movement turns the die, and how fast spin dies away. */
  const GRIP = 0.011
  const FRICTION = 0.955
  const MAX = 0.5

  function tick(t: number): void {
    const f = last ? Math.min(4, (t - last) / 16.7) : 1
    last = t
    q = norm(mul(turn(wx * f, wy * f, 0), q))
    const k = Math.pow(FRICTION, f)
    wx *= k
    wy *= k
    if (Math.hypot(wx, wy) > 0.012) {
      frame = requestAnimationFrame(tick)
      return
    }
    // Slow enough: ease onto the nearest face.
    wx = wy = 0
    const target = nearest(q)
    q = slerp(q, target, Math.min(1, 0.14 * f))
    const dot = Math.abs(q[0] * target[0] + q[1] * target[1] + q[2] * target[2] + q[3] * target[3])
    if (dot > 0.99999) {
      q = target
      frame = 0
      last = 0
      return
    }
    frame = requestAnimationFrame(tick)
  }

  /** Mouse moved over the card by (dx, dy) px: turn with it. */
  export function push(dx: number, dy: number): void {
    if (reduced || !Number.isFinite(dx) || !Number.isFinite(dy)) return
    // Dragging right carries the front face right (a turn about y); dragging
    // down carries it down (a negative turn about x).
    const clamp = (v: number): number => Math.max(-MAX, Math.min(MAX, v))
    wy = clamp(wy * 0.5 + dx * GRIP)
    wx = clamp(wx * 0.5 - dy * GRIP)
    if (!frame) {
      last = 0
      frame = requestAnimationFrame(tick)
    }
  }

  $effect(() => () => cancelAnimationFrame(frame))
</script>

<div class="dice" style:--size={size ? `${size}px` : 'clamp(38px, 44cqw, 108px)'} aria-hidden="true">
  <div class="dice-cube" style:transform={css(q)}>
    {#each [1, 2, 3, 4, 5, 6] as n (n)}
      <div class="dice-face" style:transform="{PLACE[n]} translateZ(calc(var(--size) / 2))">
        {#each Array.from({ length: 9 }, (_, i) => i + 1) as cell (cell)}
          <span class="dice-cell">{#if PIPS[n].includes(cell)}<i class="dice-pip"></i>{/if}</span>
        {/each}
      </div>
    {/each}
  </div>
</div>

<style>
  .dice {
    width: var(--size);
    height: var(--size);
    perspective: calc(var(--size) * 5);
  }
  .dice-cube {
    position: relative;
    width: 100%;
    height: 100%;
    transform-style: preserve-3d;
  }
  .dice-face {
    position: absolute;
    inset: 0;
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    grid-template-rows: repeat(3, 1fr);
    padding: 14%;
    backface-visibility: hidden;
  }
  .dice-cell {
    display: grid;
    place-items: center;
  }
  .dice-pip {
    width: 62%;
    aspect-ratio: 1;
    border-radius: 50%;
  }
</style>
