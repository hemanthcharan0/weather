/* ============================================================
   CONFIG
   Drop your OpenWeatherMap key in below (free tier is fine —
   https://openweathermap.org/api). Until you do, the app runs
   on canned demo data so you can see it working end to end.
   ============================================================ */
// WARNING: Placing secret API keys in client-side code exposes them to
// anyone who loads your site. For production, move this key to a server
// or use a proxy. Keeping it here for local/demo use only.
const CONFIG = {
  API_KEY: '2f546d7e6370b81a42084edcae25cd48',
  BASE_URL: 'https://api.openweathermap.org/data/2.5',
};

const USE_DEMO = CONFIG.API_KEY === 'YOUR_OPENWEATHERMAP_API_KEY';

/* ============================================================
   Custom errors — lets fetchWeather() signal *why* it failed
   so the UI can show the right message instead of a generic one.
   ============================================================ */
class CityNotFoundError extends Error {}
class NetworkFailureError extends Error {}

/* ============================================================
   DOM refs
   ============================================================ */
const el = {
  form: document.getElementById('searchForm'),
  input: document.getElementById('cityInput'),
  geoBtn: document.getElementById('geoBtn'),
  submitBtn: document.getElementById('searchBtn'),
  btnLabel: document.querySelector('.btn-label'),
  btnSpinner: document.querySelector('.btn-spinner'),
  unitToggle: document.getElementById('unitToggle'),
  history: document.getElementById('history'),
  errorBanner: document.getElementById('errorBanner'),
  emptyState: document.getElementById('emptyState'),
  dashboard: document.getElementById('dashboard'),
  skeleton: document.getElementById('skeleton'),

  heroCity: document.getElementById('heroCity'),
  heroCondition: document.getElementById('heroCondition'),
  heroTemp: document.getElementById('heroTemp'),
  heroUnit: document.getElementById('heroUnit'),
  heroHumidity: document.getElementById('heroHumidity'),
  heroWind: document.getElementById('heroWind'),
  heroFeels: document.getElementById('heroFeels'),
  dialFill: document.getElementById('dialFill'),

  packingSummary: document.getElementById('packingSummary'),
  packingList: document.getElementById('packingList'),

  forecastRow: document.getElementById('forecastRow'),
};

/* ============================================================
   State
   Everything is stored in metric internally; the unit toggle
   only changes how it's *displayed*, so switching units never
   triggers a new network request.
   ============================================================ */
const state = {
  unit: 'C',
  current: null,   // normalized current-weather object (metric)
  daily: null,     // normalized 3-day forecast array (metric)
};

/* ============================================================
   Init
   ============================================================ */
function init() {
  el.form.addEventListener('submit', handleSearchSubmit);
  el.geoBtn.addEventListener('click', handleGeoClick);
  el.unitToggle.addEventListener('click', handleUnitToggle);
  renderHistory();
}
document.addEventListener('DOMContentLoaded', init);

/* ============================================================
   Event handlers
   ============================================================ */
async function handleSearchSubmit(e) {
  e.preventDefault();
  const city = el.input.value.trim();
  if (!city) return; // guard: never fire a request on empty input
  await runSearch(() => fetchWeather(city), city);
}

async function handleGeoClick() {
  if (!navigator.geolocation) {
    showError("Your browser doesn't support geolocation.");
    return;
  }
  setLoading(true);
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const { latitude, longitude } = pos.coords;
      await runSearch(() => fetchWeatherByCoords(latitude, longitude));
    },
    () => {
      setLoading(false);
      showError("Couldn't get your location — check browser permissions and try again.");
    },
    { timeout: 8000 }
  );
}

function handleUnitToggle(e) {
  const btn = e.target.closest('.unit-toggle__btn');
  if (!btn) return;
  const unit = btn.dataset.unit;
  if (unit === state.unit) return;
  state.unit = unit;
  [...el.unitToggle.children].forEach((b) => b.classList.toggle('is-active', b === btn));
  if (state.current) renderCard({ current: state.current, daily: state.daily });
}

/* Shared runner: handles loading state, error state, success render,
   and history bookkeeping for any search path (text / geo). */
