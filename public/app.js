/* ==========================================================================
   여행팟 — Frontend Application Logic
   ========================================================================== */

const WEEKDAYS_KO = ["일", "월", "화", "수", "목", "금", "토"];

const state = {
  needsSetup: false,
  group: null,
  user: null,
  activeView: "calendar",
  year: new Date().getFullYear(),
  month: new Date().getMonth(), // 0-indexed
  selectedDate: toIsoDate(new Date()),
  selectedEventId: null,
  filter: "all",
  members: [],
  events: [],
  allEvents: [],
  previewMode: null,     // null | "member" | "guest"
  photos: [],
  photoFolders: [],
  unassignedPhotos: { photo_count: 0, cover_url: "" },
  photoMode: "folders", // "folders" | "all"
  activeFolder: null,   // null | "none" | event_id (number)
  lightboxPhotoId: null,
  settleEventId: null,
  settleExpenses: [],
  settlePaidTransfers: [],
  settleManualCompleted: false,
  adminOverview: null,
};

function isEffectiveHost() {
  return Boolean(state.user && state.user.role === "host" && state.previewMode === null);
}

let toastTimer = null;

// ------------------------------------------------------------------ DATE DIAL PICKER
const DIAL_ITEM_H = 44;
const dialState = {
  targetInput: null,
  year: new Date().getFullYear(),
  month: new Date().getMonth() + 1,
  day: new Date().getDate(),
  scrollTimers: { year: null, month: null, day: null },
};

function formatDateInputDisplay(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return `${y}. ${String(m).padStart(2, "0")}. ${String(d).padStart(2, "0")} (${WEEKDAYS_KO[dt.getDay()]})`;
}

function formatCompactDateDisplay(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return `${m}.${String(d).padStart(2, "0")} (${WEEKDAYS_KO[dt.getDay()]})`;
}

function setDateInputValue(el, iso) {
  if (!el) return;
  const clean = iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : "";
  el.dataset.iso = clean;
  if (el.dataset.dialCompact === "true") {
    el.value = formatCompactDateDisplay(clean);
  } else {
    el.value = formatDateInputDisplay(clean);
  }
}

function getDateInputValue(el) {
  if (!el) return "";
  if (el.dataset && el.dataset.iso !== undefined) return el.dataset.iso || "";
  return el.value || "";
}

function daysInYearMonth(year, month1) {
  return new Date(year, month1, 0).getDate();
}

function renderDialColumn(colEl, items, activeValue, onSelect) {
  colEl.innerHTML = "";
  items.forEach((item, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "dial-item";
    btn.dataset.val = String(item.value);
    btn.textContent = item.label;
    if (item.value === activeValue) btn.classList.add("is-active");
    btn.addEventListener("click", () => {
      colEl.scrollTo({ top: idx * DIAL_ITEM_H, behavior: "smooth" });
      onSelect(item.value);
    });
    colEl.appendChild(btn);
  });
}

function scrollDialToValue(colEl, value, smooth = false) {
  const items = Array.from(colEl.children);
  const idx = items.findIndex((el) => Number(el.dataset.val) === Number(value));
  if (idx >= 0) {
    colEl.scrollTo({ top: idx * DIAL_ITEM_H, behavior: smooth ? "smooth" : "auto" });
  }
  highlightDialActive(colEl, value);
}

function highlightDialActive(colEl, value) {
  Array.from(colEl.children).forEach((el) => {
    el.classList.toggle("is-active", Number(el.dataset.val) === Number(value));
  });
}

function updateDialPreview() {
  const iso = `${dialState.year}-${String(dialState.month).padStart(2, "0")}-${String(dialState.day).padStart(2, "0")}`;
  $("dial-preview").textContent = `${dialState.year}년 ${formatKoreanDate(iso)}`;
}

function rebuildDialDays(smooth = false) {
  const maxDay = daysInYearMonth(dialState.year, dialState.month);
  if (dialState.day > maxDay) dialState.day = maxDay;
  const dayItems = Array.from({ length: maxDay }, (_, i) => ({
    value: i + 1,
    label: `${i + 1}일`,
  }));
  const dayCol = $("dial-day");
  renderDialColumn(dayCol, dayItems, dialState.day, (v) => {
    dialState.day = v;
    highlightDialActive(dayCol, v);
    updateDialPreview();
  });
  scrollDialToValue(dayCol, dialState.day, smooth);
  updateDialPreview();
}

function openDateDial(inputEl) {
  dialState.targetInput = inputEl;
  $("dial-sheet-title").textContent = inputEl.dataset.dialLabel || "날짜 선택";
  $("btn-dial-clear").hidden = inputEl.dataset.dialOptional !== "true";

  const existing = getDateInputValue(inputEl);
  if (existing && /^\d{4}-\d{2}-\d{2}$/.test(existing)) {
    const [y, m, d] = existing.split("-").map(Number);
    dialState.year = y;
    dialState.month = m;
    dialState.day = d;
  } else {
    const now = new Date();
    dialState.year = now.getFullYear();
    dialState.month = now.getMonth() + 1;
    dialState.day = now.getDate();
  }

  const baseYear = new Date().getFullYear();
  const minYear = Math.min(baseYear - 2, dialState.year);
  const maxYear = Math.max(baseYear + 4, dialState.year);
  const yearItems = [];
  for (let y = minYear; y <= maxYear; y++) {
    yearItems.push({ value: y, label: `${y}년` });
  }
  const monthItems = Array.from({ length: 12 }, (_, i) => ({
    value: i + 1,
    label: `${i + 1}월`,
  }));

  const yearCol = $("dial-year");
  const monthCol = $("dial-month");

  renderDialColumn(yearCol, yearItems, dialState.year, (v) => {
    dialState.year = v;
    highlightDialActive(yearCol, v);
    rebuildDialDays(false);
  });
  renderDialColumn(monthCol, monthItems, dialState.month, (v) => {
    dialState.month = v;
    highlightDialActive(monthCol, v);
    rebuildDialDays(false);
  });

  $("date-dial-backdrop").hidden = false;

  requestAnimationFrame(() => {
    scrollDialToValue(yearCol, dialState.year, false);
    scrollDialToValue(monthCol, dialState.month, false);
    rebuildDialDays(false);
  });
}

function closeDateDial() {
  $("date-dial-backdrop").hidden = true;
  dialState.targetInput = null;
}

function bindDateDialEvents() {
  // Delegate click on any [data-date-dial] input
  document.addEventListener("click", (e) => {
    const inp = e.target.closest("[data-date-dial]");
    if (inp) {
      e.preventDefault();
      openDateDial(inp);
    }
  });

  const bindColScroll = (colId, key, onChange) => {
    const colEl = $(colId);
    colEl.addEventListener(
      "scroll",
      () => {
        const idx = Math.round(colEl.scrollTop / DIAL_ITEM_H);
        const child = colEl.children[idx];
        if (!child) return;
        const val = Number(child.dataset.val);
        if (dialState[key] !== val) {
          dialState[key] = val;
          highlightDialActive(colEl, val);
          onChange(val);
        }
        clearTimeout(dialState.scrollTimers[key]);
        dialState.scrollTimers[key] = setTimeout(() => {
          const snapIdx = Math.round(colEl.scrollTop / DIAL_ITEM_H);
          const snapChild = colEl.children[snapIdx];
          if (snapChild) {
            const snapVal = Number(snapChild.dataset.val);
            dialState[key] = snapVal;
            highlightDialActive(colEl, snapVal);
            onChange(snapVal);
          }
        }, 90);
      },
      { passive: true }
    );
  };

  bindColScroll("dial-year", "year", () => rebuildDialDays(false));
  bindColScroll("dial-month", "month", () => rebuildDialDays(false));
  bindColScroll("dial-day", "day", () => updateDialPreview());

  $("btn-close-dial").addEventListener("click", closeDateDial);
  $("date-dial-backdrop").addEventListener("click", (e) => {
    if (e.target === $("date-dial-backdrop")) closeDateDial();
  });

  $("btn-dial-today").addEventListener("click", () => {
    const now = new Date();
    dialState.year = now.getFullYear();
    dialState.month = now.getMonth() + 1;
    dialState.day = now.getDate();
    scrollDialToValue($("dial-year"), dialState.year, true);
    scrollDialToValue($("dial-month"), dialState.month, true);
    rebuildDialDays(true);
  });

  $("btn-dial-clear").addEventListener("click", () => {
    if (dialState.targetInput) {
      setDateInputValue(dialState.targetInput, "");
    }
    closeDateDial();
  });

  $("btn-dial-confirm").addEventListener("click", () => {
    if (dialState.targetInput) {
      const iso = `${dialState.year}-${String(dialState.month).padStart(2, "0")}-${String(dialState.day).padStart(2, "0")}`;
      setDateInputValue(dialState.targetInput, iso);
    }
    closeDateDial();
  });
}

// ------------------------------------------------------------------ 24H TIME DIAL PICKER
const timeDialState = {
  targetInput: null,
  hour: 19,
  minute: 0,
  scrollTimers: { hour: null, minute: null },
};

function setTimeInputValue(el, hhmm) {
  if (!el) return;
  const clean = hhmm && /^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm) ? hhmm : "";
  el.dataset.time = clean;
  el.value = clean;
}

function getTimeInputValue(el) {
  if (!el) return "";
  if (el.dataset && el.dataset.time !== undefined) return el.dataset.time || "";
  return el.value || "";
}

function formatKoreanTimeHint(h, m) {
  const mText = m > 0 ? ` ${m}분` : "";
  if (h === 0 && m === 0) return "자정";
  if (h === 0) return `새벽 0시${mText}`;
  if (h < 6) return `새벽 ${h}시${mText}`;
  if (h < 12) return `오전 ${h}시${mText}`;
  if (h === 12) return `낮 12시${mText}`;
  return `오후 ${h - 12}시${mText}`;
}

function updateTimeDialPreview() {
  const hh = String(timeDialState.hour).padStart(2, "0");
  const mm = String(timeDialState.minute).padStart(2, "0");
  $("time-dial-preview").textContent = `${hh}:${mm} (${formatKoreanTimeHint(timeDialState.hour, timeDialState.minute)})`;
}

function openTimeDial(inputEl) {
  timeDialState.targetInput = inputEl;
  $("time-dial-title").textContent = inputEl.dataset.dialLabel || "시간 선택";

  const existing = getTimeInputValue(inputEl);
  if (existing && /^([01]\d|2[0-3]):[0-5]\d$/.test(existing)) {
    const [h, m] = existing.split(":").map(Number);
    timeDialState.hour = h;
    timeDialState.minute = m;
  } else if (inputEl.id === "ev-end") {
    const startVal = getTimeInputValue($("ev-start"));
    if (startVal) {
      const [sh, sm] = startVal.split(":").map(Number);
      timeDialState.hour = (sh + 2) % 24;
      timeDialState.minute = sm;
    } else {
      timeDialState.hour = 22;
      timeDialState.minute = 0;
    }
  } else {
    timeDialState.hour = 19;
    timeDialState.minute = 0;
  }

  const hourItems = Array.from({ length: 24 }, (_, h) => ({
    value: h,
    label: `${String(h).padStart(2, "0")}시`,
  }));
  const minuteValues = Array.from({ length: 12 }, (_, i) => i * 5);
  if (!minuteValues.includes(timeDialState.minute)) {
    minuteValues.push(timeDialState.minute);
    minuteValues.sort((a, b) => a - b);
  }
  const minuteItems = minuteValues.map((m) => ({
    value: m,
    label: `${String(m).padStart(2, "0")}분`,
  }));

  const hourCol = $("dial-hour");
  const minCol = $("dial-minute");

  renderDialColumn(hourCol, hourItems, timeDialState.hour, (v) => {
    timeDialState.hour = v;
    highlightDialActive(hourCol, v);
    updateTimeDialPreview();
  });
  renderDialColumn(minCol, minuteItems, timeDialState.minute, (v) => {
    timeDialState.minute = v;
    highlightDialActive(minCol, v);
    updateTimeDialPreview();
  });

  $("time-dial-backdrop").hidden = false;
  updateTimeDialPreview();

  requestAnimationFrame(() => {
    scrollDialToValue(hourCol, timeDialState.hour, false);
    scrollDialToValue(minCol, timeDialState.minute, false);
  });
}

function closeTimeDial() {
  $("time-dial-backdrop").hidden = true;
  timeDialState.targetInput = null;
}

function bindTimeDialEvents() {
  document.addEventListener("click", (e) => {
    const inp = e.target.closest("[data-time-dial]");
    if (inp) {
      e.preventDefault();
      openTimeDial(inp);
    }
  });

  const bindColScroll = (colId, key) => {
    const colEl = $(colId);
    colEl.addEventListener(
      "scroll",
      () => {
        const idx = Math.round(colEl.scrollTop / DIAL_ITEM_H);
        const child = colEl.children[idx];
        if (!child) return;
        const val = Number(child.dataset.val);
        if (timeDialState[key] !== val) {
          timeDialState[key] = val;
          highlightDialActive(colEl, val);
          updateTimeDialPreview();
        }
        clearTimeout(timeDialState.scrollTimers[key]);
        timeDialState.scrollTimers[key] = setTimeout(() => {
          const snapIdx = Math.round(colEl.scrollTop / DIAL_ITEM_H);
          const snapChild = colEl.children[snapIdx];
          if (snapChild) {
            const snapVal = Number(snapChild.dataset.val);
            timeDialState[key] = snapVal;
            highlightDialActive(colEl, snapVal);
            updateTimeDialPreview();
          }
        }, 90);
      },
      { passive: true }
    );
  };

  bindColScroll("dial-hour", "hour");
  bindColScroll("dial-minute", "minute");

  $("btn-close-time-dial").addEventListener("click", closeTimeDial);
  $("time-dial-backdrop").addEventListener("click", (e) => {
    if (e.target === $("time-dial-backdrop")) closeTimeDial();
  });

  $("btn-time-dial-clear").addEventListener("click", () => {
    if (timeDialState.targetInput) {
      setTimeInputValue(timeDialState.targetInput, "");
    }
    closeTimeDial();
  });

  $("btn-time-dial-confirm").addEventListener("click", () => {
    if (timeDialState.targetInput) {
      const hh = String(timeDialState.hour).padStart(2, "0");
      const mm = String(timeDialState.minute).padStart(2, "0");
      setTimeInputValue(timeDialState.targetInput, `${hh}:${mm}`);
    }
    closeTimeDial();
  });
}

