(function attach(root, factory) {
  const tracking = factory();
  if (typeof module === "object" && module.exports) module.exports = tracking;
  if (!root || typeof root !== "object") return;

  root.EscapeChatTracking = tracking;
  root.sanitizeUmamiPayload = tracking.sanitizeUmamiPayload;
  if (root.document) {
    const installBrowser = () => { root.EscapeChatTrackingBrowser = tracking.installBrowser(root); };
    if (root.document.readyState === "loading") root.document.addEventListener("DOMContentLoaded", installBrowser, { once: true });
    else installBrowser();
  }
})(typeof globalThis === "object" ? globalThis : this, function createTracking() {
  const SCHEMA_VERSION = 1;
  const SITE_HOST = "escapechatcontrol.com";
  const WEBSITE_ID = "ff4fc1c2-2a81-4907-aee1-2d36c582cbbe";
  const STORAGE_KEY = "ecc-source-consent-v1";
  const STORAGE_TTL_MS = 180 * 24 * 60 * 60 * 1000;
  const UTM_FIELDS = ["utm_source", "utm_medium", "utm_campaign", "utm_id", "utm_content", "utm_term"];
  const CLICK_ID_FIELDS = ["gclid", "fbclid", "ttclid"];
  const CHANNELS = [
    "paid_search", "organic_search", "paid_social", "organic_social", "email",
    "referral", "directory", "ai_assistant", "partner", "offline", "direct", "unknown",
  ];
  const ELEMENTS = ["home", "signal", "proton", "tuta", "simplex", "grapheneos", "subscribe"];
  const SOURCE_BUCKETS = [
    "google", "bing", "ddg", "yahoo", "facebook", "instagram", "x", "tiktok",
    "linkedin", "reddit", "chatgpt", "perplexity", "claude", "gemini", "copilot",
    "newsletter", "partner", "directory", "other", "unknown",
  ];
  const CAMPAIGN_BUCKETS = ["launch", "seo", "newsletter", "social", "directory", "partner", "other", "none"];
  const CHANNEL_CODES = {
    paid_search: "ps", organic_search: "os", paid_social: "pd", organic_social: "od",
    email: "em", referral: "ref", directory: "dir", ai_assistant: "ai", partner: "par",
    offline: "off", direct: "dc", unknown: "unk",
  };
  const EVENT_NAME_RE = /^(web_open|cta_click|lead_submitted)__([a-z0-9_]{1,12})__(ps|os|pd|od|em|ref|dir|ai|par|off|dc|unk)__([a-z0-9_-]{1,10})$/;
  const NON_DIRECT_MEDIUMS = {
    cpc: "paid_search", ppc: "paid_search", sem: "paid_search", paid_search: "paid_search",
    paidsearch: "paid_search", search_ads: "paid_search",
    paid_social: "paid_social", paid_social_ads: "paid_social", social_paid: "paid_social",
    paid_social_media: "paid_social", email: "email", newsletter: "email",
    organic: "organic_search", seo: "organic_search", organic_search: "organic_search",
    organic_social: "organic_social", social: "organic_social", social_organic: "organic_social",
    partner: "partner", affiliate: "partner", directory: "directory", offline: "offline",
  };
  const SEARCH_HOSTS = new Set(["google.com", "bing.com", "duckduckgo.com", "search.yahoo.com", "ecosia.org", "qwant.com"]);
  const SOCIAL_HOSTS = new Set(["facebook.com", "instagram.com", "x.com", "twitter.com", "tiktok.com", "linkedin.com", "reddit.com"]);
  const AI_HOSTS = new Set(["chatgpt.com", "chat.openai.com", "perplexity.ai", "claude.ai", "gemini.google.com", "copilot.microsoft.com"]);
  const DIRECTORY_HOSTS = new Set(["producthunt.com", "alternativeto.net", "betalist.com", "indiehackers.com"]);

  function isPlainObject(value) {
    return value !== null && typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
  }

  function looksLikePersonalOrSecret(value) {
    const text = String(value || "").trim();
    if (!text) return false;
    if (/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(text)) return true;
    if (/(?:^|[^a-z0-9])\+?\d[\d\s().-]{6,}\d(?:$|[^a-z0-9])/i.test(text)) return true;
    if (/\b(?:bearer\s+|re_[a-z0-9]{12,}|sk_(?:live|test)_[a-z0-9]{8,}|pk_(?:live|test)_[a-z0-9]{8,}|gh[pousr]_[a-z0-9]{12,})/i.test(text)) return true;
    if (/\beyj[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\b/i.test(text)) return true;
    return false;
  }

  function safeTag(value, maxLength = 64) {
    if (typeof value !== "string" || looksLikePersonalOrSecret(value)) return null;
    const normalized = value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "_");
    if (/[:/?#]/.test(normalized)) return null;
    const bounded = normalized.replace(/[^a-z0-9._~-]/g, "").slice(0, maxLength);
    return bounded || null;
  }

  function safeHostname(value) {
    if (typeof value !== "string" || !value.trim()) return "unknown";
    try {
      const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) return "unknown";
      const host = url.hostname.toLowerCase().replace(/\.$/, "");
      if (!host || host.length > 253 || host === "localhost" || looksLikePersonalOrSecret(host)) return "unknown";
      return host;
    } catch {
      return "unknown";
    }
  }

  function safeLandingPath(value) {
    if (typeof value !== "string") return "/";
    try {
      const url = new URL(value, `https://${SITE_HOST}`);
      if (url.hostname.toLowerCase() !== SITE_HOST && url.hostname.toLowerCase() !== `www.${SITE_HOST}`) return "/";
      if (url.pathname === "/" || url.pathname === "/index.html") return "/";
      const locale = url.pathname.match(/^\/(es|fr|it|pt)(?:\/|\/index\.html)?$/);
      return locale ? `/${locale[1]}/` : "/";
    } catch {
      return "/";
    }
  }

  function clickIdType(params) {
    for (const field of CLICK_ID_FIELDS) {
      const value = params.get(field);
      if (typeof value === "string" && value.length > 0) return field;
    }
    return null;
  }

  function channelFromTouch({ medium, source, clickType, referrerHostname }) {
    if (medium && NON_DIRECT_MEDIUMS[medium]) return NON_DIRECT_MEDIUMS[medium];
    if (clickType === "gclid") return "paid_search";
    if (clickType === "fbclid" || clickType === "ttclid") return "paid_social";
    const sourceToken = typeof source === "string"
      ? source.toLowerCase().trim().replace(/^www\./, "").replace(/\.[a-z]{2,}$/, "")
      : "";
    const sourceChannels = {
      google: "organic_search", bing: "organic_search", duckduckgo: "organic_search", ddg: "organic_search",
      yahoo: "organic_search", ecosia: "organic_search", qwant: "organic_search",
      facebook: "organic_social", instagram: "organic_social", x: "organic_social", twitter: "organic_social",
      tiktok: "organic_social", linkedin: "organic_social", reddit: "organic_social",
      chatgpt: "ai_assistant", openai: "ai_assistant", perplexity: "ai_assistant",
      claude: "ai_assistant", anthropic: "ai_assistant", gemini: "ai_assistant", copilot: "ai_assistant",
      newsletter: "email", email: "email", producthunt: "directory", alternativeto: "directory",
      betalist: "directory", indiehackers: "directory", partner: "partner",
    };
    if (sourceChannels[sourceToken]) return sourceChannels[sourceToken];
    const sourceHost = safeHostname(source);
    if (sourceHost !== "unknown") {
      if ([...SEARCH_HOSTS].some((host) => sourceHost === host || sourceHost.endsWith(`.${host}`))) return "organic_search";
      if ([...SOCIAL_HOSTS].some((host) => sourceHost === host || sourceHost.endsWith(`.${host}`))) return "organic_social";
      if ([...AI_HOSTS].some((host) => sourceHost === host || sourceHost.endsWith(`.${host}`))) return "ai_assistant";
      if ([...DIRECTORY_HOSTS].some((host) => sourceHost === host || sourceHost.endsWith(`.${host}`))) return "directory";
      if (sourceHost === "newsletter" || sourceHost === "email") return "email";
      return "referral";
    }
    if (referrerHostname !== "unknown") {
      if ([...SEARCH_HOSTS].some((host) => referrerHostname === host || referrerHostname.endsWith(`.${host}`))) return "organic_search";
      if ([...SOCIAL_HOSTS].some((host) => referrerHostname === host || referrerHostname.endsWith(`.${host}`))) return "organic_social";
      if ([...AI_HOSTS].some((host) => referrerHostname === host || referrerHostname.endsWith(`.${host}`))) return "ai_assistant";
      if ([...DIRECTORY_HOSTS].some((host) => referrerHostname === host || referrerHostname.endsWith(`.${host}`))) return "directory";
      return "referral";
    }
    return "unknown";
  }

  function captureTouch({ url, referrer = "", timestamp = new Date().toISOString(), consentState = "granted" } = {}) {
    let parsed;
    try {
      parsed = new URL(url, `https://${SITE_HOST}`);
    } catch {
      parsed = new URL(`https://${SITE_HOST}/`);
    }
    const params = parsed.searchParams;
    const utm = {};
    for (const field of UTM_FIELDS) utm[field] = safeTag(params.get(field) || "", 64);
    const rawReferrerHostname = safeHostname(referrer);
    const referrerHostname = rawReferrerHostname === SITE_HOST || rawReferrerHostname === `www.${SITE_HOST}`
      ? "unknown"
      : rawReferrerHostname;
    const clickType = clickIdType(params);
    const medium = utm.utm_medium;
    const sourceValue = utm.utm_source || (clickType === "gclid" ? "google" : clickType === "fbclid" ? "facebook" : clickType === "ttclid" ? "tiktok" : referrerHostname);
    const source = sourceValue && sourceValue !== "unknown" ? sourceValue : "unknown";
    const channel = channelFromTouch({ medium, source: utm.utm_source || source, clickType, referrerHostname });
    const date = new Date(timestamp);
    const isoTimestamp = Number.isNaN(date.valueOf()) ? new Date().toISOString() : date.toISOString();
    return {
      source,
      channel,
      ...utm,
      click_id_type: clickType,
      referrer_hostname: referrerHostname,
      landing_path: safeLandingPath(parsed.href),
      consent_state: consentState === "granted" ? "granted" : "denied",
      timestamp: isoTimestamp,
      schema_version: SCHEMA_VERSION,
    };
  }

  function normalizeTouch(touch) {
    if (!isPlainObject(touch) || !CHANNELS.includes(touch.channel)) return null;
    const normalized = {};
    for (const field of UTM_FIELDS) normalized[field] = safeTag(touch[field] || "", 64);
    const clickType = CLICK_ID_FIELDS.includes(touch.click_id_type) ? touch.click_id_type : null;
    const referrerHostname = safeHostname(touch.referrer_hostname || "");
    const source = safeTag(touch.source || "", 64) || (referrerHostname === "unknown" ? "unknown" : referrerHostname);
    const date = new Date(touch.timestamp);
    if (Number.isNaN(date.valueOf())) return null;
    const channel = touch.channel;
    return {
      source,
      channel,
      ...normalized,
      click_id_type: clickType,
      referrer_hostname: referrerHostname,
      landing_path: safeLandingPath(touch.landing_path || "/"),
      consent_state: "granted",
      timestamp: date.toISOString(),
      schema_version: SCHEMA_VERSION,
    };
  }

  function isEligibleNonDirect(touch) {
    if (!touch || touch.channel === "direct") return false;
    if (touch.channel !== "unknown") return true;
    return Boolean(touch.utm_source || touch.utm_medium || touch.utm_campaign || touch.click_id_type || touch.referrer_hostname !== "unknown");
  }

  function mergeTouches(existing, eventTouch) {
    const event = normalizeTouch(eventTouch);
    if (!event) return null;
    const first = normalizeTouch(existing && existing.first_touch) || event;
    const previousLast = normalizeTouch(existing && existing.last_non_direct_touch);
    const last = isEligibleNonDirect(event) ? event : previousLast;
    return { first_touch: first, last_non_direct_touch: last, event_touch: event, schema_version: SCHEMA_VERSION };
  }

  function sanitizeAttributionPayload(input) {
    if (!isPlainObject(input) || input.consent_state !== "granted") return null;
    const first = normalizeTouch(input.first_touch);
    const event = normalizeTouch(input.event_touch);
    const last = input.last_non_direct_touch == null ? null : normalizeTouch(input.last_non_direct_touch);
    if (!first || !event || (input.last_non_direct_touch != null && !last)) return null;
    const consentDate = new Date(input.consent_at || event.timestamp);
    return {
      consent_state: "granted",
      consent_at: Number.isNaN(consentDate.valueOf()) ? event.timestamp : consentDate.toISOString(),
      first_touch: first,
      last_non_direct_touch: last,
      event_touch: event,
      schema_version: SCHEMA_VERSION,
    };
  }

  function readStoredTouch(properties, prefix) {
    const value = (key) => {
      const item = properties[`${prefix}_${key}`];
      return isPlainObject(item) && Object.prototype.hasOwnProperty.call(item, "value") ? item.value : item;
    };
    if (!value("schema_version")) return null;
    return normalizeTouch({
      source: value("source"), channel: value("channel"),
      utm_source: value("utm_source"), utm_medium: value("utm_medium"), utm_campaign: value("utm_campaign"),
      utm_id: value("utm_id"), utm_content: value("utm_content"), utm_term: value("utm_term"),
      click_id_type: value("click_id_type"), referrer_hostname: value("referrer_hostname"),
      landing_path: value("landing_path"), timestamp: value("timestamp"), schema_version: value("schema_version"),
    });
  }

  function touchProperties(prefix, touch) {
    if (!touch) return {};
    const result = {};
    for (const key of ["source", "channel", ...UTM_FIELDS, "click_id_type", "referrer_hostname", "landing_path", "consent_state", "timestamp", "schema_version"]) {
      const value = touch[key];
      if (value !== null && value !== undefined && value !== "") result[`${prefix}_${key}`] = String(value);
    }
    return result;
  }

  function flattenAttribution(record) {
    const result = {
      attribution_consent: "granted",
      attribution_consent_at: record.consent_at || record.event_touch.timestamp,
      attribution_schema_version: String(SCHEMA_VERSION),
    };
    Object.assign(result, touchProperties("first_touch", record.first_touch));
    Object.assign(result, touchProperties("last_non_direct_touch", record.last_non_direct_touch));
    Object.assign(result, touchProperties("event_touch", record.event_touch));
    return result;
  }

  function mergeStoredAndIncoming(existingProperties, incoming) {
    const existing = existingProperties || {};
    const first = readStoredTouch(existing, "first_touch") || incoming.first_touch;
    const storedLast = readStoredTouch(existing, "last_non_direct_touch");
    const previousLast = storedLast || incoming.last_non_direct_touch;
    const event = incoming.event_touch;
    const last = isEligibleNonDirect(event) ? event : previousLast;
    return {
      first_touch: first,
      last_non_direct_touch: last,
      event_touch: event,
      consent_at: incoming.consent_at || event.timestamp,
      schema_version: SCHEMA_VERSION,
    };
  }

  function clearAttributionProperties() {
    const properties = {
      attribution_consent: "denied",
      attribution_consent_at: "",
      attribution_schema_version: String(SCHEMA_VERSION),
    };
    for (const prefix of ["first_touch", "last_non_direct_touch", "event_touch"]) {
      for (const field of ["source", "channel", ...UTM_FIELDS, "click_id_type", "referrer_hostname", "landing_path", "consent_state", "timestamp", "schema_version"]) {
        properties[`${prefix}_${field}`] = "";
      }
    }
    return properties;
  }

  function sourceBucket(value) {
    if (typeof value !== "string" || !value || value === "unknown") return "unknown";
    const source = value.toLowerCase().replace(/^www\./, "").replace(/\.[a-z]{2,}$/, "");
    const aliases = {
      google: "google", bing: "bing", duckduckgo: "ddg", ddg: "ddg", yahoo: "yahoo",
      facebook: "facebook", meta: "facebook", instagram: "instagram", x: "x", twitter: "x",
      tiktok: "tiktok", linkedin: "linkedin", reddit: "reddit", chatgpt: "chatgpt", openai: "chatgpt",
      perplexity: "perplexity", claude: "claude", anthropic: "claude", gemini: "gemini", copilot: "copilot",
      newsletter: "newsletter", email: "newsletter", partner: "partner", directory: "directory",
    };
    return aliases[source] || "other";
  }

  function campaignBucket(value) {
    if (!value) return "none";
    const normalized = String(value).toLowerCase().replace(/[^a-z0-9_-]/g, "");
    return CAMPAIGN_BUCKETS.includes(normalized) ? normalized : "other";
  }

  function eventName(action, element, touch) {
    if (!["open", "click", "lead"].includes(action) || !ELEMENTS.includes(element)) return null;
    const channel = touch && CHANNELS.includes(touch.channel) ? touch.channel : "unknown";
    const source = sourceBucket(touch && touch.source);
    const event = { open: "web_open", click: "cta_click", lead: "lead_submitted" }[action];
    return `${event}__${element}__${CHANNEL_CODES[channel]}__${source}`.slice(0, 50);
  }

  function safeEventData(data) {
    if (!isPlainObject(data)) return {};
    const result = {};
    if (ELEMENTS.includes(data.element)) result.element = data.element;
    if (CHANNELS.includes(data.channel)) result.channel = data.channel;
    if (SOURCE_BUCKETS.includes(data.source)) result.source = data.source;
    if (CAMPAIGN_BUCKETS.includes(data.campaign)) result.campaign = data.campaign;
    if (data.form === "subscribe") result.form = "subscribe";
    if (["granted", "denied", "unknown"].includes(data.consent_state)) result.consent_state = data.consent_state;
    result.schema_version = SCHEMA_VERSION;
    return result;
  }

  function safePageUrl(value) {
    if (typeof value !== "string") return "/";
    return safeLandingPath(value);
  }

  function sanitizeUmamiPayload(type, payload) {
    if (!isPlainObject(payload) || !["event", "pageview"].includes(type)) return false;
    const result = {
      website: WEBSITE_ID,
      url: safePageUrl(payload.url),
      referrer: safeHostname(payload.referrer || ""),
    };
    if (type === "pageview") return result;
    const originalName = typeof payload.event_name === "string" ? payload.event_name : payload.name;
    if (typeof originalName !== "string") return false;
    const match = originalName.match(EVENT_NAME_RE);
    if (!match || !ELEMENTS.includes(match[2])) return false;
    const inputData = payload.event_data || payload.data;
    const eventData = safeEventData(inputData);
    if (!eventData.element || !eventData.channel || !eventData.source) return false;
    if (match[3] !== CHANNEL_CODES[eventData.channel] || match[4] !== eventData.source) return false;
    if ((match[1] === "cta_click" && !["signal", "proton", "tuta", "simplex", "grapheneos"].includes(match[2])) ||
        (match[1] === "lead_submitted" && (match[2] !== "subscribe" || eventData.form !== "subscribe")) ||
        (match[1] === "web_open" && match[2] !== "home")) return false;
    result.event_name = originalName;
    result.event_data = eventData;
    return result;
  }

  function touchForEvent(record, consentState, url, referrer) {
    if (consentState !== "granted") {
      return { source: "unknown", channel: "unknown", utm_campaign: null, consent_state: "denied" };
    }
    const current = captureTouch({ url, referrer, consentState: "granted" });
    const merged = mergeTouches(record, current);
    return merged ? merged.event_touch : current;
  }

  function eventDataFor(action, element, touch, consentState) {
    return {
      element,
      channel: CHANNELS.includes(touch && touch.channel) ? touch.channel : "unknown",
      source: sourceBucket(touch && touch.source),
      campaign: campaignBucket(touch && touch.utm_campaign),
      ...(action === "lead" ? { form: "subscribe" } : {}),
      consent_state: consentState === "granted" ? "granted" : "denied",
      schema_version: SCHEMA_VERSION,
    };
  }

  function installBrowser(win) {
    const document = win.document;
    const readStorage = () => {
      try {
        const raw = win.localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const saved = JSON.parse(raw);
        if (!isPlainObject(saved) || saved.consent_state !== "granted" || Number(saved.expires_at) <= Date.now()) {
          win.localStorage.removeItem(STORAGE_KEY);
          return null;
        }
        const record = mergeTouches(saved, captureTouch({ url: win.location.href, referrer: document.referrer, consentState: "granted" }));
        return record ? { ...saved, ...record } : null;
      } catch {
        return null;
      }
    };
    const saveStorage = (record) => {
      try {
        consentAt = consentAt || new Date().toISOString();
        win.localStorage.setItem(STORAGE_KEY, JSON.stringify({
          consent_state: "granted",
          consent_at: consentAt,
          expires_at: Date.now() + STORAGE_TTL_MS,
          ...record,
        }));
      } catch { /* blocked storage must not interrupt signup */ }
    };
    const consentBox = () => document.getElementById("attribution-consent");
    let stored = readStorage();
    let consentAt = stored && stored.consent_at ? stored.consent_at : null;
    const checkbox = consentBox();
    if (checkbox && stored) checkbox.checked = true;

    const currentConsent = () => checkbox && checkbox.checked ? "granted" : "denied";
    const currentRecord = () => {
      if (currentConsent() !== "granted") return null;
      const touch = captureTouch({ url: win.location.href, referrer: document.referrer, consentState: "granted" });
      const merged = mergeTouches(stored, touch);
      stored = merged ? { ...(stored || {}), ...merged } : null;
      if (stored) saveStorage(stored);
      return stored;
    };
    const report = (action, element, overrideTouch) => {
      const state = currentConsent();
      const record = state === "granted" ? currentRecord() : null;
      const touch = overrideTouch || touchForEvent(record, state, win.location.href, document.referrer);
      const name = eventName(action, element, touch);
      const data = eventDataFor(action, element, touch, state);
      if (name && win.umami && typeof win.umami.track === "function") win.umami.track(name, data);
      return touch;
    };

    if (checkbox) {
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          consentAt = new Date().toISOString();
          currentRecord();
        }
        else {
          consentAt = null;
          stored = null;
          try { win.localStorage.removeItem(STORAGE_KEY); } catch { /* blocked storage */ }
        }
      });
    }

    const onReady = () => {
      const page = safePageUrl(win.location.href);
      const referrer = safeHostname(document.referrer || "");
      if (win.umami && typeof win.umami.track === "function") {
        win.umami.track((properties) => ({ ...properties, url: page, referrer }));
      }
      report("open", "home");
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", onReady, { once: true });
    else onReady();

    document.addEventListener("click", (event) => {
      const target = event.target && typeof event.target.closest === "function" ? event.target.closest("[data-track-element]") : null;
      if (!target) return;
      const element = target.getAttribute("data-track-element");
      if (["signal", "proton", "tuta", "simplex", "grapheneos"].includes(element)) report("click", element);
    });

    return {
      signupAttribution() {
        if (currentConsent() !== "granted") return { consent_state: "denied" };
        const record = currentRecord();
        if (!record) return { consent_state: "denied" };
        return {
          consent_state: "granted",
          first_touch: record.first_touch,
          last_non_direct_touch: record.last_non_direct_touch,
          event_touch: captureTouch({ url: win.location.href, referrer: document.referrer, consentState: "granted" }),
          consent_at: record.consent_at || consentAt || new Date().toISOString(),
          schema_version: SCHEMA_VERSION,
        };
      },
      leadSubmitted(attribution) {
        const consentStillGranted = currentConsent() === "granted";
        const touch = consentStillGranted && attribution && attribution.consent_state === "granted"
          ? normalizeTouch(attribution.event_touch)
          : { source: "unknown", channel: "unknown", consent_state: consentStillGranted ? "granted" : "denied" };
        return report("lead", "subscribe", touch);
      },
    };
  }

  const api = {
    SCHEMA_VERSION,
    UTM_FIELDS,
    CHANNELS,
    ELEMENTS,
    captureTouch,
    normalizeTouch,
    mergeTouches,
    sanitizeAttributionPayload,
    isEligibleNonDirect,
    flattenAttribution,
    mergeStoredAndIncoming,
    clearAttributionProperties,
    sourceBucket,
    campaignBucket,
    eventName,
    safeLandingPath,
    safeHostname,
    sanitizeUmamiPayload,
    installBrowser,
  };
  return api;
});
