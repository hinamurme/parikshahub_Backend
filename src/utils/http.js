// Small fetch wrapper with a timeout, used to call simulators / webhooks.
async function postJson(url, body, { timeoutMs = 5000, headers = {} } = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: response.status, ok: response.ok, data };
}

async function getJson(url, { timeoutMs = 5000 } = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  return { status: response.status, ok: response.ok, data: await response.json().catch(() => null) };
}

const isTimeout = (error) => error.name === "TimeoutError" || error.name === "AbortError";

module.exports = { postJson, getJson, isTimeout };
