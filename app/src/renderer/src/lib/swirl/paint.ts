import type { Mood } from '@shared/dj/mood'
import { GLOWS, SWIRL_COLORS, type Palette } from './colors'
import type { Look } from './choose'
import { DRAWINGS } from './looks'

const SIZE = 640

const VERTEX = `attribute vec2 p; varying vec2 uv; void main() { uv = p * .5 + .5; gl_Position = vec4(p, 0., 1.); }`

const HELPERS = `
precision highp float;
varying vec2 uv;
uniform vec3 colors[${SWIRL_COLORS}];
uniform vec2 seed;
uniform float turn;
uniform vec3 glows[${GLOWS}];
uniform vec4 mood; // energy, bright, pulse, melody
vec3 glow;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6. - 15.) + 10.);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) {
  float s = 0., a = .5;
  for (int i = 0; i < 5; i++) { s += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.3; a *= .5; }
  return s;
}
float soft(vec2 p) { return .65 * noise(p) + .35 * noise(p * 2.1 + 4.7); }
vec2 warp(vec2 p) { return vec2(soft(p), soft(p + vec2(5.2, 1.3))) - .5; }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float even(float x) { return smoothstep(.22, .78, x); }

vec3 ramp(float t) {
  t = clamp(t, 0., 1.) * ${(SWIRL_COLORS - 1).toFixed(1)};
  vec3 c = colors[0];
  for (int i = 1; i < ${SWIRL_COLORS}; i++) c = mix(c, colors[i], smoothstep(0., 1., t - float(i - 1)));
  return c;
}

// Every colour gets its own pools, so neighbours melt together without the others showing in between.
vec3 pools(vec2 q, float edge) {
  vec3 c = vec3(0.);
  float sum = 0.;
  for (int i = 0; i < ${SWIRL_COLORS}; i++) {
    float n = float(i);
    float w = exp(edge * soft(q + vec2(n * 17.3, n * -9.1)));
    c += colors[i] * w;
    sum += w;
  }
  return c / sum;
}`

const FINISH = `
vec3 rgb(vec3 c) {
  float l = c.x + .3963377774 * c.y + .2158037573 * c.z;
  float m = c.x - .1055613458 * c.y - .0638541728 * c.z;
  float s = c.x - .0894841775 * c.y - 1.291485548 * c.z;
  l = l*l*l; m = m*m*m; s = s*s*s;
  vec3 o = clamp(vec3(4.0767416621*l - 3.3077115913*m + .2309699292*s, -1.2684380046*l + 2.6097574011*m - .3413193965*s,
    -.0041960863*l - .7034186147*m + 1.707614701*s), 0., 1.);
  return mix(12.92 * o, 1.055 * pow(o, vec3(1. / 2.4)) - .055, step(.0031308, o));
}

void main() {
  vec2 p = uv * 2. - 1.;
  // Each part of the picture has its own highlight.
  float part = soft(p * .9 + 1.6 * warp(p * .8 + seed) + seed.yx + 57.);
  glow = mix(mix(glows[1], glows[0], smoothstep(.38, .46, part)), glows[2], smoothstep(.54, .62, part));
  vec3 c = draw(p);
  c.x = clamp(c.x - .025 * dot(p, p), .06, .97);
  gl_FragColor = vec4(rgb(c) + (hash(gl_FragCoord.xy) - .5) / 90., 1.);
}`

interface Painter { gl: WebGLRenderingContext; canvas: HTMLCanvasElement; programs: Map<Look, WebGLProgram | null> }

let painter: Painter | null = null

function setUp(): Painter | null {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false })
  if (!gl) return null
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  return { gl, canvas, programs: new Map() }
}

/** Every look is a program of its own, compiled when first needed. */
function programFor({ gl, programs }: Painter, look: Look): WebGLProgram | null {
  const known = programs.get(look)
  if (known !== undefined) return known
  const program = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, HELPERS + DRAWINGS[look] + FINISH]] as const) {
    const shader = gl.createShader(type)
    if (!shader) return null
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) console.warn('swirl:', look, gl.getShaderInfoLog(shader))
  }
  gl.bindAttribLocation(program, 0, 'p')
  gl.linkProgram(program)
  const ready = gl.getProgramParameter(program, gl.LINK_STATUS) ? program : null
  programs.set(look, ready)
  return ready
}

/** Paints one cover. The same palette, mood, look and seed always give the same picture. */
export async function paint(palette: Palette, mood: Mood, look: Look, seed: number): Promise<Blob | null> {
  if (!painter || painter.gl.isContextLost()) painter = setUp()
  const program = painter && programFor(painter, look)
  if (!painter || !program) return null
  const { gl, canvas } = painter
  const at = (name: string): WebGLUniformLocation | null => gl.getUniformLocation(program, name)
  gl.useProgram(program)
  gl.uniform3fv(at('colors'), palette.colors.flat())
  gl.uniform3fv(at('glows'), palette.glows.flat())
  gl.uniform4f(at('mood'), mood.energy, mood.bright, mood.pulse, mood.melody)
  gl.uniform2f(at('seed'), (seed & 1023) / 16, ((seed >>> 10) & 1023) / 16)
  gl.uniform1f(at('turn'), ((seed >>> 20) / 4096) * Math.PI * 2)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  // toBlob copies the picture right away, before the next paint can replace it.
  return new Promise((done) => canvas.toBlob(done, 'image/webp', 0.92))
}
