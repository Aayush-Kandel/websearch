// build ui elements
function makeNode(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function makeButton(text, className = "") {
  const btn = makeNode("button", className, text);
  btn.type = "button";
  return btn;
}

function makeField(labelText, control) {
  const label = makeNode("label", "field");
  label.append(makeNode("span", "", labelText), control);
  return label;
}

const app = makeNode("main", "app");
const topBar = makeNode("header", "row spread");
topBar.append(makeNode("strong", "", "AskWeb"), makeNode("small", "muted", "1.1.0"));

const micPromptBox = makeNode("section", "card");
micPromptBox.hidden = true;
const grantMicButton = makeButton("Allow microphone", "primary");
const micPromptStatus = makeNode("p", "muted");
micPromptBox.append(
  makeNode("p", "", "Chrome needs a normal tab to prompt for microphone access."),
  (() => {
    const row = makeNode("div", "row");
    row.append(grantMicButton);
    return row;
  })(),
  micPromptStatus
);

const mainView = makeNode("section");
mainView.id = "mainView";

const searchInput = makeNode("textarea");
searchInput.rows = 2;
searchInput.placeholder = "Ask anything or search the web...";

const searchButton = makeButton("Search", "primary");
const micButton = makeButton("Mic");
micButton.title = "Voice search";
micButton.setAttribute("aria-pressed", "false");
const clearButton = makeButton("Clear");
const searchRow = makeNode("div", "row");
searchRow.append(searchButton, micButton, clearButton);

const statusText = makeNode("p", "muted", "Ready.");
statusText.setAttribute("role", "status");
statusText.setAttribute("aria-live", "polite");

const readButton = makeButton("Read page");
const pauseButton = makeButton("Pause");
const resumeButton = makeButton("Resume");
const stopButton = makeButton("Stop");
pauseButton.disabled = true;
resumeButton.disabled = true;
stopButton.disabled = true;
const readerRow = makeNode("div", "row");
readerRow.append(readButton, pauseButton, resumeButton, stopButton);

const readerStatus = makeNode("p", "muted");
readerStatus.setAttribute("role", "status");
readerStatus.setAttribute("aria-live", "polite");

const settingsBox = makeNode("details", "settings");
settingsBox.append(makeNode("summary", "", "Voice settings"));

const voiceSelect = makeNode("select");
const rateValue = makeNode("span", "", "1.0");
const rateLabel = makeNode("label", "field");
const rateTitle = makeNode("span");
rateTitle.append("Speed (", rateValue, "x)");
const rateRange = makeNode("input");
rateRange.type = "range";
rateRange.min = "0.7";
rateRange.max = "1.5";
rateRange.step = "0.05";
rateRange.value = "1";
rateLabel.append(rateTitle, rateRange);

const autoSpeakToggle = makeNode("input");
autoSpeakToggle.type = "checkbox";
const autoSpeakLabel = makeNode("label", "check");
autoSpeakLabel.append(autoSpeakToggle, makeNode("span", "", "Read top results automatically"));

settingsBox.append(makeField("Voice", voiceSelect), rateLabel, autoSpeakLabel);

const resultsContainer = makeNode("section", "results");

mainView.append(
  searchInput,
  searchRow,
  statusText,
  readerRow,
  readerStatus,
  settingsBox,
  resultsContainer
);

app.append(topBar, micPromptBox, mainView);
document.body.append(app);

const SpeechRecognition =
  window.SpeechRecognition || window.webkitSpeechRecognition;

// true when running as the Chrome extension, false on a normal website
const IS_EXTENSION = Boolean(globalThis.chrome?.runtime?.id);

const DDG_HTML = "https://html.duckduckgo.com/html/";
const DDG_IA = "https://api.duckduckgo.com/";
const DDG_WEB = "https://duckduckgo.com/";
const WIKI_API = "https://en.wikipedia.org/w/api.php";
const SETTINGS_KEY = "askweb_settings";

let recognition = null;
let currentResults = [];
let isListening = false;
let searchController = null;
let speechSession = 0;
let settings = loadSettings();

// load saved settings
function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    const rate = Math.min(1.5, Math.max(0.7, Number(raw.rate) || 1));
    return {
      voiceURI: typeof raw.voiceURI === "string" ? raw.voiceURI : "",
      rate,
      autoSpeak: Boolean(raw.autoSpeak)
    };
  } catch {
    return { voiceURI: "", rate: 1, autoSpeak: false };
  }
}

// persist user settings
function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

