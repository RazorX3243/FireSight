// Ризик як жива сцена (DESIGN.md §7, сцена 4): невеликий ліс сохне або зеленіє залежно від балу.
// Вантажиться з risk.js лише при першій панелі з даними.
//
// FS.riskForest() → { mount(box), setScore(score) }
// Бал 0 — живий зелений ліс (кольори етапу alive з §2.5). Що вищий бал, то жовтіша хвоя (drought),
// а з рівня «дуже високий» частина дерев стоїть голими. Перехід між балами — плавний (≈0.9 с),
// дерева хитаються від вітру. Це ілюстрація балу, а не модель конкретного лісу — так і підписано.
// Без WebGL або на слабкому пристрої — пласка 2D-версія з тими самими кольорами.

(() => {
  const rgb01 = (name) => FS.rgb(name).map((v) => v / 255);
  const mixRgb = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  // Дерева: детерміновано, щоб лісок не «перетасовувався» між кліками.
  function makeTrees(count) {
    let s = 7;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const trees = [];
    for (let i = 0; i < count; i++) {
      const z = -rnd() * 7;                       // глибина: 0 — край, −7 — далеко
      const x = (rnd() - 0.5) * (16 + -z * 1.6);  // далі — ширше (перспектива)
      trees.push({ x, z, h: 0.8 + rnd() * 0.9, seed: rnd() });
    }
    return trees.sort((a, b) => a.z - b.z);
  }

  FS.riskForest = function riskForest() {
    let dry = 0, target = 0;
    let stage = null, uniforms = null, draw2d = null, box = null;
    const palette = () => ({
      skyWet: rgb01("story-alive-sky"), skyDry: rgb01("story-drought-sky"), haze: rgb01("story-drought-light"),
      leaf: rgb01("story-alive-ground"), leafDry: rgb01("story-drought-ground"), leafDead: rgb01("risk-4"),
      groundWet: rgb01("risk-1"), groundDry: rgb01("story-drought-ground"), trunk: rgb01("text"),
    });

    function build() {
      const p = palette();
      stage = FS.stage(box, {
        minTier: "high", // декоративна сцена: на слабких пристроях — одразу 2D
        alpha: false,
        setup({ THREE, scene, camera }) {
          const v3 = (a) => new THREE.Vector3(...a);
          const trees = makeTrees(120);
          uniforms = {
            uDry: { value: dry }, uTime: { value: 0 },
            cLeaf: { value: v3(p.leaf) }, cLeafDry: { value: v3(p.leafDry) }, cLeafDead: { value: v3(p.leafDead) },
            cTrunk: { value: v3(p.trunk) }, cSkyWet: { value: v3(p.skyWet) }, cSkyDry: { value: v3(p.skyDry) },
            cGroundWet: { value: v3(p.groundWet) }, cGroundDry: { value: v3(p.groundDry) }, cHaze: { value: v3(p.haze) },
          };
          const fogFrag = `
            float fogK = smoothstep(4.0, 16.0, vDist);
            vec3 sky = mix(cSkyWet, cSkyDry, smoothstep(0.1, 0.8, uDry));
            c = mix(c, sky, fogK * 0.75);`;

          // Небо: великий фон за деревами, тон від вологого до сухого, внизу — марево.
          const sky = new THREE.Mesh(new THREE.PlaneGeometry(80, 20), new THREE.ShaderMaterial({
            uniforms, depthWrite: false,
            vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
            fragmentShader: `uniform float uDry; uniform vec3 cSkyWet; uniform vec3 cSkyDry; uniform vec3 cHaze; varying vec2 vUv;
              void main() { vec3 c = mix(cSkyWet, cSkyDry, smoothstep(0.1, 0.8, uDry));
                c = mix(c, cHaze, (1.0 - smoothstep(0.42, 0.6, vUv.y)) * smoothstep(0.55, 1.0, uDry) * 0.6);
                gl_FragColor = vec4(c, 1.0); }`,
          }));
          sky.position.set(0, 4, -20);
          scene.add(sky);

          const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 30), new THREE.ShaderMaterial({
            uniforms,
            vertexShader: `varying float vDist; void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vDist = -mv.z; gl_Position = projectionMatrix * mv; }`,
            fragmentShader: `uniform float uDry; uniform vec3 cGroundWet; uniform vec3 cGroundDry; uniform vec3 cSkyWet; uniform vec3 cSkyDry; varying float vDist;
              void main() { vec3 c = mix(cGroundWet, cGroundDry, smoothstep(0.05, 0.75, uDry)) * 0.92; ${fogFrag} gl_FragColor = vec4(c, 1.0); }`,
          }));
          ground.rotation.x = -Math.PI / 2;
          ground.position.z = -8;
          scene.add(ground);

          const seeds = new Float32Array(trees.map((t) => t.seed));
          const place = (mesh, geo) => {
            const m = new THREE.Matrix4();
            trees.forEach((t, i) => { m.makeScale(t.h, t.h, t.h); m.setPosition(t.x, 0, t.z); mesh.setMatrixAt(i, m); });
            geo.setAttribute("aSeed", new THREE.InstancedBufferAttribute(seeds, 1));
            mesh.frustumCulled = false;
            scene.add(mesh);
          };

          const trunkGeo = new THREE.CylinderGeometry(0.035, 0.06, 1.3, 5);
          trunkGeo.translate(0, 0.65, 0);
          place(new THREE.InstancedMesh(trunkGeo, new THREE.ShaderMaterial({
            uniforms,
            vertexShader: `attribute float aSeed; varying float vDist;
              void main() { vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0); vDist = -mv.z; gl_Position = projectionMatrix * mv; }`,
            fragmentShader: `uniform float uDry; uniform vec3 cTrunk; uniform vec3 cSkyWet; uniform vec3 cSkyDry; varying float vDist;
              void main() { vec3 c = cTrunk; ${fogFrag} gl_FragColor = vec4(c, 1.0); }`,
          }), trees.length), trunkGeo);

          // Крона-конус: колір, «облисіння» і хитання рахує шейдер.
          const crownGeo = new THREE.ConeGeometry(0.42, 1.25, 7);
          crownGeo.translate(0, 1.15, 0);
          place(new THREE.InstancedMesh(crownGeo, new THREE.ShaderMaterial({
            uniforms,
            vertexShader: `attribute float aSeed; uniform float uDry; uniform float uTime;
              varying float vSeed; varying vec3 vN; varying float vDist; varying float vY;
              void main() {
                float bare = smoothstep(0.0, 0.08, uDry - (0.62 + aSeed * 0.6));
                vec3 p = position;
                p.xz *= 1.0 - bare * 0.85;
                p.y = mix(p.y, 1.3, bare * 0.8);
                p.x += sin(uTime * 1.1 + aSeed * 6.283) * 0.05 * max(0.0, p.y - 0.5) * (1.0 - uDry * 0.6);
                vSeed = aSeed; vN = normal; vY = position.y;
                vec4 mv = modelViewMatrix * instanceMatrix * vec4(p, 1.0); vDist = -mv.z;
                gl_Position = projectionMatrix * mv;
              }`,
            fragmentShader: `uniform float uDry; uniform vec3 cLeaf; uniform vec3 cLeafDry; uniform vec3 cLeafDead; uniform vec3 cSkyWet; uniform vec3 cSkyDry;
              varying float vSeed; varying vec3 vN; varying float vDist; varying float vY;
              void main() {
                float d = clamp(uDry + (vSeed - 0.5) * 0.3, 0.0, 1.0);
                vec3 c = mix(cLeaf, cLeafDry, smoothstep(0.15, 0.7, d));
                c = mix(c, cLeafDead, smoothstep(0.72, 1.0, d) * 0.85);
                c *= 0.78 + 0.22 * vN.x + 0.1 * (vY - 0.6);
                ${fogFrag}
                gl_FragColor = vec4(c, 1.0);
              }`,
          }), trees.length), crownGeo);

          camera.fov = 28;
          camera.near = 0.1;
          camera.far = 100;
          camera.updateProjectionMatrix();
        },
        frame({ t, dt, camera }) {
          // Бал змінився — ліс плавно «доганяє» його (експоненційне згасання, ≈0.9 с).
          dry += (target - dry) * (1 - Math.exp(-dt * 4.5));
          if (!uniforms) return;
          uniforms.uDry.value = dry;
          uniforms.uTime.value = t;
          camera.position.set(Math.sin(t * 0.08) * 0.8, 1.35, 8.5);
          camera.lookAt(Math.sin(t * 0.08) * 0.4, 0.95, 0);
        },
        fallback(el) {
          const canvas = document.createElement("canvas");
          el.appendChild(canvas);
          const trees = makeTrees(46);
          draw2d = () => {
            const w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight), dpr = Math.min(2, devicePixelRatio || 1);
            canvas.width = w * dpr; canvas.height = h * dpr;
            const ctx = canvas.getContext("2d");
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            const css = (a) => `rgb(${a.map((v) => Math.round(v * 255)).join(",")})`;
            const sky = mixRgb(p.skyWet, p.skyDry, smooth(0.1, 0.8, dry));
            ctx.fillStyle = css(sky); ctx.fillRect(0, 0, w, h);
            const horizon = h * 0.62;
            ctx.fillStyle = css(mixRgb(p.groundWet, p.groundDry, smooth(0.05, 0.75, dry)).map((v) => v * 0.92));
            ctx.fillRect(0, horizon, w, h - horizon);
            for (const t of trees) {
              const depth = 1 + -t.z / 3.5;
              const x = w / 2 + (t.x / depth) * (w / 18), base = horizon + (h - horizon) * (1 - -t.z / 7) * 0.9;
              const th = (h * 0.55 * t.h) / depth, tw = th * 0.38;
              const d = Math.min(1, Math.max(0, dry + (t.seed - 0.5) * 0.3));
              let c = mixRgb(p.leaf, p.leafDry, smooth(0.15, 0.7, d));
              c = mixRgb(c, p.leafDead, smooth(0.72, 1, d) * 0.85);
              c = mixRgb(c, sky, smooth(0, 1, -t.z / 7) * 0.6);
              const bare = dry - (0.62 + t.seed * 0.6) > 0.04;
              ctx.strokeStyle = css(p.trunk); ctx.lineWidth = 1;
              ctx.beginPath(); ctx.moveTo(x, base); ctx.lineTo(x, base - th); ctx.stroke();
              if (bare) continue;
              ctx.fillStyle = css(c);
              ctx.beginPath(); ctx.moveTo(x, base - th); ctx.lineTo(x - tw / 2, base - th * 0.2); ctx.lineTo(x + tw / 2, base - th * 0.2); ctx.closePath(); ctx.fill();
            }
          };
          draw2d();
        },
      });
    }

    return {
      mount(el) {
        if (box === el) return;
        stage?.destroy();
        uniforms = null; draw2d = null;
        box = el;
        if (!el.querySelector(".bp-stage-note")) el.insertAdjacentHTML("beforeend", `<div class="bp-stage-note">Ілюстрація: так виглядає ліс за такого балу</div>`);
        build();
      },
      setScore(score) {
        target = Math.min(1, Math.max(0, score / 100));
        if (FS.motion.reduced || !uniforms) dry = target;
        if (uniforms) { uniforms.uDry.value = dry; if (FS.motion.reduced) stage.renderOnce?.(); }
        draw2d?.();
      },
    };
  };
})();
