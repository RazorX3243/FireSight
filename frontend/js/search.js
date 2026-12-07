// Пошук місць (Nominatim через бекенд) і переліт карти до результату.
// Клавіатура: ↑/↓ — вибір у списку, Enter — перейти, Esc — закрити.

const searchForm = document.getElementById("search-form");
const searchInput = document.getElementById("search-input");
const searchResults = document.getElementById("search-results");
const searchButton = searchForm.querySelector("button[type=submit]");

// Іконка лупи в полі і на кнопці (на телефоні кнопка — лише іконка).
searchForm.insertAdjacentHTML("afterbegin", `<span class="search-icon" aria-hidden="true">${FS.icon("search", "icon-sm")}</span>`);
searchButton.innerHTML = `<span class="search-btn-text">Знайти</span>${FS.icon("arrow-right", "icon-sm search-btn-icon")}`;
searchButton.setAttribute("aria-label", "Знайти");
searchInput.setAttribute("role", "combobox");
searchInput.setAttribute("aria-controls", "search-results");
searchInput.setAttribute("aria-expanded", "false");
searchInput.setAttribute("aria-autocomplete", "list");
searchResults.setAttribute("role", "listbox");

let searchPlaces = [];
let searchActive = -1;

function hideResults() {
  searchResults.hidden = true;
  searchResults.innerHTML = "";
  searchPlaces = [];
  searchActive = -1;
  searchInput.setAttribute("aria-expanded", "false");
  searchInput.removeAttribute("aria-activedescendant");
}

function showResultsNote(html) {
  searchResults.hidden = false;
  searchResults.innerHTML = `<li class="empty" role="presentation">${html}</li>`;
  searchInput.setAttribute("aria-expanded", "true");
}

function markActive(i) {
  searchActive = i;
  searchResults.querySelectorAll("[role=option]").forEach((li, k) => li.setAttribute("aria-selected", String(k === i)));
  if (i >= 0) searchInput.setAttribute("aria-activedescendant", `search-opt-${i}`);
}

function flyToPlace(place) {
  hideResults();
  searchInput.value = place.name.split(",")[0];
  searchInput.blur();
  const opts = FS.motion.reduced ? { animate: false } : { duration: 1.2 };
  if (place.bbox && place.bbox.length === 4) {
    const [south, north, west, east] = place.bbox;
    map.flyToBounds([[south, west], [north, east]], { maxZoom: 10, ...opts });
  } else {
    map.flyTo([place.lat, place.lon], 9, opts);
  }
}

searchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (searchActive >= 0 && searchPlaces[searchActive]) { flyToPlace(searchPlaces[searchActive]); return; }
  const query = searchInput.value.trim();
  if (query.length < 2) { showResultsNote("Введіть щонайменше 2 літери"); return; }

  searchButton.classList.add("is-loading");
  showResultsNote(`<span class="loading-line" style="margin:0"></span>`);
  try {
    const places = await getJson(`/api/search?q=${encodeURIComponent(query)}`);
    if (places.length === 0) {
      showResultsNote(`Нічого не знайдено за «${escapeHtml(query)}». Спробуйте назву міста або регіону.`);
      return;
    }
    if (places.length === 1) { flyToPlace(places[0]); return; }
    searchPlaces = places;
    searchResults.innerHTML = "";
    places.forEach((place, i) => {
      const li = document.createElement("li");
      const [first, ...rest] = place.name.split(",");
      li.id = `search-opt-${i}`;
      li.setAttribute("role", "option");
      li.innerHTML = `${FS.icon("pin", "icon-sm")}<span><b>${escapeHtml(first)}</b>${rest.length ? `<span class="muted">${escapeHtml(rest.join(",").trim())}</span>` : ""}</span>`;
      li.addEventListener("click", () => flyToPlace(place));
      li.addEventListener("mousemove", () => markActive(i));
      searchResults.appendChild(li);
    });
    searchResults.hidden = false;
    searchInput.setAttribute("aria-expanded", "true");
    FS.motion.revealGroup(searchResults.children, { step: 24, max: 160, duration: FS.motion.ms("--d-fast") });
  } catch (err) {
    showResultsNote(`<span class="error">Помилка пошуку: ${escapeHtml(err.message)}</span>`);
  } finally {
    searchButton.classList.remove("is-loading");
  }
});

document.addEventListener("click", (event) => {
  if (!searchForm.contains(event.target)) hideResults();
});
searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Escape") { hideResults(); return; }
  if (!searchPlaces.length || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
  event.preventDefault();
  const n = searchPlaces.length;
  markActive(event.key === "ArrowDown" ? (searchActive + 1) % n : (searchActive - 1 + n) % n);
});
searchInput.addEventListener("input", () => { if (searchPlaces.length) hideResults(); });
