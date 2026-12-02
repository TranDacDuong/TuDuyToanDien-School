'use strict';
// An empty tuition queue says nothing about other sources in the shared sender.
// Keep the shared fallback bounded even if a broadcast was missed or a slot is busy.
function nextDispatchDelay({yieldUnifiedTurn = false} = {}) {
  return yieldUnifiedTurn ? 500 : 10000;
}
module.exports = {nextDispatchDelay};
