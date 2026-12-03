# 🔥 FireSight

Вебзастосунок для моніторингу і прогнозування лісових пожеж у всьому світі.

## Що вже вміє (день 1)
- Карта всього світу: темна, супутникова і звичайна підкладки.
- Пошук будь-якого місця (OpenStreetMap Nominatim).
- Клік по карті показує поточну погоду в точці: температуру, вологість, вітер і його напрямок, пориви, опади (Open-Meteo).
- Бекенд перевіряє ключ NASA FIRMS і стежить за лімітом запитів.

## Запуск (Windows, PowerShell)

1. Створити віртуальне середовище і встановити пакети (лише перший раз):
```powershell
python -m venv backend\.venv
backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
```

2. Скопіювати `backend/.env.example` у `backend/.env` і вписати свій ключ NASA FIRMS
   (отримати: https://firms.modaps.eosdis.nasa.gov/api/map_key/).

3. Запустити сервер:
```powershell
backend\.venv\Scripts\python.exe -m uvicorn main:app --app-dir backend --port 8000 --reload
```

4. Відкрити http://localhost:8000

## API
| Запит | Що повертає |
|---|---|
| `GET /api/health` | стан сервера і чи задано ключ FIRMS |
| `GET /api/weather?lat=..&lon=..` | поточна погода в точці |
| `GET /api/search?q=..` | пошук місця |
| `GET /api/risk?lat=..&lon=..` | *(планується)* індекс ризику пожежі 0–100, фактори і прогноз на 7 днів; поки його немає, фронтенд показує демо-дані |
| `GET /api/firms/status` | скільки запитів до NASA FIRMS використано (ліміт 5000 / 10 хв) |

## Структура
```
backend/   FastAPI сервер (також віддає фронтенд)
frontend/  HTML + CSS + JS, карта на Leaflet
  js/utils.js    форматування (fmt, compass, escapeHtml)
  js/api.js      запити до бекенду (getJson)
  js/map.js      карта і підкладки
  js/status.js   індикатор стану сервера
  js/weather.js  клік по карті → погода
  js/risk-data.js дані ризику: /api/risk або демо-заглушка
  js/risk.js     панель «Ризик пожежі» (шкала, фактори, графік)
  js/search.js   пошук місць
```

## Джерела даних
- NASA FIRMS: активні пожежі з супутників
- Open-Meteo: погода і прогноз
- OpenStreetMap / Nominatim: пошук місць
- Esri: тайли карти
