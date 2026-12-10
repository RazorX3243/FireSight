// Запити до нашого бекенду.

const API = ""; // same origin as the backend

async function getJson(path, options) {
  const response = await fetch(API + path, options);
  if (!response.ok) {
    let detail = response.statusText;
    try { detail = (await response.json()).detail || detail; } catch { /* not json */ }
    const err = new Error(detail);
    err.status = response.status; // 400 = запит не має сенсу (наприклад, точка на воді)
    throw err;
  }
  return response.json();
}

async function postJson(path, body) {
  return getJson(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
