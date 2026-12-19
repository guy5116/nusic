// The Milkdrop frame's luminance limiter (security.md §8, ADR-478). Presets are other people's
// code and many strobe with the beat, so nothing butterchurn draws reaches the screen directly:
// every pixel, in linear light, goes through two one-pole low-pass stages (τ = LIMIT_TAU_S each),
// the spectrogram's guard (ADR-472) applied to the whole image. The filter is linear, so the light
// of any area follows the same envelope as its pixels, and no area can swing by 0.1 and back more
// than three times a second whatever the preset does (limiter.test.ts).
//
// WebGL2: the source canvas is uploaded as a texture each frame; the two stages live in half-float
// textures at the source's size, ping-ponged; one pass updates both (two outputs), a second scales
// the result to the canvas and writes sRGB. Scaling is linear too, so it keeps the guarantee.

/** Each stage's time constant, seconds: 0.17 is the least that holds every square wave to 3. */
export const LIMIT_TAU_S = 0.2;

/** One stage's step toward its input over `dt` seconds. */
export const limitStep = (dt: number): number => 1 - Math.exp(-dt / LIMIT_TAU_S);

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const STEP = `#version 300 es
precision highp float;
uniform sampler2D src;
uniform sampler2D s1;
uniform sampler2D s2;
uniform vec2 size;
uniform float k;
layout(location = 0) out vec4 o1;
layout(location = 1) out vec4 o2;
vec3 lin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
void main() {
  vec2 uv = gl_FragCoord.xy / size;
  vec3 x = lin(texture(src, vec2(uv.x, 1.0 - uv.y)).rgb);
  vec3 a = texture(s1, uv).rgb;
  vec3 b = texture(s2, uv).rgb;
  a += (x - a) * k;
  b += (a - b) * k;
  o1 = vec4(a, 1.0);
  o2 = vec4(b, 1.0);
}`;

const OUT = `#version 300 es
precision highp float;
uniform sampler2D s2;
uniform vec2 size;
out vec4 o;
vec3 enc(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() { o = vec4(enc(clamp(texture(s2, gl_FragCoord.xy / size).rgb, 0.0, 1.0)), 1.0); }`;

interface Side {
  fb: WebGLFramebuffer;
  t1: WebGLTexture;
  t2: WebGLTexture;
  w: number;
  h: number;
}

export interface Limiter {
  /** Draws `source` (just rendered) through the limiter, `dt` seconds after the last frame. */
  draw(source: HTMLCanvasElement, dt: number): void;
}

/** Throws when WebGL2, half-float targets or the shaders aren't available. */
export function createLimiter(canvas: HTMLCanvasElement): Limiter {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
  });
  if (!gl) throw new Error('no WebGL2');
  if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float'))
    throw new Error('no half-float render targets');

  const program = (fragment: string): WebGLProgram => {
    const p = gl.createProgram();
    for (const [type, src] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const s = gl.createShader(type);
      if (!s) throw new Error('no shader');
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('limiter shaders');
    return p;
  };
  const step = program(STEP);
  const out = program(OUT);
  const at = (p: WebGLProgram, name: string): WebGLUniformLocation | null =>
    gl.getUniformLocation(p, name);
  gl.useProgram(step);
  gl.uniform1i(at(step, 'src'), 0);
  gl.uniform1i(at(step, 's1'), 1);
  gl.uniform1i(at(step, 's2'), 2);
  gl.useProgram(out);
  gl.uniform1i(at(out, 's2'), 0);

  const texture = (w: number, h: number, half: boolean): WebGLTexture => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (half) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    return t;
  };
  const src = texture(1, 1, false);
  const side = (w: number, h: number): Side => {
    const fb = gl.createFramebuffer();
    const t1 = texture(w, h, true);
    const t2 = texture(w, h, true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t1, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, t2, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw new Error('limiter framebuffer');
    return { fb, t1, t2, w, h };
  };
  const drop = (s: Side): void => {
    gl.deleteFramebuffer(s.fb);
    gl.deleteTexture(s.t1);
    gl.deleteTexture(s.t2);
  };
  // The newest state, and the one written next. Starting black, the first frames fade in.
  let cur = side(1, 1);
  let next = side(1, 1);

  return {
    draw(source, dt) {
      const w = source.width;
      const h = source.height;
      // A new size: the old state is read scaled (by uv), so a resize never flashes.
      if (next.w !== w || next.h !== h) {
        drop(next);
        next = side(w, h);
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, cur.t1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, cur.t2);
      gl.bindFramebuffer(gl.FRAMEBUFFER, next.fb);
      gl.viewport(0, 0, w, h);
      gl.useProgram(step);
      gl.uniform2f(at(step, 'size'), w, h);
      gl.uniform1f(at(step, 'k'), limitStep(dt));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      [cur, next] = [next, cur];

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(out);
      gl.uniform2f(at(out, 'size'), canvas.width, canvas.height);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, cur.t2);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
