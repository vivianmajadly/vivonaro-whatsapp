const assert = require("node:assert/strict");
const { test } = require("node:test");
const { sentryOptions } = require("../src/sentry");

test("nothing about customers or private links is sent to Sentry", () => {
  const token = "Ab3_".repeat(8);
  const options = sentryOptions({ SENTRY_DSN: "x", RENDER: "true" });
  const span = options.beforeSendSpan({ name: `GET /files/${token}`, attributes: {
    "http.route": "/files/:id", "url.full": `https://x/files/${token}`,
    "client.address": "1.2.3.4", "sentry.segment.name": `GET /files/${token}?phone=0501234567` } });
  assert.deepEqual(Object.keys(span.attributes).sort(), ["http.route", "sentry.segment.name"]);
  assert.deepEqual(options.beforeSendSpan({ name: null, attributes: { "sentry.status.message": "for dana@example.com", "url.full": "x" } }).attributes, {});
  const event = options.beforeSend({ message: "for dana@example.com", request: { data: "x" }, user: { id: 1 }, breadcrumbs: [{}],
    exception: { values: [{ value: "duplicate 050-1234567" }] } });
  for (const key of ["request", "user", "breadcrumbs"]) assert.equal(event[key], undefined);
  assert.doesNotMatch(JSON.stringify([span, event]), /Ab3_|1234567|dana@/);
  assert.equal(options.dataCollection.stackFrameVariables, false);
  assert.equal(options.tracesSampler({ attributes: { "url.path": "/api/health" } }), 0);
  assert.equal(options.tracesSampler({ attributes: { "url.path": "/" } }), 0.1);
});
