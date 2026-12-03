// Пошук місць (Nominatim через бекенд) і переліт карти до результату.

const searchForm = document.getElementById("search-form");
const searchInput = document.getElementById("search-input");
const searchResults = document.getElementById("search-results");

function hideResults() { searchResults.hidden = true; searchResults.innerHTML = ""; }

function flyToPlace(place) {
  hideResults();
  searchInput.value = place.name.split(",")[0];
  if (place.bbox && place.bbox.length === 4) {
    const [south, north, west, east] = place.bbox;
    map.flyToBounds([[south, west], [north, east]], { maxZoom: 10, duration: 1.2 });
  } else {
    map.flyTo([place.lat, place.lon], 9, { duration: 1.2 });
  }
}

searchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = searchInput.value.trim();
  if (query.length < 2) return;

  searchResults.hidden = false;
  searchResults.innerHTML = `<li class="empty">Пошук…</li>`;
  try {
    const places = await getJson(`/api/search?q=${encodeURIComponent(query)}`);
    if (places.length === 0) {
      searchResults.innerHTML = `<li class="empty">Нічого не знайдено</li>`;
      return;
    }
    if (places.length === 1) { flyToPlace(places[0]); return; }
    searchResults.innerHTML = "";
    places.forEach((place) => {
      const li = document.createElement("li");
      li.textContent = place.name;
      li.addEventListener("click", () => flyToPlace(place));
      searchResults.appendChild(li);
    });
  } catch (err) {
    searchResults.innerHTML = `<li class="empty">Помилка пошуку: ${escapeHtml(err.message)}</li>`;
  }
});

document.addEventListener("click", (event) => {
  if (!searchForm.contains(event.target)) hideResults();
});
searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Escape") hideResults();
});