function cleanText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function safeUrl(value, base) {
  try {
    const url = base ? new URL(value, base) : new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.href;
    }
  } catch {
    // invalid url
  }
  return "";
}

function setStatus(message, isError = false) {
  statusText.textContent = message;
  statusText.classList.toggle("error", isError);
}

function setReaderStatus(message, isError = false) {
  readerStatus.textContent = message;
  readerStatus.classList.toggle("error", isError);
}

function setAudioButtons(mode) {
  stopButton.disabled = mode === "idle";
  pauseButton.disabled = mode !== "playing";
  resumeButton.disabled = mode !== "paused";
}

function fetchTimed(url, timeoutMs, parentSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Request timed out.")), timeoutMs);

  const onAbort = () => controller.abort();
  if (parentSignal) {
    if (parentSignal.aborted) onAbort();
    else parentSignal.addEventListener("abort", onAbort, { once: true });
  }

  return fetch(url, { credentials: "omit", signal: controller.signal }).finally(() => {
    clearTimeout(timer);
    parentSignal?.removeEventListener("abort", onAbort);
  });
}

// decode ddg redirect
function resolveDdgHref(rawHref) {
  const full = safeUrl(rawHref, DDG_HTML);
  if (!full) return "";

  try {
    const url = new URL(full);
    if (url.hostname.endsWith("duckduckgo.com")) {
      // skip ad entries
      if (url.pathname.startsWith("/y.js")) return "";
      const target = url.searchParams.get("uddg");
      if (target) return safeUrl(target);
    }
  } catch {
    return "";
  }
  return full;
}

async function searchDuckDuckGoHtml(query, signal) {
  const res = await fetchTimed(`${DDG_HTML}?q=${encodeURIComponent(query)}`, 10000, signal);

  if (res.status === 202 || res.status === 403) {
    throw new Error(`DuckDuckGo blocked automated search (HTTP ${res.status}).`);
  }
  if (!res.ok) {
    throw new Error(`DuckDuckGo returned HTTP ${res.status}.`);
  }

  const html = await res.text();
  const doc = new DOMParser().parseFromString(html, "text/html");

  if (doc.querySelector(".anomaly-modal")) {
    throw new Error("DuckDuckGo asked for human verification.");
  }

  const items = [];
  doc.querySelectorAll(".result:not(.result--ad)").forEach((row) => {
    const link = row.querySelector(".result__a");
    if (!link) return;

    const url = resolveDdgHref(link.getAttribute("href"));
    const title = cleanText(link.textContent);
    const snippet = cleanText(row.querySelector(".result__snippet")?.textContent);
    if (!url || !title) return;

    items.push({
      title,
      url,
      snippet: snippet || "Open page to read more.",
      source: "DuckDuckGo"
    });
  });

  return items.slice(0, 8);
}

async function searchDuckDuckGoApi(query, signal) {
  const params = new URLSearchParams({
    q: query,
    format: "json",
    no_html: "1",
    skip_disambig: "1"
  });
  const res = await fetchTimed(`${DDG_IA}?${params}`, 8000, signal);
  if (!res.ok) return [];

  const data = await res.json();
  const items = [];

  if (data.AbstractText && data.AbstractURL) {
    const url = safeUrl(data.AbstractURL);
    if (url) {
      items.push({
        title: cleanText(data.Heading || query),
        url,
        snippet: cleanText(data.AbstractText),
        source: data.AbstractSource || "DuckDuckGo"
      });
    }
  }

  const topics = Array.isArray(data.RelatedTopics) ? data.RelatedTopics : [];
  for (const entry of topics) {
    const list = Array.isArray(entry.Topics) ? entry.Topics : [entry];
    for (const topic of list) {
      if (!topic?.FirstURL || !topic?.Text) continue;
      const url = safeUrl(topic.FirstURL);
      if (!url) continue;
      items.push({
        title: cleanText(topic.Text.split(" - ")[0]),
        url,
        snippet: cleanText(topic.Text),
        source: "DuckDuckGo"
      });
      if (items.length >= 4) return items;
    }
  }

  return items;
}