async function runSearch(fetcher, cityForHistory) {
  clearError();
  setLoading(true);
  try {
    const data = await fetcher();
    state.current = data.current;
    state.daily = data.daily;
    renderCard(data);
    if (cityForHistory) saveHistory(cityForHistory);
    else saveHistory(data.current.city);
  } catch (err) {
    if (err instanceof CityNotFoundError) {
      showError(`Couldn't find "${err.message}". Check the spelling and try again.`);
    } else if (err instanceof NetworkFailureError) {
      showError('Network trouble reaching the weather service. Please try again.');
    } else {
      showError('Something went wrong loading that forecast.');
      console.error(err);
    }
  } finally {
    setLoading(false);
  }
}

/* ============================================================
   API layer
   fetchWeather() / fetchWeatherByCoords() are the only functions
   that know about OpenWeatherMap's response shape — everything
   downstream works with the normalized {current, daily} object.
   ============================================================ */
async function fetchWeather(city) {
  if (USE_DEMO) return fetchDemoWeather(city);

  const params = `q=${encodeURIComponent(city)}&units=metric&appid=${CONFIG.API_KEY}`;
  return loadAndNormalize(params, city);
}

async function fetchWeatherByCoords(lat, lon) {
  if (USE_DEMO) return fetchDemoWeather('Your location');

  const params = `lat=${lat}&lon=${lon}&units=metric&appid=${CONFIG.API_KEY}`;
  return loadAndNormalize(params);
}

async function loadAndNormalize(query, cityForErrors) {
  let currentRes, forecastRes;
  try {
    [currentRes, forecastRes] = await Promise.all([
      fetch(`${CONFIG.BASE_URL}/weather?${query}`),
      fetch(`${CONFIG.BASE_URL}/forecast?${query}`),
    ]);
  } catch {
    throw new NetworkFailureError();
  }

  if (currentRes.status === 404) throw new CityNotFoundError(cityForErrors || 'that location');
  if (!currentRes.ok || !forecastRes.ok) throw new NetworkFailureError();

  const currentJson = await currentRes.json();
  const forecastJson = await forecastRes.json();

  return {
    current: normalizeCurrent(currentJson),
    daily: normalizeForecast(forecastJson),
  };
}

/* Pull just the nested fields the UI needs out of OWM's payload. */
function normalizeCurrent(json) {
  return {
    city: json.name,
    country: json.sys?.country || '',
    tempC: json.main.temp,
    feelsLikeC: json.main.feels_like,
    humidity: json.main.humidity,
    windKph: json.wind.speed * 3.6, // OWM metric wind speed is m/s
    condMain: json.weather[0].main,       // e.g. "Rain"
    condDesc: json.weather[0].description, // e.g. "light rain"
  };
}

/* OWM's free /forecast endpoint returns 3-hour steps for 5 days.
   Group into calendar days and reduce each to a min/max + a
   representative condition (the one at/near midday). */
function normalizeForecast(json) {
  const byDay = new Map();
  for (const entry of json.list) {
    const date = entry.dt_txt.split(' ')[0];
    if (!byDay.has(date)) byDay.set(date, []);
    byDay.get(date).push(entry);
  }

  const todayStr = new Date().toISOString().split('T')[0];
  const days = [...byDay.entries()].filter(([date]) => date !== todayStr).slice(0, 3);

  return days.map(([date, entries]) => {
    const temps = entries.map((e) => e.main.temp);
    const midday = entries.reduce((best, e) => {
      const hour = Number(e.dt_txt.split(' ')[1].split(':')[0]);
      const bestHour = Number(best.dt_txt.split(' ')[1].split(':')[0]);
      return Math.abs(hour - 13) < Math.abs(bestHour - 13) ? e : best;
    });
    return {
      date,
      minC: Math.min(...temps),
      maxC: Math.max(...temps),
      condMain: midday.weather[0].main,
      condDesc: midday.weather[0].description,
    };
  });
}

/* ============================================================
   Rules engine — data-driven packing suggestions
   Each rule is independently evaluated so *all* matching
   conditions apply (e.g. rain + cold both show up), not just
   the first match.
   ============================================================ */
