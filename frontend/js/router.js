const pageHandlers = {};
const pagesRoot = document.getElementById("pages");
const pagesNav = document.querySelector(".nav-pages");

function registerPage(key, handler) { pageHandlers[key] = handler; }

function pageSection(key) {
  let el = document.getElementById(`page-${key}`);
  if (!el) {
    el = document.createElement("section");
    el.id = `page-${key}`;
    el.className = "page";
    pagesRoot.appendChild(el);
  }
  return el;
}

function goToPage(hash) { location.hash = hash; }

function navKeyFor(page, params) {
  if (page === "fire") return params[0] === "h" ? "history" : "fires";
  return page;
}

const navIndicator = document.createElement("span");
navIndicator.className = "nav-indicator";
navIndicator.setAttribute("aria-hidden", "true");
pagesNav.appendChild(navIndicator);

function placeNavIndicator() {
  const active = pagesNav.querySelector("a[aria-current='page']");
  if (!active) { navIndicator.style.opacity = "0"; return; }
  navIndicator.style.opacity = "1";
  navIndicator.style.transform = `translateX(${active.offsetLeft}px) scaleX(${active.offsetWidth / 100})`;
  const overflowing = pagesNav.scrollWidth > pagesNav.clientWidth + 1;
  pagesNav.classList.toggle("is-overflowing", overflowing);
  if (overflowing) active.scrollIntoView({ block: "nearest", inline: "nearest" });
}
window.addEventListener("resize", placeNavIndicator);
document.fonts?.ready.then(placeNavIndicator);

let currentPage = null;

function applyRoute() {
  const [key = "", ...params] = decodeURIComponent(location.hash.slice(1)).split("/");
  if (key === "advice" && !pageHandlers.advice) { location.href = "advice.html"; return; }
  const page = pageHandlers[key] ? key : "map";
  const navKey = navKeyFor(page, params);
  pagesNav.querySelectorAll("a[data-page]").forEach((a) => {
    if (a.dataset.page === navKey) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  placeNavIndicator();
  document.body.dataset.page = page;
  pagesRoot.hidden = page === "map";
  pagesRoot.querySelectorAll(".page").forEach((s) => { s.hidden = s.id !== `page-${page}`; });
  currentPage = page;
  if (page === "map") { setTimeout(() => map.invalidateSize(), 50); return; }
  pagesRoot.scrollTop = 0;
  window.scrollTo(0, 0);
  pageHandlers[page](params);
}

function routePage() {
  const from = currentPage;
  const [toKey = ""] = location.hash.slice(1).split("/");
  if (!document.startViewTransition || FS.motion.reduced || from === null || from === (pageHandlers[toKey] ? toKey : "map")) {
    applyRoute();
    return;
  }
  document.documentElement.dataset.vt = "page";
  const t = document.startViewTransition(applyRoute);
  t.finished.finally(() => { delete document.documentElement.dataset.vt; });
}
window.addEventListener("hashchange", routePage);

window.addEventListener("DOMContentLoaded", () => applyRoute());
