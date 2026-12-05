// Перемикач палітр. Атрибут data-palette ставиться ще в <head> (див. index.html),
// щоб сторінка не блимала. Тут — квадратики в шапці.
const PALETTES = [
  { key: "emerald", label: "Темний смарагд і червоний", swatch: "#063b2e" },
  { key: "moss", label: "Графіт і мох", swatch: "#2f5d3a" },
  { key: "concrete", label: "Бетон і бірюза", swatch: "#0d6e66" },
  { key: "cobalt", label: "Кобальт на білому", swatch: "#2443b8" },
  { key: "soot", label: "Сажа і сірка", swatch: "#d4dc2a" },
  { key: "plum", label: "Слива", swatch: "#6a1e47" },
];

function setPalette(key, save) {
  if (!PALETTES.some((p) => p.key === key)) key = "emerald";
  document.documentElement.dataset.palette = key;
  if (save) try { localStorage.setItem("fs-pal", key); } catch (e) { /* приватний режим */ }
  paletteSwitch.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.palette === key)));
}

const paletteSwitch = document.createElement("div");
paletteSwitch.className = "theme-switch";
paletteSwitch.setAttribute("role", "group");
paletteSwitch.setAttribute("aria-label", "Палітра");
paletteSwitch.innerHTML = "<span>Палітра</span>" + PALETTES.map((p) =>
  `<button type="button" data-palette="${p.key}" title="${p.label}" aria-label="${p.label}" style="background:${p.swatch}"></button>`).join("");
paletteSwitch.addEventListener("click", (e) => {
  const button = e.target.closest("button");
  if (button) setPalette(button.dataset.palette, true);
});
document.querySelector(".topbar").insertBefore(paletteSwitch, document.getElementById("status"));
setPalette(document.documentElement.dataset.palette);

// ---------- перемикач фону (щоб потикати наживо) ----------
const BACKGROUNDS = [
  ["", "Типовий (білий)"],
  ["#EEF2EF", "Холодний туман"], ["#E3EAE6", "Світлий лишайник"], ["#ECEDED", "Світлий бетон"],
  ["#D9E2DD", "Сірий шавлієвий"], ["#16221E", "Темний хвойний"], ["#1C1F1E", "Графіт"],
  ["#DDE8E4", "М'ятний сірий"], ["#C9D6CF", "Евкаліптовий"], ["#DCE3E8", "Хмарний сталевий"],
  ["#E5E2E8", "Попіл з фіалкою"], ["#B7C4BD", "Срібний мох"], ["#2B3A35", "Темний шифер"],
  ["#0F2A22", "Глибокий ліс"], ["#2A2A2C", "Мокрий асфальт"], ["#0B0D0C", "Майже чорний"],
  ["#D4FF3F", "Кислотний лайм"], ["#5FFFC1", "Електрична м'ята"], ["#7FE8FF", "Яскравий ціан"],
  ["#2D6BFF", "Ультрамарин"], ["#B79CFF", "Насичений бузок"], ["#FF8FCF", "Гарячий рожевий"],
  ["#00A86B", "Яскравий смарагд"], ["#FFFFFF", "Чистий білий з чорним"], ["#000000", "Чорний з лаймом"],
];
const BG_VARS = ["--bg", "--float", "--panel", "--text", "--muted", "--border", "--ink", "--on-ink", "--accent", "--map-bg", "--head"];

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function setBackground(hex, save) {
  const st = document.documentElement.style;
  BG_VARS.forEach((v) => st.removeProperty(v));
  if (hex) {
    const dark = luminance(hex) < 0.18;
    const text = hex === "#FFFFFF" ? "#000000" : dark ? "#eef2ef" : "#063b2e";
    st.setProperty("--bg", hex);
    st.setProperty("--float", hex);
    st.setProperty("--map-bg", hex);
    st.setProperty("--text", text);
    st.setProperty("--ink", text);
    st.setProperty("--on-ink", hex);
    st.setProperty("--panel", `color-mix(in srgb, ${hex} 90%, ${text})`);
    st.setProperty("--border", `color-mix(in srgb, ${hex} 75%, ${text})`);
    st.setProperty("--muted", `color-mix(in srgb, ${text} 65%, ${hex})`);
    if (hex === "#000000") { st.setProperty("--accent", "#d4ff3f"); st.setProperty("--head", "#000000"); }
    if (hex === "#FFFFFF") st.setProperty("--head", "#000000");
  }
  if (save) try { localStorage.setItem("fs-bg", hex); } catch (e) { /* приватний режим */ }
}

const bgSelect = document.createElement("select");
bgSelect.className = "bg-select";
bgSelect.setAttribute("aria-label", "Колір фону");
bgSelect.innerHTML = BACKGROUNDS.map(([hex, name], i) => `<option value="${hex}">${i ? i + ". " : ""}${name}</option>`).join("");
bgSelect.addEventListener("change", () => setBackground(bgSelect.value, true));
paletteSwitch.appendChild(bgSelect);
try { bgSelect.value = localStorage.getItem("fs-bg") || ""; } catch (e) { /* */ }
setBackground(bgSelect.value);