// ------------------------------------------------------------------ utilities
function $(id) {
  return document.getElementById(id);
}

function toIsoDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function monthKey(year, month0) {
  return `${year}-${String(month0 + 1).padStart(2, "0")}`;
}

function formatKoreanDate(isoStr) {
  const [y, m, d] = isoStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return `${m}월 ${d}일 ${WEEKDAYS_KO[dt.getDay()]}요일`;
}

function formatShortDate(isoStr) {
  const [y, m, d] = isoStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return {
    day: `${m}.${String(d).padStart(2, "0")}`,
    sub: `${y}년 (${WEEKDAYS_KO[dt.getDay()]})`,
  };
}

function getSortedEvents(list = state.allEvents) {
  const src = Array.isArray(list) ? [...list] : [];
  return src.sort(
    (a, b) =>
      String(b.event_date || "").localeCompare(String(a.event_date || "")) ||
      String(b.start_time || "").localeCompare(String(a.start_time || "")) ||
      (b.id || 0) - (a.id || 0)
  );
}

function isEventOverdueUnsettled(ev, todayIso = toIsoDate(new Date())) {
  return !ev.is_completed && getEventEndDate(ev) < todayIso;
}

function getEventEndDate(ev) {
  return ev.end_date && ev.end_date > ev.event_date ? ev.end_date : ev.event_date;
}

function isMultiDayEvent(ev) {
  return Boolean(ev.end_date && ev.end_date > ev.event_date);
}

function getDurationLabel(startIso, endIso) {
  if (!endIso || endIso <= startIso) return "";
  const [y1, m1, d1] = startIso.split("-").map(Number);
  const [y2, m2, d2] = endIso.split("-").map(Number);
  const diffDays = Math.round((new Date(y2, m2 - 1, d2) - new Date(y1, m1 - 1, d1)) / 86400000);
  if (diffDays <= 0) return "";
  return `${diffDays}박 ${diffDays + 1}일`;
}

function formatEventDateSummary(ev) {
  if (!isMultiDayEvent(ev)) {
    return `${formatKoreanDate(ev.event_date)} · ${formatTimeRange(ev)}`;
  }
  const s = formatShortDate(ev.event_date);
  const e = formatShortDate(ev.end_date);
  const dur = getDurationLabel(ev.event_date, ev.end_date);
  const timePart = ev.start_time ? ` · ${formatTimeRange(ev)}` : "";
  return `${s.day}${s.sub.slice(4)} ~ ${e.day}${e.sub.slice(4)} (${dur})${timePart}`;
}

function eventCoversDate(ev, iso) {
  const end = getEventEndDate(ev);
  return iso >= ev.event_date && iso <= end;
}

function expandEventDates(ev) {
  const dates = [];
  const endIso = getEventEndDate(ev);
  const [y1, m1, d1] = ev.event_date.split("-").map(Number);
  const [y2, m2, d2] = endIso.split("-").map(Number);
  const cur = new Date(y1, m1 - 1, d1);
  const end = new Date(y2, m2 - 1, d2);
  let guard = 0;
  while (cur <= end && guard < 62) {
    dates.push(toIsoDate(cur));
    cur.setDate(cur.getDate() + 1);
    guard += 1;
  }
  return dates;
}

function formatTimeRange(ev) {
  if (!ev.start_time) return "시간 미정 (종일)";
  if (!ev.end_time) return `${ev.start_time}~`;
  const nextDay = ev.end_time < ev.start_time ? "익일 " : "";
  return `${ev.start_time} – ${nextDay}${ev.end_time}`;
}

function formatLocalDateTime(ts) {
  if (!ts) return "";
  const dt = new Date(ts);
  if (Number.isNaN(dt.getTime())) return String(ts).slice(5, 16).replace("T", " ");
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  return `${m}.${d} ${hh}:${mm}`;
}

function formatIsoDayOnly(ts) {
  if (!ts) return "만료 없음";
  const dt = new Date(ts);
  if (Number.isNaN(dt.getTime())) return ts.slice(0, 10);
  return toIsoDate(dt);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ------------------------------------------------------------------ KAKAO & NAVER MAP HELPERS
function buildMapLinks(raw, mappedUrl = "", mappedAddress = "") {
  const clean = String(raw || "").trim();
  const safeMapped = String(mappedUrl || "").trim();
  const safeAddr = String(mappedAddress || "").trim();
  if (!clean || clean === "미정" || clean === "장소 미정" || clean.toLowerCase() === "tbd") {
    return { text: clean || "미정", kakaoUrl: safeMapped, naverUrl: "" };
  }

  let text = clean;
  let embeddedUrl = "";
  const urlMatch = clean.match(/https?:\/\/[^\s]+/i);
  if (urlMatch) {
    embeddedUrl = urlMatch[0];
    text = clean.replace(embeddedUrl, "").trim() || "지도 보기";
  }

  const isNaverUrl = (u) => /naver\.me|map\.naver\.com/i.test(u);
  const isKakaoUrl = (u) => /map\.kakao\.com|kko\.to|kko\.kakao\.com/i.test(u);

  const searchBase = text === "지도 보기" ? "" : text;
  const naverSearchQuery =
    searchBase && !searchBase.includes(" ") && safeAddr
      ? `${searchBase} ${safeAddr.split(" ").slice(0, 2).join(" ")}`
      : searchBase;

  let kakaoUrl = safeMapped || "";
  let naverUrl = "";

  if (embeddedUrl) {
    if (isNaverUrl(embeddedUrl)) {
      naverUrl = embeddedUrl;
    } else if (isKakaoUrl(embeddedUrl)) {
      kakaoUrl = kakaoUrl || embeddedUrl;
    } else {
      kakaoUrl = kakaoUrl || embeddedUrl;
    }
  }

  if (!kakaoUrl && searchBase) {
    kakaoUrl = `https://map.kakao.com/link/search/${encodeURIComponent(searchBase)}`;
  }
  if (!naverUrl && naverSearchQuery) {
    naverUrl = `https://map.naver.com/p/search/${encodeURIComponent(naverSearchQuery)}`;
  }

  return { text, kakaoUrl, naverUrl };
}

function renderMapLinksHtml(links, stopProp = false) {
  const attr = stopProp ? " data-stop-prop" : "";
  const parts = [];
  if (links.kakaoUrl) {
    parts.push(`<a href="${escapeHtml(links.kakaoUrl)}" target="_blank" rel="noopener noreferrer" class="kakao-map-link"${attr}>카카오맵 ↗</a>`);
  }
  if (links.naverUrl) {
    parts.push(`<a href="${escapeHtml(links.naverUrl)}" target="_blank" rel="noopener noreferrer" class="naver-map-link"${attr}>네이버지도 ↗</a>`);
  }
  return parts.length ? `<span class="map-links-group">${parts.join("")}</span>` : "";
}

function openKakaoMapQuery(raw, mappedUrl = "", mappedAddress = "") {
  const links = buildMapLinks(raw, mappedUrl, mappedAddress);
  window.open(links.kakaoUrl || "https://map.kakao.com/", "_blank", "noopener,noreferrer");
}

function openNaverMapQuery(raw, mappedUrl = "", mappedAddress = "") {
  const links = buildMapLinks(raw, mappedUrl, mappedAddress);
  window.open(links.naverUrl || "https://map.naver.com/", "_blank", "noopener,noreferrer");
}

function buildEventShareText(ev) {
  const groupName = (state.group && state.group.group_name) || "여행팟";
  const lines = [`[${groupName}] ${ev.title}`];
  lines.push(`📅 ${formatEventDateSummary(ev)}`);

  const links = buildMapLinks(ev.location, ev.location_url, ev.location_address);
  if (links.kakaoUrl || links.naverUrl) {
    const addrPart = ev.location_address ? ` (${ev.location_address})` : "";
    lines.push(`📍 ${links.text}${addrPart}`);
  } else {
    lines.push(`📍 미정`);
  }

  const rsvpMap = new Map((ev.rsvps || []).map((r) => [r.user_id, r.status]));
  const goingNames = state.members.filter((m) => rsvpMap.get(m.id) === "going").map((m) => m.display_name);
  const maybeNames = state.members.filter((m) => rsvpMap.get(m.id) === "maybe").map((m) => m.display_name);
  if (goingNames.length > 0 || maybeNames.length > 0) {
    let peopleLine = `👥 참석(${goingNames.length}): ${goingNames.length ? goingNames.join(", ") : "없음"}`;
    if (maybeNames.length > 0) peopleLine += ` · 미정: ${maybeNames.join(", ")}`;
    lines.push(peopleLine);
  }

  if (ev.notes) {
    lines.push(`📝 ${ev.notes}`);
  }

  return lines.join("\n");
}

function setEventMappedPlace(title, address, url) {
  $("ev-location-address").value = address || "";
  $("ev-location-url").value = url || "";
  const chip = $("ev-mapped-place");
  if (url) {
    const links = buildMapLinks(title, url, address);
    $("ev-mapped-title").textContent = `✓ ${title || "실제 가게 매핑됨"}`;
    $("ev-mapped-addr").textContent = address || "지도 연결됨";
    $("ev-mapped-link").href = links.kakaoUrl || url;
    const naverEl = $("ev-mapped-naver-link");
    if (links.naverUrl) {
      naverEl.href = links.naverUrl;
      naverEl.hidden = false;
    } else {
      naverEl.hidden = true;
    }
    chip.hidden = false;
  } else {
    chip.hidden = true;
  }
}

let placeSearchTimer = null;
let placeSearchSeq = 0;

function hideLocationSuggest() {
  const box = $("ev-location-suggest");
  if (box) {
    box.hidden = true;
    box.innerHTML = "";
  }
}

function renderLocationSuggest(query, items = [], configured = null) {
  const box = $("ev-location-suggest");
  if (!box) return;
  const q = String(query || "").trim();
  if (!q) {
    hideLocationSuggest();
    return;
  }
  const links = buildMapLinks(q);
  if (!links.kakaoUrl && !links.naverUrl) {
    hideLocationSuggest();
    return;
  }
  const itemsHtml = items
    .map((item, idx) => {
      const shortCat = item.category ? item.category.split(">").pop().trim() : "";
      return `
      <button type="button" class="place-suggest__item" data-place-idx="${idx}">
        <span class="place-suggest__main">
          <span class="place-suggest__title">${escapeHtml(item.title)}${shortCat ? `<span class="place-suggest__cat">${escapeHtml(shortCat)}</span>` : ""}</span>
          <span class="place-suggest__addr">${escapeHtml(item.road_address || item.address || "")}</span>
        </span>
        <span class="kakao-map-link">선택</span>
      </button>`;
    })
    .join("");

  let hintHtml = "";
  if (configured === false) {
    hintHtml = isEffectiveHost()
      ? `<div class="place-suggest__hint">실제 가게 자동매핑을 쓰려면 <strong>멤버 → 카카오맵 가게 검색 연동</strong>에 키를 등록해 주세요.</div>`
      : `<div class="place-suggest__hint">방장이 카카오맵 검색을 연동하면 실제 가게 목록이 바로 뜹니다.</div>`;
  } else if (configured === true && items.length === 0) {
    hintHtml = `<div class="place-suggest__hint">일치하는 가게를 찾지 못했어요. 지역명과 함께 입력해 보세요. (예: 성수 꿉당)</div>`;
  }

  box.innerHTML = `
    ${itemsHtml}
    ${hintHtml}
    <div class="place-suggest__search">
      <span>"${escapeHtml(q)}" 직접 보기</span>
      ${renderMapLinksHtml(links)}
    </div>
  `;

  box.querySelectorAll("[data-place-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const picked = items[Number(btn.dataset.placeIdx)];
      if (!picked) return;
      const addr = picked.road_address || picked.address || "";
      $("ev-location").value = picked.title;
      setEventMappedPlace(picked.title, addr, picked.map_url);
      hideLocationSuggest();
    });
  });

  box.hidden = false;
  box.scrollIntoView({ block: "nearest" });
}

function scheduleLocationSuggest(raw) {
  clearTimeout(placeSearchTimer);
  const q = String(raw || "").trim();
  if (!q) {
    hideLocationSuggest();
    return;
  }
  // Show instant Naver Map search bar right away
  renderLocationSuggest(q, [], null);

  // If URL pasted, no need to query place autocomplete
  if (/https?:\/\//i.test(q) || q.length < 2) return;

  const seq = ++placeSearchSeq;
  placeSearchTimer = setTimeout(async () => {
    try {
      const res = await fetch(`/api/places/search?q=${encodeURIComponent(q)}`, {
        credentials: "same-origin",
      });
      if (!res.ok || seq !== placeSearchSeq) return;
      const data = await res.json();
      if (seq !== placeSearchSeq) return;
      renderLocationSuggest(q, Array.isArray(data.items) ? data.items : [], Boolean(data.configured));
    } catch (_) {}
  }, 240);
}

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 2600);
}

