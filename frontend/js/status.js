const statusEl = document.getElementById("status");
function setServerStatus(state, text) {
  statusEl.classList.remove("ok", "bad", "is-checking");
  statusEl.classList.add(state);
  statusEl.title = text;
  statusEl.setAttribute("aria-label", text);
}
setServerStatus("is-checking", "Перевіряємо зв'язок із сервером…");
getJson("/api/health")
  .then((data) => {
    if (data.firms_key_configured) setServerStatus("ok", "Сервер працює, ключ NASA FIRMS налаштовано");
    else setServerStatus("bad", "Сервер працює, але ключ NASA FIRMS не задано");
  })
  .catch(() => setServerStatus("bad", "Сервер недоступний"));