const PACKING_RULES = [
  {
    id: 'rain',
    test: (c) => ['Rain', 'Drizzle', 'Thunderstorm'].includes(c.condMain),
    items: ['☔ Umbrella'],
  },
  {
    id: 'thunderstorm',
    test: (c) => c.condMain === 'Thunderstorm',
    items: ['⚡ Stay alert for lightning — avoid open areas'],
  },
  {
    id: 'snow',
    test: (c) => c.condMain === 'Snow',
    items: ['🥾 Waterproof boots', '🧣 Scarf'],
  },
  {
    id: 'cold',
    test: (c) => c.tempC < 10,
    items: ['🧥 Heavy coat', '🧤 Gloves'],
  },
  {
    id: 'hot',
    test: (c) => c.tempC > 30,
    items: ['🩳 Light clothing', '🧴 Sunscreen'],
  },
  {
    id: 'humid',
    test: (c) => c.humidity > 70,
    items: ['👕 Breathable fabrics recommended'],
  },
];

function getPackingSuggestions(current) {
  const items = [];
  for (const rule of PACKING_RULES) {
    if (rule.test(current)) items.push(...rule.items);
  }
  // De-dupe in case two rules ever suggest the same item.
  return [...new Set(items)];
}

function packingSummaryText(current) {
  const bits = [current.condDesc];
  if (current.tempC < 10) bits.push('cold');
  if (current.tempC > 30) bits.push('hot');
  if (current.humidity > 70) bits.push('humid');
  return bits.join(' · ');
}

/* ============================================================
   Theming — condition + temperature drive CSS custom properties,
   never a hardcoded per-city class.
   ============================================================ */
function getTheme(condMain, tempC) {
  const THEMES = {
    clearHot:  { bg: '#8A4B22', bg2: '#4A2A15', accent: '#F0A93E' },
    clear:     { bg: '#3A5A78', bg2: '#1B2430', accent: '#F0C93E' },
    rain:      { bg: '#2E3E4E', bg2: '#161E27', accent: '#6FA8C9' },
    thunder:   { bg: '#26303F', bg2: '#12161D', accent: '#B98FE0' },
    snow:      { bg: '#41586A', bg2: '#22303C', accent: '#DCEAF2' },
    clouds:    { bg: '#3D444C', bg2: '#20242A', accent: '#B8C0C8' },
    default:   { bg: '#2B3A4A', bg2: '#1B2430', accent: '#C08A3E' },
  };

  if (condMain === 'Thunderstorm') return THEMES.thunder;
  if (condMain === 'Snow') return THEMES.snow;
  if (['Rain', 'Drizzle'].includes(condMain)) return THEMES.rain;
  if (condMain === 'Clouds') return THEMES.clouds;
  if (condMain === 'Clear' && tempC > 27) return THEMES.clearHot;
  if (condMain === 'Clear') return THEMES.clear;
  return THEMES.default;
}

function applyTheme(theme) {
  const root = document.documentElement.style;
  root.setProperty('--bg-color', theme.bg);
  root.setProperty('--bg-color-2', theme.bg2);
  root.setProperty('--accent-color', theme.accent);
}

/* ============================================================
   Rendering
   renderCard() is the single orchestrator; each sub-renderer
   owns exactly one region of the UI and always clears its own
   old content first so nothing stale survives a re-render.
   ============================================================ */
function renderCard({ current, daily }) {
  applyTheme(getTheme(current.condMain, current.tempC));
  renderHero(current);
  renderPacking(current);
  renderForecastRow(daily);

  el.emptyState.hidden = true;
  el.dashboard.hidden = false;
}

function renderHero(current) {
  const displayTemp = convertTemp(current.tempC, state.unit);
  const displayFeels = convertTemp(current.feelsLikeC, state.unit);

  el.heroCity.textContent = current.country ? `${current.city}, ${current.country}` : current.city;
  el.heroCondition.textContent = capitalize(current.condDesc);
  el.heroTemp.textContent = Math.round(displayTemp);
  el.heroUnit.textContent = `°${state.unit}`;
  el.heroHumidity.textContent = `${current.humidity}%`;
  el.heroWind.textContent = `${current.windKph.toFixed(1)} km/h`;
  el.heroFeels.textContent = `${Math.round(displayFeels)}°${state.unit}`;

  // Dial fill: map -10..40°C onto the gauge's 0..1 sweep.
  const circumference = 2 * Math.PI * 52;
  const pct = clamp((current.tempC + 10) / 50, 0, 1);
  el.dialFill.style.strokeDasharray = `${circumference}`;
  el.dialFill.style.strokeDashoffset = `${circumference * (1 - pct)}`;
}