async function api(url, options = {}) {
  const opts = {
    method: options.method || "GET",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    credentials: "same-origin",
  };
  if (options.body !== undefined) {
    opts.body = JSON.stringify(options.body);
  }
  const res = await fetch(url, opts);
  let data = {};
  try {
    data = await res.json();
  } catch (_) {}
  if (!res.ok) {
    const err = new Error(data.error || `요청에 실패했습니다 (${res.status})`);
    err.status = res.status;
    err.fields = data.fields || null;
    throw err;
  }
  return data;
}

function clearFieldErrors(prefix, names) {
  for (const name of names) {
    const errEl = $(`err-${prefix}-${name}`);
    const input = document.querySelector(`[id^="${prefix}-"][name="${name}"]`);
    if (errEl) {
      errEl.textContent = "";
      errEl.hidden = true;
    }
    if (input) input.removeAttribute("aria-invalid");
  }
}

function applyFieldErrors(prefix, fields) {
  if (!fields) return;
  let focused = false;
  for (const [name, message] of Object.entries(fields)) {
    const errEl = $(`err-${prefix}-${name}`);
    const input = document.querySelector(`[id^="${prefix}-"][name="${name}"]`);
    if (errEl) {
      errEl.textContent = message;
      errEl.hidden = false;
    }
    if (input) {
      input.setAttribute("aria-invalid", "true");
      if (!focused) {
        input.focus();
        focused = true;
      }
    }
  }
}

async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
  } catch (_) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    showToast(successMsg);
  }
}

// ------------------------------------------------------------------ bootstrap
async function bootstrap() {
  try {
    const data = await api("/api/bootstrap");
    state.needsSetup = Boolean(data.needs_setup);
    state.group = data.group;
    state.user = data.user;
    document.title = `${state.group.group_name} — 친구 전용 공유 캘린더`;

    if (state.user) {
      showAppShell();
      await loadWorkspaceData();
    } else {
      showAuthGate();
    }
  } catch (err) {
    showToast(err.message || "서버와 연결할 수 없습니다.");
  }
}

// ------------------------------------------------------------------ PREVIEW MODE (HOST -> GUEST / MEMBER)
function updatePreviewBanner() {
  const banner = $("preview-banner");
  if (!state.previewMode) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  $("preview-banner-text").textContent =
    state.previewMode === "guest" ? "로그인 · 초대 화면 미리보기 중" : "친구(일반 멤버) 화면 미리보기 중";
}

function enterPreviewMode(mode) {
  if (!state.user || state.user.role !== "host") return;
  state.previewMode = mode;
  updatePreviewBanner();

  if (mode === "guest") {
    showAuthGate();
  } else {
    showAppShell();
    renderInspector();
    renderUpcoming();
    if (state.activeView === "members") {
      loadMembersView();
    }
  }
}

function exitPreviewMode() {
  state.previewMode = null;
  updatePreviewBanner();
  if (state.user) {
    showAppShell();
    renderInspector();
    renderUpcoming();
    if (state.activeView === "members") {
      loadMembersView();
    }
  } else {
    showAuthGate();
  }
}

// ------------------------------------------------------------------ AUTH GATE
function showAuthGate() {
  $("app-shell").hidden = true;
  $("auth-gate").hidden = false;
  updatePreviewBanner();

  const g = state.group;
  $("gate-group-name").textContent = g.group_name;
  $("gate-capacity-pill").textContent = `${g.active_members} / ${g.max_members}`;
  $("gate-heading").textContent = `${g.group_name} 일정`;

  const isSetup = state.needsSetup && state.previewMode !== "guest";
  $("panel-setup").hidden = !isSetup;
  $("auth-tabs-wrap").hidden = isSetup;

  if (isSetup) {
    return;
  }

  const secretWrap = $("reg-secret-wrap");
  if (g.secret_enabled && g.secret_question) {
    secretWrap.hidden = false;
    $("reg-secret-label").textContent = `비밀 질문: ${g.secret_question}`;
  } else {
    secretWrap.hidden = true;
  }

  // Check ?invite=CODE query param
  const params = new URLSearchParams(window.location.search);
  const inviteParam = params.get("invite");
  if (inviteParam) {
    switchAuthTab("register");
    $("reg-invite-code").value = inviteParam.trim().toUpperCase();
    $("invite-prefill-banner").hidden = false;
  }
}

function switchAuthTab(tab) {
  const isLogin = tab === "login";
  $("tab-login").setAttribute("aria-selected", String(isLogin));
  $("tab-register").setAttribute("aria-selected", String(!isLogin));
  $("panel-login").hidden = !isLogin;
  $("panel-register").hidden = isLogin;
}

function bindAuthEvents() {
  $("panel-setup").addEventListener("submit", async (e) => {
    e.preventDefault();
    const status = $("setup-status");
    status.className = "form__status";
    status.textContent = "방장 계정 생성 중...";
    clearFieldErrors("setup", ["display_name", "username", "password", "invite_code"]);

    const payload = {
      display_name: $("setup-display-name").value.trim(),
      username: $("setup-username").value.trim(),
      password: $("setup-password").value,
      invite_code: $("setup-invite-code").value.trim(),
    };

    try {
      await api("/api/auth/setup", {
        method: "POST",
        body: payload,
      });
      status.textContent = "";
      showToast("방장 계정이 개설되었습니다! 이제 친구들을 초대해 보세요.");
      await bootstrap();
    } catch (err) {
      status.className = "form__status is-error";
      status.textContent = err.message;
      applyFieldErrors("setup", err.fields);
    }
  });

  $("tab-login").addEventListener("click", () => switchAuthTab("login"));
  $("tab-register").addEventListener("click", () => switchAuthTab("register"));

  $("panel-login").addEventListener("submit", async (e) => {
    e.preventDefault();
    const status = $("login-status");
    status.className = "form__status";
    status.textContent = "확인 중...";
    clearFieldErrors("login", ["username", "password"]);

    const username = $("login-username").value.trim();
    const password = $("login-password").value;

    try {
      await api("/api/auth/login", {
        method: "POST",
        body: { username, password },
      });
      status.textContent = "";
      // Clean invite query param after login
      if (window.location.search) {
        window.history.replaceState({}, "", "/");
      }
      await bootstrap();
    } catch (err) {
      status.className = "form__status is-error";
      status.textContent = err.message;
    }
  });

  $("panel-register").addEventListener("submit", async (e) => {
    e.preventDefault();
    const status = $("register-status");
    status.className = "form__status";
    status.textContent = "초대 코드 확인 중...";
    clearFieldErrors("reg", ["invite_code", "secret_answer", "display_name", "username", "password"]);

    const payload = {
      invite_code: $("reg-invite-code").value.trim(),
      secret_answer: $("reg-secret-answer").value.trim(),
      display_name: $("reg-display-name").value.trim(),
      username: $("reg-username").value.trim(),
      password: $("reg-password").value,
    };

    try {
      const res = await api("/api/auth/register", {
        method: "POST",
        body: payload,
      });
      if (res.pending) {
        status.className = "form__status is-ok";
        status.textContent = res.message;
        $("panel-register").reset();
      } else {
        status.textContent = "";
        if (window.location.search) {
          window.history.replaceState({}, "", "/");
        }
        showToast("가입을 환영합니다! 공유 캘린더에 입장했어요.");
        await bootstrap();
      }
    } catch (err) {
      status.className = "form__status is-error";
      status.textContent = err.message;
      applyFieldErrors("reg", err.fields);
    }
  });
}

// ------------------------------------------------------------------ APP SHELL
function showAppShell() {
  $("auth-gate").hidden = true;
  $("app-shell").hidden = false;
  updatePreviewBanner();

  const effectiveHost = isEffectiveHost();
  $("nav-group-name").textContent = state.group.group_name;
  $("nav-capacity-chip").textContent = `${state.group.active_members} / ${state.group.max_members}`;
  $("nav-user-name").textContent = state.user.display_name;
  $("nav-user-dot").style.background = state.user.color;
  $("nav-user-role").hidden = !effectiveHost;

  $("nav-members-label").textContent = "멤버";
  const pendingBadge = $("nav-pending-badge");
  if (effectiveHost && state.group.pending_members > 0) {
    pendingBadge.hidden = false;
    pendingBadge.textContent = String(state.group.pending_members);
  } else {
    pendingBadge.hidden = true;
  }
}

async function loadWorkspaceData() {
  const mKey = monthKey(state.year, state.month);
  const requests = [
    api("/api/members"),
    api(`/api/events?month=${mKey}`),
    api("/api/events"),
  ];
  const [membersRes, monthEventsRes, allEventsRes] = await Promise.all(requests);
  state.members = membersRes.members;
  state.events = monthEventsRes.events;
  state.allEvents = allEventsRes.events;

  renderCalendar();
  renderInspector();
  renderUpcoming();

  if (state.activeView === "members") {
    await loadMembersView();
  }
}

function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    if (btn.dataset.view === viewName) {
      btn.setAttribute("aria-current", "page");
    } else {
      btn.removeAttribute("aria-current");
    }
  });

  $("view-calendar").hidden = viewName !== "calendar";
  $("view-upcoming").hidden = viewName !== "upcoming";
  $("view-settle").hidden = viewName !== "settle";
  $("view-photos").hidden = viewName !== "photos";
  $("view-members").hidden = viewName !== "members";

  if (viewName === "upcoming") {
    renderUpcoming();
  } else if (viewName === "settle") {
    loadSettleView();
  } else if (viewName === "photos") {
    loadPhotosView();
  } else if (viewName === "members") {
    loadMembersView();
  }
}

// ------------------------------------------------------------------ CALENDAR
function getFilteredMonthEvents() {
  return state.events.filter((ev) => {
    if (state.filter === "mine") return ev.my_rsvp === "going";
    return true;
  });
}

function renderCalendar() {
  $("cal-month-title").textContent = `${state.year}년 ${state.month + 1}월`;

  const grid = $("cal-grid");
  grid.innerHTML = "";

  const firstOfMonth = new Date(state.year, state.month, 1);
  const startDow = firstOfMonth.getDay();
  const daysInMonth = new Date(state.year, state.month + 1, 0).getDate();
  const prevMonthDays = new Date(state.year, state.month, 0).getDate();
  const totalCells = Math.ceil((startDow + daysInMonth) / 7) * 7;

  const todayIso = toIsoDate(new Date());
  const filteredEvents = getFilteredMonthEvents();

  // Map events by date (expanding multi-day events across every covered day)
  const eventsByDate = new Map();
  for (const ev of filteredEvents) {
    const covered = expandEventDates(ev);
    const multi = covered.length > 1;
    covered.forEach((dIso, idx) => {
      if (!eventsByDate.has(dIso)) eventsByDate.set(dIso, []);
      const spanPos = !multi ? "single" : idx === 0 ? "start" : idx === covered.length - 1 ? "end" : "mid";
      eventsByDate.get(dIso).push({ ev, spanPos });
    });
  }

  for (let i = 0; i < totalCells; i++) {
    let cellDate;
    let isOtherMonth = false;
    if (i < startDow) {
      cellDate = new Date(state.year, state.month - 1, prevMonthDays - startDow + i + 1);
      isOtherMonth = true;
    } else if (i >= startDow + daysInMonth) {
      cellDate = new Date(state.year, state.month + 1, i - (startDow + daysInMonth) + 1);
      isOtherMonth = true;
    } else {
      cellDate = new Date(state.year, state.month, i - startDow + 1);
    }

    const iso = toIsoDate(cellDate);
    const dow = cellDate.getDay();
    const dayEvents = eventsByDate.get(iso) || [];

    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "cal-cell";
    cell.dataset.date = iso;
    if (isOtherMonth) cell.classList.add("is-other-month");
    if (iso === todayIso) cell.classList.add("is-today");
    if (iso === state.selectedDate) cell.classList.add("is-selected");
    if (dow === 0) cell.classList.add("is-sun");
    if (dow === 6) cell.classList.add("is-sat");

    const visibleEvents = dayEvents.slice(0, 3);
    const evHtml = visibleEvents
      .map(({ ev, spanPos }) => {
        const classes = ["cal-ev-chip"];
        if (ev.is_completed) classes.push("is-completed");
        else if (isEventOverdueUnsettled(ev, todayIso)) classes.push("is-overdue");
        if (spanPos === "start") classes.push("cal-ev-chip--span-start");
        else if (spanPos === "mid") classes.push("cal-ev-chip--span-mid");
        else if (spanPos === "end") classes.push("cal-ev-chip--span-end");
        const timeLine =
          spanPos === "single" && ev.start_time
            ? `<span class="cal-ev-chip__time">${escapeHtml(ev.start_time)}</span>`
            : "";
        const titleText = spanPos === "mid" || spanPos === "end" ? `· ${ev.title}` : ev.title;
        return `<div class="${classes.join(" ")}" data-cat="${escapeHtml(ev.category)}">${timeLine}<span class="cal-ev-chip__title">${escapeHtml(titleText)}</span></div>`;
      })
      .join("");

    const moreHtml =
      dayEvents.length > 3 ? `<div class="cal-ev-more">+${dayEvents.length - 3}건 더</div>` : "";

    cell.innerHTML = `
      <div class="cal-cell__top">
        <span class="cal-day-num">${cellDate.getDate()}</span>
      </div>
      <div class="cal-events-stack">${evHtml}${moreHtml}</div>
    `;

    cell.addEventListener("click", () => handleDayCellClick(iso, isOtherMonth));
    grid.appendChild(cell);
  }
}

