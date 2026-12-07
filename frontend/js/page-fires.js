// Сторінка «Пожежі»: найбільші пожежі за добу. Гілка C (DESIGN.md §8).

// ---------- «Пожежі» ----------
async function renderFiresList() {
  const el = pageSection("fires");
  el.innerHTML = `<div class="page-wrap"><div class="kicker">Пожежі зараз</div><h1>Найбільші пожежі за добу</h1>
    <p class="lead">Супутник VIIRS бачить Землю «пікселями» 375 × 375 м. Велика пожежа — це багато сусідніх пікселів. Нижче — девʼять найбільших за останню добу.</p>
    <div class="cards" id="fires-cards"><p class="muted">Завантаження…</p></div></div>`;
  const top = await getTopFires();
  el.querySelector("#fires-cards").innerHTML = top.map((c, n) => `
    <a class="card" href="#fire/c/${fireLayer._clusters.indexOf(c)}">
      <span class="card-num">${n + 1}</span>
      <span class="card-place">${escapeHtml(c.region)}</span>
      <span class="card-big">${c.count}<small> точок</small></span>
      <span class="card-row"><span>≈ ${c.areaKm2.toFixed(1)} км²</span><span>${c.lengthKm.toFixed(1)} км уздовж</span><span>${Math.round(c.sumFrp).toLocaleString("uk-UA")} МВт</span></span>
    </a>`).join("");
}

registerPage("fires", renderFiresList);
