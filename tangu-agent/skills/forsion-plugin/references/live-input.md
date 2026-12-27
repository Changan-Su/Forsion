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

- A client sends a draft with `POST /agent/runs/:id/partial` and `{ text, seq }`. Use an increasing nonnegative integer and at most 2,000 characters. Only the newest draft waits for a reader. With no reader or a stale sequence the response is `{ accepted: false }`. Drafts have `final: false`. The engine keeps them out of storage, logs, events and history. Use drafts for preparation only.
- A client sends a final with `POST /agent/runs/:id/steer` and `{ message }`. The response includes `delivered: "tool"` and `userMessageId` for direct delivery. The engine saves the user message and publishes it to subscribers before `next()` returns `{ text, final: true, seq }`. Direct delivery leaves `ctx.userTurnSignal` active. Finals appear in order after the tool results in model history. Unread finals go back to ordinary steering. Attachments and images always use ordinary steering.
- `ctx.say(text)` emits `tool_say` with `{ callId, text }` and appends the masked lines once to the tool result. Blank text, more than 400 characters or more than 60 calls throw. The client decides whether to read the text aloud.
- [Asking the conversation model](ask-model.md) also requires `capabilities.hostModel: true`. Start with 60 requests. While the reader is open, taking a final with `next()` resets the allowance to 60. Drafts and reopening do not renew it. The hard limit is 600 per tool call. Quota and run cost limits still apply.
