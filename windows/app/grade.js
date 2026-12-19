"use strict";
// Коррекция картинки с пульта (кельвины, экспозиция, контраст, насыщенность) для выходов Studio — виртуальных
// камер и NDI. Те же формулы, что GLAZOK.applyGrade в config.js (SVG-фильтр на пульте), но на видеокарте.
const VS = `#version 300 es
in vec2 p;
out vec2 uv;
void main() {
  // строка 0 результата readPixels — нижняя строка буфера; кладём туда верх кадра, чтобы кадр вышел сверху вниз
  uv = vec2((p.x + 1.0) * 0.5, (p.y + 1.0) * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`;
const FS = `#version 300 es
precision highp float;
uniform sampler2D tex;
uniform vec3 gain;
uniform float off;
uniform float sat;
in vec2 uv;
out vec4 o;
void main() {
  vec3 c = clamp(texture(tex, uv).rgb * gain + off, 0.0, 1.0);
  float s = sat;
  mat3 m = mat3(0.213 + 0.787 * s, 0.213 - 0.213 * s, 0.213 - 0.213 * s,
                0.715 - 0.715 * s, 0.715 + 0.285 * s, 0.715 - 0.715 * s,
                0.072 - 0.072 * s, 0.072 - 0.072 * s, 0.072 + 0.928 * s);
  o = vec4(clamp(m * c, 0.0, 1.0), 1.0);
}`;

const NEUTRAL = { k: 6500, ev: 0, c: 1, s: 1 };

/** Разбирает коррекцию из data-атрибута; null — коррекции нет (картинка как есть). */
function parseGrade(text) {
  if (!text) return null;
  let g;
  try { g = Object.assign({}, NEUTRAL, JSON.parse(text)); } catch { return null; }
  for (const k of Object.keys(NEUTRAL)) if (typeof g[k] !== "number" || !isFinite(g[k])) g[k] = NEUTRAL[k];
  if (g.k === 6500 && !g.ev && g.c === 1 && g.s === 1) return null;
  return g;
}

class GradeGL {
  constructor() {
    this.canvas = new OffscreenCanvas(2, 2);
    const gl = this.canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error("WebGL2 недоступен");
    this.gl = gl;
    const shader = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    this.u = { gain: gl.getUniformLocation(prog, "gain"), off: gl.getUniformLocation(prog, "off"), sat: gl.getUniformLocation(prog, "sat") };
  }

  /** source — VideoFrame или canvas; результат RGBA сверху вниз в out (w*h*4). */
  render(source, w, h, g, out) {
    const gl = this.gl;
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    const wb = Math.max(-1, Math.min(1, (g.k - 6500) / 3500));    // выше K — теплее
    const gain = Math.pow(2, g.ev);
    gl.uniform3f(this.u.gain, gain * (1 + 0.3 * wb) * g.c, gain * (1 - Math.abs(wb) * 0.04) * g.c, gain * (1 - 0.3 * wb) * g.c);
    gl.uniform1f(this.u.off, 0.5 - 0.5 * g.c);
    gl.uniform1f(this.u.sat, g.s);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
  }
}

module.exports = { GradeGL, parseGrade };
