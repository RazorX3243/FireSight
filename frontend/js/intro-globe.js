// Сцена вступу: Земля в «хибному кольорі» супутника, реальні точки вогню, розгортання сфери в площину Меркатора.
// Вантажиться з js/intro.js лише тоді, коли вступ показується. Three.js — через спільний FS.stage (js/three-stage.js).
//
// Ключ до безшовного переходу в карту: та сама сітка вершин у шейдері — це водночас сфера і площина Меркатора.
// uMorph 0 → 1 розгортає її від центру до країв, а камера стає на висоту, де 1 радіан довготи займає стільки ж
// пікселів, скільки в Leaflet на зумі передачі: 256·2^z / 2π. Тоді Україна на площині лягає точно туди,
// де її намалює карта, і скан-лінія просто міняє наш знімок на справжній.
//
// FS.introGlobe(container, { land, center, zoom, mapRect, tick, onReady, onFail })
//   → { ready, setFires(f), project(lon, lat) → {x, y}, destroy() }

(() => {
  const TAU = Math.PI * 2;
  const RAD = Math.PI / 180;
  const R = 1;                    // радіус глобуса у світових одиницях
  const FOV = 45;                 // як у FS.stage
  const MERC_MAX = 85.0511 * RAD; // межа Меркатора, як у Leaflet

  // Розмір точки (css px) і «дихання» за класом потужності (DESIGN.md §6 п.4): сильніша — більша, повільніша, глибша.
  const DOT = [1.5, 2.2, 3.2, 4.4];
  const AMP = [0.04, 0.09, 0.16, 0.26];
  const SPEED = [2.6, 2.1, 1.7, 1.3];

  const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + Math.max(-MERC_MAX, Math.min(MERC_MAX, lat)) / 2));

  // Де на екрані стоїть глобус і яким він є на початку (css px). На ширших екранах — праворуч від тексту.
  function layout(w, h) {
    const wide = w >= 800;
    return wide
      ? { cx: w * 0.6, cy: h * 0.5, r: Math.min(h * 0.37, w * 0.27) }
      : { cx: w * 0.5, cy: h * 0.4, r: Math.min(w * 0.42, h * 0.29) };
  }

  // Еквідистантна текстура Землі: океан — колір чорнила (баклажан), суша — трохи світліша, берег — тонка лілова лінія.
  function paintEquirect(land, W) {
    const H = W / 2;
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const g = c.getContext("2d");
    const x = (lon) => ((lon + 180) / 360) * W;
    const y = (lat) => ((90 - lat) / 180) * H;
    g.fillStyle = FS.color("ink"); g.fillRect(0, 0, W, H);
    // Сітка координат кожні 15° — ледь помітна, як на прицілі приладу.
    g.strokeStyle = FS.rgba("on-ink-muted", 0.07); g.lineWidth = W / 4096;
    g.beginPath();
    for (let lon = -180; lon <= 180; lon += 15) { g.moveTo(x(lon), 0); g.lineTo(x(lon), H); }
    for (let lat = -75; lat <= 75; lat += 15) { g.moveTo(0, y(lat)); g.lineTo(W, y(lat)); }
    g.stroke();
    if (land.length) {
      // Кожен багатокутник окремо (з дірками — evenodd), щоб розрізані по 180° шматки не перекривались.
      g.fillStyle = FS.color("ink-2");
      g.strokeStyle = FS.rgba("on-ink-muted", 0.5); g.lineWidth = W / 2600;
      land.forEach((poly) => {
        g.beginPath();
        for (const off of [-360, 0, 360]) poly.forEach((ring) => ring.forEach(([lon, lat], i) => (i ? g.lineTo(x(lon + off), y(lat)) : g.moveTo(x(lon + off), y(lat)))));
        g.fill("evenodd"); g.stroke();
      });
    }
    return c;
  }

  // Спільні для сфери й площини функції шейдера.
  const GLSL_COMMON = /* glsl */`
    uniform float uLon, uLat, uMorph, uR;
    const float MERC_MAX = ${MERC_MAX.toFixed(6)};
    float merc(float lat) { float l = clamp(lat, -MERC_MAX, MERC_MAX); return log(tan(0.78539816 + l * 0.5)); }
    vec3 onSphere(float lonRel, float lat) {
      vec3 p = vec3(cos(lat) * sin(lonRel), sin(lat), cos(lat) * cos(lonRel));
      float c = cos(uLat), s = sin(uLat);
      return vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
    }
    // Розгортання від центру до країв: середина вже площина, а краї ще досферюються.
    float unroll(vec3 n) {
      float d = acos(clamp(n.z, -1.0, 1.0)) / 3.14159265;
      return smoothstep(0.0, 1.0, uMorph * 2.2 - d * 1.2);
    }
    vec3 place(float lonRel, float lat, float lift, out vec3 n, out float k) {
      n = onSphere(lonRel, lat);
      k = unroll(n);
      vec3 sp = n * uR * (1.0 + lift);
      vec3 pp = vec3(lonRel * uR, (merc(lat) - merc(uLat)) * uR, uR * (1.0 + lift));
      return mix(sp, pp, k);
    }
  `;

  function build3D(container, opts, THREE, scene, camera, renderer, tier) {
    const high = tier === "high";
    const maxTex = renderer.capabilities.maxTextureSize || 4096;
    const texW = Math.min(high ? 4096 : 2048, maxTex);
    const tex = new THREE.CanvasTexture(paintEquirect(opts.land, texW));
    tex.colorSpace = THREE.NoColorSpace;       // кольори токенів ідуть у кадр як є (без перерахунку гами)
    tex.wrapS = THREE.RepeatWrapping;
    tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

    // Сітка: довгота відносно центру кадру [-π, π], широта [-90°, 90°]. Одна сітка — і сфера, і площина.
    const SX = high ? 288 : 160, SY = high ? 144 : 80;
    const ll = new Float32Array((SX + 1) * (SY + 1) * 3);
    const idx = [];
    for (let j = 0; j <= SY; j++) for (let i = 0; i <= SX; i++) {
      const k = (j * (SX + 1) + i) * 3;
      ll[k] = -Math.PI + (i / SX) * TAU;
      ll[k + 1] = -Math.PI / 2 + (j / SY) * Math.PI;
    }
    for (let j = 0; j < SY; j++) for (let i = 0; i < SX; i++) {
      const a = j * (SX + 1) + i, b = a + 1, c = a + SX + 1, d = c + 1;
      idx.push(a, b, d, a, d, c);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(ll, 3)); // (lonRel, lat, 0) — справжню позицію рахує шейдер
    geo.setIndex(idx);

    const uniforms = {
      uLon: { value: 0 }, uLat: { value: 0 }, uMorph: { value: 0 }, uR: { value: R },
      uMap: { value: tex },
      uRim: { value: new THREE.Color(FS.color("on-ink-muted")) },
      uTime: { value: 0 }, uIn: { value: 0 }, uPx: { value: renderer.getPixelRatio() },
      uFire: { value: [1, 2, 3, 4].map((i) => new THREE.Color(FS.color(`fire-${i}`))) },
      uDot: { value: DOT }, uAmp: { value: AMP }, uSpeed: { value: SPEED },
    };

    const globe = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      uniforms,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */`
        ${GLSL_COMMON}
        varying vec2 vUv; varying vec3 vN; varying float vK;
        void main() {
          vec3 n; float k;
          vec3 p = place(position.x, position.y, 0.0, n, k);
          vN = normalize(mix(n, vec3(0.0, 0.0, 1.0), k)); vK = k;
          vUv = vec2((position.x + uLon) / 6.2831853 + 0.5, position.y / 3.14159265 + 0.5);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: /* glsl */`
        uniform sampler2D uMap; uniform vec3 uRim; uniform float uMorph;
        varying vec2 vUv; varying vec3 vN; varying float vK;
        void main() {
          vec3 col = texture2D(uMap, vUv).rgb;
          // Об'єм: м'яке світло зліва згори, на площині — рівне, як на знімку.
          float shade = mix(0.62 + 0.38 * max(dot(vN, normalize(vec3(-0.45, 0.5, 0.75))), 0.0), 1.0, vK);
          // Край диска світлішає, як атмосфера на знімку з орбіти. Колір — лілове «на чорнилі».
          float rim = pow(1.0 - max(vN.z, 0.0), 2.6) * (1.0 - vK);
          gl_FragColor = vec4(col * shade + uRim * rim * 0.55, 1.0);
        }`,
    }));
    globe.frustumCulled = false;
    scene.add(globe);

    let points = null;
    function setFires(f) {
      if (points) return;
      const pos = new Float32Array(f.n * 3), seed = new Float32Array(f.n);
      for (let i = 0; i < f.n; i++) {
        pos[i * 3] = f.lon[i] * RAD; pos[i * 3 + 1] = f.lat[i] * RAD; pos[i * 3 + 2] = f.cls[i];
        seed[i] = (Math.sin(i * 12.9898) * 43758.5453) % 1;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("seed", new THREE.BufferAttribute(seed, 1));
      points = new THREE.Points(g, new THREE.ShaderMaterial({
        uniforms,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */`
          ${GLSL_COMMON}
          uniform float uTime, uIn, uPx, uDot[4], uAmp[4], uSpeed[4];
          attribute float seed;
          varying float vCls, vA;
          void main() {
            int c = int(position.z + 0.5);
            float lonRel = mod(position.x - uLon + 3.14159265, 6.2831853) - 3.14159265;
            vec3 n; float k;
            vec3 p = place(lonRel, position.y, 0.004, n, k);
            float s = abs(seed);
            // Точки «проступають» нерівно, як знімок, що приходить смугами.
            float appear = clamp((uIn - s * 0.55) / 0.45, 0.0, 1.0);
            float face = mix(smoothstep(0.05, 0.3, n.z), 1.0, k);
            float breathe = 1.0 + uAmp[c] * sin(uTime * uSpeed[c] + s * 6.2831853);
            vCls = position.z; vA = appear * face;
            gl_PointSize = uDot[c] * 2.6 * breathe * uPx * (0.6 + 0.4 * appear);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
          }`,
        fragmentShader: /* glsl */`
          uniform vec3 uFire[4];
          varying float vCls, vA;
          void main() {
            float d = length(gl_PointCoord - 0.5) * 2.0;
            if (d > 1.0) discard;
            float core = smoothstep(0.42, 0.18, d);
            float halo = exp(-d * d * 5.0) * 0.55;
            int c = int(vCls + 0.5);
            vec3 col = c == 0 ? uFire[0] : c == 1 ? uFire[1] : c == 2 ? uFire[2] : uFire[3];
            gl_FragColor = vec4(col * (core + halo) * vA, 1.0);
          }`,
      }));
      points.frustumCulled = false;
      scene.add(points);
      firesAt = -1;
    }
    let firesAt = null;

    const v = new THREE.Vector3();
    let lastState = null;
    function frame({ t, dt, size }) {
      const st = opts.tick(t);
      if (!st) return;
      lastState = st;
      uniforms.uTime.value = t;
      if (firesAt === -1) firesAt = t;
      if (firesAt !== null) uniforms.uIn.value = Math.min(1, uniforms.uIn.value + dt / 0.9);
      uniforms.uLon.value = st.lon * RAD;
      uniforms.uLat.value = st.lat * RAD;
      uniforms.uMorph.value = st.morph;

      const { w, h } = size;
      const f = (h / 2) / Math.tan((FOV / 2) * RAD);          // фокус у css px
      const L = layout(w, h);
      const D0 = R * Math.sqrt((f / L.r) ** 2 + 1);           // відстань, на якій радіус глобуса = L.r
      const Dfar = D0 * 1.55;
      const S = (256 * 2 ** opts.zoom) / TAU;                 // px на радіан у Leaflet на зумі передачі
      const hPlane = (f * R) / S;
      const sc0 = (f * R) / (D0 - R);
      const sc1 = Math.min(S, Math.max(0.8 * S, 1.25 * sc0));
      const D1 = R + (f * R) / sc1;

      let D = Dfar + (D0 - Dfar) * st.approach;
      D = R + Math.exp(Math.log(D - R) + (Math.log(D1 - R) - Math.log(D - R)) * st.dive);
      D = R + Math.exp(Math.log(D - R) + (Math.log(hPlane) - Math.log(D - R)) * st.morph);
      camera.fov = FOV; camera.near = 0.01; camera.far = 100;
      camera.position.set(0, 0, D); camera.lookAt(0, 0, 0);

      // Центр кадру їде з місця глобуса в центр області карти (вона не на весь екран: шапка, бічна колонка).
      const mr = opts.mapRect?.() || { left: 0, top: 0, width: w, height: h };
      const mx = mr.left + mr.width / 2, my = mr.top + mr.height / 2;
      const k = Math.min(1, 0.3 * st.dive + st.morph);
      const cx = L.cx + (mx - L.cx) * k, cy = L.cy + (my - L.cy) * k;
      camera.setViewOffset(w, h, w / 2 - cx, h / 2 - cy, w, h);
      camera.updateProjectionMatrix();
    }

    function project(lon, lat) {
      if (!lastState) return { x: -999, y: -999 };
      const lr = (lon - lastState.lon) * RAD, la = lat * RAD, c = Math.cos(lastState.lat * RAD), s = Math.sin(lastState.lat * RAD);
      const p = [Math.cos(la) * Math.sin(lr), Math.sin(la), Math.cos(la) * Math.cos(lr)];
      v.set(p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c).multiplyScalar(R).project(camera);
      const rect = container.getBoundingClientRect();
      return { x: rect.left + (v.x + 1) / 2 * rect.width, y: rect.top + (1 - v.y) / 2 * rect.height };
    }

    return { frame, setFires, project };
  }

  // ---------- 2D-версія (без WebGL або 3D не завантажилось): карта Меркатора наближається до України ----------
  function build2D(container, opts) {
    const cv = document.createElement("canvas");
    cv.className = "stage-canvas";
    container.appendChild(cv);
    const g = cv.getContext("2d");
    const WORLD = 2048; // світ на зумі 3
    const world = document.createElement("canvas");
    world.width = world.height = WORLD;
    const wg = world.getContext("2d");
    const mx = (lon) => ((lon + 180) / 360) * WORLD;
    const my = (lat) => (0.5 - mercY(lat * RAD) / TAU) * WORLD;
    wg.fillStyle = FS.color("ink"); wg.fillRect(0, 0, WORLD, WORLD);
    if (opts.land.length) {
      wg.fillStyle = FS.color("ink-2");
      wg.strokeStyle = FS.rgba("on-ink-muted", 0.5); wg.lineWidth = 0.8;
      opts.land.forEach((poly) => {
        wg.beginPath();
        for (const off of [-360, 0, 360]) poly.forEach((ring) => ring.forEach(([lon, lat], i) => (i ? wg.lineTo(mx(lon + off), my(lat)) : wg.moveTo(mx(lon + off), my(lat)))));
        wg.fill("evenodd"); wg.stroke();
      });
    }
    let hasFires = false;
    function setFires(f) {
      if (hasFires) return; hasFires = true;
      wg.globalCompositeOperation = "lighter";
      for (let c = 0; c < 4; c++) {
        wg.fillStyle = FS.color(`fire-${c + 1}`);
        wg.beginPath();
        for (let i = 0; i < f.n; i++) if (f.cls[i] === c) { const r = 0.5 + c * 0.35; wg.moveTo(mx(f.lon[i]) + r, my(f.lat[i])); wg.arc(mx(f.lon[i]), my(f.lat[i]), r, 0, TAU); }
        wg.fill();
      }
      wg.globalCompositeOperation = "source-over";
    }

    let raf = 0, t0 = 0, dead = false, view = null;
    const loop = (now) => {
      if (dead) return;
      t0 ||= now;
      const st = opts.tick((now - t0) / 1000);
      if (!st) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = container.clientWidth, h = container.clientHeight;
      if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      // Зум: від «увесь світ квадратом на папері» (там, де стояв би глобус) до зуму передачі.
      const L = layout(w, h);
      const z0 = Math.log2((L.r * 2) / 256);
      const k = Math.min(1, 0.55 * st.dive + 0.45 * st.morph);
      const z = z0 + (opts.zoom - z0) * k;
      const scale = 2 ** z * 256 / WORLD;
      const mr = opts.mapRect?.() || { left: 0, top: 0, width: w, height: h };
      const cx = L.cx + (mr.left + mr.width / 2 - L.cx) * k, cy = L.cy + (mr.top + mr.height / 2 - L.cy) * k;
      // На початку центр — середина світу, наприкінці — Україна.
      const wx = mx(st.lon) * k + (WORLD / 2) * (1 - k), wy = my(st.lat) * k + (WORLD / 2) * (1 - k);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.imageSmoothingEnabled = true;
      g.drawImage(world, cx - wx * scale, cy - wy * scale, WORLD * scale, WORLD * scale);
      view = { cx, cy, wx, wy, scale };
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return {
      setFires,
      project(lon, lat) {
        if (!view) return { x: -999, y: -999 };
        const r = container.getBoundingClientRect();
        return { x: r.left + view.cx + (mx(lon) - view.wx) * view.scale, y: r.top + view.cy + (my(lat) - view.wy) * view.scale };
      },
      destroy() { dead = true; cancelAnimationFrame(raf); cv.remove(); },
    };
  }

  FS.introGlobe = function introGlobe(container, opts) {
    let impl = null, pending = null;
    const api = {
      ready: false,
      setFires(f) { impl ? impl.setFires(f) : (pending = f); },
      project(lon, lat) { return impl ? impl.project(lon, lat) : { x: -999, y: -999 }; },
      destroy() { stage?.destroy(); impl?.destroy?.(); impl = null; },
    };
    const markReady = () => {
      api.ready = true;
      if (pending) { impl.setFires(pending); pending = null; }
      opts.onReady?.();
    };
    let frameFn = null;
    const stage = FS.stage(container, {
      minTier: "low",
      alpha: true,
      setup({ THREE, scene, camera, renderer, tier }) {
        try {
          impl = build3D(container, opts, THREE, scene, camera, renderer, tier);
          frameFn = impl.frame;
          markReady();
        } catch (err) { console.warn("Вступ: 3D не вдалося", err); opts.onFail?.(); }
      },
      frame(ctx) { frameFn?.(ctx); },
      fallback() {
        impl = build2D(container, opts);
        markReady();
      },
    });
    return api;
  };
})();
