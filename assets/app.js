(function () {
  "use strict";

  var ZIP_API = "https://api.zippopotam.us/us/";
  var FORECAST_API = "https://api.open-meteo.com/v1/forecast";
  var CACHE_PREFIX = "snow-day-zip-v1:";
  var CACHE_MS = 30 * 60 * 1000;

  var STATE_FACTOR = {
    ME: 1.15,
    VT: 1.12,
    NH: 1.08,
    MN: 1.1,
    WV: 1.15,
    ND: 1.1,
    NY: 1.05,
    MA: 1.05,
    MI: 1.05,
    WI: 1.05,
    IA: 1.05,
    SD: 1.05,
    MT: 1.05,
    PA: 1.0,
    IN: 1.0,
    CT: 1.0,
    RI: 1.0,
    OH: 0.95,
    NJ: 0.95,
    VA: 0.95,
    MD: 0.9,
    IL: 0.85,
    CO: 0.8,
    AK: 0.8,
    UT: 0.75
  };

  var SCHOOL_FACTOR = {
    rural: 1.15,
    public: 1.0,
    urban: 0.85,
    private: 0.8,
    boarding: 0.5
  };

  var form = document.getElementById("snow-form");
  var zipInput = document.getElementById("zip");
  var schoolTypeInput = document.getElementById("school-type");
  var snowDaysInput = document.getElementById("snow-days-used");
  var submitBtn = document.getElementById("submit-btn");
  var resultEl = document.getElementById("result");

  if (!form || !zipInput || !schoolTypeInput || !snowDaysInput || !submitBtn || !resultEl) {
    return;
  }

  var idleLabel = submitBtn.textContent;

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    runCheck();
  });

  function defaultState() {
    var raw = (document.body.getAttribute("data-state") || "").trim().toUpperCase();
    return /^[A-Z]{2}$/.test(raw) ? raw : "";
  }

  function clamp(n, min, max) {
    return Math.min(max, Math.max(min, n));
  }

  function cToF(c) {
    return Math.round((c * 9) / 5 + 32);
  }

  function cmToIn(cm) {
    return (cm / 2.54).toFixed(1);
  }

  function kmhToMph(kmh) {
    return Math.round(kmh * 0.621);
  }

  function stateFactor(code) {
    if (Object.prototype.hasOwnProperty.call(STATE_FACTOR, code)) {
      return STATE_FACTOR[code];
    }
    return 1.0;
  }

  function schoolFactor(type) {
    if (Object.prototype.hasOwnProperty.call(SCHOOL_FACTOR, type)) {
      return SCHOOL_FACTOR[type];
    }
    return 1.0;
  }

  function snowPoints(cm) {
    if (cm >= 25) return 80;
    if (cm >= 15) return 68;
    if (cm >= 8) return 52;
    if (cm >= 4) return 34;
    if (cm >= 2) return 18;
    if (cm >= 0.5) return 6;
    return 0;
  }

  function tempPoints(tmin) {
    if (tmin <= -18) return 15;
    if (tmin <= -10) return 10;
    if (tmin <= -5) return 6;
    if (tmin <= 0) return 2;
    if (tmin > 2) return -15;
    return 0;
  }

  function windPoints(wmax) {
    if (wmax >= 50) return 12;
    if (wmax >= 35) return 7;
    if (wmax >= 25) return 3;
    return 0;
  }

  function chanceCopy(chance) {
    if (chance === 0) {
      return "No snow is forecast for tomorrow, so schools are very unlikely to close.";
    }
    if (chance <= 29) {
      return "A small chance — most schools will stay open.";
    }
    if (chance <= 69) {
      return "There is a real chance of a snow day. Keep an eye on your district's announcement.";
    }
    return "A snow day is likely. Schools often announce by 6am.";
  }

  function setBusy(busy) {
    submitBtn.disabled = busy;
    submitBtn.textContent = busy ? "Checking…" : idleLabel;
  }

  function showError(message) {
    resultEl.className = "result";
    resultEl.innerHTML = '<p class="result-error" role="alert"></p>';
    resultEl.querySelector(".result-error").textContent = message;
  }

  function showResult(view) {
    resultEl.className = "result";
    resultEl.innerHTML =
      '<div class="result-metrics">' +
      '<div class="metric"><span class="metric-label">Snow day chance</span><div class="metric-value" id="out-chance"></div></div>' +
      '<div class="metric"><span class="metric-label">Delay chance</span><div class="metric-value" id="out-delay"></div></div>' +
      "</div>" +
      '<p class="result-copy" id="out-copy"></p>' +
      '<p class="result-stats" id="out-stats"></p>' +
      '<p class="result-source" id="out-source"></p>';

    document.getElementById("out-chance").textContent = view.chance + "%";
    document.getElementById("out-delay").textContent = view.delay + "%";
    document.getElementById("out-copy").textContent = view.copy;
    document.getElementById("out-stats").textContent =
      "Tomorrow: " +
      view.snowIn +
      " in snow, low " +
      view.lowF +
      "°F, wind " +
      view.windMph +
      " mph.";
    document.getElementById("out-source").textContent =
      "Based on hourly snowfall, temperature and wind forecast for " +
      view.city +
      ", " +
      view.state +
      ". Updated just now.";
  }

  function readCache(zip) {
    try {
      var raw = localStorage.getItem(CACHE_PREFIX + zip);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || parsed.expires <= Date.now()) {
        localStorage.removeItem(CACHE_PREFIX + zip);
        return null;
      }
      return parsed;
    } catch (err) {
      return null;
    }
  }

  function writeCache(zip, payload) {
    try {
      localStorage.setItem(
        CACHE_PREFIX + zip,
        JSON.stringify({
          expires: Date.now() + CACHE_MS,
          location: payload.location,
          forecast: payload.forecast
        })
      );
    } catch (err) {
      /* private mode / quota */
    }
  }

  function tomorrowSlice(values) {
    return values.slice(24, 48);
  }

  function morningSlice(values) {
    return values.slice(29, 34);
  }

  function sum(values) {
    var total = 0;
    for (var i = 0; i < values.length; i += 1) {
      total += Number(values[i]) || 0;
    }
    return total;
  }

  function minVal(values) {
    var m = Infinity;
    for (var i = 0; i < values.length; i += 1) {
      var n = Number(values[i]);
      if (!isNaN(n) && n < m) m = n;
    }
    return m === Infinity ? 0 : m;
  }

  function maxVal(values) {
    var m = -Infinity;
    for (var i = 0; i < values.length; i += 1) {
      var n = Number(values[i]);
      if (!isNaN(n) && n > m) m = n;
    }
    return m === -Infinity ? 0 : m;
  }

  function compute(hourly, location, schoolType, snowDaysUsed) {
    var snow = tomorrowSlice(hourly.snowfall || []);
    var temp = tomorrowSlice(hourly.temperature_2m || []);
    var wind = tomorrowSlice(hourly.wind_speed_10m || []);
    var morningTemp = morningSlice(hourly.temperature_2m || []);

    if (snow.length < 24 || temp.length < 24 || wind.length < 24) {
      throw new Error("short-forecast");
    }

    var totalSnow = sum(snow);
    var tmin = minVal(temp);
    var wmax = maxVal(wind);
    var morningMin = minVal(morningTemp);

    var score = snowPoints(totalSnow) + tempPoints(tmin) + windPoints(wmax);
    var used = clamp(Math.round(Number(snowDaysUsed) || 0), 0, 15);
    var st = location.state || defaultState();
    var chanceRaw = clamp(
      score * stateFactor(st) * schoolFactor(schoolType) - Math.min(used, 3) * 5,
      0,
      97
    );
    var delayRaw = score * 0.55;
    if (totalSnow >= 2) delayRaw += 25;
    if (tmin <= -15) delayRaw += 20;
    if (morningMin <= -12) delayRaw += 10;
    delayRaw = clamp(delayRaw, 0, 95);
    delayRaw = Math.min(delayRaw, chanceRaw + 30);

    var chance = Math.round(chanceRaw);
    var delay = Math.round(delayRaw);

    return {
      chance: chance,
      delay: delay,
      copy: chanceCopy(chance),
      snowIn: cmToIn(totalSnow),
      lowF: cToF(tmin),
      windMph: kmhToMph(wmax),
      city: location.city,
      state: st
    };
  }

  function loadLocation(zip) {
    return fetch(ZIP_API + zip).then(function (res) {
      if (res.status === 404) {
        var notFound = new Error("zip-404");
        notFound.code = "zip-404";
        throw notFound;
      }
      if (!res.ok) {
        throw new Error("zip-fail");
      }
      return res.json();
    }).then(function (data) {
      var place = data && data.places && data.places[0];
      if (!place) {
        var missing = new Error("zip-404");
        missing.code = "zip-404";
        throw missing;
      }
      return {
        city: place["place name"],
        state: String(place["state abbreviation"] || defaultState()).toUpperCase(),
        lat: place.latitude,
        lon: place.longitude
      };
    });
  }

  function loadForecast(lat, lon) {
    var url =
      FORECAST_API +
      "?latitude=" +
      encodeURIComponent(lat) +
      "&longitude=" +
      encodeURIComponent(lon) +
      "&hourly=snowfall,temperature_2m,wind_speed_10m&forecast_days=3&timezone=auto";

    return fetch(url).then(function (res) {
      if (!res.ok) throw new Error("forecast-fail");
      return res.json();
    }).then(function (data) {
      if (!data || !data.hourly) throw new Error("forecast-fail");
      return data.hourly;
    });
  }

  function loadPayload(zip) {
    var cached = readCache(zip);
    if (cached && cached.location && cached.forecast) {
      return Promise.resolve(cached);
    }

    return loadLocation(zip).then(function (location) {
      return loadForecast(location.lat, location.lon).then(function (forecast) {
        var payload = { location: location, forecast: forecast };
        writeCache(zip, payload);
        return payload;
      });
    });
  }

  function runCheck() {
    var zip = String(zipInput.value || "").replace(/\D/g, "");
    zipInput.value = zip;

    if (!/^\d{5}$/.test(zip)) {
      showError("Enter a 5-digit U.S. ZIP code.");
      zipInput.focus();
      return;
    }

    var schoolType = schoolTypeInput.value || "public";
    var snowDaysUsed = snowDaysInput.value;

    setBusy(true);

    loadPayload(zip)
      .then(function (payload) {
        showResult(
          compute(payload.forecast, payload.location, schoolType, snowDaysUsed)
        );
      })
      .catch(function (err) {
        if (err && err.code === "zip-404") {
          showError("That ZIP code wasn't found. Please check it.");
          return;
        }
        showError("We couldn't load the forecast right now. Please try again in a minute.");
      })
      .then(function () {
        setBusy(false);
      });
  }
})();