async function searchWikipedia(query, signal) {
  const params = new URLSearchParams({
    action: "query",
    generator: "search",
    gsrsearch: query,
    gsrlimit: "5",
    prop: "extracts",
    exintro: "1",
    explaintext: "1",
    exsentences: "2",
    format: "json",
    origin: "*"
  });

  const res = await fetchTimed(`${WIKI_API}?${params}`, 8000, signal);
  if (!res.ok) {
    throw new Error(`Wikipedia returned HTTP ${res.status}.`);
  }

  const data = await res.json();
  const pages = Object.values(data.query?.pages || {});

  return pages
    .sort((a, b) => (a.index || 0) - (b.index || 0))
    .map((page) => ({
      title: cleanText(page.title),
      url: `https://en.wikipedia.org/?curid=${encodeURIComponent(page.pageid)}`,
      snippet: cleanText(page.extract) || "Wikipedia article.",
      source: "Wikipedia"
    }))
    .filter((item) => item.title && item.url);
}

function openUrl(url) {
  const valid = safeUrl(url);
  if (!valid) return;
  if (globalThis.chrome?.tabs?.create) {
    chrome.tabs.create({ url: valid, active: true }).catch(() => {
      window.open(valid, "_blank", "noopener");
    });
  } else {
    window.open(valid, "_blank", "noopener");
  }
}

function openBrowserSearch(query) {
  if (globalThis.chrome?.search?.query) {
    chrome.search.query({ text: query, disposition: "NEW_TAB" }).catch(() => {
      openUrl(`${DDG_WEB}?q=${encodeURIComponent(query)}`);
    });
    return;
  }
  openUrl(`${DDG_WEB}?q=${encodeURIComponent(query)}`);
}

function showFallbackCard(query, note) {
  resultsContainer.replaceChildren();
  if (!query) return;

  const card = document.createElement("div");
  card.className = "card";

  const info = document.createElement("p");
  info.className = "muted";
  info.textContent = note;

  const actions = document.createElement("div");
  actions.className = "row";

  const browserBtn = document.createElement("button");
  browserBtn.type = "button";
  browserBtn.textContent = "Search in browser tab";
  browserBtn.addEventListener("click", () => openBrowserSearch(query));

  const link = document.createElement("a");
  link.href = `${DDG_WEB}?q=${encodeURIComponent(query)}`;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = `Open "${query}" on DuckDuckGo`;

  actions.append(browserBtn, link);
  card.append(info, actions);
  resultsContainer.append(card);
}

function renderResults(results, query) {
  currentResults = results.slice(0, 8);
  resultsContainer.replaceChildren();

  if (!currentResults.length) {
    showFallbackCard(query, "No inline results found. Open the direct search:");
    return;
  }

  currentResults.forEach((item, index) => {
    const card = document.createElement("article");
    card.className = "card";

    const title = document.createElement("a");
    title.href = item.url;
    title.target = "_blank";
    title.rel = "noopener noreferrer";
    title.textContent = `${index + 1}. ${item.title} (${item.source})`;

    const urlLine = document.createElement("div");
    urlLine.className = "url";
    urlLine.textContent = item.url;

    const snippet = document.createElement("p");
    snippet.textContent = item.snippet;

    const actions = document.createElement("div");
    actions.className = "row";

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.textContent = "Open";
    openBtn.addEventListener("click", () => openUrl(item.url));

    const readBtn = document.createElement("button");
    readBtn.type = "button";
    readBtn.textContent = "Read";
    readBtn.addEventListener("click", () => speak(`${item.title}. ${item.snippet}`));

    actions.append(openBtn, readBtn);
    card.append(title, urlLine, snippet, actions);
    resultsContainer.append(card);
  });
}

async function runSearch(overrideQuery) {
  const query = cleanText(overrideQuery !== undefined ? overrideQuery : searchInput.value);
  if (!query) {
    setStatus("Enter a search query first.", true);
    searchInput.focus();
    return;
  }

  searchInput.value = query;
  searchController?.abort();
  const controller = new AbortController();
  searchController = controller;

  searchButton.disabled = true;
  setStatus("Searching...");
  resultsContainer.replaceChildren();

  try {
    const [ddgHtml, ddgApi, wiki] = await Promise.allSettled([
      searchDuckDuckGoHtml(query, controller.signal),
      searchDuckDuckGoApi(query, controller.signal),
      searchWikipedia(query, controller.signal)
    ]);

    if (controller.signal.aborted) return;

    const merged = [];
    const seen = new Set();

    for (const res of [ddgHtml, ddgApi, wiki]) {
      if (res.status !== "fulfilled") continue;
      for (const item of res.value) {
        const key = item.url.toLowerCase().replace(/\/+$/, "");
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(item);
        }
      }
    }

    if (!merged.length) {
      currentResults = [];
      const ddgError = ddgHtml.status === "rejected" ? ddgHtml.reason?.message : "";
      const wikiError = wiki.status === "rejected" ? wiki.reason?.message : "";
      const reason = ddgError
        ? `No Wikipedia match and ${ddgError}`
        : wikiError || "No inline results found.";

      setStatus(`${reason} Open browser search below.`, true);
      showFallbackCard(query, reason);
      return;
    }

    renderResults(merged, query);
    setStatus(`Found ${currentResults.length} result(s).`);

    if (settings.autoSpeak) {
      const top = currentResults.slice(0, 3).map((r) => `${r.title}. ${r.snippet}`).join(" ");
      speak(top);
    }
  } catch (err) {
    if (err.name === "AbortError") return;
    setStatus(`Search error: ${err.message}`, true);
    showFallbackCard(query, "Search failed. Open DuckDuckGo directly:");
  } finally {
    if (searchController === controller) {
      searchButton.disabled = false;
    }
  }
}