function renderPacking(current) {
  el.packingList.innerHTML = ''; // clear stale items before repopulating
  el.packingSummary.textContent = `Weather: ${packingSummaryText(current)}`;

  const suggestions = getPackingSuggestions(current);
  if (suggestions.length === 0) {
    const li = document.createElement('li');
    li.className = 'packing__item';
    li.innerHTML = `<span class="packing__box"></span><span class="packing__label">Nothing special — pack as usual</span>`;
    el.packingList.appendChild(li);
    return;
  }

  for (const item of suggestions) {
    const li = document.createElement('li');
    li.className = 'packing__item';
    li.innerHTML = `<span class="packing__box"></span><span class="packing__label">${item}</span>`;
    li.addEventListener('click', () => li.classList.toggle('is-checked'));
    el.packingList.appendChild(li);
  }
}

const CONDITION_ICONS = {
  Clear: '☀️', Clouds: '☁️', Rain: '🌧️', Drizzle: '🌦️',
  Thunderstorm: '⛈️', Snow: '❄️', Mist: '🌫️', Fog: '🌫️', Haze: '🌫️',
};

function renderForecastRow(daily) {
  el.forecastRow.innerHTML = ''; // clear stale forecast cards
  const labels = ['Tomorrow', 'Day After', 'Day 3'];

  daily.forEach((day, i) => {
    const icon = CONDITION_ICONS[day.condMain] || '🌡️';
    const card = document.createElement('div');
    card.className = 'forecast__card';
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.setAttribute('aria-expanded', 'false');
    card.innerHTML = `
      <div class="forecast__day">${labels[i] || formatDate(day.date)}</div>
      <div class="forecast__icon">${icon}</div>
      <div class="forecast__temps">
        <span class="max">${Math.round(convertTemp(day.maxC, state.unit))}°</span>
        <span class="min"> / ${Math.round(convertTemp(day.minC, state.unit))}°</span>
      </div>
      <div class="forecast__cond">${capitalize(day.condDesc)}</div>
      <div class="forecast__details" aria-hidden="true">
        <div class="forecast__details-inner">Loading details…</div>
      </div>
    `;

    // toggle expansion on click / keyboard
    function toggleExpand() {
      const expanded = card.classList.toggle('is-expanded');
      card.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      const details = card.querySelector('.forecast__details');
      if (expanded) {
        details.setAttribute('aria-hidden', 'false');
        // populate some contextual detail (hourly mock and packing tips if available)
        const detailsInner = details.querySelector('.forecast__details-inner');
        const hourly = ["06:00","09:00","12:00","15:00","18:00"].map((t, idx) => {
          const temp = Math.round(convertTemp(day.minC + (day.maxC - day.minC) * (idx/4), state.unit));
          return `<div class=\"hour-row\"><strong>${t}</strong> — ${temp}°</div>`;
        }).join('');
        let packingTips = '';
        if (state.current) {
          const suggestions = getPackingSuggestions(state.current).slice(0,3);
          packingTips = suggestions.length ? `<div class="packing-tips"><strong>Packing:</strong> ${suggestions.join(', ')}</div>` : '';
        }
        detailsInner.innerHTML = `${hourly}${packingTips}`;
      } else {
        details.setAttribute('aria-hidden', 'true');
      }
    }

    card.addEventListener('click', toggleExpand);
    card.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        toggleExpand();
      }
    });

    el.forecastRow.appendChild(card);
  });
}

/* ============================================================
   Loading / error UI
   ============================================================ */
