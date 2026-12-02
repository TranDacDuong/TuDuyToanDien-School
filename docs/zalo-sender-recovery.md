# Zalo sender recovery

The sender keeps one account-wide lane with a durable random 10–12 second gap.
Three consecutive unconfirmed empty SDK responses open a 15-minute cooldown.
Another such episode uses 60 minutes; subsequent episodes also use 60 minutes.
Explicit limit errors open a cooldown immediately. These are operational recovery
thresholds, not published Zalo limits or guarantees against account restrictions.

Supabase owns the timer, streak and revision. Restarting the laptop does not reset
them. Admins can use Messages > Trạng thái đợt gửi to continue immediately, pause,
schedule continuation (Vietnam time, at most 7 days), or cancel the remaining queue.
The controls are account-wide; existing per-batch controls remain available.
Cancellation does not retract sent/processing messages and does not restore them
on Resume. It closes automatic retry entries as well. Stale UI revisions reject
conflicting commands. Existing quiet hours, parent permissions, paid-debt checks
and per-batch pause/expiry rules still apply; Resume does not override them.

New explicitly proven-not-sent failures get one delayed retry, after 5 minutes.
Retry bookkeeping is durable and is not reset by Resume or by cooldown expiry.
Only new failures enroll: this release never replays historical uncertain jobs.
Ambiguous sends remain uncertain. Live self events may confirm private plain-text
messages during a 20-second grace window, with exact thread/text/time matching.
History catch-up, attachments and unrelated events cannot supply that receipt.
Missing proof is not permission to resend. This release does not automatically
reconcile events arriving after that window; they require reviewing Zalo history.

SDK sends time out after 45 seconds; media preparation after 90 seconds. A timed-out
publish is uncertain, not a proven failure. Send outcomes and outgoing ACKs use
the existing durable local journal and retry synchronization independently; they
never re-publish a message. If outcome synchronization fails, new SDK sends wait
until it recovers. Queue polling remains bounded to 10 seconds, avoiding the old
hour-long fallback inherited from an empty tuition queue.

## Deployment order

1. Apply `SQL bounded Zalo delivery retries.sql` and then
   `SQL Zalo sender recovery controls.sql` in the existing Supabase project.
   Both are transactional and repeatable. Keep production data/DNS unchanged.
2. Deploy the repository's `supabase/functions/zalo-gateway/index.ts` to the
   existing `zalo-gateway` function, with its existing environment and authentication.
3. Run `node services/zalo-bot/check-recovery-backend.cjs`. It reads only the
   sender state; it neither claims jobs nor sends a test message.
4. Run the existing `services/zalo-bot/start-bot.ps1` launcher. Its preflight
   checks the backend before stopping a worker. The old worker must finish any
   active send before the new one starts. No session replacement is needed.
5. Verify `/api/status`: connected listener, `senderRuntime.protocol=1`, pacing
   minimum 10 / maximum 12, and no pending outcome acknowledgements.

The website falls back to the existing controls until the new RPC is deployed.
Do not call the feature active merely because the website code was published.
No live parent messages are used by the tests, migrations or readiness probe.

## Verification

Run Node tests `tests/zalo-sender-recovery.node.cjs`,
`tests/bounded-zalo-retries.node.cjs`, `tests/mobile-message-campaigns.node.cjs`,
`tests/notice-ack-recovery.node.cjs`, and `services/zalo-bot/send-pacing.test.cjs`.
They cover cooldown persistence and escalation, idempotent outcomes, stale admin
commands, cancellation, permissions, one retry across all five queues, deferrals
without a send, self-confirmation, and mobile controls with fake RPCs.
