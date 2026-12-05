const { AsyncLocalStorage } = require("node:async_hooks");

// Carries the correlationId through a request (or an event handler) so that
// logs and newly recorded events share it without passing it everywhere.
const storage = new AsyncLocalStorage();

const runWithContext = (context, fn) => storage.run(context, fn);
const getContext = () => storage.getStore() || {};

module.exports = { runWithContext, getContext };