// split long speech
function splitSpeech(text) {
  const cleaned = cleanText(text);
  if (!cleaned) return [];

  const chunks = [];
  const parts = cleaned.match(/[^.!?]+[.!?]*\s*/g) || [cleaned];

  for (const part of parts) {
    let rest = part.trim();
    while (rest.length > 220) {
      let cut = rest.lastIndexOf(", ", 220);
      if (cut < 60) cut = rest.lastIndexOf(" ", 220);
      if (cut < 40) cut = 220;
      chunks.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) chunks.push(rest);
  }
  return chunks;
}

function stopSpeech(silent = false) {
  speechSession += 1;
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
  setAudioButtons("idle");
  if (!silent) {
    setReaderStatus("Audio stopped.");
  }
}

function speak(text) {
  const chunks = splitSpeech(text);
  if (!chunks.length) {
    setReaderStatus("Nothing to read.", true);
    return;
  }

  if (!("speechSynthesis" in window)) {
    setReaderStatus("Text-to-speech unsupported here.", true);
    return;
  }

  const session = ++speechSession;
  window.speechSynthesis.cancel();

  const voices = window.speechSynthesis.getVoices();
  const voice = settings.voiceURI
    ? voices.find((v) => v.voiceURI === settings.voiceURI)
    : null;

  let index = 0;

  function next() {
    if (session !== speechSession) return;
    if (index >= chunks.length) {
      setAudioButtons("idle");
      setReaderStatus("Finished reading.");
      return;
    }

    const utterance = new SpeechSynthesisUtterance(chunks[index]);
    utterance.lang = voice?.lang || "en-US";
    if (voice) utterance.voice = voice;
    utterance.rate = settings.rate;

    utterance.onstart = () => {
      if (session !== speechSession) return;
      setAudioButtons("playing");
      setReaderStatus(`Reading (${index + 1}/${chunks.length})...`);
    };

    utterance.onend = () => {
      if (session !== speechSession) return;
      index += 1;
      next();
    };

    utterance.onerror = (event) => {
      if (session !== speechSession) return;
      if (event.error === "canceled" || event.error === "interrupted") return;
      setAudioButtons("idle");
      setReaderStatus(`Audio error: ${event.error}`, true);
    };

    window.speechSynthesis.speak(utterance);
  }

  next();
}

function setMicState(listening, disabled = false) {
  isListening = listening;
  micButton.disabled = disabled;
  micButton.classList.toggle("listening", listening);
  micButton.setAttribute("aria-pressed", String(listening));
  micButton.textContent = listening ? "Listening" : "Mic";
}

function stopListening() {
  if (recognition && isListening) {
    try {
      recognition.stop();
    } catch {
      // ignore stop errors
    }
  }
  setMicState(false, false);
}

// open mic tab
function openMicPermissionTab() {
  if (!IS_EXTENSION) {
    setStatus("Microphone access was blocked. Click the lock/site icon in the address bar, allow Microphone, then reload the page.", true);
    return;
  }
  const url = chrome.runtime.getURL("index.html?grantMic=1");
  chrome.tabs.create({ url, active: true });
  setStatus("Allow microphone in the opened tab, then click Mic again.");
}

async function checkMicPermission() {
  if (!navigator.permissions?.query) return "unknown";
  try {
    const status = await navigator.permissions.query({ name: "microphone" });
    return status.state;
  } catch {
    return "unknown";
  }
}

