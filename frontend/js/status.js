// Індикатор стану сервера в шапці (● зелений / червоний).

const statusEl = document.getElementById("status");
getJson("/api/health")
  .then((data) => {
    statusEl.classList.add("ok");
    statusEl.title = data.firms_key_configured
      ? "Сервер працює, ключ NASA FIRMS налаштовано"
      : "Сервер працює, але ключ NASA FIRMS не задано";
    if (!data.firms_key_configured) statusEl.classList.replace("ok", "bad");
  })
  .catch(() => {
    statusEl.classList.add("bad");
    statusEl.title = "Сервер недоступний";
  });
