// Запити до нашого бекенду.

const API = ""; // same origin as the backend

async function getJson(path) {
  const response = await fetch(API + path);
  if (!response.ok) {
    let detail = response.statusText;
    try { detail = (await response.json()).detail || detail; } catch { /* not json */ }
    throw new Error(detail);
  }
  return response.json();
}
