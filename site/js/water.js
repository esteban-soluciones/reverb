// Dark water where a sound spreads in rings and comes back weaker: one small shader behind the page. Without WebGL the
// page keeps its dark background.

const VERTEX = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';
const FRAGMENT = `
  precision highp float;
  uniform vec2 size; uniform float time; uniform vec2 at; uniform float rise;
  // One ring that grows, and its echo behind it.
  float ring(float d, float age) {
    float x = d - age * .82;
    float echo = d - (age - 1.35) * .82;
    return exp(-x * x * 7.) * sin(x * 17.) * exp(-age * .34)
         + .5 * step(1.35, age) * exp(-echo * echo * 9.) * sin(echo * 17.) * exp(-age * .34);
  }
  float height(float d) {
    float sum = 0.;
    for (int i = 0; i < 3; i++) sum += ring(d, mod(time + float(i) * 2.6, 7.8));
    return sum * smoothstep(0., .5, d);
  }
  // What the water reflects: a tall blue light, a thin warm one, and a little sky.
  vec3 lights(vec3 r) {
    float up = max(r.y, 0.);
    float a = r.x / max(r.z, .15) - at.x / at.y;
    vec3 c = vec3(.010, .020, .046) + vec3(.02, .055, .14) * exp(-up * 3.);
    c += vec3(.10, .32, .95) * 1.55 * exp(-a * a * 5.5) * exp(-up * 1.7);
    c += vec3(.62, .82, 1.) * 1.5 * exp(-a * a * 95.) * exp(-up * 1.1);
    float w = a + .52;
    c += vec3(1., .74, .42) * .75 * exp(-w * w * 260.) * exp(-up * 1.5);
    return c;
  }
  // The air over the water; the water fades into it, so that no line is seen where they meet.
  vec3 sky(vec3 r) {
    float a = r.x / r.z - at.x / at.y;
    float up = max(r.y, 0.);
    return vec3(.012, .026, .062) * exp(-up * 3.5) + vec3(.05, .15, .42) * .42 * exp(-a * a * 5.) * exp(-up * 3.2);
  }
  void main() {
    vec2 uv = (gl_FragCoord.xy - .5 * size) / size.y;
    vec3 ray = normalize(vec3(uv.x, uv.y - rise, 1.05));
    vec3 c;
    if (ray.y < -.002) {
      float far = -1. / ray.y;
      vec2 p = ray.xz * far;
      vec2 away = p - at;
      float d = length(away) + .0001;
      float slope = (height(d + .012) - height(d - .012)) / .024;
      vec2 swell = .010 * vec2(sin(p.x * 3.1 + time * .7) + sin(p.y * 4.3 - time * .5), cos(p.y * 3.7 + time * .6) + sin(p.x * 5.1 + time * .4));
      float calm = 1. / (1. + far * far * .012);
      vec2 tilt = (away / d * slope * .032 + swell) * calm;
      vec3 n = normalize(vec3(-tilt.x, 1., -tilt.y));
      float edge = pow(1. - max(dot(-ray, n), 0.), 3.);
      c = lights(reflect(ray, n)) * (.10 + 1.05 * edge);
      c += vec3(.16, .42, 1.) * .22 * abs(slope) * .16 * exp(-d * .55);
      c = mix(c, sky(ray), 1. - exp(-far * .05));
    } else {
      c = sky(ray);
    }
    c = 1. - exp(-c * 1.35);
    c = pow(c, vec3(.86));
    c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) * .012; // fine grain, no bands
    gl_FragColor = vec4(max(c, vec3(.0157, .0235, .051)), 1.);
  }`;

/** 30 pictures a second are enough for water. */
const PAUSE = 30;

/**
 * @param {object} options
 * @param {boolean} options.calm a single still picture, always
 * @returns {{hold: (on: boolean) => void}} `hold` stops the water where it is, or lets it go on
 */
export function startWater({ calm }) {
  const canvas = document.getElementById('water');
  const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
  const uniforms = gl && build(gl);
  if (!uniforms) {
    canvas.hidden = true;
    return { hold() {} };
  }

  const hero = document.getElementById('top');
  const last = document.getElementById('open');
  const visible = new Set([hero]);
  let held = false;
  let time = 5; // in seconds; by then the first rings are open
  let x = null;
  let rise = 0;
  let before = 0;
  let turn = 0;

  const besidePhone = () => visible.has(hero) && innerWidth > 860;
  /** Where the sound starts: under the phone in the first screen, and in the middle in the last one. */
  const middle = () => (besidePhone() ? 1.32 : 0);
  /** Where the water ends: behind the phone in the first screen, and lower where there are words over it. */
  const horizon = () => (besidePhone() ? 0.17 : innerWidth > 640 ? -0.2 : -0.27);

  function paint() {
    const scale = Math.min(devicePixelRatio, 1.5) * (innerWidth > 860 ? 0.75 : 0.6);
    const wide = Math.round(canvas.clientWidth * scale);
    const high = Math.round(canvas.clientHeight * scale);
    if (canvas.width !== wide || canvas.height !== high) {
      canvas.width = wide;
      canvas.height = high;
      gl.viewport(0, 0, wide, high);
    }
    gl.uniform2f(uniforms.size, wide, high);
    gl.uniform1f(uniforms.time, time);
    gl.uniform2f(uniforms.at, x, 3.1);
    gl.uniform1f(uniforms.rise, rise);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** The view goes to its place at once, or little by little. */
  function look(part) {
    if (x === null) [x, rise, part] = [0, 0, 1];
    x += (middle() - x) * part;
    rise += (horizon() - rise) * part;
  }

  function frame(now) {
    turn = requestAnimationFrame(frame);
    if (now - before < PAUSE) return;
    time += Math.min(100, now - before) / 1000;
    before = now;
    look(0.06);
    paint();
  }

  function run() {
    cancelAnimationFrame(turn);
    if (visible.size === 0) return;
    if (calm || held) {
      look(1);
      paint();
      return;
    }
    before = performance.now();
    turn = requestAnimationFrame(frame);
  }

  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) visible[isIntersecting ? 'add' : 'delete'](target);
    run();
  });
  observer.observe(hero);
  observer.observe(last);
  addEventListener('resize', () => {
    if (calm || held) run();
  });
  // The browser can take the graphics away, for instance from a page that was hidden for long.
  canvas.addEventListener('webglcontextlost', () => {
    cancelAnimationFrame(turn);
    observer.disconnect();
    visible.clear();
    canvas.hidden = true;
  });
  run();

  return {
    hold(on) {
      held = on;
      run();
    },
  };
}

/** Prepares the drawing, here and in the video. Gives where its values go, or null if this device can't draw it. */
export function build(gl) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  return Object.fromEntries(['size', 'time', 'at', 'rise'].map((name) => [name, gl.getUniformLocation(program, name)]));
}
