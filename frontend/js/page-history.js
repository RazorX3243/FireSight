// Сторінка «Історія»: великі пожежі минулого. Гілка D (DESIGN.md §8).

// ---------- «Історія» ----------
async function renderHistoryList() {
  const el = pageSection("history");
  await getHistoryList();
  const fires = historyList.fires.slice().sort((a, b) => String(b.start).localeCompare(String(a.start)));
  const maxArea = Math.max(...fires.map((f) => f.area_ha || 0));
  el.innerHTML = `<div class="page-wrap"><div class="kicker">Історія</div><h1>Великі пожежі минулого</h1>
    <p class="lead">Коло — площа згарища, пунктир — площа Києва в тому самому масштабі. Оберіть пожежу, щоб прочитати її історію.${historyList.stub ? " <span class=\"muted\">(демо-дані)</span>" : ""}</p>
    <div class="cards">${fires.map((f) => {
      const r = 46 * Math.sqrt((f.area_ha || 0) / maxArea);
      const rk = 46 * Math.sqrt((KYIV_AREA_KM2 * 100) / maxArea);
      return `<a class="card hist" href="#fire/h/${encodeURIComponent(f.id)}">
        <svg viewBox="-50 -50 100 100" class="hist-svg"><circle r="${Math.max(1.5, r).toFixed(1)}" class="hist-area"/><circle r="${rk.toFixed(1)}" class="hist-kyiv"/></svg>
        <span><span class="card-country">${historyYear(f) || ""} · ${escapeHtml(f.country)}</span><span class="card-title">${escapeHtml(f.name)}</span></span>
        <span class="card-row"><span>${formatNumber(f.area_ha)} га</span>${f.deaths ? `<span class="bad">загиблих ${formatNumber(f.deaths)}</span>` : ""}</span>
      </a>`;
    }).join("")}</div></div>`;
}

registerPage("history", renderHistoryList);