function handleVoiceCommand(transcript) {
  const normalized = cleanText(transcript).toLowerCase().replace(/[.!?]+$/, "");

  if (/^(stop|stop reading|stop audio)$/.test(normalized)) {
    stopSpeech();
    setStatus("Stopped audio.");
    return;
  }
  if (/^(pause|pause reading)$/.test(normalized)) {
    pauseButton.click();
    setStatus("Paused audio.");
    return;
  }
  if (/^(resume|continue|resume reading)$/.test(normalized)) {
    resumeButton.click();
    setStatus("Resumed audio.");
    return;
  }
  if (/^(read this page|read current page|read page)$/.test(normalized)) {
    readCurrentPage();
    return;
  }

  const openMatch = normalized.match(/^(?:open|select) result (\d+)$/);
  if (openMatch) {
    const target = currentResults[Number(openMatch[1]) - 1];
    if (target) openUrl(target.url);
    else setStatus(`Result ${openMatch[1]} unavailable.`, true);
    return;
  }

  const readMatch = normalized.match(/^read result (\d+)$/);
  if (readMatch) {
    const target = currentResults[Number(readMatch[1]) - 1];
    if (target) speak(`${target.title}. ${target.snippet}`);
    else setStatus(`Result ${readMatch[1]} unavailable.`, true);
    return;
  }

  const cleaned = cleanText(transcript).replace(/^(?:please )?(?:search for|look up)\s+/i, "");
  runSearch(cleaned || transcript);
}

async function startVoiceSearch() {
  if (isListening) {
    stopListening();
    setStatus("Voice stopped.");
    return;
  }

  if (!SpeechRecognition) {
    setStatus("Speech recognition is not supported here.", true);
    return;
  }

  stopSpeech(true);

  // sidepanels suppress prompt
  const perm = await checkMicPermission();
  if (perm === "prompt" && IS_EXTENSION) {
    openMicPermissionTab();
    return;
  }
  if (perm === "denied") {
    setStatus(
      IS_EXTENSION
        ? "Microphone blocked. Allow it in Chrome site settings."
        : "Microphone blocked. Click the lock/site icon in the address bar, allow Microphone, then reload the page.",
      true
    );
    return;
  }

  setMicState(false, true);
  setStatus("Starting microphone...");

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone unavailable in this context.");
    }

    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());

    const instance = new SpeechRecognition();
    instance.lang = "en-US";
    instance.continuous = false;
    instance.interimResults = true;
    instance.maxAlternatives = 1;

    // use local speech
    if (typeof SpeechRecognition.available === "function") {
      try {
        const localState = await SpeechRecognition.available({
          langs: ["en-US"],
          processLocally: true
        });
        if (localState === "available") {
          instance.processLocally = true;
        }
      } catch {
        // fallback to default
      }
    }

    recognition = instance;

    instance.onstart = () => {
      setMicState(true, false);
      setStatus("Listening... speak now.");
    };

    instance.onresult = (event) => {
      let finalText = "";
      let interimText = "";

      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const text = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalText += text;
        else interimText += text;
      }

      if (finalText) {
        stopListening();
        handleVoiceCommand(finalText);
      } else if (interimText) {
        setStatus(`Listening: "${cleanText(interimText)}"`);
      }
    };

    instance.onerror = (event) => {
      if (event.error === "not-allowed") {
        openMicPermissionTab();
        return;
      }
      if (event.error === "network") {
        const msg = navigator.onLine
          ? "Voice server blocked or unsupported in this browser (try official Google Chrome or type your query)."
          : "You appear offline. Check your internet connection or type your query.";
        setStatus(msg, true);
        return;
      }
      if (event.error === "no-speech") {
        setStatus("No speech detected. Try again.", true);
        return;
      }
      if (event.error === "audio-capture") {
        setStatus("No working microphone detected.", true);
        return;
      }
      if (event.error !== "aborted") {
        setStatus(`Speech error: ${event.error}`, true);
      }
    };

    instance.onend = () => {
      if (recognition === instance) {
        setMicState(false, false);
      }
    };

    instance.start();
  } catch (err) {
    setMicState(false, false);
    if (/dismissed|notallowed/i.test(`${err.name} ${err.message}`)) {
      openMicPermissionTab();
      return;
    }
    setStatus(`Microphone error: ${err.message}`, true);
  }
}