async function handleDayCellClick(iso, isOtherMonth) {
  state.selectedDate = iso;
  state.selectedEventId = null;

  if (isOtherMonth) {
    const [y, m] = iso.split("-").map(Number);
    state.year = y;
    state.month = m - 1;
    await loadWorkspaceData();
  } else {
    renderCalendar();
    renderInspector();
  }
}

// ------------------------------------------------------------------ INSPECTOR
function renderInspector() {
  if (state.selectedEventId) {
    const ev =
      state.events.find((e) => e.id === state.selectedEventId) ||
      state.allEvents.find((e) => e.id === state.selectedEventId);
    if (ev) {
      renderEventDetail(ev);
      return;
    }
    state.selectedEventId = null;
  }

  $("inspector-day-view").hidden = false;
  $("inspector-event-detail").hidden = true;

  const iso = state.selectedDate;
  $("inspector-date-iso").textContent = iso;
  $("inspector-date-label").textContent = formatKoreanDate(iso);

  // Events covering selected day (including multi-day trips)
  const dayEvents = state.events.filter((e) => eventCoversDate(e, iso));
  $("inspector-event-count").textContent = `${dayEvents.length}건`;
  const container = $("inspector-events");

  if (dayEvents.length === 0) {
    container.innerHTML = `<div class="empty-state">등록된 약속이 없어요.</div>`;
    return;
  }

  const todayIso = toIsoDate(new Date());
  container.innerHTML = "";
  for (const ev of dayEvents) {
    const overdue = isEventOverdueUnsettled(ev, todayIso);
    const goingCnt = ev.rsvps.filter((r) => r.status === "going").length;
    const maybeCnt = ev.rsvps.filter((r) => r.status === "maybe").length;
    const card = document.createElement("div");
    card.setAttribute("role", "button");
    card.tabIndex = 0;
    card.className = `event-card ${ev.is_completed ? "is-completed" : overdue ? "is-overdue" : ""}`;

    const rightMeta = isMultiDayEvent(ev)
      ? `${ev.event_date.slice(5).replace("-", ".")}~${ev.end_date.slice(5).replace("-", ".")} (${getDurationLabel(ev.event_date, ev.end_date)})`
      : formatTimeRange(ev);
    const settleBadgeHtml = ev.is_completed
      ? `<span class="badge badge--confirmed">완료</span>`
      : ev.settlement_status === "pending"
        ? `<span class="badge ${overdue ? "badge--overdue" : "badge--cat"} mono">정산 ${ev.settlement_paid_count}/${ev.settlement_total_transfers}</span>`
        : overdue
          ? `<span class="badge badge--overdue">미정산</span>`
          : "";
    const locInfo = buildMapLinks(ev.location, ev.location_url, ev.location_address);
    const locHtml = ev.location
      ? `<div class="event-card__meta"><span>장소: ${escapeHtml(locInfo.text)}</span>${renderMapLinksHtml(locInfo, true)}</div>`
      : "";

    card.innerHTML = `
      <div class="event-card__time-row">
        <div class="event-card__time muted mono t-label">${escapeHtml(rightMeta)}</div>
        ${settleBadgeHtml}
      </div>
      <div class="event-card__title">${escapeHtml(ev.title)}</div>
      ${locHtml}
      <div class="event-card__foot">
        <span class="mono">참석 ${goingCnt}명${maybeCnt ? ` · 미정 ${maybeCnt}명` : ""}</span>
        <span class="muted">${ev.photo_count ? `사진 ${ev.photo_count} · ` : ""}메모 ${ev.comment_count} →</span>
      </div>
    `;
    card.querySelectorAll("[data-stop-prop]").forEach((el) => {
      el.addEventListener("click", (e) => e.stopPropagation());
    });
    const openDetail = () => {
      state.selectedEventId = ev.id;
      renderInspector();
    };
    card.addEventListener("click", openDetail);
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openDetail();
      }
    });
    container.appendChild(card);
  }
}

async function renderEventDetail(ev) {
  $("inspector-day-view").hidden = true;
  $("inspector-event-detail").hidden = false;

  const canManage = ev.created_by === state.user.id || isEffectiveHost();
  $("detail-owner-actions").hidden = !canManage;

  $("detail-title").textContent = ev.title;
  $("detail-complete-badge").hidden = !ev.is_completed;
  $("detail-datetime").textContent = formatEventDateSummary(ev);
  const detailLoc = buildMapLinks(ev.location, ev.location_url, ev.location_address);
  const primaryHref = detailLoc.kakaoUrl || detailLoc.naverUrl;
  if (primaryHref) {
    const addrHtml = ev.location_address
      ? `<span class="detail-location-addr">${escapeHtml(ev.location_address)}</span>`
      : "";
    $("detail-location").innerHTML = `<div class="detail-location-block"><span class="detail-location-wrap"><a href="${escapeHtml(primaryHref)}" target="_blank" rel="noopener noreferrer" class="detail-location-text">${escapeHtml(detailLoc.text)}</a>${renderMapLinksHtml(detailLoc)}</span>${addrHtml}</div>`;
  } else {
    $("detail-location").textContent = detailLoc.text;
  }
  $("detail-creator").textContent = ev.creator_name;

  const notesEl = $("detail-notes");
  if (ev.notes) {
    notesEl.hidden = false;
    notesEl.textContent = ev.notes;
  } else {
    notesEl.hidden = true;
  }

  // RSVP buttons active state
  document.querySelectorAll(".rsvp-btn").forEach((btn) => {
    btn.classList.toggle("is-selected", btn.dataset.rsvp === ev.my_rsvp);
  });

  // Member attendance roster
  const rsvpMap = new Map(ev.rsvps.map((r) => [r.user_id, r.status]));
  const groups = { going: [], maybe: [], declined: [], none: [] };
  for (const m of state.members) {
    const st = rsvpMap.get(m.id) || "none";
    groups[st].push(m);
  }

  $("detail-rsvp-summary").textContent = `참석 ${groups.going.length} / ${state.members.length}명`;
  const rosterHtml = [
    ["참석", groups.going, "is-free"],
    ["미정", groups.maybe, ""],
    ["불참", groups.declined, "is-busy"],
    ["미응답", groups.none, ""],
  ]
    .filter(([, list]) => list.length > 0)
    .map(([label, list, cls]) => {
      const pills = list
        .map(
          (m) =>
            `<span class="person-pill ${cls}"><span class="person-dot" style="background:${escapeHtml(m.color)}"></span>${escapeHtml(m.display_name)}</span>`
        )
        .join("");
      return `<div class="rsvp-group"><span class="rsvp-group__label">${label}</span><div class="rsvp-group__names">${pills}</div></div>`;
    })
    .join("");
  $("detail-rsvp-list").innerHTML = rosterHtml;

  // Load comments
  const commentsEl = $("detail-comments");
  commentsEl.innerHTML = `<li class="muted t-small">메모 불러오는 중...</li>`;
  try {
    const res = await api(`/api/events/${ev.id}/comments`);
    if (res.comments.length === 0) {
      commentsEl.innerHTML = `<li class="muted t-small">아직 남겨진 메모가 없어요.</li>`;
    } else {
      commentsEl.innerHTML = res.comments
        .map((c) => {
          const isMine = state.user && c.user_id === state.user.id;
          return `
          <li class="comment-item">
            <div class="comment-item__head">
              <span class="comment-item__author">
                <span class="person-dot" style="background:${escapeHtml(c.color)}"></span>
                ${escapeHtml(c.display_name)}
              </span>
              <span class="comment-item__right">
                <span class="muted mono">${escapeHtml(formatLocalDateTime(c.created_at))}</span>
                ${isMine ? `<button type="button" class="comment-del-btn" data-del-comment="${c.id}">삭제</button>` : ""}
              </span>
            </div>
            <div>${escapeHtml(c.body)}</div>
          </li>`;
        })
        .join("");

      commentsEl.querySelectorAll("[data-del-comment]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!confirm("이 메모를 삭제할까요?")) return;
          try {
            await api(`/api/comments/${btn.dataset.delComment}`, { method: "DELETE" });
            showToast("메모를 삭제했습니다.");
            await loadWorkspaceData();
          } catch (err) {
            showToast(err.message);
          }
        });
      });
    }
  } catch (_) {
    commentsEl.innerHTML = `<li class="muted t-small">메모를 불러오지 못했습니다.</li>`;
  }
}

// ------------------------------------------------------------------ UPCOMING
function renderUpcoming() {
  const listEl = $("upcoming-list");
  const isPastEvent = (ev) => Boolean(ev.is_completed);
  const rows = getSortedEvents();

  if (rows.length === 0) {
    listEl.innerHTML = `<div class="empty-state">등록된 약속이 없어요.</div>`;
    return;
  }

  const todayIso = toIsoDate(new Date());
  listEl.innerHTML = "";
  for (const ev of rows) {
    const past = isPastEvent(ev);
    const overdue = isEventOverdueUnsettled(ev, todayIso);
    const dFmt = formatShortDate(ev.event_date);
    const multi = isMultiDayEvent(ev);
    const endFmt = multi ? formatShortDate(ev.end_date) : null;
    const dateDayText = multi ? `${dFmt.day} ~ ${endFmt.day}` : dFmt.day;
    const dateSubText = multi ? getDurationLabel(ev.event_date, ev.end_date) : dFmt.sub;
    const goingCnt = ev.rsvps.filter((r) => r.status === "going").length;
    const upLoc = buildMapLinks(ev.location, ev.location_url, ev.location_address);
    const upLocHtml = upLoc.kakaoUrl || upLoc.naverUrl
      ? `<span>장소: ${escapeHtml(upLoc.text)} ${renderMapLinksHtml(upLoc)}</span>`
      : `<span>장소: ${escapeHtml(upLoc.text)}</span>`;

    const upSettleBadge = ev.is_completed
      ? `<span class="badge badge--confirmed">완료</span>`
      : ev.settlement_status === "pending"
        ? `<span class="badge ${overdue ? "badge--overdue" : "badge--cat"} mono">정산 ${ev.settlement_paid_count}/${ev.settlement_total_transfers}</span>`
        : overdue
          ? `<span class="badge badge--overdue">미정산</span>`
          : "";

    const canDel = ev.created_by === state.user.id || isEffectiveHost();
    const row = document.createElement("article");
    row.className = `upcoming-row ${past ? "is-past" : ""} ${ev.is_completed ? "is-completed" : overdue ? "is-overdue" : ""}`;
    row.innerHTML = `
      <div class="upcoming-date">
        <span class="upcoming-date__day">${dateDayText}</span>
        <span class="upcoming-date__sub">${dateSubText}</span>
      </div>
      <div class="upcoming-info">
        <div class="upcoming-info__head">
          <span class="upcoming-info__title">${escapeHtml(ev.title)}</span>
          ${upSettleBadge}
        </div>
        <div class="event-card__meta">
          <span class="mono">${escapeHtml(formatTimeRange(ev))}</span>
          ${upLocHtml}
          <span class="mono">참석 ${goingCnt}/${state.members.length}명</span>
          ${ev.photo_count ? `<span class="mono">사진 ${ev.photo_count}장</span>` : ""}
          <span>제안: ${escapeHtml(ev.creator_name)}</span>
        </div>
      </div>
      <div class="upcoming-actions">
        <button type="button" class="chip-btn" data-open-settle>정산</button>
        <button type="button" class="chip-btn" data-open-folder>사진</button>
        ${canDel ? `<button type="button" class="btn btn--danger btn--sm" data-del-event>삭제</button>` : ""}
      </div>
    `;

    row.querySelector("[data-open-settle]").addEventListener("click", () => {
      state.settleEventId = ev.id;
      switchView("settle");
    });

    row.querySelector("[data-open-folder]").addEventListener("click", async () => {
      state.photoMode = "folders";
      state.activeFolder = ev.id;
      switchView("photos");
    });

    row.addEventListener("click", async (e) => {
      if (e.target.closest("button, a")) return;
      const [y, m] = ev.event_date.split("-").map(Number);
      state.year = y;
      state.month = m - 1;
      state.selectedDate = ev.event_date;
      state.selectedEventId = ev.id;
      switchView("calendar");
      await loadWorkspaceData();
    });

    const delEvBtn = row.querySelector("[data-del-event]");
    if (delEvBtn) {
      delEvBtn.addEventListener("click", async () => {
        if (!confirm(`'${ev.title}' 약속을 삭제할까요?`)) return;
        try {
          await api(`/api/events/${ev.id}`, { method: "DELETE" });
          if (state.selectedEventId === ev.id) state.selectedEventId = null;
          if (state.settleEventId === ev.id) state.settleEventId = null;
          showToast("약속을 삭제했습니다.");
          await loadWorkspaceData();
        } catch (err) {
          showToast(err.message);
        }
      });
    }

    listEl.appendChild(row);
  }
}

// ------------------------------------------------------------------ SETTLEMENT (DUTCH PAY)
function formatWon(n) {
  return `${Math.round(Number(n) || 0).toLocaleString("ko-KR")}원`;
}

function getMemberById(uid) {
  return state.members.find((m) => m.id === Number(uid)) || null;
}

