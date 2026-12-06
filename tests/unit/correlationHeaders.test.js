const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../../src/app");

test("CORS exposes the request correlation ID to frontend JavaScript", async () => {
  const server = createApp([], "test-correlation").listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const response = await fetch(`http://127.0.0.1:${server.address().port}/health`, {
      headers: { Origin: "https://parikshahub-frontend.onrender.com" },
    });
    assert.equal(response.headers.get("access-control-expose-headers"), "X-Correlation-Id");
    assert.ok(response.headers.get("x-correlation-id"));
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
