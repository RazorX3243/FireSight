# FireSight API: контракт між бекендом і фронтендом

Цей файл — домовленість між бекендом і фронтендом. Фронтенд покладається на формат відповідей, описаний тут.
**Хочеш змінити формат — спершу зміни цей файл і скажи напарнику.**

Усі адреси відносні (`/api/...`), сервер віддає і API, і сайт. Відповіді — JSON (стиснення gzip).
Помилки мають вигляд `{"detail": "текст українською"}` з кодом 400 / 422 / 502 / 503.

Статуси: ✅ працює · 🧪 заглушка (фіксовані дані, формат остаточний) · 📝 тільки домовленість, коду ще немає.

---

## ✅ Готове

### `GET /api/health`
```json
{ "status": "ok", "firms_key_configured": true }
```

### `GET /api/weather?lat=50.45&lon=30.52`
Поточна погода в точці. Кеш 10 хв.
```json
{
  "lat": 50.45, "lon": 30.52,
  "time": "2026-11-28T15:15", "timezone": "Europe/Kyiv",
  "temperature": -1.2, "feels_like": -5.5,
  "humidity": 64, "precipitation": 0,
  "wind_speed": 9, "wind_direction": 360, "wind_gusts": 24.8
}
```
`wind_direction` — звідки дме, градуси (0 = з півночі). Швидкість у км/год.

### `GET /api/search?q=California`
До 5 місць. `bbox` = `[south, north, west, east]`.
```json
[{ "name": "Каліфорнія, Сполучені Штати Америки", "lat": 36.70, "lon": -118.75,
   "bbox": [32.52, 42.00, -124.48, -114.13] }]
```

### `GET /api/fires?days=1&source=VIIRS_NOAA21_NRT&include_low=false`
Активні пожежі у світі за останні `days` × 24 год. `days` 1–4. Кеш 30 хв.
```json
{
  "source": "VIIRS_NOAA21_NRT", "source_name": "VIIRS NOAA-21",
  "days": 1, "fetched_at": 1795885440, "stale": false, "count": 34029,
  "fields": ["lat", "lon", "frp", "confidence", "time", "day"],
  "fires": [[52.185, 143.066, 0.8, 1, 1795885440, 0]]
}
```
- `fires` — масиви, порядок значень задає `fields`.
- `frp` — потужність, МВт. `confidence`: 0 низька, 1 нормальна, 2 висока. `time` — unix-секунди UTC. `day`: 1 день, 0 ніч.
- `stale: true` — NASA недоступна, віддано збережені дані.

### `GET /api/firms/status`
Скільки транзакцій NASA використано за 10 хв (ліміт 5000). Для налагодження.

---

## 📝 Заплановане (формат погоджуємо до початку роботи)

### `GET /api/risk?lat=..&lon=..` — ризик пожежі в точці
```json
{
  "lat": 9.0, "lon": 20.0,
  "now":   { "index": 78, "level": "high", "label": "Високий" },
  "factors": {
    "temperature": 34.3, "humidity": 16, "wind_speed": 8,
    "days_without_rain": 41, "precipitation_7d": 0.0
  },
  "forecast": [
    { "date": "2026-12-02", "index": 78, "level": "high" },
    { "date": "2026-12-03", "index": 81, "level": "very_high" }
  ]
}
```
- `index` 0–100. `forecast` — 7 днів, перший = сьогодні.
- `level`: `low` (0–19), `moderate` (20–39), `high` (40–59), `very_high` (60–79), `extreme` (80–100).

### `GET /api/risk/grid?south=..&west=..&north=..&east=..&day=0` — ризик для видимої області
Сітка ~12 × 8 точок на поточний екран. `day` 0–6 (0 = сьогодні).
```json
{
  "day": 0, "date": "2026-12-02",
  "rows": 8, "cols": 12,
  "south": 0.0, "west": 10.0, "north": 20.0, "east": 35.0,
  "values": [[12, 15, 40, "..."], ["..."]]
}
```
`values[row][col]`, рядок 0 — **північ** (верх екрана). `null` = немає даних (наприклад, море).

### `POST /api/simulate` — симуляція поширення вогню
Запит:
```json
{ "lat": 9.0, "lon": 20.0, "hours": 6 }
```
Відповідь — стан вогню по годинах на сітці навколо точки:
```json
{
  "cell_m": 250, "rows": 80, "cols": 80,
  "south": 8.9, "west": 19.9, "north": 9.1, "east": 20.1,
  "wind": [{ "hour": 0, "speed": 18, "direction": 45 }],
  "frames": [
    { "hour": 0, "burning": [[40, 40]], "burned": [] },
    { "hour": 1, "burning": [[39, 41], [40, 41]], "burned": [[40, 40]] }
  ],
  "area_ha": [0.06, 0.4]
}
```
`burning` / `burned` — пари `[row, col]`, рядок 0 — північ. `area_ha` — площа згарища на кожну годину.

### `GET /api/fires/history?case=chornobyl_2020` — історичні пожежі для демо
```json
{
  "case": "chornobyl_2020", "title": "Чорнобильська зона, квітень 2020",
  "bbox": [51.0, 51.6, 29.5, 30.6], "from": "2020-04-03", "to": "2020-04-20",
  "fields": ["lat", "lon", "frp", "confidence", "time", "day"],
  "fires": [["..."]]
}
```
`GET /api/fires/history` без `case` повертає список доступних кейсів: `[{ "case", "title", "bbox" }]`.

### `POST /api/advice` — порадник «що робити» (якщо встигнемо)
```json
{ "question": "Горить сухостій біля дому, що робити?", "lat": 50.4, "lon": 30.5 }
```
```json
{ "answer": "1. Негайно телефонуйте 101 ...", "sources": ["ДСНС: правила пожежної безпеки"] }
```
