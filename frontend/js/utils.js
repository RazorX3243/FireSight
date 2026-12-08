// Допоміжні функції форматування тексту.

function fmt(value, unit, digits = 0) {
  if (value === null || value === undefined) return "—";
  return `${Number(value).toFixed(digits)}${unit}`;
}

// Напрямок словами, для «на …»: 270 → «захід».
function compass(deg) {
  const names = ["північ", "північний схід", "схід", "південний схід", "південь", "південний захід", "захід", "північний захід"];
  return names[Math.round(deg / 45) % 8];
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}
