// Exponential backoff with a cap: 2s, 4s, 8s ... max 5 minutes.
function backoffSeconds(attempt, baseSeconds = 2, maxSeconds = 300) {
  return Math.min(maxSeconds, baseSeconds * 2 ** Math.max(0, attempt - 1));
}

const secondsFromNow = (seconds) => new Date(Date.now() + seconds * 1000);

module.exports = { backoffSeconds, secondsFromNow };