function computeSettlement(expenses) {
  const paidMap = new Map();
  const owedMap = new Map();

  for (const ex of expenses) {
    const amt = Math.max(0, Math.round(Number(ex.amount) || 0));
    const payerId = Number(ex.paid_by);
    const splits = Array.isArray(ex.split_user_ids) && ex.split_user_ids.length > 0
      ? ex.split_user_ids.map(Number)
      : [payerId];

    paidMap.set(payerId, (paidMap.get(payerId) || 0) + amt);

    const base = Math.floor(amt / splits.length);
    let rem = amt - base * splits.length;
    for (const uid of splits) {
      const add = base + (rem > 0 ? 1 : 0);
      if (rem > 0) rem -= 1;
      owedMap.set(uid, (owedMap.get(uid) || 0) + add);
    }
  }

  const allUids = Array.from(new Set([...paidMap.keys(), ...owedMap.keys()]));
  const debtors = [];
  const creditors = [];
  const shares = [];

  for (const uid of allUids) {
    const paid = paidMap.get(uid) || 0;
    const owed = owedMap.get(uid) || 0;
    const net = paid - owed;
    shares.push({ user_id: uid, paid, owed, net });
    if (net < 0) debtors.push({ user_id: uid, amt: -net });
    else if (net > 0) creditors.push({ user_id: uid, amt: net });
  }

  debtors.sort((a, b) => b.amt - a.amt);
  creditors.sort((a, b) => b.amt - a.amt);

  const transfers = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const move = Math.min(debtors[i].amt, creditors[j].amt);
    if (move > 0) {
      transfers.push({
        from_user_id: debtors[i].user_id,
        to_user_id: creditors[j].user_id,
        amount: move,
      });
    }
    debtors[i].amt -= move;
    creditors[j].amt -= move;
    if (debtors[i].amt === 0) i += 1;
    if (creditors[j].amt === 0) j += 1;
  }

  shares.sort((a, b) => b.owed - a.owed);
  const total = expenses.reduce((sum, ex) => sum + (Number(ex.amount) || 0), 0);
  return { total, shares, transfers };
}

async function loadSettleView() {
  const events = getSortedEvents();
  if (events.length === 0) {
    $("settle-empty-events").hidden = false;
    $("settle-workspace").hidden = true;
    $("btn-open-expense").hidden = true;
    $("btn-copy-settle").hidden = true;
    $("btn-toggle-settle-complete").hidden = true;
    $("settle-total-label").textContent = "0원";
    return;
  }

  $("settle-empty-events").hidden = true;
  $("settle-workspace").hidden = false;
  $("btn-open-expense").hidden = false;

  // Ensure selected event exists (default to top unified event)
  if (!state.settleEventId || !events.some((e) => e.id === state.settleEventId)) {
    state.settleEventId = events[0].id;
  }

  const sel = $("settle-event-select");
  sel.innerHTML = events
    .map((ev) => {
      const doneTag = ev.is_completed ? "[완료] " : "";
      const totLabel = ev.expense_total ? ` · ${formatWon(ev.expense_total)}` : "";
      return `<option value="${ev.id}">${doneTag}${escapeHtml(ev.event_date.slice(5))} · ${escapeHtml(ev.title)}${escapeHtml(totLabel)}</option>`;
    })
    .join("");
  sel.value = String(state.settleEventId);

  try {
    const res = await api(`/api/expenses?event_id=${state.settleEventId}`);
    state.settleExpenses = res.expenses || [];
    state.settleManualCompleted = Boolean(res.manual_completed);
    state.settlePaidTransfers = res.paid_transfers || [];
    renderSettleView();
  } catch (err) {
    showToast(err.message);
  }
}

function renderSettleView() {
  const { total, shares, transfers } = computeSettlement(state.settleExpenses);
  const paidSet = new Set(state.settlePaidTransfers.map(([f, t]) => `${f}-${t}`));
  const paidCount = transfers.filter((tr) => paidSet.has(`${tr.from_user_id}-${tr.to_user_id}`)).length;
  const allCompleted = Boolean(state.settleManualCompleted);

  $("settle-total-label").textContent = formatWon(total);
  $("btn-copy-settle").hidden = state.settleExpenses.length === 0;
  $("settle-expense-count").textContent = `${state.settleExpenses.length}건`;
  $("settle-transfer-count").textContent =
    transfers.length > 0 ? `${paidCount} / ${transfers.length} 완료` : "0건";
  $("settle-complete-banner").hidden = !allCompleted;
  $("settle-complete-desc").textContent = "정산이 완료된 약속입니다.";

  const completeBtn = $("btn-toggle-settle-complete");
  completeBtn.hidden = false;
  completeBtn.textContent = allCompleted ? "완료 취소" : "정산 완료";

  // 1. Transfers
  const transEl = $("settle-transfers-list");
  if (state.settleExpenses.length === 0) {
    transEl.innerHTML = `<div class="empty-state">지출 항목을 추가하면 자동으로 송금 금액을 계산해 드려요.</div>`;
  } else if (transfers.length === 0) {
    transEl.innerHTML = `<div class="empty-state">모든 정산 금액이 딱 맞아서 송금할 내역이 없어요!</div>`;
  } else {
    transEl.innerHTML = "";
    for (const tr of transfers) {
      const fromM = getMemberById(tr.from_user_id);
      const toM = getMemberById(tr.to_user_id);
      const fromName = fromM ? fromM.display_name : `멤버#${tr.from_user_id}`;
      const toName = toM ? toM.display_name : `멤버#${tr.to_user_id}`;
      const isPaid = paidSet.has(`${tr.from_user_id}-${tr.to_user_id}`);
      const canToggle = Boolean(state.user && tr.from_user_id === state.user.id);

      const actionHtml = canToggle
        ? `<button type="button" class="chip-btn ${isPaid ? "is-free-active" : ""}" data-toggle-paid>
             ${isPaid ? "송금 완료" : "보냈어요 체크"}
           </button>`
        : `<span class="badge ${isPaid ? "badge--confirmed" : "badge--cat"}">${isPaid ? "완료" : "대기 중"}</span>`;

      const row = document.createElement("div");
      row.className = `transfer-row ${isPaid ? "is-paid" : ""}`;
      row.innerHTML = `
        <div class="transfer-row__main">
          <div class="transfer-row__people">
            <span class="person-dot" style="background:${escapeHtml(fromM ? fromM.color : "#888")}"></span>
            <span>${escapeHtml(fromName)}</span>
            <span class="muted">→</span>
            <span class="person-dot" style="background:${escapeHtml(toM ? toM.color : "#888")}"></span>
            <span>${escapeHtml(toName)}</span>
          </div>
          <span class="transfer-row__amount mono">${formatWon(tr.amount)}</span>
        </div>
        ${actionHtml}
      `;
      const toggleBtn = row.querySelector("[data-toggle-paid]");
      if (toggleBtn) {
        toggleBtn.addEventListener("click", async () => {
          try {
            const res = await api("/api/expenses/toggle-paid", {
              method: "POST",
              body: {
                event_id: state.settleEventId,
                from_user_id: tr.from_user_id,
                to_user_id: tr.to_user_id,
              },
            });
            await loadWorkspaceData();
            await loadSettleView();
            if (res.paid) {
              showToast("송금 완료로 체크했습니다.");
            }
          } catch (err) {
            showToast(err.message);
          }
        });
      }
      transEl.appendChild(row);
    }
  }

  // 2. Per-person shares
  const sharesEl = $("settle-shares-list");
  if (shares.length === 0) {
    sharesEl.innerHTML = `<span class="muted t-small">항목을 추가하면 개인별 부담액이 표시됩니다.</span>`;
  } else {
    sharesEl.innerHTML = shares
      .map((s) => {
        const m = getMemberById(s.user_id);
        const name = m ? m.display_name : `멤버#${s.user_id}`;
        const color = m ? m.color : "#888";
        return `<span class="person-pill"><span class="person-dot" style="background:${escapeHtml(color)}"></span>${escapeHtml(name)} <strong class="mono">${formatWon(s.owed)}</strong></span>`;
      })
      .join("");
  }

  // 3. Itemized Expenses
  const expEl = $("settle-expenses-list");
  if (state.settleExpenses.length === 0) {
    expEl.innerHTML = `<div class="empty-state">아직 등록된 지출 항목이 없어요.<br>술 먹은 사람·안 먹은 사람 따로 체크해서 올려보세요!</div>`;
    return;
  }

  expEl.innerHTML = "";
  for (const ex of state.settleExpenses) {
    const canDel = ex.created_by === state.user.id || ex.paid_by === state.user.id || isEffectiveHost();
    const splitCnt = Math.max(1, ex.split_user_ids.length);
    const perPerson = Math.round(ex.amount / splitCnt);
    const splitPills = ex.split_user_ids
      .map((uid) => {
        const m = getMemberById(uid);
        if (!m) return "";
        return `<span class="poll-voter-chip"><span class="person-dot" style="background:${escapeHtml(m.color)}"></span>${escapeHtml(m.display_name)}</span>`;
      })
      .join("");

    const card = document.createElement("article");
    card.className = "expense-card";
    card.innerHTML = `
      <div class="expense-card__head">
        <span class="expense-card__title">${escapeHtml(ex.title)}</span>
        <span class="expense-card__amount mono">${formatWon(ex.amount)}</span>
      </div>
      <div class="expense-card__meta">
        <span>결제: <strong>${escapeHtml(ex.payer_name)}</strong> · ${splitCnt}명 (1인 ${formatWon(perPerson)})</span>
        ${canDel ? `<button type="button" class="comment-del-btn" data-del-exp="${ex.id}">삭제</button>` : ""}
      </div>
      <div class="expense-card__splits">${splitPills}</div>
    `;
    const delBtn = card.querySelector("[data-del-exp]");
    if (delBtn) {
      delBtn.addEventListener("click", async () => {
        if (!confirm(`'${ex.title}' 항목을 삭제할까요?`)) return;
        try {
          await api(`/api/expenses/${ex.id}`, { method: "DELETE" });
          showToast("지출 항목을 삭제했습니다.");
          await loadWorkspaceData();
          await loadSettleView();
        } catch (err) {
          showToast(err.message);
        }
      });
    }
    expEl.appendChild(card);
  }
}

function buildSettleShareText() {
  const ev = state.allEvents.find((e) => e.id === state.settleEventId);
  const { total, shares, transfers } = computeSettlement(state.settleExpenses);
  const groupName = (state.group && state.group.group_name) || "여행팟";
  const title = ev ? ev.title : "정산";
  const lines = [`[${groupName} 정산] ${title} (총 ${formatWon(total)})`];

  lines.push("");
  for (const ex of state.settleExpenses) {
    const cnt = Math.max(1, ex.split_user_ids.length);
    const names = ex.split_user_ids.map((uid) => getMemberById(uid)?.display_name).filter(Boolean).join(", ");
    lines.push(`• ${ex.title} ${formatWon(ex.amount)} (결제: ${ex.payer_name} / ${cnt}명: ${names})`);
  }

  if (transfers.length > 0) {
    lines.push("");
    lines.push("💸 송금 정산");
    for (const tr of transfers) {
      const fromName = getMemberById(tr.from_user_id)?.display_name || "멤버";
      const toName = getMemberById(tr.to_user_id)?.display_name || "멤버";
      lines.push(`- ${fromName} → ${toName}: ${formatWon(tr.amount)}`);
    }
  }

  if (shares.length > 0) {
    lines.push("");
    const shareText = shares
      .map((s) => `${getMemberById(s.user_id)?.display_name || "멤버"} ${formatWon(s.owed)}`)
      .join(" · ");
    lines.push(`🧾 개인별 부담: ${shareText}`);
  }

  return lines.join("\n");
}

function updateExpensePerPersonHint() {
  const rawAmt = $("exp-amount").value.replace(/[^\d]/g, "");
  const amt = Number(rawAmt) || 0;
  const checked = document.querySelectorAll("#exp-split-list .split-toggle-pill.is-checked").length;
  const hint = $("exp-per-person-hint");
  if (checked === 0) {
    hint.textContent = "나눌 사람을 1명 이상 선택해 주세요.";
  } else if (amt > 0) {
    hint.textContent = `${checked}명 선택 · 1인당 약 ${formatWon(Math.round(amt / checked))}`;
  } else {
    hint.textContent = `${checked}명 선택됨`;
  }
}

function setExpenseSplitSelection(mode) {
  const eid = Number($("exp-event-id").value);
  const ev = state.allEvents.find((e) => e.id === eid);
  const goingIds = new Set((ev?.rsvps || []).filter((r) => r.status === "going").map((r) => r.user_id));

  document.querySelectorAll("#exp-split-list .split-toggle-pill").forEach((btn) => {
    const uid = Number(btn.dataset.uid);
    if (mode === "all") btn.classList.add("is-checked");
    else if (mode === "none") btn.classList.remove("is-checked");
    else if (mode === "going") {
      btn.classList.toggle("is-checked", goingIds.size > 0 ? goingIds.has(uid) : true);
    }
  });
  updateExpensePerPersonHint();
}

