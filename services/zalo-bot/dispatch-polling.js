'use strict';
// Only the shared queue may authorize the long idle fallback.
function nextDispatchDelay({yieldUnifiedTurn = false, sharedRetryMs, tuitionRetryMs, subscribed = false} = {}) {
  if (yieldUnifiedTurn) return 500;
  if (!Number.isFinite(sharedRetryMs)) return 10000;
  const tuition = Number.isFinite(tuitionRetryMs) ? tuitionRetryMs : 3600000;
  return Math.max(500, Math.min(sharedRetryMs, tuition, subscribed ? 3600000 : 120000));
}
module.exports = {nextDispatchDelay};