async function readCurrentPage() {
  setReaderStatus("Reading active tab...");
  readButton.disabled = true;

  try {
    if (!IS_EXTENSION) {
      throw new Error("Reading other tabs only works in the AskWeb browser extension.");
    }
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id) throw new Error("No active tab found.");

    const url = tab.url || "";
    const restricted =
      /^(chrome|edge|brave|opera|vivaldi|about|chrome-extension|devtools|view-source):/i.test(url) ||
      /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i.test(url);

    if (restricted) {
      throw new Error("Open a regular website tab first (browser internal pages are blocked).");
    }

    const res = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const main = document.querySelector("main, [role='main']");
        const root = main && main.innerText.trim().length >= 150 ? main : document.body;
        if (!root) return "";

        const clone = root.cloneNode(true);
        clone
          .querySelectorAll("script, style, noscript, nav, footer, aside, button, form, svg, [aria-hidden='true']")
          .forEach((node) => node.remove());

        return (clone.innerText || clone.textContent || "").replace(/\s+/g, " ").trim();
      }
    });

    const text = cleanText(res?.[0]?.result).slice(0, 18000);
    if (!text) throw new Error("No readable text found.");

    speak(text);
  } catch (err) {
    const msg = /Cannot access contents/i.test(err.message)
      ? "Click the AskWeb toolbar icon on this tab, then try again."
      : err.message;
    setReaderStatus(`Page reader error: ${msg}`, true);
  } finally {
    readButton.disabled = false;
  }
}

function populateVoices() {
  if (!("speechSynthesis" in window)) return;
  const voices = window.speechSynthesis.getVoices();
  voiceSelect.replaceChildren();

  const defaultOpt = document.createElement("option");
  defaultOpt.value = "";
  defaultOpt.textContent = "System default";
  voiceSelect.append(defaultOpt);

  voices.forEach((voice) => {
    const opt = document.createElement("option");
    opt.value = voice.voiceURI;
    opt.textContent = `${voice.name} (${voice.lang})`;
    voiceSelect.append(opt);
  });

  voiceSelect.value = settings.voiceURI;
}

function initSettings() {
  autoSpeakToggle.checked = settings.autoSpeak;
  rateRange.value = String(settings.rate);
  rateValue.textContent = settings.rate.toFixed(2).replace(/\.00$/, ".0");

  autoSpeakToggle.addEventListener("change", () => {
    settings.autoSpeak = autoSpeakToggle.checked;
    saveSettings();
  });

  voiceSelect.addEventListener("change", () => {
    settings.voiceURI = voiceSelect.value;
    saveSettings();
  });

  rateRange.addEventListener("input", () => {
    settings.rate = Number(rateRange.value);
    rateValue.textContent = settings.rate.toFixed(2).replace(/\.00$/, ".0");
    saveSettings();
  });

  populateVoices();
  window.speechSynthesis?.addEventListener?.("voiceschanged", populateVoices);
}

// request mic in tab
async function runMicPromptTab() {
  mainView.hidden = true;
  micPromptBox.hidden = false;

  async function requestMic() {
    micPromptStatus.textContent = "Waiting for Chrome permission prompt...";
    micPromptStatus.classList.remove("error");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      micPromptStatus.textContent = "Microphone enabled! You can close this tab.";
      setTimeout(() => window.close(), 1200);
    } catch (err) {
      micPromptStatus.textContent = `Could not enable microphone: ${err.message}`;
      micPromptStatus.classList.add("error");
    }
  }

  grantMicButton.addEventListener("click", requestMic);
  requestMic();
}

searchButton.addEventListener("click", () => runSearch());
micButton.addEventListener("click", startVoiceSearch);
readButton.addEventListener("click", readCurrentPage);

clearButton.addEventListener("click", () => {
  searchController?.abort();
  searchInput.value = "";
  currentResults = [];
  resultsContainer.replaceChildren();
  setStatus("Cleared.");
  searchInput.focus();
});

pauseButton.addEventListener("click", () => {
  if (window.speechSynthesis?.speaking && !window.speechSynthesis.paused) {
    window.speechSynthesis.pause();
    setAudioButtons("paused");
    setReaderStatus("Audio paused.");
  }
});

resumeButton.addEventListener("click", () => {
  if (window.speechSynthesis?.paused) {
    window.speechSynthesis.resume();
    setAudioButtons("playing");
    setReaderStatus("Audio resumed.");
  }
});

stopButton.addEventListener("click", () => {
  stopListening();
  stopSpeech();
});

searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    runSearch();
  }
});

if (new URLSearchParams(location.search).get("grantMic") === "1") {
  runMicPromptTab();
} else {
  initSettings();
  setAudioButtons("idle");
}
