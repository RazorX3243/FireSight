// «Пожежа зсередини»: 3D-оповідь, яку веде скрол. Гілка D (DESIGN.md §6 п.14, §7 сцена 1).
// FS.storyForest(container) → { setProgress(s), destroy() }, де s — від 0 до 6 (шість розділів):
//   0 живий ліс · 1 посуха · 2 іскра і низовий вогонь · 3 верхова пожежа · 4 попіл · 5 відновлення.
// Ліс — інстансинг (стовбур + три конуси в одній геометрії), вогонь, іскри й дим — частинки з шейдерами.
// Усі кольори — з токенів (FS.color / FS.storyStage), нових кольорів тут немає.
// Без WebGL — 2D-версія на canvas з тією самою оповіддю (storyForest2d нижче).

(() => {
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
  const lerp = (a, b, t) => a + (b - a) * t;

  // Ключі палітри за положенням у розповіді (s): небо/земля/світло перетікають між етапами.
  const PALETTE_KEYS = [[0, "alive"], [0.85, "alive"], [1.55, "drought"], [2.15, "drought"], [2.75, "fire"], [4.0, "fire"], [4.45, "ash"], [5.0, "ash"], [5.6, "regrow"], [6, "regrow"]];
  function paletteAt(s) {
    for (let i = 1; i < PALETTE_KEYS.length; i++) {
      const [s1, b] = PALETTE_KEYS[i];
      if (s <= s1) { const [s0, a] = PALETTE_KEYS[i - 1]; return { a, b, t: s1 === s0 ? 1 : smooth(s0, s1, s) }; }
    }
    return { a: "regrow", b: "regrow", t: 1 };
  }

  // Сценарій: як від s залежать сухість, фронт вогню, верхова пожежа, дим, паростки.
  const IGN = { x: -4, z: 2 };          // де падає іскра
  function script(s) {
    const surfR = smooth(2.05, 2.95, s) * 13;           // низовий фронт розходиться від іскри
    const crownR = Math.pow(smooth(2.95, 4.35, s), 1.6) * 150;         // верхова пожежа біжить за вітром
    return {
      dry: smooth(0.9, 1.75, s),
      spark: smooth(1.85, 2.05, s) * (1 - smooth(2.3, 2.6, s)),
      R: surfR + crownR,
      band: lerp(9, 26, smooth(2.9, 3.4, s)),
      crown: smooth(2.95, 3.3, s) * (1 - smooth(3.95, 4.35, s)),
      crownBurnt: smooth(2.95, 3.6, s),
      fire: smooth(2.0, 2.3, s) * (1 - smooth(4.0, 4.45, s)),
      smoke: smooth(2.2, 3.2, s) * (1 - 0.75 * smooth(4.3, 5.2, s)),
      grow: smooth(5.0, 5.95, s),
      wind: lerp(0.35, 1, smooth(0.9, 1.8, s)) * (1 - 0.6 * smooth(4.2, 5.2, s)),
      fog: lerp(lerp(0.011, 0.015, smooth(0.9, 1.7, s)), 0.017, smooth(2.6, 3.3, s)) * (1 - 0.4 * smooth(4.4, 5.8, s)),
      smolder: smooth(3.9, 4.3, s) * (1 - smooth(4.9, 5.4, s)),
    };
  }

  // Ефективна відстань від іскри: за вітром (−z, трохи +x) вогонь іде у 2.4 раза швидше.
  const GLSL_BURN = `
    float hash21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
    float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
      return mix(mix(hash21(i),hash21(i+vec2(1,0)),f.x), mix(hash21(i+vec2(0,1)),hash21(i+vec2(1,1)),f.x), f.y); }
    float burnDist(vec2 xz){
      vec2 d = xz - vec2(${IGN.x.toFixed(1)}, ${IGN.z.toFixed(1)});
      float along = -d.y + 0.35*d.x;
      float across = d.x + 0.35*d.y;
      if (along > 0.) along /= 2.4;
      return max(0.6, length(vec2(across, along)) + (vnoise(xz*0.08)-.5)*9.);
    }`;
  function burnDistJs(x, z) {
    const dx = x - IGN.x, dz = z - IGN.z;
    let along = -dz + 0.35 * dx; const across = dx + 0.35 * dz;
    if (along > 0) along /= 2.4;
    return Math.hypot(across, along);
  }

  // Камера: сім ключових точок (s = 0…6), між ними — крива Кетмелла — Рома.
  const CAM = [
    [[0, 1.7, 30], [0, 3.2, -10]],      // живий ліс: між стовбурами
    [[7, 2.4, 22], [-2, 2.6, -8]],      // посуха: трохи вбік, видно жовтизну
    [[1, 1.15, 11], [-4, 0.4, 2]],      // іскра: низько, біля землі
    [[12, 15, 30], [-2, 5, -14]],       // верхова: над кронами
    [[2, 36, 58], [0, 0, -22]],         // попіл: широкий план згарища
    [[-1, 1.05, 12], [-4, 0.7, 1]],     // відновлення: знову біля землі, паростки
    [[3, 2.6, 22], [-3, 1.4, -4]],      // кінець: трохи відступили
  ];

  function treeGeometry(THREE) {
    // Стовбур + три яруси хвої; атрибут aPart: 0 — кора, 1 — хвоя.
    const parts = [
      [new THREE.CylinderGeometry(0.1, 0.17, 2.6, 6, 1, true).translate(0, 1.3, 0), 0],
      [new THREE.ConeGeometry(1.25, 2.4, 7).translate(0, 2.7, 0), 1],
      [new THREE.ConeGeometry(0.98, 2.1, 7).translate(0, 3.7, 0), 1],
      [new THREE.ConeGeometry(0.68, 1.8, 7).translate(0, 4.6, 0), 1],
    ];
    const pos = [], nor = [], part = [];
    for (const [g0, p] of parts) {
      const g = g0.toNonIndexed();
      pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array);
      for (let i = 0; i < g.attributes.position.count; i++) part.push(p);
      g.dispose(); g0.dispose();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute("aPart", new THREE.Float32BufferAttribute(part, 1));
    return g;
  }

  // Шейдер частинок вогню: життя → підйом, колір «чорного тіла» від білого до темного жару.
  const FLAME_VS = `
    ${GLSL_BURN}
    attribute float aSeed; attribute float aKind; attribute float aH;
    uniform float uTime, uR, uBand, uCrown, uFire, uWind, uScale, uSpark;
    varying float vLife; varying float vA;
    void main(){
      float since = uR - burnDist(position.xz);
      float heat = since > 0. ? clamp(1. - since/uBand, 0., 1.) : 0.;
      float spd = mix(1.4, 0.9, aKind);
      float life = fract(uTime*spd*0.55 + aSeed*7.13);
      float h = mix(1.6, 3.4 + aH*1.6, aKind);
      vec3 p = position;
      p.y += (aKind > .5 ? 2.0 + aH*2.2 : 0.) + life*h*(0.5+0.5*heat);
      p.x += sin(uTime*3. + aSeed*30.)*0.18*life + life*life*0.9*uWind;
      p.z -= life*life*1.4*uWind;
      float vis = aKind > .5 ? uCrown : 1.;
      // іскра — перша мить: світиться лише точка біля місця займання
      float sparkPt = uSpark * step(length(position.xz - vec2(${IGN.x.toFixed(1)}, ${IGN.z.toFixed(1)})), 1.2);
      vA = max(heat * vis, sparkPt) * uFire;
      vLife = life;
      vec4 mv = modelViewMatrix * vec4(p, 1.);
      gl_Position = projectionMatrix * mv;
      float size = mix(1.6, 0.4, life) * mix(1.0, 4.5, aKind) * (0.6 + 0.6*heat);
      gl_PointSize = vA > 0.001 ? size * uScale / -mv.z : 0.;
    }`;
  const FLAME_FS = `
    uniform vec3 uF1, uF2, uF3, uF4;
    varying float vLife; varying float vA;
    void main(){
      vec2 c = gl_PointCoord - .5; float r = length(c)*2.;
      if (r > 1.) discard;
      float core = pow(1. - r, 1.6);
      vec3 col = vLife < .2 ? mix(uF4, uF3, vLife/.2) : vLife < .55 ? mix(uF3, uF2, (vLife-.2)/.35) : mix(uF2, uF1, (vLife-.55)/.45);
      float a = core * vA * (1. - smoothstep(.6, 1., vLife));
      gl_FragColor = vec4(col * a, a);
    }`;

  // Іскри (жаринки): летять високо за вітром, крихітні.
  const EMBER_VS = `
    ${GLSL_BURN}
    attribute float aSeed;
    uniform float uTime, uR, uBand, uFire, uWind, uScale;
    varying float vA; varying float vLife;
    void main(){
      float since = uR - burnDist(position.xz);
      float heat = since > 0. ? clamp(1. - since/(uBand*1.6), 0., 1.) : 0.;
      float life = fract(uTime*0.22 + aSeed*3.71);
      vec3 p = position;
      p.y += life*(10. + aSeed*14.);
      p.x += sin(uTime*1.7 + aSeed*40.)*1.2*life + life*6.*uWind;
      p.z -= life*9.*uWind;
      vA = heat * uFire * (1. - life);
      vLife = life;
      vec4 mv = modelViewMatrix * vec4(p, 1.);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = vA > 0.001 ? (0.22 + 0.1*sin(uTime*20. + aSeed*90.)) * uScale / -mv.z : 0.;
    }`;
  const EMBER_FS = `
    uniform vec3 uF3, uF4; varying float vA; varying float vLife;
    void main(){ float r = length(gl_PointCoord - .5)*2.; if (r > 1.) discard;
      float a = (1. - r) * vA; gl_FragColor = vec4(mix(uF4, uF3, vLife) * a, a); }`;

  // Дим: великі м'які плями, повільно здіймаються над горілим і згарищем.
  const SMOKE_VS = `
    ${GLSL_BURN}
    attribute float aSeed;
    uniform float uTime, uR, uSmoke, uWind, uScale;
    varying float vA; varying float vSeed;
    void main(){
      float since = uR - burnDist(position.xz);
      float on = smoothstep(0., 6., since) * (1. - 0.5*smoothstep(40., 140., since));
      float life = fract(uTime*0.035 + aSeed*5.3);
      vec3 p = position;
      p.y += 2. + life*30.;
      p.x += life*16.*uWind; p.z -= life*20.*uWind;
      vA = on * uSmoke * sin(life*3.14159) * 0.55;
      vSeed = aSeed;
      vec4 mv = modelViewMatrix * vec4(p, 1.);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = vA > 0.001 ? (9. + life*22.) * uScale / -mv.z : 0.;
    }`;
  const SMOKE_FS = `
    uniform vec3 uSmokeDark, uSmokeLight; varying float vA; varying float vSeed;
    void main(){ vec2 c = gl_PointCoord - .5; float r = length(c)*2.; if (r > 1.) discard;
      float a = pow(1. - r, 2.) * vA;
      gl_FragColor = vec4(mix(uSmokeDark, uSmokeLight, 0.35 + 0.4*vSeed), a); }`;

  FS.storyForest = function storyForest(container) {
    let s = 0;               // поточне положення розповіді 0…6
    let update = null;       // встановлюється в setup
    let ctl = null;
    const api = {
      setProgress(v) {
        s = clamp(v, 0, 6);
        if (!FS.motion.reduced) return;
        if (update) { update(s, 1.5); ctl?.renderOnce(); }
        fallbackCtl?.redraw();
      },
      destroy() { ctl?.destroy(); fallbackCtl?.destroy(); },
      mode: "3d",
    };
    let fallbackCtl = null;

    ctl = FS.stage(container, {
      minTier: "low",
      alpha: false,
      fallback(el) { api.mode = "2d"; fallbackCtl = storyForest2d(el, () => s); },
      setup({ THREE, scene, camera, renderer, tier }) {
        const high = tier === "high";
        const col = (name) => new THREE.Color(FS.color(name));
        const stages = Object.fromEntries(FS.STORY_STAGES.map((k) => {
          const p = FS.storyStage(k);
          return [k, { sky: new THREE.Color(p.sky), ground: new THREE.Color(p.ground), light: new THREE.Color(p.light) }];
        }));
        const F = [1, 2, 3, 4].map((i) => col(`fire-${i}`));
        const C = {
          leafAlive: stages.alive.ground.clone(), leafDry: stages.drought.ground.clone(),
          bark: stages.regrow.ground.clone(), char: col("fire-halo"), ash: stages.ash.ground.clone(),
          sprout: stages.regrow.light.clone(),
        };

        camera.fov = 50; camera.far = 600; camera.updateProjectionMatrix();
        scene.fog = new THREE.FogExp2(stages.alive.sky.clone(), 0.012);
        renderer.setClearColor(stages.alive.sky, 1);

        const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1.6);
        const sun = new THREE.DirectionalLight(0xffffff, 1.6);
        sun.position.set(-30, 60, 20);
        const glow = new THREE.PointLight(F[2].clone(), 0, 70, 1.6);
        glow.position.set(IGN.x, 3, IGN.z - 6);
        scene.add(hemi, sun, glow);

        const uni = {
          uTime: { value: 0 }, uR: { value: 0 }, uBand: { value: 10 }, uCrown: { value: 0 }, uCrownBurnt: { value: 0 },
          uFire: { value: 0 }, uSmolder: { value: 0 }, uWind: { value: 0.4 }, uDry: { value: 0 }, uGrow: { value: 0 }, uSmoke: { value: 0 }, uSpark: { value: 0 },
          uScale: { value: 600 },
          uLeafAlive: { value: C.leafAlive }, uLeafDry: { value: C.leafDry }, uBark: { value: C.bark }, uChar: { value: C.char },
          uAsh: { value: C.ash }, uSprout: { value: C.sprout }, uGround: { value: stages.alive.ground.clone() },
          uF1: { value: F[0] }, uF2: { value: F[1] }, uF3: { value: F[2] }, uF4: { value: F[3] },
          uSmokeDark: { value: C.char.clone() }, uSmokeLight: { value: stages.ash.sky.clone() },
        };
        const inject = (shader, keys) => keys.forEach((k) => { shader.uniforms[k] = uni[k]; });

        // ----- земля: ґрунт → чорне згарище → сірий попіл, жевріє лінія фронту, проростає зелень
        const groundMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
        groundMat.onBeforeCompile = (sh) => {
          inject(sh, ["uTime", "uSmolder", "uR", "uBand", "uFire", "uGround", "uChar", "uAsh", "uSprout", "uGrow", "uDry", "uLeafDry", "uF1", "uF2", "uF3"]);
          sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nvarying vec2 vXZ;")
            .replace("#include <begin_vertex>", "#include <begin_vertex>\nvXZ = (modelMatrix * vec4(position,1.)).xz;");
          sh.fragmentShader = sh.fragmentShader
            .replace("#include <common>", `#include <common>\nvarying vec2 vXZ;\nuniform float uR, uBand, uFire, uGrow, uDry, uTime, uSmolder;\nuniform vec3 uGround, uChar, uAsh, uSprout, uLeafDry, uF1, uF2, uF3;\n${GLSL_BURN}`)
            .replace("#include <color_fragment>", `#include <color_fragment>
              float n = vnoise(vXZ*0.35);
              vec3 floorC = mix(uGround, mix(uGround, uLeafDry, 0.45), uDry*n);
              float since = uR - burnDist(vXZ);
              float burnt = smoothstep(-0.5, 1.5, since);
              vec3 burntC = mix(uChar, uAsh, smoothstep(10., 70., since) * (0.55 + 0.45*n));
              vec3 base = mix(floorC, burntC, burnt);
              float sprout = uGrow * burnt * smoothstep(0.5, 0.85, vnoise(vXZ*2.3 + 3.)) * (0.6 + 0.4*vnoise(vXZ*9.));
              diffuseColor.rgb = mix(base, mix(uSprout, uGround, 0.45), sprout*0.6);`)
            .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
              float fl = 0.65 + 0.35*vnoise(vXZ*0.9 + vec2(uTime*1.7, -uTime*1.3));
              float edge = since > 0. ? clamp(1. - since/1.6, 0., 1.) : 0.;
              float inner = since > 0. ? clamp(1. - since/(uBand*0.5), 0., 1.) : 0.;
              totalEmissiveRadiance += mix(uF2, uF3, n) * edge * fl * uFire * 1.5;
              totalEmissiveRadiance += uF1 * inner * inner * fl * uFire * 0.35;
              float spot = smoothstep(0.8, 0.95, vnoise(vXZ*1.6 + 7.)) * (0.5 + 0.5*sin(uTime*2. + n*20.));
              totalEmissiveRadiance += uF1 * spot * uSmolder * burnt * 0.3;`);
        };
        const ground = new THREE.Mesh(new THREE.PlaneGeometry(420, 420, 1, 1).rotateX(-Math.PI / 2), groundMat);
        scene.add(ground);

        // ----- ліс: розставляємо дерева, лишаючи прохід для камери
        const camCurve = new THREE.CatmullRomCurve3(CAM.map(([p]) => new THREE.Vector3(...p)));
        const pathPts = camCurve.getPoints(80).filter((p) => p.y < 4);
        let seed = 7;
        const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
        const N = high ? 2600 : 1100;
        const trees = [];
        for (let tries = 0; trees.length < N && tries < N * 6; tries++) {
          const x = (rnd() - 0.5) * 170, z = 40 - rnd() * 190;
          if (Math.hypot(x - IGN.x, z - IGN.z) < 2.2) continue;
          if (pathPts.some((p) => Math.hypot(p.x - x, p.z - z) < 2.4)) continue;
          trees.push({ x, z, s: 0.75 + rnd() * 0.7, r: rnd() * Math.PI * 2, seed: rnd() });
        }
        const tg = treeGeometry(THREE);
        const aBurn = new Float32Array(trees.length), aSeed = new Float32Array(trees.length);
        trees.forEach((t, i) => { aBurn[i] = Math.max(0.6, burnDistJs(t.x, t.z) + (t.seed - 0.5) * 9); aSeed[i] = t.seed; });
        tg.setAttribute("aBurn", new THREE.InstancedBufferAttribute(aBurn, 1));
        tg.setAttribute("aSeed", new THREE.InstancedBufferAttribute(aSeed, 1));
        const treeMat = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
        treeMat.onBeforeCompile = (sh) => {
          inject(sh, ["uTime", "uR", "uBand", "uCrown", "uCrownBurnt", "uFire", "uWind", "uDry", "uLeafAlive", "uLeafDry", "uBark", "uChar", "uF2", "uF3", "uF4"]);
          sh.vertexShader = sh.vertexShader
            .replace("#include <common>", "#include <common>\nattribute float aPart, aBurn, aSeed;\nuniform float uTime, uR, uBand, uCrownBurnt, uWind;\nvarying float vHeat, vChar, vPart, vY, vSeed;")
            .replace("#include <begin_vertex>", `#include <begin_vertex>
              float since = uR - aBurn;
              vHeat = since > 0. ? clamp(1. - since/uBand, 0., 1.) : 0.;
              vChar = smoothstep(0., uBand*0.8, since);
              vPart = aPart; vY = position.y; vSeed = aSeed;
              if (aPart > .5) {
                float lose = vChar * uCrownBurnt;
                transformed.xz *= mix(1., 0.12, lose);
                transformed.y = mix(transformed.y, 1.6 + (transformed.y-1.6)*0.55, lose);
              }
              float sway = sin(uTime*1.25 + aSeed*6.283)*0.5 + 0.5;
              transformed.x += position.y*position.y*0.012*uWind*(0.35 + 0.65*sway) * (1. - vChar);`);
          sh.fragmentShader = sh.fragmentShader
            .replace("#include <common>", "#include <common>\nuniform float uCrown, uFire, uDry;\nuniform vec3 uLeafAlive, uLeafDry, uBark, uChar, uF2, uF3, uF4;\nvarying float vHeat, vChar, vPart, vY, vSeed;")
            .replace("#include <color_fragment>", `#include <color_fragment>
              vec3 leaf = mix(uLeafAlive, uLeafDry, clamp(uDry*(0.7 + 0.6*vSeed), 0., 1.)) * (0.85 + 0.3*vSeed);
              vec3 base = vPart > .5 ? leaf : uBark;
              diffuseColor.rgb = mix(base, uChar, vChar);`)
            .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
              float low = 1. - smoothstep(0.3, 2.4, vY);
              float glowAmt = vPart > .5 ? uCrown : low;
              totalEmissiveRadiance += mix(uF2, uF3, vSeed) * vHeat * glowAmt * uFire * 1.8;
              totalEmissiveRadiance += uF2 * vChar * (1. - vChar) * low * uFire * 0.6;`);
        };
        const forest = new THREE.InstancedMesh(tg, treeMat, trees.length);
        const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), v = new THREE.Vector3(), sc = new THREE.Vector3();
        trees.forEach((t, i) => {
          q.setFromAxisAngle(up, t.r); sc.set(t.s, t.s * (0.9 + t.seed * 0.35), t.s);
          forest.setMatrixAt(i, m4.compose(v.set(t.x, 0, t.z), q, sc));
        });
        forest.frustumCulled = false;
        scene.add(forest);

        // ----- паростки на згарищі
        const NS = high ? 2200 : 900;
        const sg = new THREE.ConeGeometry(0.22, 0.6, 5).translate(0, 0.3, 0);
        const aDelay = new Float32Array(NS);
        const sprouts = new THREE.InstancedMesh(sg, new THREE.MeshLambertMaterial({ color: 0xffffff }), NS);
        for (let i = 0; i < NS; i++) {
          const x = IGN.x + (rnd() - 0.5) * 70, z = IGN.z + 10 - rnd() * 80;
          aDelay[i] = rnd() * 0.6;
          const k = 0.35 + rnd() * 0.75;
          sprouts.setMatrixAt(i, m4.compose(v.set(x, 0, z), q.setFromAxisAngle(up, rnd() * 6), sc.set(k, k * (0.7 + rnd() * 0.8), k)));
        }
        sg.setAttribute("aDelay", new THREE.InstancedBufferAttribute(aDelay, 1));
        sprouts.material.onBeforeCompile = (sh) => {
          inject(sh, ["uGrow", "uSprout", "uLeafAlive"]);
          sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nattribute float aDelay;\nuniform float uGrow;")
            .replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed *= clamp((uGrow - aDelay)*2.6, 0., 1.);");
          sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nuniform vec3 uSprout, uLeafAlive;")
            .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb = mix(uLeafAlive, uSprout, 0.4);");
        };
        sprouts.frustumCulled = false;
        scene.add(sprouts);

        // ----- частинки
        const points = (count, fill, vs, fs, keys, blending) => {
          const g = new THREE.BufferGeometry();
          const P = new Float32Array(count * 3), S = new Float32Array(count), K = new Float32Array(count), H = new Float32Array(count);
          for (let i = 0; i < count; i++) fill(i, P, S, K, H);
          g.setAttribute("position", new THREE.BufferAttribute(P, 3));
          g.setAttribute("aSeed", new THREE.BufferAttribute(S, 1));
          g.setAttribute("aKind", new THREE.BufferAttribute(K, 1));
          g.setAttribute("aH", new THREE.BufferAttribute(H, 1));
          const mat = new THREE.ShaderMaterial({
            vertexShader: vs, fragmentShader: fs, transparent: true, depthWrite: false, blending,
            uniforms: Object.fromEntries(keys.map((k) => [k, uni[k]])),
          });
          const p = new THREE.Points(g, mat); p.frustumCulled = false; scene.add(p);
          return p;
        };
        // низові язики — по землі; верхові — над кронами дерев
        const NG = high ? 5200 : 2200, NC = high ? 5000 : 2000;
        points(NG + NC, (i, P, S, K, H) => {
          if (i < NG) {
            if (i % 2) { const a = rnd() * Math.PI * 2, r = 30 * Math.sqrt(rnd()); P[i * 3] = IGN.x + Math.cos(a) * r; P[i * 3 + 2] = IGN.z + Math.sin(a) * r; }
            else { P[i * 3] = IGN.x + (rnd() - 0.5) * 140; P[i * 3 + 2] = IGN.z + 30 - rnd() * 170; }
            P[i * 3 + 1] = 0.05;
            if (i < 24) { P[i * 3] = IGN.x + (rnd() - 0.5) * 1.6; P[i * 3 + 2] = IGN.z + (rnd() - 0.5) * 1.6; } // сама іскра
            K[i] = 0;
          } else {
            const t = trees[Math.floor(rnd() * trees.length)];
            P[i * 3] = t.x + (rnd() - 0.5) * 1.6 * t.s; P[i * 3 + 1] = 0; P[i * 3 + 2] = t.z + (rnd() - 0.5) * 1.6 * t.s;
            K[i] = 1; H[i] = t.s;
          }
          S[i] = rnd();
        }, FLAME_VS, FLAME_FS, ["uTime", "uR", "uBand", "uCrown", "uFire", "uWind", "uScale", "uSpark", "uF1", "uF2", "uF3", "uF4"], THREE.AdditiveBlending);
        points(high ? 1600 : 700, (i, P, S) => {
          P[i * 3] = IGN.x + (rnd() - 0.5) * 120; P[i * 3 + 1] = 1 + rnd() * 4; P[i * 3 + 2] = IGN.z + 20 - rnd() * 150; S[i] = rnd();
        }, EMBER_VS, EMBER_FS, ["uTime", "uR", "uBand", "uFire", "uWind", "uScale", "uF3", "uF4"], THREE.AdditiveBlending);
        points(high ? 520 : 240, (i, P, S) => {
          P[i * 3] = IGN.x + (rnd() - 0.5) * 130; P[i * 3 + 1] = 0; P[i * 3 + 2] = IGN.z + 20 - rnd() * 160; S[i] = rnd();
        }, SMOKE_VS, SMOKE_FS, ["uTime", "uR", "uSmoke", "uWind", "uScale", "uSmokeDark", "uSmokeLight"], THREE.NormalBlending);

        // ----- кадр: усе виводиться з s
        const tmpSky = new THREE.Color(), tmpGround = new THREE.Color(), tmpLight = new THREE.Color();
        const camPos = camCurve, camLook = new THREE.CatmullRomCurve3(CAM.map(([, l]) => new THREE.Vector3(...l)));
        const lookV = new THREE.Vector3();
        update = (sv, t) => {
          const k = script(sv);
          const { a, b, t: mix } = paletteAt(sv);
          tmpSky.copy(stages[a].sky).lerp(stages[b].sky, mix);
          tmpGround.copy(stages[a].ground).lerp(stages[b].ground, mix);
          tmpLight.copy(stages[a].light).lerp(stages[b].light, mix);
          renderer.setClearColor(tmpSky, 1);
          scene.fog.color.copy(tmpSky); scene.fog.density = k.fog;
          hemi.color.copy(tmpSky).lerp(tmpLight, 0.5); hemi.groundColor.copy(tmpGround);
          hemi.intensity = lerp(1.7, 0.9, k.fire); sun.color.copy(tmpLight); sun.intensity = lerp(1.7, 0.45, k.smoke);
          glow.intensity = k.fire * (40 + 12 * Math.sin(t * 9) * (FS.motion.reduced ? 0 : 1));
          glow.position.z = IGN.z - Math.min(60, k.R * 0.45);
          uni.uGround.value.copy(stages.alive.ground).lerp(tmpGround, 0.35);
          uni.uSmokeLight.value.copy(tmpSky).lerp(stages.ash.sky, 0.6);
          Object.assign(uni.uTime, { value: t });
          uni.uR.value = k.R; uni.uBand.value = k.band; uni.uCrown.value = k.crown; uni.uCrownBurnt.value = k.crownBurnt;
          uni.uFire.value = k.fire; uni.uWind.value = k.wind; uni.uDry.value = k.dry; uni.uGrow.value = k.grow;
          uni.uSmoke.value = k.smoke; uni.uSpark.value = k.spark; uni.uSmolder.value = k.smolder;
          const u = sv / 6;
          camera.position.copy(camPos.getPoint(u));
          lookV.copy(camLook.getPoint(u));
          if (!FS.motion.reduced) { // легке «дихання» камери, як з рук
            camera.position.x += Math.sin(t * 0.31) * 0.25; camera.position.y += Math.sin(t * 0.47) * 0.12;
          }
          camera.lookAt(lookV);
        };
        const resize = () => { uni.uScale.value = renderer.domElement.height / (2 * Math.tan((camera.fov * Math.PI) / 360)); };
        new ResizeObserver(resize).observe(renderer.domElement);
        resize();
        update(s, 0);
      },
      frame({ t }) { if (update) update(s, t); },
    });
    return api;
  };

  // ---------- 2D-версія: шари силуетів, той самий сценарій ----------
  function storyForest2d(el, getS) {
    const cv = document.createElement("canvas");
    cv.className = "stage-canvas";
    el.appendChild(cv);
    const ctx = cv.getContext("2d");
    const rgb = (n) => FS.rgb(n);
    const pal = Object.fromEntries(FS.STORY_STAGES.map((k) => [k, { sky: rgb(`story-${k}-sky`), ground: rgb(`story-${k}-ground`), light: rgb(`story-${k}-light`) }]));
    const F = [1, 2, 3, 4].map((i) => rgb(`fire-${i}`));
    const CH = rgb("fire-halo"), ASH = pal.ash.ground, SPROUT = pal.regrow.light;
    const mixc = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
    const css = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
    let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    // три шари дерев: далекий, середній, близький; x — частка ширини, «відстань від іскри» — уздовж x
    const layers = [0.55, 0.75, 1].map((depth) => Array.from({ length: Math.round(46 / depth) }, () => ({ x: rnd() * 1.1 - 0.05, h: (0.16 + rnd() * 0.12) * depth, w: 0.022 + rnd() * 0.012, seed: rnd(), depth })));
    const embers = Array.from({ length: 90 }, () => ({ x: rnd(), seed: rnd() }));
    let raf = 0, visible = true, w = 1, h = 1, t0 = performance.now();
    const ro = new ResizeObserver(() => {
      const dpr = Math.min(2, devicePixelRatio || 1);
      w = el.clientWidth; h = el.clientHeight; cv.width = w * dpr; cv.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); draw();
    });
    ro.observe(el);
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; loop(); });
    io.observe(el);

    function draw() {
      const sv = getS(), k = script(sv), t = FS.motion.reduced ? 1.5 : (performance.now() - t0) / 1000;
      const { a, b, t: m } = paletteAt(sv);
      const sky = mixc(pal[a].sky, pal[b].sky, m), ground = mixc(pal[a].ground, pal[b].ground, m), light = mixc(pal[a].light, pal[b].light, m);
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, css(mixc(sky, light, 0.35))); g.addColorStop(1, css(sky));
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      const horizon = h * 0.72;
      ctx.fillStyle = css(mixc(ground, CH, 0.15)); ctx.fillRect(0, horizon - h * 0.07, w, h - horizon + h * 0.07);
      // фронт: від лівого краю (іскра) праворуч, у частках ширини
      const front = k.R / 150 * 1.25;
      // дим позаду дерев
      if (k.smoke > 0.01) for (let i = 0; i < 14; i++) {
        const x = ((i / 14 + t * 0.01 * (1 + (i % 3))) % 1.2) * w, y = horizon - h * (0.25 + 0.4 * ((i * 0.37) % 1));
        if (x / w > front + 0.1) continue;
        const r = h * (0.14 + 0.08 * ((i * 0.61) % 1));
        const sg = ctx.createRadialGradient(x, y, 0, x, y, r);
        sg.addColorStop(0, css(mixc(CH, pal.ash.sky, 0.5), 0.35 * k.smoke)); sg.addColorStop(1, css(sky, 0));
        ctx.fillStyle = sg; ctx.fillRect(x - r, y - r, r * 2, r * 2);
      }
      ctx.globalCompositeOperation = "source-over";
      for (const layer of layers) for (const tr of layer) {
        const since = (front - tr.x) * 150;
        const char = Math.max(0, Math.min(1, since / 14)), heat = since > 0 ? Math.max(0, 1 - since / k.band) : 0;
        const haze = (1 - tr.depth) * 1.1; // далекі шари тонуть у небі
        const leaf = mixc(mixc(mixc(pal.alive.ground, pal.drought.ground, Math.min(1, k.dry * (0.7 + 0.6 * tr.seed))), CH, char), sky, haze);
        const base = horizon + (tr.depth - 0.75) * h * 0.28;
        const x = tr.x * w, th = tr.h * h, tw = tr.w * w * 1.6;
        const sway = (k.wind * Math.sin(t * 1.3 + tr.seed * 6) * 0.5 + k.wind * 0.5) * th * 0.04 * (1 - char);
        const lose = char * k.crownBurnt;
        ctx.fillStyle = css(mixc(mixc(pal.regrow.ground, CH, char), sky, haze * 0.8));
        ctx.fillRect(x - tw * 0.04, base - th * 0.5, tw * 0.08, th * 0.5);
        ctx.fillStyle = css(leaf, 1 - lose * 0.9);
        const fw = tw * (1 - lose * 0.85);
        ctx.beginPath(); // три яруси хвої
        ctx.moveTo(x + sway, base - th);
        ctx.lineTo(x - fw * 0.55, base - th * 0.62); ctx.lineTo(x - fw * 0.35, base - th * 0.62);
        ctx.lineTo(x - fw * 0.8, base - th * 0.34); ctx.lineTo(x - fw * 0.55, base - th * 0.34);
        ctx.lineTo(x - fw, base - th * 0.1); ctx.lineTo(x + fw, base - th * 0.1);
        ctx.lineTo(x + fw * 0.55, base - th * 0.34); ctx.lineTo(x + fw * 0.8, base - th * 0.34);
        ctx.lineTo(x + fw * 0.35, base - th * 0.62); ctx.lineTo(x + fw * 0.55, base - th * 0.62);
        ctx.closePath(); ctx.fill();
        if (heat > 0 && k.fire > 0) {
          ctx.globalCompositeOperation = "lighter";
          const fy = k.crown > 0.2 ? base - th * 0.7 : base - th * 0.05;
          const fr = (k.crown > 0.2 ? th * 0.55 : th * 0.22) * (0.8 + 0.2 * Math.sin(t * 8 + tr.seed * 20));
          const fg = ctx.createRadialGradient(x, fy, 0, x, fy, fr);
          fg.addColorStop(0, css(F[3], 0.9 * heat * k.fire)); fg.addColorStop(0.35, css(F[2], 0.6 * heat * k.fire)); fg.addColorStop(1, css(F[0], 0));
          ctx.fillStyle = fg; ctx.fillRect(x - fr, fy - fr, fr * 2, fr * 2);
          ctx.globalCompositeOperation = "source-over";
        }
      }
      // ґрунт: згарище і попіл; паростки
      const fx = Math.min(w, front * w);
      ctx.fillStyle = css(mixc(CH, ASH, Math.min(1, k.R / 150))); ctx.fillRect(0, horizon + h * 0.07, fx, h - horizon);
      if (k.grow > 0) for (let i = 0; i < 90; i++) {
        const hx = Math.sin(i * 12.9898) * 43758.5453, hy = Math.sin(i * 78.233) * 12543.123;
        const fy = hy - Math.floor(hy);
        const sx = (hx - Math.floor(hx)) * fx, sy = horizon + h * 0.08 + fy * (h - horizon - h * 0.08);
        const sh = (8 + 18 * fy) * Math.min(1, Math.max(0, k.grow * 1.6 - (i % 5) * 0.12));
        if (sh <= 0) continue;
        ctx.fillStyle = css(SPROUT); ctx.beginPath(); ctx.moveTo(sx, sy - sh); ctx.lineTo(sx - sh * 0.35, sy); ctx.lineTo(sx + sh * 0.35, sy); ctx.closePath(); ctx.fill();
      }
      if (k.spark > 0) {
        ctx.globalCompositeOperation = "lighter";
        const sg = ctx.createRadialGradient(w * 0.04, horizon, 0, w * 0.04, horizon, 26);
        sg.addColorStop(0, css(F[3], k.spark)); sg.addColorStop(1, css(F[0], 0)); ctx.fillStyle = sg; ctx.fillRect(w * 0.04 - 26, horizon - 26, 52, 52);
        ctx.globalCompositeOperation = "source-over";
      }
      if (k.fire > 0.05) {
        ctx.globalCompositeOperation = "lighter";
        for (const e of embers) {
          if (e.x > front) continue;
          const life = (t * 0.25 + e.seed * 3.7) % 1;
          const ex = (e.x + life * 0.15 * k.wind) * w, ey = horizon - life * h * 0.7;
          ctx.fillStyle = css(F[3], (1 - life) * k.fire); ctx.fillRect(ex, ey, 2, 2);
        }
        ctx.globalCompositeOperation = "source-over";
      }
    }
    function loop() {
      cancelAnimationFrame(raf);
      if (!visible) return;
      draw();
      if (!FS.motion.reduced) raf = requestAnimationFrame(loop);
    }
    loop();
    return {
      redraw: draw,
      destroy() { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); cv.remove(); },
    };
  }

  FS.storyScript = script;
  FS.storyPaletteAt = paletteAt;
})();
