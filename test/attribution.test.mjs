import assert from "node:assert/strict";
import { after, test } from "node:test";
import attribution from "../server/attribution.cjs";
import { createAppServer } from "../server/index.mjs";

const SITE = "https://escapechatcontrol.com";
const FIRST_TIMESTAMP = "2026-10-22T08:00:00.000Z";

function touch(url, referrer = "", timestamp = FIRST_TIMESTAMP) {
  return attribution.captureTouch({ url: `${SITE}${url}`, referrer, timestamp });
}

function record(firstTouch, eventTouch, lastTouch = firstTouch) {
  return {
    consent_state: "granted",
    consent_at: eventTouch.timestamp,
    first_touch: firstTouch,
    last_non_direct_touch: lastTouch,
    event_touch: eventTouch,
    schema_version: attribution.SCHEMA_VERSION,
  };
}

function startServer(options = {}) {
  const server = createAppServer(options);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({ server, origin: `http://127.0.0.1:${address.port}` });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test("first touch is immutable; later non-direct visits update last touch and direct visits do not", () => {
  const first = touch("/?utm_source=google&utm_medium=organic&utm_campaign=seo&utm_id=oct26&utm_content=guide&utm_term=privacy");
  const recordAfterFirst = attribution.mergeTouches(null, first);
  const later = touch("/?utm_source=tiktok&utm_medium=paid_social&utm_campaign=social", "", "2026-10-22T09:00:00.000Z");
  const recordAfterLater = attribution.mergeTouches(recordAfterFirst, later);
  const direct = touch("/", "", "2026-10-22T10:00:00.000Z");
  const recordAfterDirect = attribution.mergeTouches(recordAfterLater, direct);

  assert.equal(recordAfterLater.first_touch.source, "google");
  assert.equal(recordAfterLater.last_non_direct_touch.source, "tiktok");
  assert.equal(recordAfterDirect.first_touch.timestamp, FIRST_TIMESTAMP);
  assert.equal(recordAfterDirect.last_non_direct_touch.source, "tiktok");
  assert.equal(recordAfterDirect.event_touch.channel, "unknown");

  const stored = attribution.flattenAttribution(record(recordAfterFirst.first_touch, recordAfterFirst.event_touch));
  const incoming = record(recordAfterFirst.first_touch, later, later);
  const mergedStored = attribution.mergeStoredAndIncoming(stored, incoming);
  const mergedAfterDirect = attribution.mergeStoredAndIncoming(
    attribution.flattenAttribution(mergedStored),
    record(recordAfterFirst.first_touch, direct, later),
  );
  assert.equal(mergedStored.first_touch.source, "google");
  assert.equal(mergedStored.last_non_direct_touch.source, "tiktok");
  assert.equal(mergedAfterDirect.last_non_direct_touch.source, "tiktok");
});

test("referrer fallback keeps only a hostname and missing referrer stays unknown", () => {
  const fromAssistant = attribution.captureTouch({
    url: `${SITE}/fr/?utm_term=encrypted&token=re_abcdefghijklmnop`,
    referrer: "https://chatgpt.com/share/private?email=person@example.com",
    timestamp: FIRST_TIMESTAMP,
  });
  const unknown = touch("/");

  assert.equal(fromAssistant.channel, "ai_assistant");
  assert.equal(fromAssistant.source, "chatgpt.com");
  assert.equal(fromAssistant.referrer_hostname, "chatgpt.com");
  assert.equal(fromAssistant.landing_path, "/fr/");
  assert.equal(fromAssistant.utm_term, "encrypted");
  assert.equal(fromAssistant.click_id_type, null);
  assert.equal(unknown.channel, "unknown");
  assert.equal(unknown.source, "unknown");
  assert.equal(unknown.referrer_hostname, "unknown");
  assert.equal(unknown.landing_path, "/");
});

test("browser attribution waits for optional consent and never stores raw click IDs", () => {
  const documentListeners = new Map();
  const checkboxListeners = new Map();
  const values = new Map();
  const tracked = [];
  const checkbox = {
    checked: false,
    addEventListener: (name, callback) => checkboxListeners.set(name, callback),
  };
  const document = {
    readyState: "complete",
    referrer: "https://google.com/search?q=private@example.com",
    getElementById: (id) => id === "attribution-consent" ? checkbox : null,
    addEventListener: (name, callback) => documentListeners.set(name, callback),
  };
  const win = {
    document,
    location: { href: `${SITE}/?utm_source=google&utm_medium=organic&gclid=raw-click-secret` },
    localStorage: {
      getItem: (key) => values.get(key) || null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    },
    umami: { track: (...args) => tracked.push(args) },
  };
  const browser = attribution.installBrowser(win);

  assert.equal(values.size, 0);
  const anchor = { getAttribute: (name) => name === "data-track-element" ? "signal" : null };
  documentListeners.get("click")({ target: { closest: () => anchor } });
  assert.equal(tracked.at(-1)[0], "cta_click__signal__unk__unknown");

  checkbox.checked = true;
  checkboxListeners.get("change")();
  const signup = browser.signupAttribution();
  assert.equal(signup.consent_state, "granted");
  assert.equal(signup.first_touch.source, "google");
  assert.equal(signup.event_touch.click_id_type, "gclid");
  assert.equal(typeof signup.consent_at, "string");
  assert.equal(JSON.stringify([...values.values()]).includes("raw-click-secret"), false);

  checkbox.checked = false;
  checkboxListeners.get("change")();
  assert.equal(values.size, 0);
  assert.deepEqual(browser.signupAttribution(), { consent_state: "denied" });
});

test("PII-like UTM values are removed; click IDs persist as type only", () => {
  const unsafe = attribution.captureTouch({
    url: `${SITE}/?utm_source=person%40example.com&utm_medium=email&utm_campaign=%2B34%20600%20123%20456&utm_content=re_abcdefghijklmnop&utm_term=https%3A%2F%2Fexample.org%2Fpage&gclid=raw-click-secret`,
    referrer: "https://example.org/path?email=person@example.com",
    timestamp: FIRST_TIMESTAMP,
  });
  const safe = attribution.captureTouch({
    url: `${SITE}/?utm_source=google&utm_medium=cpc&gclid=raw-click-secret`,
    timestamp: FIRST_TIMESTAMP,
  });

  assert.equal(unsafe.utm_source, null);
  assert.equal(unsafe.utm_campaign, null);
  assert.equal(unsafe.utm_content, null);
  assert.equal(unsafe.utm_term, null);
  assert.equal(unsafe.referrer_hostname, "example.org");
  assert.equal(safe.click_id_type, "gclid");
  assert.equal(JSON.stringify({ unsafe, safe }).includes("raw-click-secret"), false);
  assert.equal(JSON.stringify({ unsafe, safe }).includes("person@example.com"), false);
  assert.equal(JSON.stringify({ unsafe, safe }).includes("600 123 456"), false);
});

test("event names use finite labels and Umami sanitizer strips unapproved fields and URLs", () => {
  const touchFromGoogle = touch("/?utm_source=google&utm_medium=organic");
  const name = attribution.eventName("click", "signal", touchFromGoogle);
  const sanitized = attribution.sanitizeUmamiPayload("event", {
    website: "attacker-controlled-id",
    url: `${SITE}/?utm_source=google&email=person@example.com#secret`,
    referrer: "https://news.example/article/123?email=person@example.com",
    event_name: name,
    event_data: {
      element: "signal",
      channel: "organic_search",
      source: "google",
      campaign: "seo",
      email: "person@example.com",
      url: `${SITE}/private?token=secret`,
    },
  });

  assert.equal(name, "cta_click__signal__os__google");
  assert.equal(name.length <= 50, true);
  assert.equal(attribution.eventName("click", "Visible Signal Text", touchFromGoogle), null);
  assert.equal(sanitized.website, "ff4fc1c2-2a81-4907-aee1-2d36c582cbbe");
  assert.equal(sanitized.url, "/");
  assert.equal(sanitized.referrer, "news.example");
  assert.deepEqual(sanitized.event_data, {
    element: "signal",
    channel: "organic_search",
    source: "google",
    campaign: "seo",
    schema_version: 1,
  });
  assert.equal(JSON.stringify(sanitized).includes("person@example.com"), false);
  assert.equal(attribution.sanitizeUmamiPayload("event", {
    url: "/", event_name: "cta_click__dynamic_text__os__google",
    event_data: { element: "signal", channel: "organic_search", source: "google" },
  }), false);
});

test("canonical redirects preserve campaign query parameters; this static site has no SPA or auth routes", async (t) => {
  const { server, origin } = await startServer();
  t.after(() => closeServer(server));

  const response = await fetch(`${origin}/index.html?utm_source=perplexity&utm_medium=referral`, {
    redirect: "manual",
    headers: { Host: "www.escapechatcontrol.com" },
  });

  assert.equal(response.status, 301);
  assert.equal(response.headers.get("location"), "https://escapechatcontrol.com/?utm_source=perplexity&utm_medium=referral");
  assert.equal(response.headers.get("referrer-policy"), "origin");

  const page = await fetch(`${origin}/`, { headers: { Host: "escapechatcontrol.com" } });
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /data-host-url="\/stats"/);
  assert.match(html, /data-auto-pageview="false"/);
  assert.match(html, /data-before-send="sanitizeUmamiPayload"/);
  assert.match(html, /id="attribution-consent"/);
  assert.match(html, /saved with your email by Resend/);
  assert.equal(html.indexOf('<script src="/tracking.js"></script>') < html.indexOf('<script defer src="/stats/script.js"'), true);

  const tracker = await fetch(`${origin}/tracking.js`, { headers: { Host: "escapechatcontrol.com" } });
  assert.equal(tracker.status, 200);
  assert.match(tracker.headers.get("content-type"), /javascript/);
  assert.match(await tracker.text(), /EscapeChatTrackingBrowser/);
});