function openExpenseDrawer(presetEventId = null) {
  if (!state.allEvents || state.allEvents.length === 0) {
    showToast("먼저 약속을 만들어 주세요.");
    return;
  }
  $("expense-form").reset();
  $("expense-form-status").textContent = "";
  $("expense-form-status").className = "form__status";

  const sortedEvents = getSortedEvents();
  const targetEid = presetEventId || state.settleEventId || sortedEvents[0].id;
  $("exp-event-id").innerHTML = sortedEvents
    .map((ev) => {
      const doneTag = ev.is_completed ? "[완료] " : "";
      return `<option value="${ev.id}">${doneTag}${escapeHtml(ev.event_date.slice(5))} · ${escapeHtml(ev.title)}</option>`;
    })
    .join("");
  $("exp-event-id").value = String(targetEid);

  $("exp-paid-by").innerHTML = state.members
    .map((m) => `<option value="${m.id}">${escapeHtml(m.display_name)}</option>`)
    .join("");
  if (state.user) $("exp-paid-by").value = String(state.user.id);

  const splitWrap = $("exp-split-list");
  splitWrap.innerHTML = "";
  for (const m of state.members) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "split-toggle-pill is-checked";
    btn.dataset.uid = String(m.id);
    btn.innerHTML = `<span class="person-dot" style="background:${escapeHtml(m.color)}"></span>${escapeHtml(m.display_name)}`;
    btn.addEventListener("click", () => {
      btn.classList.toggle("is-checked");
      updateExpensePerPersonHint();
    });
    splitWrap.appendChild(btn);
  }

  setExpenseSplitSelection("going");
  $("expense-drawer-backdrop").hidden = false;
  $("exp-title").focus();
}

function closeExpenseDrawer() {
  $("expense-drawer-backdrop").hidden = true;
}

// ------------------------------------------------------------------ PHOTOS & EVENT FOLDERS
async function loadPhotosView() {
  try {
    let url = "/api/photos";
    if (state.activeFolder === "none") {
      url = "/api/photos?event_id=none";
    } else if (typeof state.activeFolder === "number") {
      url = `/api/photos?event_id=${state.activeFolder}`;
    }
    const res = await api(url);
    state.photos = res.photos || [];
    state.photoFolders = res.folders || [];
    state.unassignedPhotos = res.unassigned || { photo_count: 0, cover_url: "" };
    renderPhotos();
  } catch (err) {
    showToast(err.message);
  }
}

function populatePhotoFolderSelect(selectEl, selectedValue = "") {
  const events = getSortedEvents();
  const opts = [`<option value="">기타 (미분류)</option>`];
  for (const ev of events) {
    const doneTag = ev.is_completed ? "[완료] " : "";
    const label = `${doneTag}${ev.event_date.slice(5)} · ${ev.title}`;
    const sel = String(selectedValue) === String(ev.id) ? " selected" : "";
    opts.push(`<option value="${ev.id}"${sel}>${escapeHtml(label)}</option>`);
  }
  selectEl.innerHTML = opts.join("");
  selectEl.value = selectedValue ? String(selectedValue) : "";
}

function renderPhotos() {
  const modeBar = $("photos-mode-bar");
  const folderBar = $("photos-folder-bar");
  const foldersGrid = $("photo-folders-grid");
  const photosGrid = $("photo-grid");

  $("btn-photos-folders").classList.toggle("is-active", state.photoMode === "folders");
  $("btn-photos-all").classList.toggle("is-active", state.photoMode === "all");

  // Case 1: Drilled into a specific event folder or "none" (기타)
  if (state.activeFolder !== null) {
    modeBar.hidden = true;
    folderBar.hidden = false;
    foldersGrid.hidden = true;
    photosGrid.hidden = false;

    if (state.activeFolder === "none") {
      $("active-folder-title").textContent = "기타";
      $("active-folder-date").textContent = `${state.photos.length}장`;
      $("btn-folder-go-event").hidden = true;
    } else {
      const folder = state.photoFolders.find((f) => f.id === state.activeFolder);
      $("active-folder-title").textContent = folder ? folder.title : "약속 폴더";
      $("active-folder-date").textContent = folder ? `${folder.event_date} · ${state.photos.length}장` : `${state.photos.length}장`;
      $("btn-folder-go-event").hidden = !folder;
    }

    $("photos-count-label").textContent = `${state.photos.length}장`;
    renderPhotoTiles(photosGrid, state.photos);
    return;
  }

  // Case 2: Top-level Folder List
  modeBar.hidden = false;
  folderBar.hidden = true;

  const totalCount =
    state.photoFolders.reduce((sum, f) => sum + (f.photo_count || 0), 0) +
    (state.unassignedPhotos.photo_count || 0);
  $("photos-count-label").textContent = `${totalCount}장`;

  if (state.photoMode === "folders") {
    foldersGrid.hidden = false;
    photosGrid.hidden = true;
    renderFolderCards(foldersGrid);
  } else {
    foldersGrid.hidden = true;
    photosGrid.hidden = false;
    renderPhotoTiles(photosGrid, state.photos);
  }
}

function renderFolderCards(container) {
  const orderMap = new Map(getSortedEvents().map((ev, idx) => [ev.id, idx]));
  const folders = [...(state.photoFolders || [])].sort(
    (a, b) => (orderMap.get(a.id) ?? 9999) - (orderMap.get(b.id) ?? 9999)
  );
  const unassigned = state.unassignedPhotos || { photo_count: 0, cover_url: "" };

  if (folders.length === 0 && unassigned.photo_count === 0) {
    container.innerHTML = `<div class="empty-state">약속을 만들면 사진 폴더가 자동으로 생겨요.</div>`;
    return;
  }

  container.innerHTML = "";
  const folderIconSvg = `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/></svg>`;

  for (const f of folders) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "folder-card";
    const coverHtml = f.cover_url
      ? `<img src="${escapeHtml(f.cover_url)}" alt="${escapeHtml(f.title)}" loading="lazy">`
      : folderIconSvg;
    const folderDateLabel =
      f.end_date && f.end_date > f.event_date
        ? `${f.event_date.slice(5)}~${f.end_date.slice(5)}`
        : f.event_date.slice(5);
    card.innerHTML = `
      <div class="folder-card__cover">${coverHtml}</div>
      <div class="folder-card__body">
        <span class="folder-card__title">${escapeHtml(f.title)}</span>
        <span class="folder-card__meta">
          <span class="mono">${escapeHtml(folderDateLabel)}</span>
          <span class="mono">${f.photo_count}장</span>
        </span>
      </div>
    `;
    card.addEventListener("click", () => {
      state.activeFolder = f.id;
      loadPhotosView();
    });
    container.appendChild(card);
  }

  if (unassigned.photo_count > 0 || folders.length === 0) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "folder-card";
    const coverHtml = unassigned.cover_url
      ? `<img src="${escapeHtml(unassigned.cover_url)}" alt="기타" loading="lazy">`
      : folderIconSvg;
    card.innerHTML = `
      <div class="folder-card__cover">${coverHtml}</div>
      <div class="folder-card__body">
        <span class="folder-card__title">기타</span>
        <span class="folder-card__meta">
          <span>미분류</span>
          <span class="mono">${unassigned.photo_count}장</span>
        </span>
      </div>
    `;
    card.addEventListener("click", () => {
      state.activeFolder = "none";
      loadPhotosView();
    });
    container.appendChild(card);
  }
}

function renderPhotoTiles(grid, list) {
  if (list.length === 0) {
    grid.innerHTML = `<div class="empty-state">올라온 사진이 없어요.</div>`;
    return;
  }

  grid.innerHTML = "";
  for (const p of list) {
    const tile = document.createElement("div");
    tile.className = "photo-tile";
    tile.innerHTML = `
      <button type="button" class="photo-tile__open" aria-label="사진 크게 보기">
        <img src="${escapeHtml(p.url)}" alt="${escapeHtml(p.caption || p.original_name)}" class="photo-tile__img" loading="lazy">
      </button>
      <a href="${escapeHtml(p.download_url)}" download="${escapeHtml(p.original_name)}" class="photo-tile__dl" aria-label="원본 다운로드" title="다운로드">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M8 2.5v7.5M5 7.5 8 10.5 11 7.5M3 13h10"/>
        </svg>
      </a>
    `;
    tile.querySelector(".photo-tile__open").addEventListener("click", () => openPhotoLightbox(p));
    grid.appendChild(tile);
  }
}

function openPhotoUploadDrawer(presetEventId = null) {
  $("photo-upload-form").reset();
  $("upload-previews").innerHTML = "";
  $("upload-previews").hidden = true;
  $("upload-zone-title").textContent = "사진 선택 (여러 장 가능)";
  $("photo-upload-status").textContent = "";
  $("photo-upload-status").className = "form__status";

  const targetEid =
    presetEventId !== null
      ? presetEventId
      : typeof state.activeFolder === "number"
        ? state.activeFolder
        : "";
  populatePhotoFolderSelect($("photo-event-id"), targetEid);
  if (targetEid) {
    const ev = state.allEvents.find((e) => String(e.id) === String(targetEid));
    setDateInputValue($("photo-date"), ev && ev.event_date ? ev.event_date : "");
  } else {
    setDateInputValue($("photo-date"), "");
  }
  $("photo-drawer-backdrop").hidden = false;
}

function closePhotoUploadDrawer() {
  $("photo-drawer-backdrop").hidden = true;
}

function openPhotoLightbox(photo) {
  state.lightboxPhotoId = photo.id;
  $("lb-img").src = photo.url;
  $("lb-img").alt = photo.caption || photo.original_name;
  $("lb-uploader-dot").style.background = photo.uploader_color || "#ff5b14";
  $("lb-uploader-name").textContent = photo.uploader_name;
  $("lb-date").textContent = photo.taken_date || photo.created_at.slice(0, 10);

  const capEl = $("lb-caption");
  if (photo.caption) {
    capEl.hidden = false;
    capEl.textContent = photo.caption;
  } else {
    capEl.hidden = true;
  }

  const dl = $("lb-download");
  dl.href = photo.download_url;
  dl.setAttribute("download", photo.original_name);

  const canManage = photo.uploaded_by === state.user.id || isEffectiveHost();
  $("lb-delete").hidden = !canManage;

  const folderWrap = $("lb-folder-wrap");
  if (canManage && state.allEvents.length > 0) {
    folderWrap.hidden = false;
    populatePhotoFolderSelect($("lb-folder-select"), photo.event_id || "");
  } else {
    folderWrap.hidden = true;
  }

  $("photo-lightbox").hidden = false;
}

function closePhotoLightbox() {
  $("photo-lightbox").hidden = true;
  $("lb-img").src = "";
  state.lightboxPhotoId = null;
}

// ------------------------------------------------------------------ MEMBERS & ADMIN
async function loadMembersView() {
  const isHost = isEffectiveHost();
  $("host-preview-panel").hidden = !isHost;
  $("host-settings-panel").hidden = !isHost;
  $("host-naver-panel").hidden = !isHost;
  $("host-invites-col").hidden = !isHost;
  $("member-only-info").hidden = isHost;

  if (isHost) {
    try {
      const ov = await api("/api/admin/overview");
      state.adminOverview = ov;
      renderAdminMembers(ov.members, ov.settings);
      renderAdminInvites(ov.invites);
      fillSettingsForm(ov.settings);
      updateNaverApiPanel(ov.place_api);
    } catch (err) {
      showToast(err.message);
    }
  } else {
    $("pending-panel").hidden = true;
    $("members-capacity-text").textContent = `${state.members.length} / ${state.group.max_members}명`;
    $("active-members-count").textContent = `${state.members.length}명`;
    renderMemberList($("active-members-list"), state.members, false);
  }
}

function renderAdminMembers(allMembers, settings) {
  const pending = allMembers.filter((m) => m.status === "pending");
  const active = allMembers.filter((m) => m.status === "active");

  $("members-capacity-text").textContent = `${active.length} / ${settings.max_members}명`;
  $("active-members-count").textContent = `${active.length}명`;

  const pendingBadge = $("nav-pending-badge");
  if (pending.length > 0) {
    $("pending-panel").hidden = false;
    $("pending-count-label").textContent = String(pending.length);
    pendingBadge.hidden = false;
    pendingBadge.textContent = String(pending.length);
    renderPendingList($("pending-members-list"), pending);
  } else {
    $("pending-panel").hidden = true;
    pendingBadge.hidden = true;
  }

  renderMemberList($("active-members-list"), active, true);
}

function renderPendingList(ul, pending) {
  ul.innerHTML = "";
  for (const m of pending) {
    const li = document.createElement("li");
    li.className = "member-row";
    li.innerHTML = `
      <div class="member-row__info">
        <span class="avatar-circle" style="background:${escapeHtml(m.color)}">${escapeHtml(m.display_name.slice(0, 1))}</span>
        <div class="member-row__meta">
          <span class="member-row__name">${escapeHtml(m.display_name)} <span class="muted mono t-label">@${escapeHtml(m.username)}</span></span>
          <span class="member-row__sub">초대 코드 <span class="mono">${escapeHtml(m.invite_code_used || "-")}</span>로 신청</span>
        </div>
      </div>
      <div class="member-row__actions">
        <button type="button" class="btn btn--primary btn--sm" data-approve>승인</button>
        <button type="button" class="btn btn--danger btn--sm" data-reject>거절</button>
      </div>
    `;
    li.querySelector("[data-approve]").addEventListener("click", async () => {
      await api(`/api/admin/members/${m.id}/approve`, { method: "POST" });
      showToast(`${m.display_name}님의 가입을 승인했습니다.`);
      await refreshBootstrapAndAdmin();
    });
    li.querySelector("[data-reject]").addEventListener("click", async () => {
      if (!confirm(`${m.display_name}님의 가입 신청을 거절할까요?`)) return;
      await api(`/api/admin/members/${m.id}/remove`, { method: "POST" });
      showToast("가입 신청을 거절했습니다.");
      await refreshBootstrapAndAdmin();
    });
    ul.appendChild(li);
  }
}

