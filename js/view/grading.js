// Final colour grade, applied after tone mapping (display-space input):
// desaturation that spares blood reds, cold shadows / warm highlights, a gentle S-curve,
// vignette and animated film grain. Visual only.

export const GradingShader = {
  name: 'GradingShader',
  uniforms: {
    tDiffuse: { value: null },
    time: { value: 0 },
    saturation: { value: 0.78 },  // 1 = untouched
    redKeep: { value: 0.75 },     // how much saturation strong reds keep (blood, embers)
    contrast: { value: 0.12 },
    shadowTint: { value: [0.9, 0.97, 1.12] },
    highlightTint: { value: [1.06, 1.0, 0.92] },
    vignette: { value: 0.42 },
    grain: { value: 0.045 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float time, saturation, redKeep, contrast, vignette, grain;
    uniform vec3 shadowTint, highlightTint;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
      // Strong, dominant reds (blood) keep more of their colour.
      float red = clamp((c.r - max(c.g, c.b)) * 3.0, 0.0, 1.0);
      float sat = mix(saturation, 1.0, red * redKeep);
      c = mix(vec3(luma), c, sat);
      // Split tone: cold shadows, slightly warm highlights.
      c *= mix(shadowTint, highlightTint, smoothstep(0.05, 0.65, luma));
      // Gentle S-curve around mid grey.
      c = mix(c, c * c * (3.0 - 2.0 * c), contrast);
      // Vignette.
      vec2 d = vUv - 0.5;
      c *= 1.0 - vignette * smoothstep(0.25, 0.85, length(d * vec2(1.15, 1.0)) * 1.25);
      // Film grain, strongest in the mid-tones.
      float g = hash(vUv * vec2(1931.0, 1173.0) + fract(time * 7.13)) - 0.5;
      c += g * grain * (1.0 - abs(luma - 0.45) * 1.4);
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`,
};
