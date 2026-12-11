const API = "";

async function getJson(path, options) {
  const response = await fetch(API + path, options);
  if (!response.ok) {
    let detail = response.statusText;
    try { detail = (await response.json()).detail || detail; } catch { }
    const err = new Error(detail);
    err.status = response.status;
    throw err;
  }
  return response.json();
}

async function postJson(path, body) {
  return getJson(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