function renderMemberList(ul, members, isHost) {
  ul.innerHTML = "";
  for (const m of members) {
    const li = document.createElement("li");
    li.className = "member-row";
    const roleTag = m.role === "host" ? `<span class="badge badge--confirmed">방장</span>` : "";
    const meTag = m.id === state.user.id ? `<span class="badge badge--cat">나</span>` : "";
    const invitedText = m.invited_by_name ? `${m.invited_by_name} 초대` : "개설자";
    const removeBtn =
      isHost && m.id !== state.user.id
        ? `<button type="button" class="btn btn--danger btn--sm" data-remove>내보내기</button>`
        : "";

    li.innerHTML = `
      <div class="member-row__info">
        <span class="avatar-circle" style="background:${escapeHtml(m.color)}">${escapeHtml(m.display_name.slice(0, 1))}</span>
        <div class="member-row__meta">
          <span class="member-row__name">${escapeHtml(m.display_name)} ${roleTag} ${meTag}</span>
          <span class="member-row__sub"><span class="mono">@${escapeHtml(m.username)}</span> · ${escapeHtml(invitedText)}</span>
        </div>
      </div>
      <div class="member-row__actions">${removeBtn}</div>
    `;

    const rm = li.querySelector("[data-remove]");
    if (rm) {
      rm.addEventListener("click", async () => {
        if (!confirm(`${m.display_name}님을 모임에서 내보낼까요?`)) return;
        await api(`/api/admin/members/${m.id}/remove`, { method: "POST" });
        showToast(`${m.display_name}님을 내보냈습니다.`);
        await refreshBootstrapAndAdmin();
      });
    }
    ul.appendChild(li);
  }
}

function renderAdminInvites(invites) {
  $("invites-count-label").textContent = `${invites.length}개`;
  const ul = $("invites-list");
  if (invites.length === 0) {
    ul.innerHTML = `<li class="empty-state">발급된 초대 코드가 없습니다.</li>`;
    return;
  }

  ul.innerHTML = "";
  const nowIso = new Date().toISOString();

  for (const inv of invites) {
    const isExpired = inv.expires_at && inv.expires_at < nowIso;
    const isUsedUp = inv.uses_count >= inv.max_uses;
    const isActive = !inv.revoked && !isExpired && !isUsedUp;

    let stateLabel = `<span class="badge badge--confirmed">사용 가능</span>`;
    if (inv.revoked) stateLabel = `<span class="badge badge--cat">회수됨</span>`;
    else if (isUsedUp) stateLabel = `<span class="badge badge--cat">사용 완료</span>`;
    else if (isExpired) stateLabel = `<span class="badge badge--tentative">만료됨</span>`;

    const inviteUrl = `${window.location.origin}/?invite=${encodeURIComponent(inv.code)}`;

    const li = document.createElement("li");
    li.className = isActive ? "invite-row" : "invite-row is-inactive";
    li.innerHTML = `
      <div class="invite-row__top">
        <div>
          <span class="invite-code-tag">${escapeHtml(inv.code)}</span>
          <span style="margin-left:8px;font-weight:500">${escapeHtml(inv.label)}</span>
        </div>
        ${stateLabel}
      </div>
      <div class="invite-row__meta">
        <span class="mono">사용 ${inv.uses_count} / ${inv.max_uses}회</span>
        <span class="mono">만료: ${escapeHtml(formatIsoDayOnly(inv.expires_at))}</span>
      </div>
      ${
        isActive
          ? `<div class="invite-row__actions">
               <button type="button" class="btn btn--secondary btn--sm" data-copy-link>초대 링크 복사</button>
               <button type="button" class="btn btn--secondary btn--sm" data-copy-code>코드만 복사</button>
               <button type="button" class="btn btn--danger btn--sm" data-revoke>회수</button>
             </div>`
          : ""
      }
    `;

    const copyLinkBtn = li.querySelector("[data-copy-link]");
    if (copyLinkBtn) {
      copyLinkBtn.addEventListener("click", () =>
        copyText(inviteUrl, `초대 링크를 복사했습니다: ${inv.code}`)
      );
    }
    const copyCodeBtn = li.querySelector("[data-copy-code]");
    if (copyCodeBtn) {
      copyCodeBtn.addEventListener("click", () =>
        copyText(inv.code, `초대 코드 ${inv.code}를 복사했습니다.`)
      );
    }
    const revokeBtn = li.querySelector("[data-revoke]");
    if (revokeBtn) {
      revokeBtn.addEventListener("click", async () => {
        if (!confirm(`초대 코드 ${inv.code}를 즉시 회수할까요?`)) return;
        await api(`/api/admin/invites/${inv.id}/revoke`, { method: "POST" });
        showToast(`초대 코드 ${inv.code}를 회수했습니다.`);
        await loadMembersView();
      });
    }

    ul.appendChild(li);
  }
}

function fillSettingsForm(settings) {
  $("set-group-name").value = settings.group_name;
  $("set-max-members").value = settings.max_members;
  $("set-require-approval").checked = Boolean(settings.require_approval);
  $("set-secret-enabled").checked = Boolean(settings.secret_enabled);
  $("set-secret-question").value = settings.secret_question || "";
  $("set-secret-answer").value = "";
  $("secret-fields").hidden = !settings.secret_enabled;
}

function updateNaverApiPanel(info) {
  const badge = $("naver-api-badge");
  if (!badge) return;
  if (info && info.configured) {
    badge.className = "badge badge--confirmed";
    badge.textContent = "연동됨";
    $("kakao-rest-key").placeholder = `연동 중 (${info.key_preview || "설정됨"}) · 변경 시 입력`;
  } else {
    badge.className = "badge badge--cat";
    badge.textContent = "미연동";
    $("kakao-rest-key").placeholder = "REST API 키 붙여넣기";
  }
}

async function refreshBootstrapAndAdmin() {
  const data = await api("/api/bootstrap");
  state.group = data.group;
  state.user = data.user;
  showAppShell();
  await loadWorkspaceData();
  await loadMembersView();
}

// ------------------------------------------------------------------ EVENT DRAWER
function openEventDrawer(editEvent = null) {
  clearFieldErrors("ev", ["title", "event_date", "start_time", "end_time"]);
  $("event-form-status").textContent = "";
  $("event-form-status").className = "form__status";
  hideLocationSuggest();

  if (editEvent) {
    $("drawer-title").textContent = "약속 수정하기";
    $("ev-id").value = String(editEvent.id);
    $("ev-title").value = editEvent.title;
    setDateInputValue($("ev-date"), editEvent.event_date);
    setTimeInputValue($("ev-start"), editEvent.start_time || "");
    setTimeInputValue($("ev-end"), editEvent.end_time || "");
    $("ev-location").value = editEvent.location || "";
    setEventMappedPlace(editEvent.location || "", editEvent.location_address || "", editEvent.location_url || "");
    $("ev-notes").value = editEvent.notes || "";
  } else {
    $("drawer-title").textContent = "새 약속 잡기";
    $("event-form").reset();
    $("ev-id").value = "";
    setDateInputValue($("ev-date"), state.selectedDate || toIsoDate(new Date()));
    setTimeInputValue($("ev-start"), "");
    setTimeInputValue($("ev-end"), "");
    setEventMappedPlace("", "", "");
  }

  $("event-drawer-backdrop").hidden = false;
  $("ev-title").focus();
}

function closeEventDrawer() {
  hideLocationSuggest();
  $("event-drawer-backdrop").hidden = true;
}

async function submitRsvp(eventId, status) {
  try {
    await api(`/api/events/${eventId}/rsvp`, {
      method: "POST",
      body: { status },
    });
    const labels = { going: "참석", maybe: "미정", declined: "불참" };
    showToast(`참석 여부를 '${labels[status]}'으로 저장했습니다.`);
    await loadWorkspaceData();
  } catch (err) {
    showToast(err.message);
  }
}