test("Umami proxy forwards only sanitized payload fields and drops invalid events", async (t) => {
  const forwarded = [];
  const fetchFn = async (_url, options = {}) => {
    if (options.body) forwarded.push(JSON.parse(options.body));
    return new Response(null, { status: 204 });
  };
  const { server, origin } = await startServer({ fetchFn });
  t.after(() => closeServer(server));

  const accepted = await fetch(`${origin}/stats/api/send`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "event",
      payload: {
        website: "wrong-id",
        url: `${SITE}/es/?utm_source=chatgpt&email=person@example.com`,
        referrer: "https://chatgpt.com/private?secret=1",
        event_name: "cta_click__proton__ai__chatgpt",
        event_data: { element: "proton", channel: "ai_assistant", source: "chatgpt", email: "person@example.com" },
      },
    }),
  });
  assert.equal(accepted.status, 204);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].payload.website, "ff4fc1c2-2a81-4907-aee1-2d36c582cbbe");
  assert.equal(forwarded[0].payload.url, "/es/");
  assert.equal(forwarded[0].payload.referrer, "chatgpt.com");
  assert.equal(JSON.stringify(forwarded[0]).includes("person@example.com"), false);

  const dropped = await fetch(`${origin}/stats/api/send`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "event", payload: { url: "/", event_name: "signup_completed" } }),
  });
  assert.equal(dropped.status, 204);
  assert.equal(forwarded.length, 1);

  const slash = await fetch(`${origin}/stats/api/send/`, { method: "POST", redirect: "manual" });
  assert.equal(slash.status, 405);
  assert.equal(slash.headers.has("location"), false);
});

