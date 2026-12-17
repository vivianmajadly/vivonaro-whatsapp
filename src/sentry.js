// Sentry: server errors with the line that caused them, and how long requests
// take. Optional: without SENTRY_DSN nothing is sent. Customer details must not
// leave the server, and Sentry 11 collects everything by default, so it is all
// turned off here.
const Sentry = require("@sentry/node");

let capture = null;

const scrub = (text) => String(text ?? "")
  .replace(/[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+/g, "[email]")
  .replace(/\+?\d[\d\-\s().]{6,}\d/g, "[number]");

// Addresses can hold private link tokens, IDs and phone numbers.
const maskPath = (text) => String(text ?? "")
  .split("?")[0]
  .replace(/\/tenants\/[^/]+/, "/tenants/:id")
  .replace(/\/[A-Za-z0-9_-]{20,}(?=\/|$)/g, "/:id")
  .replace(/\d{4,}/g, ":n");

// Only what describes the error itself and how long a request took. Console
// output, requests and variables hold customer details.
const KEEP = new Set(["EventFilters", "FunctionToString", "LinkedErrors", "Dedupe", "ContextLines", "Http", "Mongo"]);
const SPAN_KEEP = /^(sentry\.(origin|op|kind|sample_rate|trace_lifecycle|environment|release|segment\.(id|name|name\.source)|sdk\.(name|version))|http\.(route|request\.method|response\.status_code)|db\.(system\.name|collection\.name|operation\.name)|express\.(name|type))$/;

function sentryOptions(env = process.env) {
  const environment = env.NODE_ENV || (env.RENDER ? "production" : "development");
  return {
    dsn: env.SENTRY_DSN,
    environment,
    release: env.RENDER_GIT_COMMIT || undefined,
    integrations: (defaults) => [...defaults.filter((i) => KEEP.has(i.name)),
      // Errors are reported once, by captureEvent.
      Sentry.expressIntegration({ shouldHandleError: () => false }),
      // A forgotten rejection still stops the server, as Node does by itself; it is reported first.
      Sentry.onUncaughtExceptionIntegration(), Sentry.onUnhandledRejectionIntegration({ mode: "strict" }),
    ],
    // Render calls the health page all day: measuring it would use up the free plan.
    tracesSampler: ({ attributes }) => (/\/health$/.test(attributes?.["url.path"] || "") ? 0 : environment === "production" ? 0.1 : 1),
    maxBreadcrumbs: 0,
    dataCollection: {
      userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false,
      databaseQueryData: false, queues: false, stackFrameVariables: false,
      graphQL: { document: false, variables: false }, genAI: { inputs: false, outputs: false }, mcp: { inputs: false, outputs: false },
    },
    beforeSend(event) {
      delete event.request;
      delete event.user;
      delete event.breadcrumbs;
      if (event.message) event.message = scrub(event.message);
      if (event.transaction) event.transaction = maskPath(event.transaction);
      for (const e of event.exception?.values || []) e.value = scrub(e.value);
      return event;
    },
    beforeSendSpan(span) {
      // If anything here fails, the measurement goes out empty rather than unfiltered.
      const { name, attributes = {} } = span;
      span.name = "[hidden]";
      span.attributes = {};
      try {
        span.name = maskPath(name);
        for (const [key, value] of Object.entries(attributes))
          if (SPAN_KEEP.test(key)) span.attributes[key] = key === "sentry.segment.name" ? maskPath(value) : value;
      } catch { /* stays hidden */ }
      return span;
    },
  };
}

function startSentry(env = process.env) {
  if (!env.SENTRY_DSN) return false;
  Sentry.init(sentryOptions(env));
  capture = ({ error, code, path, message }) => {
    const context = { tags: { ...(code ? { code } : {}), ...(path ? { path: maskPath(path) } : {}) } };
    if (error instanceof Error) return Sentry.captureException(error, context);
    // A problem without an error object, such as a lost database: listed under its code.
    const problem = new Error(String(message || error || code));
    problem.name = code || "Error";
    Sentry.captureException(problem, { ...context, fingerprint: [problem.name, context.tags.path || ""] });
  };
  return true;
}

/** event: { error, code, path, message }. Never throws. */
function captureEvent(event) { try { capture?.(event); } catch { /* reporting must not break a request */ } }
const flushSentry = () => (capture ? Sentry.flush(2000) : Promise.resolve(true));
function setCapture(fn) { capture = fn; }

module.exports = { sentryOptions, startSentry, captureEvent, flushSentry, setCapture };
