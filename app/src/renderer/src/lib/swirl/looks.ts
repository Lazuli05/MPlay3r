import { SWIRL_COLORS } from './colors'

/**
 * One piece of GLSL per look: `vec3 draw(vec2 p)`, with p from -1 to 1, returning an OKLab colour.
 * They share the helpers in paint.ts. `colors` runs from dark to light and `glow` is the highlight.
 */
export const DRAWINGS = {
  clouds: `
vec3 draw(vec2 p) {
  vec2 q = p * 1.15 + seed;
  q += .8 * warp(q);
  vec2 w = .9 * warp(q * 1.3 + 3.);
  float bank = fbm(q * 1.3 + w);
  float lit = fbm(q * 1.3 + w + vec2(-.12, .16));
  vec3 c = pools(q * .75 + .5 * w, 13.);
  float puff = smoothstep(.42, .74, bank);
  c = mix(c, mix(c, colors[${SWIRL_COLORS - 1}], .6) + vec3(.10, 0, 0), puff * .75);
  c = mix(c, glow, smoothstep(.10, -.10, bank - lit) * puff * .45);
  c.x += (bank - lit) * .75;
  return c;
}`,

  water: `
// The net of light on the floor of a pool.
vec3 draw(vec2 p) {
  p = rot(turn * .25) * p;
  vec2 w = warp(p * 1.1 + seed);
  vec2 r = p * 2.7 + 1.1 * w - 250.;
  vec2 k = r;
  float web = 1.;
  for (int i = 0; i < 5; i++) {
    float t = (turn + 20.) * (1. - 3.5 / float(i + 1));
    k = r + vec2(cos(t - k.x) + sin(t + k.y), sin(t - k.y) + cos(t + k.x));
    web += 1. / length(vec2(r.x / (sin(k.x + t) / .005), r.y / (cos(k.y + t) / .005)));
  }
  float light = clamp(pow(abs(1.17 - pow(web / 5., 1.4)), 8.), 0., 1.);
  vec3 c = pools(p * vec2(.75, 1.) + seed + w + .07 * vec2(sin(k.x), cos(k.y)), 13.);
  c = mix(c, glow, .55 * smoothstep(.45, .75, soft(p * 1.1 + seed.yx)));
  c.x += light * .42 - .05;
  c.yz *= 1. - light * .3;
  return c;
}`,

  vortex: `
vec3 draw(vec2 p) {
  vec2 o = p - vec2(hash(seed) - .5, hash(seed.yx) - .5) * .45;
  float d = length(o);
  vec2 q = rot((turn > 3.14 ? 1. : -1.) * mix(2.8, 5.6, mood.x) * exp(-d * 1.9)) * o;
  q += .28 * warp(q * 2. + seed);
  float bands = soft(rot(turn) * q * vec2(1.1, 3.4) + seed);
  float fine = noise(rot(turn) * q * vec2(2., 13.) + seed);
  vec3 c = ramp(even(bands * .9 + fine * .1));
  c = mix(c, glow, .8 * smoothstep(.60, .72, noise(rot(turn) * q * vec2(1.3, 5.) + seed.yx)));
  c.x += (fine - .5) * .07 - .10 * exp(-d * d * 14.);
  return c;
}`,

  aurora: `
vec3 draw(vec2 p) {
  p = rot((turn - 3.14) * .14) * p;
  vec3 c = mix(colors[0], colors[1], .35 * soft(p * 1.2 + seed)) * vec3(.8, 1., 1.);
  for (int i = 0; i < 4; i++) {
    float n = float(i);
    float x = p.x * (1.1 + n * .25) + seed.x + n * 3.7;
    float y = p.y + .62 - n * .36 + .75 * (soft(vec2(x, n + seed.y)) - .5) + .12 * sin(x * 3. + n);
    float rays = .62 + .38 * noise(vec2(x * 9. + y * .8, n * 5.));
    float sheen = y > 0. ? exp(-y * 2.7) : exp(y * 13.);
    vec3 tint = n < .5 ? colors[2] : n < 1.5 ? colors[4] : n < 2.5 ? glow : colors[1] + vec3(.18, 0, 0);
    c = mix(c, tint, clamp(sheen * rays * 1.05, 0., .94));
  }
  return c;
}`,

  marble: `
vec3 draw(vec2 p) {
  vec2 q = rot(turn) * p * 1.05 + seed;
  vec2 w = warp(q * 1.1);
  vec2 v = warp(q * 1.2 + 3.2 * w);
  float t = soft(q + 3. * v);
  vec3 c = ramp(even(t));
  c = mix(c, glow, smoothstep(.62, .70, soft(q * 1.4 + 2.4 * v + 11.)));
  float vein = abs(fract(t * 7. + w.x) - .5) * 2.;
  c.x += .085 * smoothstep(.80, 1., vein) - .06 * smoothstep(.35, 0., vein);
  return c;
}`,

  // Drops on still water.
  ripples: `
vec3 draw(vec2 p) {
  vec3 c = pools(p * .55 + seed, 11.);
  float sum = 0.;
  for (int i = 0; i < 3; i++) {
    float n = float(i);
    vec2 o = vec2(hash(seed + n * 3.1), hash(seed.yx + n * 5.7)) * 1.9 - .95;
    float d = length((p - o) * vec2(1., 1.25)) + .05 * soft(p * 2. + seed);
    sum += sin(d * mix(17., 30., hash(seed + n)) - n * 2.) * exp(-d * mix(1.5, 1., mood.x)) * (n < .5 ? 1. : .6);
  }
  c = mix(c, glow, .75 * smoothstep(.12, .62, sum));
  c.x += sum * .13;
  return c;
}`,

  // Folded satin.
  silk: `
float fold(vec2 q) { return sin(soft(q + 1.5 * warp(q * .8)) * mix(11., 19., mood.x) + q.x * 1.5); }
vec3 draw(vec2 p) {
  vec2 q = rot(turn) * p * .62 + seed;
  float h = fold(q);
  vec2 slope = vec2(fold(q + vec2(.012, 0)) - h, fold(q + vec2(0, .012)) - h) / .012;
  vec3 normal = normalize(vec3(-slope * .16, 1.));
  float lit = dot(normal, normalize(vec3(.5, .6, .75)));
  vec3 c = ramp(even(soft(q * .9 + 9.) * .8 + h * .1 + .1));
  c = mix(c, glow, .6 * smoothstep(.45, .62, soft(q * 1.1 + 31.)));
  c.x += (lit - .62) * .42 + .22 * pow(max(lit, 0.), 22.);
  return c;
}`,

  // Ink let loose in a glass of water.
  ink: `
vec3 draw(vec2 p) {
  vec2 q = rot(turn) * p * .95 + seed;
  vec2 w = warp(q * 1.1);
  float d = fbm(q + 2.6 * w + 1.2 * warp(q * 2.2 + 3. * w));
  bool light = mood.y > .62;
  vec3 back = light ? colors[${SWIRL_COLORS - 1}] + vec3(.05, 0, 0) : colors[0] - vec3(.05, 0, 0);
  back.yz *= .6;
  float dense = smoothstep(.40, .62, d);
  vec3 c = mix(back, light ? mix(pools(q * .8 + w, 12.), colors[1], .35) : pools(q * .8 + w, 12.), dense);
  float rim = smoothstep(.40, .49, d) * smoothstep(.60, .49, d);
  c = mix(c, glow, rim * .85);
  c.x += (fbm(q * 2.3 + 4. * w) - .48) * .3 * dense;
  return c;
}`,

  // Cut glass.
  crystal: `
vec3 draw(vec2 p) {
  vec2 q = rot(turn) * p * mix(1.7, 3.1, mood.x) + seed;
  q += .25 * warp(q * .5);
  vec2 cell = floor(q), at = vec2(0.), id = vec2(0.);
  float near = 9., next = 9.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec2 o = g + vec2(hash(cell + g), hash(cell + g + 41.3)) - (q - cell);
    float d = dot(o, o);
    if (d < near) { next = near; near = d; at = o; id = cell + g; }
    else if (d < next) next = d;
  }
  float r = hash(id + 7.7);
  float a = atan(at.y, at.x);
  float facet = floor((a / 6.2832 + r) * 5.);
  float f = hash(id + facet * 1.7);
  vec3 c = ramp(even(soft(id * .33 + seed)) * .75 + f * .25);
  if (r > .74) c = mix(c, glow, .85);
  c.x += (f - .5) * .2 + (.35 - sqrt(near)) * .16;
  float edge = sqrt(next) - sqrt(near);
  c.x += .22 * smoothstep(.055, 0., edge);
  return c;
}`,

  flames: `
vec3 draw(vec2 p) {
  p.x *= turn > 3.14 ? 1. : -1.;
  vec2 q = vec2(p.x * 2.1 + p.y * .3, p.y * .8 - 3.) + seed;
  vec2 w = warp(q * vec2(1.3, .9));
  q += vec2(1.3, .7) * w;
  float body = soft(q * vec2(1.5, .8)) * .6 + fbm(q * vec2(2.6, 1.3) + 2. * w) * .62;
  float heat = body - p.y * .34 - .12;
  vec3 c = mix(colors[0] - vec3(.05, 0, 0), colors[1], smoothstep(.12, .36, heat));
  c = mix(c, colors[2], smoothstep(.32, .46, heat));
  c = mix(c, glow, smoothstep(.42, .60, heat));
  c = mix(c, colors[${SWIRL_COLORS - 1}] + vec3(.04, 0, 0), smoothstep(.68, .92, heat));
  c.x += (fbm(q * vec2(4., 1.4)) - .48) * .16;
  return c;
}`,

  // Stage lights through haze.
  beams: `
vec3 draw(vec2 p) {
  float side = hash(seed) > .5 ? 1. : -1.;
  vec3 c = mix(colors[0] - vec3(.03, 0, 0), colors[1], .5 * soft(p * 1.1 + seed));
  for (int i = 0; i < 3; i++) {
    float n = float(i);
    vec2 o = vec2((n - 1.) * .95 * side + .3 * (hash(seed + n) - .5), 1.25);
    vec2 v = p - o;
    float d = length(v), a = atan(v.x, -v.y);
    float rays = smoothstep(.42, .78, soft(vec2(a * mix(3.5, 7., mood.x) + n * 9. + seed.x, n * 3.)));
    rays *= exp(-d * .55) * (.85 + .3 * fbm(p * 2.5 + seed + n));
    vec3 tint = n < .5 ? glow : n < 1.5 ? colors[${SWIRL_COLORS - 1}] : colors[3];
    c = mix(c, tint, clamp(rays * 1.35, 0., .92));
    c.x += .10 * exp(-d * d * 5.);
  }
  c = mix(c, colors[2], .35 * smoothstep(-.3, -1.1, p.y + .5 * soft(p * 2. + seed)));
  return c;
}`,

  nebula: `
vec3 draw(vec2 p) {
  vec2 q = rot(turn) * p * .85 + seed;
  vec2 w = warp(q * 1.1);
  float gas = fbm(q * 1.2 + 1.8 * w);
  float lane = fbm(q * 2.2 + 2.6 * w + 13.);
  vec3 c = colors[0] * vec3(.62, .8, .8);
  float lit = smoothstep(.24, .60, gas);
  c = mix(c, pools(q * .75 + .6 * w, 12.), lit * .9);
  c = mix(c, glow + vec3(.06, 0, 0), .85 * smoothstep(.44, .62, gas) * smoothstep(.62, .38, lane));
  c.x -= .24 * smoothstep(.48, .66, lane) * lit;
  for (int i = 0; i < 3; i++) {
    vec2 s = p * (9. + float(i) * 9.) + seed * 3.;
    vec2 g = floor(s);
    float r = hash(g + float(i) * 17.);
    vec2 o = vec2(hash(g + 3.3), hash(g + 8.1)) * .6 + .2;
    float star = smoothstep(.10 + .10 * r, 0., length(fract(s) - o)) * step(.91, r);
    c = mix(c, vec3(.97, c.yz * .2), star * (1. - lit * .5));
  }
  return c;
}`,

  // A slice of polished stone.
  agate: `
vec3 draw(vec2 p) {
  vec2 o = vec2(hash(seed + 1.), hash(seed.yx + 2.)) * 1.2 - .6;
  vec2 q = rot(turn) * (p - o);
  float d = length(q * vec2(1., 1.35)) + .85 * (soft(q * 1.3 + seed) - .5) + .12 * (soft(q * 4. + seed) - .5);
  float t = d * mix(6.5, 10., mood.x) + 20.;
  float id = floor(t), f = fract(t);
  vec3 a = ramp(hash(vec2(id, seed.x)) * .8 + .2 * sin(id) * .5 + .1);
  vec3 b = ramp(hash(vec2(id + 1., seed.x)) * .8 + .2 * sin(id + 1.) * .5 + .1);
  if (hash(vec2(id, 5.5)) > .72) a = glow;
  if (hash(vec2(id + 1., 5.5)) > .72) b = glow;
  vec3 c = mix(a, b, smoothstep(.90, 1., f));
  c.x += .05 * sin(f * 25.) * hash(vec2(id, 9.)) + (f - .5) * .07;
  float core = smoothstep(.20, .10, d);
  c = mix(c, colors[${SWIRL_COLORS - 1}] + vec3(.05 + .10 * (noise(q * 22.) - .5), 0, 0), core * .9);
  return c;
}`,

  // Lights out of focus.
  bokeh: `
vec3 draw(vec2 p) {
  vec3 c = pools(p * .5 + seed, 11.);
  c.x = c.x * .55 + .06;
  for (int i = 0; i < 26; i++) {
    float n = float(i);
    vec2 o = vec2(hash(seed + n * 1.37), hash(seed.yx + n * 2.11)) * 2.4 - 1.2;
    o.y = mix(o.y, o.x * .6 * (turn > 3.14 ? 1. : -1.), .55);
    float r = mix(.07, .36, pow(hash(vec2(n, seed.x)), 1.8));
    float d = length(p - o) / r;
    float blur = mix(.05, .35, hash(vec2(seed.y, n)));
    float disc = smoothstep(1. + blur, 1. - blur, d);
    float rim = disc * smoothstep(.65, 1., d);
    float pick = hash(vec2(n * 3.3, seed.y));
    vec3 tint = pick < .38 ? glow : pick < .6 ? colors[2] : pick < .82 ? colors[3] : colors[${SWIRL_COLORS - 1}];
    c = mix(c, tint, disc * mix(.22, .62, hash(vec2(n, 4.4))));
    c.x += rim * .07;
  }
  return c;
}`
} as const