test("newsletter signup persists approved snapshots in the actual route; declined consent persists no source", async (t) => {
  const created = [];
  const updates = [];
  const storedByEmail = new Map();
  const contacts = {
    create: async (input) => {
      created.push(input);
      if (!storedByEmail.has(input.email)) {
        storedByEmail.set(input.email, input.properties);
        return { data: { id: "synthetic-contact" } };
      }
      return { error: { statusCode: 409, message: "contact already exists" } };
    },
    get: async (input) => ({ data: { properties: storedByEmail.get(input.email) } }),
    update: async (input) => {
      updates.push(input);
      storedByEmail.set(input.email, input.properties);
      return { data: { id: "synthetic-contact" } };
    },
  };
  const { server, origin } = await startServer({
    resendClient: { contacts },
    configuredAudienceId: "synthetic-audience",
  });
  t.after(() => closeServer(server));

  const first = touch("/?utm_source=google&utm_medium=organic&utm_campaign=seo&utm_id=oct26&utm_content=guide&utm_term=privacy");
  const last = touch("/?utm_source=tiktok&utm_medium=paid_social&utm_campaign=social&ttclid=raw-click-secret", "", "2026-10-22T09:00:00.000Z");
  const current = record(first, last, last);
  const grantedResponse = await fetch(`${origin}/api/subscribe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "synthetic@example.invalid", locale: "en", attribution: current }),
  });
  assert.equal(grantedResponse.status, 200);
  assert.equal(created[0].email, "synthetic@example.invalid");
  assert.equal(created[0].audienceId, "synthetic-audience");
  assert.equal(created[0].properties.attribution_consent, "granted");
  assert.equal(created[0].properties.attribution_consent_at, "2026-10-22T09:00:00.000Z");
  assert.equal(created[0].properties.first_touch_source, "google");
  assert.equal(created[0].properties.last_non_direct_touch_source, "tiktok");
  assert.equal(created[0].properties.event_touch_click_id_type, "ttclid");
  assert.equal(JSON.stringify(created[0].properties).includes("raw-click-secret"), false);
  assert.equal(JSON.stringify(created[0].properties).includes("synthetic@example.invalid"), false);

  const later = touch("/?utm_source=chatgpt&utm_medium=referral", "", "2026-10-22T10:00:00.000Z");
  const repeatResponse = await fetch(`${origin}/api/subscribe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "synthetic@example.invalid", locale: "en", attribution: record(first, later, later) }),
  });
  assert.equal(repeatResponse.status, 200);
  assert.equal(updates[0].properties.first_touch_source, "google");
  assert.equal(updates[0].properties.last_non_direct_touch_source, "chatgpt");
  assert.equal(updates[0].properties.event_touch_source, "chatgpt");

  const direct = touch("/", "", "2026-10-22T11:00:00.000Z");
  const directResponse = await fetch(`${origin}/api/subscribe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "synthetic@example.invalid", locale: "en", attribution: record(first, direct, later) }),
  });
  assert.equal(directResponse.status, 200);
  assert.equal(updates[1].properties.first_touch_source, "google");
  assert.equal(updates[1].properties.last_non_direct_touch_source, "chatgpt");

  const declinedResponse = await fetch(`${origin}/api/subscribe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "declined@example.invalid", locale: "en", attribution: { consent_state: "denied" } }),
  });
  assert.equal(declinedResponse.status, 200);
  assert.equal(created[3].properties.attribution_consent, "denied");
  assert.equal(typeof created[3].properties.attribution_consent_at, "string");
  assert.equal(created[3].properties.attribution_schema_version, "1");
  assert.equal(Object.keys(created[3].properties).some((key) => key.startsWith("first_touch_") && created[3].properties[key] !== ""), false);
});
