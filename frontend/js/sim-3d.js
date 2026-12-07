// Симуляція в об'ємі (DESIGN.md §7, сцена 3). Вантажиться з simulation.js лише при першій симуляції.
//
// FS.simScene(container, sim) → { setHour(h), destroy() }
// Плоска земля: рельєфу в даних немає, тож ми його не вигадуємо. Кожна клітинка, що загорілась, — стовпчик
// світла: щойно спалахнула — високий і світлий (--sim-new), горить — нижчий (--sim-burning),
// холоне — опускається до темної плями згарища (--sim-burned). Ореол над фронтом, пилок летить за вітром.
// Усе рахує шейдер за однією змінною «година», тож 5 000 клітинок коштують один виклик малювання.
// Без WebGL або на слабкому пристрої — 2D-вигляд згори з тими самими кольорами.

(() => {
  const WORLD = 10; // більша сторона згарища в одиницях сцени

  const rgb01 = (name) => FS.rgb(name).map((v) => v / 255);

  FS.simScene = function simScene(container, sim) {
    let hour = sim.hour || 0;
    let uniforms = null;
    let draw2d = null;
    let drag = 0, dragFrom = null;

    // Локальні координати клітинок у км: x — на схід, z — на південь.
    const pts = sim.cells.map((c) => [(c.lon - sim.lon) * sim.kmPerDegLon, -(c.lat - sim.lat) * sim.kmPerDegLat, c.t]);
    let minX = 0, maxX = 0, minZ = 0, maxZ = 0;
    for (const [x, z] of pts) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
    const cellKm = sim.cell_size_m / 1000;
    const span = Math.max(maxX - minX, maxZ - minZ, cellKm * 8);
    const k = WORLD / span;
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
    const heading = sim.heading == null ? 45 : sim.heading;
    const windTo = sim.weather?.wind_direction == null ? heading : (sim.weather.wind_direction + 180) % 360;
    const windKmh = sim.weather?.wind_speed ?? 10;

    const stage = FS.stage(container, {
      minTier: "low",
      setup({ THREE, scene, camera, tier }) {
        const col = (name) => new THREE.Color().setRGB(...rgb01(name), THREE.SRGBColorSpace);

        // Земля і сітка «сканера» — тихі кольори інтерфейсу.
        const groundSize = WORLD * 2.2;
        const ground = new THREE.Mesh(new THREE.PlaneGeometry(groundSize, groundSize), new THREE.MeshBasicMaterial({ color: col("bg") }));
        ground.rotation.x = -Math.PI / 2;
        scene.add(ground);
        const grid = new THREE.GridHelper(groundSize, 12, col("line"), col("line"));
        grid.position.y = 0.002;
        scene.add(grid);

        // Стовпчики: одна коробка, тисячі копій; висоту й колір рахує шейдер за віком клітинки.
        const n = pts.length;
        const box = new THREE.BoxGeometry(1, 1, 1);
        box.translate(0, 0.5, 0);
        uniforms = {
          uHour: { value: hour },
          uTime: { value: 0 },
          uHeight: { value: 1.7 },
          cNew: { value: new THREE.Vector3(...rgb01("sim-new")) },
          cBurn: { value: new THREE.Vector3(...rgb01("sim-burning")) },
          cBurned: { value: new THREE.Vector3(...rgb01("sim-burned")) },
          cGlow: { value: new THREE.Vector3(...rgb01("fire-3")) },
        };
        const cellMat = new THREE.ShaderMaterial({
          uniforms,
          vertexShader: `
            attribute float aT;
            uniform float uHour; uniform float uHeight;
            varying float vAge; varying float vY; varying vec3 vN;
            void main() {
              float age = uHour - aT;
              float h = 0.0;
              if (age >= 0.0) {
                if (age < 1.0) h = smoothstep(0.0, 0.35, age);
                else if (age < 2.0) h = mix(1.0, 0.5, age - 1.0);
                else h = mix(0.5, 0.05, clamp((age - 2.0) / 3.0, 0.0, 1.0));
              }
              vec3 p = position;
              p.y *= h * uHeight;
              vAge = age; vY = position.y; vN = normal;
              gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(p, 1.0);
              if (age < 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            }`,
          fragmentShader: `
            uniform vec3 cNew; uniform vec3 cBurn; uniform vec3 cBurned;
            varying float vAge; varying float vY; varying vec3 vN;
            void main() {
              vec3 c;
              if (vAge < 0.6) c = cNew;
              else if (vAge < 2.0) c = mix(cNew, cBurn, (vAge - 0.6) / 1.4);
              else c = mix(cBurn, cBurned, clamp((vAge - 2.0) / 3.0, 0.0, 1.0));
              float heat = 1.0 - smoothstep(0.0, 3.0, vAge);
              float shade = vN.y > 0.5 ? 1.0 : 0.74 + 0.14 * vN.x - 0.06 * vN.z;
              c *= mix(shade, 1.0, heat * 0.55);
              c = mix(c, vec3(1.0), heat * vY * 0.22);
              gl_FragColor = vec4(c, 1.0);
            }`,
        });
        const cells = new THREE.InstancedMesh(box, cellMat, n);
        const m = new THREE.Matrix4();
        const size = cellKm * k * 0.9;
        const aT = new Float32Array(n);
        pts.forEach(([x, z, t], i) => {
          m.makeScale(size, 1, size);
          m.setPosition((x - cx) * k, 0, (z - cz) * k);
          cells.setMatrixAt(i, m);
          aT[i] = t;
        });
        box.setAttribute("aT", new THREE.InstancedBufferAttribute(aT, 1));
        cells.frustumCulled = false;
        scene.add(cells);

        // Ореол над фронтом: м'які плями кольору --fire-3 лише там, де вогонь щойно пройшов.
        const glowGeo = new THREE.BufferGeometry();
        const gp = new Float32Array(n * 3);
        pts.forEach(([x, z], i) => { gp[i * 3] = (x - cx) * k; gp[i * 3 + 1] = 0.5; gp[i * 3 + 2] = (z - cz) * k; });
        glowGeo.setAttribute("position", new THREE.BufferAttribute(gp, 3));
        glowGeo.setAttribute("aT", new THREE.BufferAttribute(aT, 1));
        const glow = new THREE.Points(glowGeo, new THREE.ShaderMaterial({
          uniforms: { ...uniforms, uSize: { value: Math.max(10, size * 260) } },
          transparent: true, depthWrite: false,
          vertexShader: `
            attribute float aT; uniform float uHour; uniform float uSize; varying float vA;
            void main() {
              float age = uHour - aT;
              vA = age < 0.0 ? 0.0 : 1.0 - smoothstep(0.2, 1.6, age);
              vec4 mv = modelViewMatrix * vec4(position, 1.0);
              gl_PointSize = vA > 0.0 ? uSize / -mv.z : 0.0;
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader: `
            uniform vec3 cGlow; varying float vA;
            void main() {
              float d = length(gl_PointCoord - 0.5) * 2.0;
              float a = (1.0 - smoothstep(0.0, 1.0, d)) * vA * 0.32;
              if (a < 0.01) discard;
              gl_FragColor = vec4(cGlow, a);
            }`,
        }));
        glow.frustumCulled = false;
        scene.add(glow);

        // Пилок за вітром: показує напрям і силу справжнього вітру (Open-Meteo).
        const dustN = tier === "high" ? 260 : 120;
        const dp = new Float32Array(dustN * 3), dPhase = new Float32Array(dustN);
        for (let i = 0; i < dustN; i++) {
          const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * WORLD * 0.8;
          dp[i * 3] = Math.cos(a) * r; dp[i * 3 + 1] = 0.15 + Math.random() * 1.4; dp[i * 3 + 2] = Math.sin(a) * r;
          dPhase[i] = Math.random();
        }
        const dustGeo = new THREE.BufferGeometry();
        dustGeo.setAttribute("position", new THREE.BufferAttribute(dp, 3));
        dustGeo.setAttribute("aPhase", new THREE.BufferAttribute(dPhase, 1));
        const wr = windTo * Math.PI / 180;
        const dust = new THREE.Points(dustGeo, new THREE.ShaderMaterial({
          uniforms: {
            uTime: uniforms.uTime,
            uDir: { value: new THREE.Vector3(Math.sin(wr), 0, -Math.cos(wr)) },
            uSpeed: { value: 0.05 + Math.min(1, windKmh / 40) * 0.25 },
            uLen: { value: WORLD * 1.4 },
            cDust: { value: new THREE.Vector3(...rgb01("muted")) },
          },
          transparent: true, depthWrite: false,
          vertexShader: `
            attribute float aPhase; uniform float uTime; uniform vec3 uDir; uniform float uSpeed; uniform float uLen; varying float vA;
            void main() {
              float s = fract(aPhase + uTime * uSpeed);
              vec3 p = position + uDir * (s - 0.5) * uLen;
              vA = sin(s * 3.14159);
              vec4 mv = modelViewMatrix * vec4(p, 1.0);
              gl_PointSize = 26.0 / -mv.z;
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader: `
            uniform vec3 cDust; varying float vA;
            void main() {
              float d = length(gl_PointCoord - 0.5) * 2.0;
              float a = (1.0 - smoothstep(0.4, 1.0, d)) * vA * 0.55;
              if (a < 0.01) discard;
              gl_FragColor = vec4(cDust, a);
            }`,
        }));
        dust.frustumCulled = false;
        scene.add(dust);

        // Точка займання: тонка вертикальна риска кольору тексту.
        const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 2.2, 6), new THREE.MeshBasicMaterial({ color: col("text") }));
        pin.position.set(-cx * k, 1.1, -cz * k);
        scene.add(pin);

        camera.fov = 38;
        camera.near = 0.1;
        camera.far = 200;
        camera.updateProjectionMatrix();
      },

      frame({ t, camera }) {
        if (!uniforms) return;
        uniforms.uHour.value = hour;
        uniforms.uTime.value = t;
        // Камера збоку від напрямку поширення, 3/4 згори; повільно дихає, палець/миша обертає.
        const az = (heading + 90) * Math.PI / 180 + 0.55 + drag + (FS.motion.reduced ? 0 : Math.sin(t * 0.12) * 0.12);
        const el = 0.6, dist = WORLD * 1.3;
        camera.position.set(Math.sin(az) * Math.cos(el) * dist, Math.sin(el) * dist, -Math.cos(az) * Math.cos(el) * dist);
        camera.lookAt(0, 0.4, 0);
      },

      // 2D-запас: вигляд згори, ті самі кольори і той самий час.
      fallback(box) {
        const canvas = document.createElement("canvas");
        box.appendChild(canvas);
        draw2d = () => {
          const w = Math.max(1, box.clientWidth), h = Math.max(1, box.clientHeight), dpr = Math.min(2, devicePixelRatio || 1);
          canvas.width = w * dpr; canvas.height = h * dpr;
          const ctx = canvas.getContext("2d");
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          const s = Math.min(w, h) * 0.86 / span, cell = Math.max(1.5, cellKm * s);
          const colors = simColors();
          for (const [x, z, t] of pts) {
            const c = simCellColor(hour - t, colors);
            if (!c) break;
            ctx.fillStyle = `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${c[3]})`;
            ctx.fillRect(w / 2 + (x - cx) * s - cell / 2, h / 2 + (z - cz) * s - cell / 2, cell, cell);
          }
          ctx.fillStyle = FS.color("text");
          ctx.fillRect(w / 2 - cx * s - 1, h / 2 - cz * s - 6, 2, 12);
          ctx.fillRect(w / 2 - cx * s - 6, h / 2 - cz * s - 1, 12, 2);
        };
        draw2d();
      },
    });

    // Обертання пальцем або мишею (лише по горизонталі; вертикальний жест лишається прокрутці).
    const down = (e) => { dragFrom = { x: e.clientX, drag }; };
    const move = (e) => { if (dragFrom) { drag = dragFrom.drag + (e.clientX - dragFrom.x) * 0.008; if (FS.motion.reduced) stage.renderOnce?.(); } };
    const up = () => { dragFrom = null; };
    container.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);

    return {
      setHour(h) {
        hour = h;
        if (uniforms) { uniforms.uHour.value = h; if (FS.motion.reduced) stage.renderOnce?.(); }
        draw2d?.();
      },
      destroy() {
        stage.destroy();
        container.removeEventListener("pointerdown", down);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      },
    };
  };
})();