// ------------------------------------------------------------------ BINDINGS
function bindWorkspaceEvents() {
  // Navigation tabs
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });
  $("nav-brand-link").addEventListener("click", (e) => {
    e.preventDefault();
    switchView("calendar");
  });

  // Host Guest-View Preview controls
  $("btn-preview-member").addEventListener("click", () => enterPreviewMode("member"));
  $("btn-preview-guest").addEventListener("click", () => enterPreviewMode("guest"));
  $("btn-exit-preview").addEventListener("click", exitPreviewMode);

  // Logout
  $("btn-logout").addEventListener("click", async () => {
    state.previewMode = null;
    updatePreviewBanner();
    await api("/api/auth/logout", { method: "POST" });
    state.user = null;
    state.selectedEventId = null;
    showToast("로그아웃되었습니다.");
    await bootstrap();
  });

  // New Event buttons
  $("btn-new-event").addEventListener("click", () => openEventDrawer(null));
  $("btn-new-event-2").addEventListener("click", () => openEventDrawer(null));
  $("btn-add-on-day").addEventListener("click", () => openEventDrawer(null));

  // Calendar Month nav
  $("btn-prev-month").addEventListener("click", async () => {
    state.month -= 1;
    if (state.month < 0) {
      state.month = 11;
      state.year -= 1;
    }
    await loadWorkspaceData();
  });
  $("btn-next-month").addEventListener("click", async () => {
    state.month += 1;
    if (state.month > 11) {
      state.month = 0;
      state.year += 1;
    }
    await loadWorkspaceData();
  });
  $("btn-today").addEventListener("click", async () => {
    const now = new Date();
    state.year = now.getFullYear();
    state.month = now.getMonth();
    state.selectedDate = toIsoDate(now);
    state.selectedEventId = null;
    await loadWorkspaceData();
  });

  // Filters (scoped to calendar filter bar only)
  document.querySelectorAll("#view-calendar .filter-pill[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filter = btn.dataset.filter;
      document.querySelectorAll("#view-calendar .filter-pill[data-filter]").forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      renderCalendar();
    });
  });

  // Inspector Event Detail actions
  $("btn-back-to-day").addEventListener("click", () => {
    state.selectedEventId = null;
    renderInspector();
  });

  document.querySelectorAll(".rsvp-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!state.selectedEventId) return;
      await submitRsvp(state.selectedEventId, btn.dataset.rsvp);
    });
  });

  $("btn-copy-event-summary").addEventListener("click", () => {
    const ev =
      state.events.find((e) => e.id === state.selectedEventId) ||
      state.allEvents.find((e) => e.id === state.selectedEventId);
    if (!ev) return;
    copyText(buildEventShareText(ev), "카톡 공유용 약속 요약을 복사했습니다.");
  });

  $("btn-edit-event").addEventListener("click", () => {
    const ev =
      state.events.find((e) => e.id === state.selectedEventId) ||
      state.allEvents.find((e) => e.id === state.selectedEventId);
    if (ev) openEventDrawer(ev);
  });

  $("btn-delete-event").addEventListener("click", async () => {
    if (!state.selectedEventId) return;
    if (!confirm("이 약속을 삭제할까요?")) return;
    try {
      await api(`/api/events/${state.selectedEventId}`, { method: "DELETE" });
      state.selectedEventId = null;
      showToast("약속을 삭제했습니다.");
      await loadWorkspaceData();
    } catch (err) {
      showToast(err.message);
    }
  });

  $("comment-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.selectedEventId) return;
    const input = $("comment-input");
    const body = input.value.trim();
    if (!body) return;
    try {
      await api(`/api/events/${state.selectedEventId}/comments`, {
        method: "POST",
        body: { body },
      });
      input.value = "";
      await loadWorkspaceData();
    } catch (err) {
      showToast(err.message);
    }
  });

  // Event Drawer close & submit
  $("btn-close-drawer").addEventListener("click", closeEventDrawer);
  $("btn-cancel-drawer").addEventListener("click", closeEventDrawer);
  $("event-drawer-backdrop").addEventListener("click", (e) => {
    if (e.target === $("event-drawer-backdrop")) closeEventDrawer();
  });

  // Kakao & Naver Map Location Search inside Event Drawer
  $("ev-location").addEventListener("input", (e) => {
    setEventMappedPlace("", "", "");
    scheduleLocationSuggest(e.target.value);
  });
  $("ev-location").addEventListener("focus", (e) => {
    if (e.target.value.trim() && !$("ev-location-url").value) {
      scheduleLocationSuggest(e.target.value);
    }
  });
  $("btn-ev-kakao-map").addEventListener("click", () => {
    openKakaoMapQuery($("ev-location").value, $("ev-location-url").value, $("ev-location-address").value);
  });
  $("btn-ev-naver-map").addEventListener("click", () => {
    openNaverMapQuery($("ev-location").value, $("ev-location-url").value, $("ev-location-address").value);
  });
  $("btn-clear-mapped-place").addEventListener("click", () => {
    setEventMappedPlace("", "", "");
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!$("time-dial-backdrop").hidden) {
        closeTimeDial();
        return;
      }
      if (!$("date-dial-backdrop").hidden) {
        closeDateDial();
        return;
      }
      if (!$("event-drawer-backdrop").hidden) closeEventDrawer();
      if (!$("expense-drawer-backdrop").hidden) closeExpenseDrawer();
      if (!$("photo-drawer-backdrop").hidden) closePhotoUploadDrawer();
      if (!$("photo-lightbox").hidden) closePhotoLightbox();
    }
  });

  // Event Detail -> Settlement linkage
  $("btn-detail-open-settle").addEventListener("click", () => {
    if (!state.selectedEventId) return;
    state.settleEventId = state.selectedEventId;
    switchView("settle");
  });

  // Settlement View & Expense Drawer
  $("settle-event-select").addEventListener("change", (e) => {
    state.settleEventId = Number(e.target.value);
    loadSettleView();
  });

  $("btn-settle-go-event").addEventListener("click", async () => {
    if (!state.settleEventId) return;
    const ev = state.allEvents.find((e) => e.id === state.settleEventId);
    if (!ev) return;
    const [y, m] = ev.event_date.split("-").map(Number);
    state.year = y;
    state.month = m - 1;
    state.selectedDate = ev.event_date;
    state.selectedEventId = ev.id;
    switchView("calendar");
    await loadWorkspaceData();
  });

  $("btn-toggle-settle-complete").addEventListener("click", async () => {
    if (!state.settleEventId) return;
    const msg = state.settleManualCompleted
      ? "이 약속의 정산 완료를 취소할까요?"
      : "이 약속을 정산 완료(약속 완료)로 처리할까요?";
    if (!confirm(msg)) return;
    try {
      const res = await api("/api/expenses/toggle-complete", {
        method: "POST",
        body: { event_id: state.settleEventId },
      });
      await loadWorkspaceData();
      await loadSettleView();
      showToast(res.manual_completed ? "정산 완료로 처리되어 약속이 완료되었습니다!" : "정산 완료를 취소했습니다.");
    } catch (err) {
      showToast(err.message);
    }
  });

  $("btn-copy-settle").addEventListener("click", () => {
    if (state.settleExpenses.length === 0) return;
    copyText(buildSettleShareText(), "정산 내역을 복사했습니다.");
  });

  $("btn-open-expense").addEventListener("click", () => openExpenseDrawer(state.settleEventId));
  $("btn-close-expense-drawer").addEventListener("click", closeExpenseDrawer);
  $("btn-cancel-expense-drawer").addEventListener("click", closeExpenseDrawer);
  $("expense-drawer-backdrop").addEventListener("click", (e) => {
    if (e.target === $("expense-drawer-backdrop")) closeExpenseDrawer();
  });

  $("exp-event-id").addEventListener("change", () => setExpenseSplitSelection("going"));
  $("exp-amount").addEventListener("input", (e) => {
    const digits = e.target.value.replace(/[^\d]/g, "");
    e.target.value = digits ? Number(digits).toLocaleString("ko-KR") : "";
    updateExpensePerPersonHint();
  });
  $("btn-exp-split-going").addEventListener("click", () => setExpenseSplitSelection("going"));
  $("btn-exp-split-all").addEventListener("click", () => setExpenseSplitSelection("all"));
  $("btn-exp-split-none").addEventListener("click", () => setExpenseSplitSelection("none"));

  $("expense-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const status = $("expense-form-status");
    const eid = Number($("exp-event-id").value);
    const title = $("exp-title").value.trim();
    const amount = Number($("exp-amount").value.replace(/[^\d]/g, ""));
    const paidBy = Number($("exp-paid-by").value);
    const splitUserIds = Array.from(document.querySelectorAll("#exp-split-list .split-toggle-pill.is-checked")).map(
      (b) => Number(b.dataset.uid)
    );

    if (!title || !amount || splitUserIds.length === 0) {
      status.className = "form__status is-error";
      status.textContent = "항목명, 금액, 나눌 사람(1명 이상)을 모두 입력해 주세요.";
      return;
    }

    status.className = "form__status";
    status.textContent = "저장 중...";
    try {
      await api("/api/expenses", {
        method: "POST",
        body: { event_id: eid, title, amount, paid_by: paidBy, split_user_ids: splitUserIds },
      });
      closeExpenseDrawer();
      state.settleEventId = eid;
      showToast("지출 항목을 추가했습니다.");
      await loadWorkspaceData();
      if (state.activeView === "settle") {
        await loadSettleView();
      }
    } catch (err) {
      status.className = "form__status is-error";
      status.textContent = err.message;
    }
  });

  // Event Detail -> Photo Folder linkage
  $("btn-detail-open-folder").addEventListener("click", () => {
    if (!state.selectedEventId) return;
    state.photoMode = "folders";
    state.activeFolder = state.selectedEventId;
    switchView("photos");
  });

  // Photos Mode & Folder Navigation
  $("btn-photos-folders").addEventListener("click", () => {
    state.photoMode = "folders";
    state.activeFolder = null;
    loadPhotosView();
  });

  $("btn-photos-all").addEventListener("click", () => {
    state.photoMode = "all";
    state.activeFolder = null;
    loadPhotosView();
  });

  $("btn-back-to-folders").addEventListener("click", () => {
    state.activeFolder = null;
    state.photoMode = "folders";
    loadPhotosView();
  });

  $("btn-folder-go-event").addEventListener("click", async () => {
    if (typeof state.activeFolder !== "number") return;
    const ev = state.allEvents.find((e) => e.id === state.activeFolder);
    if (!ev) return;
    const [y, m] = ev.event_date.split("-").map(Number);
    state.year = y;
    state.month = m - 1;
    state.selectedDate = ev.event_date;
    state.selectedEventId = ev.id;
    switchView("calendar");
    await loadWorkspaceData();
  });

  // Photo Upload Drawer & Lightbox
  $("btn-open-photo-upload").addEventListener("click", () => openPhotoUploadDrawer());
  $("btn-close-photo-drawer").addEventListener("click", closePhotoUploadDrawer);
  $("btn-cancel-photo-drawer").addEventListener("click", closePhotoUploadDrawer);
  $("photo-drawer-backdrop").addEventListener("click", (e) => {
    if (e.target === $("photo-drawer-backdrop")) closePhotoUploadDrawer();
  });

  $("photo-event-id").addEventListener("change", (e) => {
    const eid = e.target.value;
    if (!eid) return;
    const ev = state.allEvents.find((item) => String(item.id) === String(eid));
    if (ev && ev.event_date && !getDateInputValue($("photo-date"))) {
      setDateInputValue($("photo-date"), ev.event_date);
    }
  });

  $("photo-files-input").addEventListener("change", (e) => {
    const files = Array.from(e.target.files || []);
    const previewWrap = $("upload-previews");
    previewWrap.innerHTML = "";
    if (files.length === 0) {
      previewWrap.hidden = true;
      $("upload-zone-title").textContent = "사진 선택 (여러 장 가능)";
      return;
    }
    $("upload-zone-title").textContent = `${files.length}장 선택됨`;
    previewWrap.hidden = false;
    for (const file of files.slice(0, 8)) {
      const box = document.createElement("div");
      box.className = "upload-preview-thumb";
      const img = document.createElement("img");
      img.alt = file.name;
      img.src = URL.createObjectURL(file);
      img.onload = () => URL.revokeObjectURL(img.src);
      box.appendChild(img);
      previewWrap.appendChild(box);
    }
  });

  $("photo-upload-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const files = Array.from($("photo-files-input").files || []);
    const status = $("photo-upload-status");
    const submitBtn = $("btn-submit-photos");
    if (files.length === 0) {
      status.className = "form__status is-error";
      status.textContent = "올릴 사진을 선택해 주세요.";
      return;
    }

    const caption = $("photo-caption").value.trim();
    const takenDate = getDateInputValue($("photo-date"));
    const eventId = $("photo-event-id").value;
    submitBtn.disabled = true;
    status.className = "form__status";

    try {
      let uploaded = 0;
      for (const file of files) {
        status.textContent = `${uploaded + 1} / ${files.length} 올리는 중...`;
        const qs = new URLSearchParams({
          filename: file.name,
          caption,
          taken_date: takenDate,
          event_id: eventId,
        });
        const res = await fetch(`/api/photos/upload?${qs.toString()}`, {
          method: "POST",
          headers: { "Content-Type": file.type || "application/octet-stream" },
          body: file,
          credentials: "same-origin",
        });
        if (!res.ok) {
          let errData = {};
          try {
            errData = await res.json();
          } catch (_) {}
          throw new Error(errData.error || `업로드 실패 (${res.status})`);
        }
        uploaded += 1;
      }
      closePhotoUploadDrawer();
      showToast(`사진 ${uploaded}장을 올렸습니다.`);
      await loadWorkspaceData();
      if (state.activeView === "photos") {
        await loadPhotosView();
      }
    } catch (err) {
      status.className = "form__status is-error";
      status.textContent = err.message;
    } finally {
      submitBtn.disabled = false;
    }
  });

  $("lb-folder-select").addEventListener("change", async (e) => {
    if (!state.lightboxPhotoId) return;
    const newEid = e.target.value;
    try {
      await api(`/api/photos/${state.lightboxPhotoId}`, {
        method: "PUT",
        body: { event_id: newEid || null },
      });
      showToast("사진 폴더를 이동했습니다.");
      await loadWorkspaceData();
      if (state.activeView === "photos") {
        await loadPhotosView();
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  $("btn-close-lightbox").addEventListener("click", closePhotoLightbox);
  $("photo-lightbox").addEventListener("click", (e) => {
    if (e.target === $("photo-lightbox") || e.target.classList.contains("lightbox__stage")) {
      closePhotoLightbox();
    }
  });
  $("lb-delete").addEventListener("click", async () => {
    if (!state.lightboxPhotoId) return;
    if (!confirm("이 사진을 삭제할까요?")) return;
    try {
      await api(`/api/photos/${state.lightboxPhotoId}`, { method: "DELETE" });
      closePhotoLightbox();
      showToast("사진을 삭제했습니다.");
      await loadWorkspaceData();
      if (state.activeView === "photos") {
        await loadPhotosView();
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  $("event-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const status = $("event-form-status");
    status.textContent = "저장 중...";
    status.className = "form__status";
    clearFieldErrors("ev", ["title", "event_date", "start_time", "end_time"]);

    const editId = $("ev-id").value;
    const payload = {
      title: $("ev-title").value.trim(),
      event_date: getDateInputValue($("ev-date")),
      end_date: "",
      start_time: getTimeInputValue($("ev-start")),
      end_time: getTimeInputValue($("ev-end")),
      location: $("ev-location").value.trim(),
      location_address: $("ev-location-address").value.trim(),
      location_url: $("ev-location-url").value.trim(),
      category: "other",
      status: "confirmed",
      notes: $("ev-notes").value.trim(),
    };

    try {
      let targetEventId = editId ? Number(editId) : null;
      if (editId) {
        await api(`/api/events/${editId}`, { method: "PUT", body: payload });
        showToast("약속을 수정했습니다.");
      } else {
        const res = await api("/api/events", { method: "POST", body: payload });
        targetEventId = res.id;
        showToast("새 약속을 등록했습니다.");
      }

      const [y, m] = payload.event_date.split("-").map(Number);
      state.year = y;
      state.month = m - 1;
      state.selectedDate = payload.event_date;
      state.selectedEventId = targetEventId;

      closeEventDrawer();
      switchView("calendar");
      await loadWorkspaceData();
    } catch (err) {
      status.className = "form__status is-error";
      status.textContent = err.message;
      applyFieldErrors("ev", err.fields);
    }
  });

  // Admin: Secret question toggle
  $("set-secret-enabled").addEventListener("change", (e) => {
    $("secret-fields").hidden = !e.target.checked;
  });

  // Admin: Place Search API credentials (Free Kakao Local -> Naver Map)
  $("naver-api-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const status = $("naver-api-status");
    status.className = "form__status";
    status.textContent = "가게 검색 API 연결 확인 중...";
    const restKey = $("kakao-rest-key").value.trim();
    try {
      await api("/api/admin/place-api", {
        method: "PUT",
        body: { kakao_rest_api_key: restKey },
      });
      $("naver-api-form").reset();
      status.className = "form__status is-ok";
      status.textContent = "연동 완료! 이제 장소에 가게 이름을 치면 실제 가게 목록이 뜹니다.";
      showToast("실제 가게 검색이 연동되었습니다.");
      await loadMembersView();
    } catch (err) {
      status.className = "form__status is-error";
      status.textContent = err.message;
    }
  });

  // Admin: Save settings
  $("settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const status = $("settings-status");
    status.className = "form__status";
    status.textContent = "저장 중...";

    try {
      await api("/api/admin/settings", {
        method: "PUT",
        body: {
          group_name: $("set-group-name").value.trim(),
          max_members: Number($("set-max-members").value),
          require_approval: $("set-require-approval").checked,
          secret_enabled: $("set-secret-enabled").checked,
          secret_question: $("set-secret-question").value.trim(),
          secret_answer: $("set-secret-answer").value.trim(),
        },
      });
      status.className = "form__status is-ok";
      status.textContent = "보안 설정을 저장했습니다.";
      showToast("모임 보안 설정을 저장했습니다.");
      await refreshBootstrapAndAdmin();
    } catch (err) {
      status.className = "form__status is-error";
      status.textContent = err.message;
    }
  });

  // Admin: Create invite code
  $("invite-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const status = $("invite-status");
    status.className = "form__status";
    status.textContent = "발급 중...";

    try {
      const res = await api("/api/admin/invites", {
        method: "POST",
        body: {
          label: $("inv-label").value.trim(),
          max_uses: Number($("inv-max-uses").value),
          expires_days: Number($("inv-expires").value),
          code: $("inv-custom-code").value.trim(),
        },
      });
      $("invite-form").reset();
      status.className = "form__status is-ok";
      status.textContent = `새 초대 코드 ${res.code}가 발급되었습니다.`;
      showToast(`초대 코드 ${res.code} 발급 완료`);
      await loadMembersView();
    } catch (err) {
      status.className = "form__status is-error";
      status.textContent = err.message;
    }
  });
}

// ------------------------------------------------------------------ INIT
bindDateDialEvents();
bindTimeDialEvents();
bindAuthEvents();
bindWorkspaceEvents();
bootstrap();
