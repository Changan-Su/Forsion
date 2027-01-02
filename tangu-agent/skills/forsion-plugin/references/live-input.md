# Live input and short replies

Declare `capabilities.liveInput: true` on a tool. Check for `ctx.liveInput` and `ctx.say` at execution time. Both are optional and expire with the call.

```js
{
  name: 'wait_for_choice', definition,
  capabilities: { liveInput: true, defaultTimeoutMs: 1_800_000 },
  async execute(args, ctx) {
    if (!ctx.liveInput) return 'Error: Live input is unavailable.'
    const input = ctx.liveInput.open()
    try {
      ctx.say?.(args.question)
      for (;;) {
        const { text, final } = await input.next(ctx.signal)
        if (final) return text
      }
    } finally {
      input.close()
    }
  },
}
```

Only one reader can be open per run. A second open throws. Wait for one `next(signal)` at a time. Aborting that signal cancels the wait. Closing, returning, timing out or stopping the run rejects a pending wait and releases the reader. The example uses the existing 30-minute tool timeout setting.

Each read returns `{ text, final, seq }`. Use drafts (`final: false`) only for preparation. Use the current `live_input` status event’s `readerId` and a unique, nonempty `utteranceId` of at most 100 characters. Keep both IDs for the same utterance.

- Draft — send `{ readerId, utteranceId, text, seq }` to `POST /agent/runs/:id/partial`. Use nonblank text up to 2,000 characters or the configured input limit, whichever is lower. Increase the nonnegative integer `seq` with each update. The engine keeps only the newest draft in memory and rejects stale or unaddressed drafts.
- Withdraw — send `{ readerId, utteranceId, seq, withdraw: true }` to the same partial endpoint. Check `accepted` for both drafts and withdrawals.
- Final — send `{ readerId, utteranceId, message }` to `POST /agent/runs/:id/steer`. Put the nonblank final text in `message`. Sending only `text` returns HTTP 400.

The engine saves a direct final and notifies subscribers before the tool reads it. The receipt includes `delivered: "tool"` and `userMessageId`. Unread finals return to the queue. New topics, media settings and attachments close the reader and use ordinary steering. Every correction cancels outstanding approvals and revokes other tools’ `userTurnSignal`. The optional `ctx.liveInput.voice` indicates whether the initial request or last final read came from a chat-model call. It does not guarantee playback. The optional `ctx.liveInput.said` holds **at most the 20 most recent user messages** in this run, oldest first. Earlier messages drop out. For actions such as sending, check the user's own words in `said`. Tool arguments are the model's wording. If `said` is unavailable or the retained messages do not establish permission for the action, ask for confirmation before proceeding.

`ctx.say(text)` does nothing for tools with `persistPlaceholder`. Other tools publish `tool_say` with `{ callId, text }` and append the lines to the tool result. Warn mode leaves text unchanged. Masking covers detected values only. Keep private material out of speech. Clients decide whether to read lines aloud. Blank text, more than 400 characters or more than 60 calls per tool invocation throw.

- [Asking the conversation model](ask-model.md) also requires `capabilities.hostModel: true`. Start with 60 requests. While the reader is open, taking a final with `next()` resets the allowance to 60. Drafts and reopening do not renew it. The hard limit is 600 per tool call. Quota and run cost limits still apply.