function setLoading(isLoading) {
  el.submitBtn.disabled = isLoading;
  el.btnLabel.hidden = isLoading;
  el.btnSpinner.hidden = !isLoading;

  if (isLoading) {
    // show skeleton and hide dashboard with crossfade
    el.emptyState.hidden = true;
    el.skeleton.classList.remove('fade-out');
    el.skeleton.hidden = false;
    el.dashboard.classList.remove('is-visible');
    // keep dashboard hidden until content ready
    el.dashboard.hidden = true;
  } else {
    // fade skeleton out, then hide it; show dashboard with fade-in
    el.skeleton.classList.add('fade-out');
    setTimeout(() => { el.skeleton.hidden = true; }, 420);
    el.dashboard.hidden = false;
    // allow the browser to apply the visible state so transition runs
    requestAnimationFrame(() => el.dashboard.classList.add('is-visible'));
  }
}

function showError(msg) {
  el.errorBanner.textContent = msg;
  el.errorBanner.hidden = false;
}
function clearError() {
  el.errorBanner.hidden = true;
  el.errorBanner.textContent = '';
}

/* ============================================================
   Search history (stretch goal) — last 5 cities, in localStorage
   ============================================================ */
const HISTORY_KEY = 'fieldglass_history';

function saveHistory(city) {
  if (!city) return;
  let list = loadHistory().filter((c) => c.toLowerCase() !== city.toLowerCase());
  list.unshift(city);
  list = list.slice(0, 5);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  renderHistory();
}

function loadHistory() {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY)) || [];
  } catch {
    return [];
  }
}

function renderHistory() {
  el.history.innerHTML = '';
  for (const city of loadHistory()) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'history__item';
    btn.textContent = city;
    btn.addEventListener('click', () => {
      el.input.value = city;
      runSearch(() => fetchWeather(city), city);
    });
    el.history.appendChild(btn);
  }
}

/* ============================================================
   Small utilities
   ============================================================ */
function convertTemp(celsius, unit) {
  return unit === 'F' ? celsius * 9 / 5 + 32 : celsius;
}
function clamp(n, min, max) { return Math.max(min, Math.min(max, n)); }
function capitalize(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
function formatDate(dateStr) {
  return new Date(dateStr).toLocaleDateString(undefined, { weekday: 'short' });
}

/* ============================================================
   Demo data — used only while CONFIG.API_KEY is the placeholder,
   so the app is fully explorable before you wire up a real key.
   Structured to exercise every packing rule when you search
   different cities.
   ============================================================ */
function fetchDemoWeather(cityInput) {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      const city = (cityInput || '').trim();
      const key = city.toLowerCase();

      if (key === 'nowhere' || key === 'atlantis') {
        reject(new CityNotFoundError(city));
        return;
      }

      const presets = {
        london:  { tempC: 8,  humidity: 88, condMain: 'Rain',  condDesc: 'light rain',      windKph: 19 },
        phoenix: { tempC: 38, humidity: 22, condMain: 'Clear', condDesc: 'clear sky',        windKph: 11 },
        oslo:    { tempC: -3, humidity: 70, condMain: 'Snow',  condDesc: 'light snow',       windKph: 14 },
        mumbai:  { tempC: 31, humidity: 82, condMain: 'Clouds',condDesc: 'overcast clouds',  windKph: 16 },
      };
      const base = presets[key] || {
        tempC: 21, humidity: 55, condMain: 'Clouds', condDesc: 'scattered clouds', windKph: 13,
      };

      const current = {
        city: city || 'Your location',
        country: presets[key] ? '' : '',
        tempC: base.tempC,
        feelsLikeC: base.tempC - 1,
        humidity: base.humidity,
        windKph: base.windKph,
        condMain: base.condMain,
        condDesc: base.condDesc,
      };

      const dailyPool = [
        { condMain: 'Clear', condDesc: 'clear sky' },
        { condMain: 'Clouds', condDesc: 'broken clouds' },
        { condMain: 'Rain', condDesc: 'light rain' },
      ];
      const daily = [0, 1, 2].map((i) => ({
        date: '',
        minC: base.tempC - 4 - i,
        maxC: base.tempC + 3 - i,
        condMain: dailyPool[i].condMain,
        condDesc: dailyPool[i].condDesc,
      }));

      resolve({ current, daily });
    }, 500); // simulated network latency so the loading state is visible
  });
}
