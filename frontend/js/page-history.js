// «Історія»: великі пожежі минулого як оповідь скролом. Гілка D (DESIGN.md §6 п.15).
// Праворуч прилипає мірило: темне коло — реальна площа згарища, пунктир — Київ у тому самому масштабі.
// Пожежі йдуть від меншої до більшої; кожна попередня лишається тонким кільцем усередині наступної,
// як річні кільця на зрізі дерева, — ліс пам'ятає.

let historyRun = null;

function stopHistory() {
  if (!historyRun) return;
  cancelAnimationFrame(historyRun.raf);
  historyRun.io?.disconnect();
  historyRun = null;
}
window.addEventListener("hashchange", () => { if (!location.hash.startsWith("#history")) stopHistory(); });

async function renderHistoryList() {
  stopHistory();
  const el = pageSection("history");
  if (!historyList) {
    el.innerHTML = `<div class="page-wrap"><h1>Великі пожежі минулого</h1><div class="skeleton" style="height:320px;max-width:720px"></div></div>`;
  }
  try { await getHistoryList(); } catch {
    el.innerHTML = `<div class="page-wrap"><h1>Великі пожежі минулого</h1><div class="empty-state"><b>Не вдалося завантажити історію</b><a class="btn-ghost" href="#history" onclick="location.reload()">Спробувати ще раз</a></div></div>`;
    return;
  }
  const fires = historyList.fires.filter((f) => f.area_ha > 0).sort((a, b) => a.area_ha - b.area_ha);
  if (!fires.length) {
    el.innerHTML = `<div class="page-wrap"><h1>Великі пожежі минулого</h1><div class="empty-state"><b>Тут поки порожньо</b><span>Сервер не повернув жодної пожежі.</span></div></div>`;
    return;
  }
  const rKyiv = Math.sqrt(KYIV_AREA_KM2 / Math.PI);

  el.innerHTML = `
    <div class="hist-page">
      <div class="hist-body">
      <div class="hist-left">
      <header class="hist-intro">
        <h1>Великі пожежі минулого</h1>
        <p class="lead">${fires.length} ${pluralUk(fires.length, ["пожежа", "пожежі", "пожеж"])}, від меншої до більшої. Темне коло — справжня площа згарища, пунктир — Київ (${formatNumber(KYIV_AREA_KM2)} км²) у тому самому масштабі. Кожна попередня пожежа лишається кільцем усередині наступної.</p>
        ${historyList.stub ? `<p class="note-demo">Демо-дані: відомі пожежі з відкритих джерел, округлено</p>` : ""}
      </header>
        <ol class="hist-list">
          ${fires.map((f, i) => {
            const km2 = f.area_ha / 100;
            return `<li class="hist-entry" data-i="${i}">
              <h2 class="hist-name">${escapeHtml(f.name)}</h2>
              <p class="hist-meta">${[formatHistoryDate(f.start), escapeHtml(f.country || "")].filter(Boolean).join(" · ")}</p>
              <div class="facts">
                <div><span>Згоріло</span><b>${formatNumber(f.area_ha)}</b><span>га · ${kyivComparison(km2)}</span></div>
                ${f.deaths ? `<div><span>Загинули</span><b>${formatNumber(f.deaths)}</b><span>${pluralUk(f.deaths, ["людина", "людини", "людей"])}</span></div>` : ""}
              </div>
              ${f.summary ? `<p class="hist-summary">${escapeHtml(f.summary)}</p>` : ""}
              ${f.cause ? `<p class="muted hist-cause">Причина: ${escapeHtml(f.cause)}</p>` : ""}
              <a class="hist-link" href="#fire/h/${encodeURIComponent(f.id)}">Пожежа зсередини ${FS.icon("arrow-right", "icon-sm")}</a>
            </li>`;
          }).join("")}
        </ol>
      </div>
        <figure class="hist-gauge" aria-hidden="true">
          <svg viewBox="-100 -100 200 200" class="hist-svg-big">
            <circle class="hist-disk" r="0"/>
            <g class="hist-rings-on"></g>
            <circle class="hist-kyiv-big" r="0"/>
            <text class="hist-kyiv-label" text-anchor="middle">Київ</text>
          </svg>
          <figcaption class="hist-readout">
            <b class="hist-ratio">—</b>
            <span class="hist-readout-name"></span>
          </figcaption>
        </figure>
      </div>
    </div>`;

  // Перехід у «Пожежу зсередини»: назва перетікає в заголовок сторінки пожежі.
  el.querySelectorAll(".hist-link").forEach((a) => a.addEventListener("click", () => {
    el.querySelectorAll(".hist-name").forEach((h) => (h.style.viewTransitionName = ""));
    a.closest(".hist-entry").querySelector(".hist-name").style.viewTransitionName = "fire-title";
  }));

  const svg = el.querySelector(".hist-svg-big");
  const disk = svg.querySelector(".hist-disk"), kyiv = svg.querySelector(".hist-kyiv-big"), kyivLabel = svg.querySelector(".hist-kyiv-label");
  const ringsG = svg.querySelector(".hist-rings-on");
  const NS = "http://www.w3.org/2000/svg";
  const rings = fires.map((f) => {
    const c = document.createElementNS(NS, "circle");
    c.setAttribute("class", "hist-ring"); c.setAttribute("r", "0");
    ringsG.appendChild(c);
    return Math.sqrt(f.area_ha / 100 / Math.PI);
  });
  const ringEls = [...ringsG.children];
  const ratioEl = el.querySelector(".hist-ratio"), nameEl = el.querySelector(".hist-readout-name");
  const entries = [...el.querySelectorAll(".hist-entry")];
  const reduced = FS.motion.reduced;

  // Мірило: радіус і масштаб доганяють ціль (масштаб «відлітає», коли пожежа більша за Київ).
  const run = (historyRun = { cur: -1, r: 0, u: 90 / rKyiv, tr: 0, tu: 90 / rKyiv, raf: 0, last: 0 });
  const draw = () => {
    disk.setAttribute("r", (run.r * run.u).toFixed(2));
    kyiv.setAttribute("r", (rKyiv * run.u).toFixed(2));
    kyivLabel.setAttribute("y", (-rKyiv * run.u - 4).toFixed(1));
    kyivLabel.style.opacity = rKyiv * run.u > 6 ? "1" : "0";
    ringEls.forEach((c, i) => {
      const on = i < run.cur;
      c.setAttribute("r", on ? (rings[i] * run.u).toFixed(2) : "0");
    });
  };
  const tick = (now) => {
    run.raf = 0;
    if (historyRun !== run) return;
    const dt = Math.min(0.05, (now - (run.last || now)) / 1000); run.last = now;
    const k = reduced ? 1 : 1 - Math.exp(-dt * 4.5);
    run.r += (run.tr - run.r) * k; run.u += (run.tu - run.u) * k;
    draw();
    if (Math.abs(run.tr - run.r) > 1e-3 || Math.abs(run.tu - run.u) / run.tu > 1e-3) run.raf = requestAnimationFrame(tick);
  };
  const select = (i) => {
    if (i === run.cur) return;
    run.cur = i;
    const f = fires[i], rf = rings[i];
    run.tr = rf; run.tu = 90 / Math.max(rf, rKyiv);
    entries.forEach((e, j) => e.classList.toggle("is-active", j === i));
    const ratio = (f.area_ha / 100) / KYIV_AREA_KM2;
    ratioEl.textContent = ratio >= 1 ? `${ratio.toLocaleString("uk-UA", { maximumFractionDigits: 1 })} ×` : `${Math.max(1, Math.round(ratio * 100))} %`;
    nameEl.textContent = ratio >= 1 ? `площі Києва · ${f.name}` : `від площі Києва · ${f.name}`;
    if (!reduced) ratioEl.animate([{ clipPath: "inset(0 0 100% 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: FS.motion.ms("--d-panel"), easing: FS.motion.ease("--ease-out") });
    if (!run.raf) { run.last = 0; run.raf = requestAnimationFrame(tick); }
  };
  const mobile = window.matchMedia("(max-width: 800px)").matches;
  run.io = new IntersectionObserver((list) => {
    for (const e of list) if (e.isIntersecting) select(+e.target.dataset.i);
  }, { root: mobile ? null : pagesRoot, rootMargin: mobile ? "-55% 0px -35% 0px" : "-45% 0px -45% 0px" });
  entries.forEach((e) => run.io.observe(e));
  select(0);

  FS.motion.scanIn(el.querySelector(".hist-intro h1"), { duration: 900 });
  FS.motion.scanIn(el.querySelector(".hist-intro .lead"), { duration: 700, delay: 200 });
  // Записи проявляються сканом, коли доходять до екрана (один раз).
  const seen = new IntersectionObserver((list) => {
    for (const e of list) if (e.isIntersecting) { e.target.classList.remove("is-pre"); FS.motion.scanIn(e.target, { duration: 700 }); seen.unobserve(e.target); }
  }, { root: mobile ? null : pagesRoot, rootMargin: "0px" });
  entries.slice(1).forEach((e) => { if (!reduced) e.classList.add("is-pre"); seen.observe(e); });
  const prevStop = run.io.disconnect.bind(run.io);
  run.io = { disconnect() { prevStop(); seen.disconnect(); } };
}

registerPage("history", renderHistoryList);
