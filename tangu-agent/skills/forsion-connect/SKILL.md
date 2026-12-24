---
name: Forsion Connect AI SDK
description: Ready-made parts for any web page or HTML file: a chat box or assistant that knows the page, saved progress for each visitor, AI buttons and parsing, online lookup, image generation. One script tag, the visitor's Forsion account, no API keys. Load this before writing a page that talks to an AI or remembers anything between visits (lessons, quizzes, trackers, notes, games), or when asked to "接入/调用 Forsion 的 AI" or whether a web page can use it. The answer is YES and this is the only sanctioned way — never reply "not supported", never hand-roll API-key calls, never touch the engine plugin SDK (ctx.sdk) for this. Also covers publishing the page and listing it in the Forsion Store (商店).
version: 1.2.0
author: Forsion
category: Forsion
---

# Forsion Connect AI SDK

Any web page you write for the user can hold a conversation, save each visitor's progress and call Forsion's AI through `window.forsion` — in the Forsion Desktop preview panel (chat side panel and Coding Space alike) AND after the user publishes it via Forsion Connect (`/apps/<handle>/<slug>/`). Forsion serves the SDK and makes every call on the page's behalf; **your code never sees keys or tokens**.

- Preview mode: uses the desktop's logged-in Forsion account.
- Published mode: each visitor signs in with their own Forsion account the first time they use AI; the page asks for it by itself. AI spends the visitor's own quota, unless the author chose in the publish dialog to pay for it. The author can pay for chat and images; `ai.agent` always spends the visitor's quota.

## Use the ready-made part first

| The page needs | Use |
|---|---|
| A chat box, assistant, tutor or Q&A | `<forsion-chat>` |
| The same, in an interface the user wants to look or behave their own way | `forsion.chat({...})`, which has no interface |
| To remember progress, answers, settings or drafts between visits | `forsion.storage` or `localStorage` |
| One AI action behind a button: parse, rewrite, summarize, generate | `forsion.ai.chat` |
| One AI task that needs the web or computation | `forsion.ai.agent` |
| Pictures | `forsion.ai.generateImage` |

Do not build a conversation yourself on `ai.chat` or `ai.agent`: history, streaming, stop, retry, sign-in, safe Markdown and remembering the chat already come with the first two rows. A chat may be missing in the preview; see "Chat in the desktop preview" below.

## Setup — one script tag

```html
<script src="/forsion-connect.js"></script>
```

Rules:
- **Root-relative path exactly as above.** Both the preview server and the published shell serve it. Never point it at another host, never bundle or copy the SDK into the project.
- The SDK only exists when the page is served by Forsion: the preview panel, the published `/apps/` link, or the local preview URL opened in the user's own browser (preview toolbar → "Open in browser"; same server, same signed-in account — suggest this when the user wants real DevTools). A bare `file://` open or the user's own dev server has no SDK. Feature-detect: `if (!window.forsion) { /* show "open via Forsion" hint, keep non-AI features working */ }`.
- Never call Forsion HTTP endpoints directly and never embed any API key — the SDK is the only sanctioned path.

## Chat

Where the chat sits and what it looks like is the page author's decision. Follow what the user said. If they said nothing, use the component and choose the place that suits the page.

```html
<main id="lesson">…</main>
<forsion-chat name="Heat tutor" about="#lesson" place="float"
  persona="You teach heat transfer to first-year students."
  greeting="Ask me about anything on this page."
  suggestions="Give me a practice question|What should I review first?"></forsion-chat>
```

- `place`: `float` (default) is a button in the bottom right corner that opens a small window: for a page people mainly read or work on. `side` is a panel on the right that makes room for itself on wide screens: for long study or work next to the content. `inline` sits in the text where you put it: when the conversation is part of the page, or its main content.
- `about` is what the chat knows about the page: a CSS selector or plain text (`forsion.chat()` also takes an element, or a function that returns any of these). It is read again for every question, so point it at the element that holds the current content (at most 20,000 characters). Without it the chat knows nothing about the page.
- `persona`, `greeting`, `suggestions` (separated by `|`), `placeholder` and `open` are optional. Write them, and `name`, in the page's language.
- `engine="agent"` can search the web and run code, but is slower, costs more and always spends the visitor's quota. Leave it out unless the answers need that. Leave `model` out too.
- The chat is remembered after a reload. `remember="false"` turns that off. Two chats on one page need different `id` attributes.
- It takes its colors from the page. To adjust them, set `--forsion-chat-accent`, `--forsion-chat-background`, `--forsion-chat-text`, `--forsion-chat-radius`, `--forsion-chat-font`, `--forsion-chat-width` or `--forsion-chat-height`, or style `::part(launcher)`, `::part(panel)`, `::part(message)`, `::part(input)` and `::part(send)`. Slots: `launcher`, `title`, `empty`.
- `el.show()` and `el.hide()` open and close it. `el.chat` is the conversation object below, so a button on the page can ask: `el.show(); el.chat.send('Explain this step', { quote: stepText })`.

When the user wants their own interface, draw it yourself on the same conversation:

```js
// Every option is optional: name, persona, greeting, suggestions (an array), about, engine, model, remember, id
const chat = forsion.chat({ name: 'Heat tutor', persona: 'You teach heat transfer.', about: '#lesson' });
chat.messages              // [{ id, role: 'user'|'assistant', text, quote?, status, error? }]
                           // status: 'done' | 'waiting' | 'writing' | 'stopped' | 'error'
chat.busy                  // an answer is on its way
chat.send(text, { quote }) // never rejects: a failure is in the answer's status and error; null when busy or empty
chat.stop(); chat.retry(); chat.clear()
const off = chat.on('change', draw) // also fires once the remembered chat has been read; off() stops listening

function draw() {
  log.replaceChildren(...chat.messages.map((m) => {
    const row = document.createElement('div');
    row.className = `${m.role} ${m.status}`;
    row.append(m.role === 'user' ? m.text : forsion.chat.render(m.text)); // Markdown to safe elements
    if (m.status === 'error') row.append(m.error);
    return row;
  }));
}
draw();
```

- Always draw from `chat.messages`, whatever the layout: a card per question is a user message and the assistant message after it. The chat is already remembered, so do not copy it into your own array or storage.
- When an answer fails, show `error` and a button that calls `chat.retry()`. Never put text you wrote yourself in the place of an AI answer, not even as a fallback.
- Answers are untrusted Markdown: put them on the page with `forsion.chat.render()`, which returns safe elements to `append`. Do not write your own escaping or Markdown code, and never use `innerHTML`.
- `quote` is a passage the visitor picked for this one question. The page content belongs in `about`, which is sent with every question.
- `chat.greeting` and `chat.suggestions` are not in `messages`; draw them while `messages` is empty.
- Neither form needs `forsion.user()` or `forsion.login()` first.
- Stop keeps what has been written and ends the wait. On a published page the answer is still finished in the cloud and still counts, so never say that stopping saves quota.
- A button of your own in the bottom right corner: `bottom: calc(16px + var(--forsion-corner, 0px))`, so that the published page's own controls do not cover it on a phone.

**Chat in the desktop preview.** Published pages have the chat. The preview has it only with a recent enough Forsion Extend and a connection to Forsion; otherwise `customElements.get('forsion-chat')` is undefined, the component draws nothing, and `forsion.chat` is missing or throws. That is not a fault in the page. Keep the component and do not write a replacement chat. Tell the user that the chat appears once the page is published, or in the preview after they update Forsion Extend; if you could not check the preview, tell them it may be missing there. With an interface of your own, call `forsion.chat({...})` only if `customElements.get('forsion-chat')` is defined, and otherwise show in its place that the chat is not available here, so that the rest of the page still works.

## Saved progress

What a page saves comes back when the visitor opens it again, in the preview and after publishing. On a published page it is kept on the visitor's device and, once they sign in, follows their Forsion account to other devices.

```js
await forsion.storage.get(key)         // the value, or null
await forsion.storage.set(key, value)  // any JSON value; resolves once it is on the visitor's device, rejects if it could not be saved
await forsion.storage.remove(key)
await forsion.storage.list()           // all keys
```

- `localStorage` works on published pages too. It is the same data under the same keys: `forsion.storage` keeps each value as JSON text there, and returns text that is not JSON as it is. Use one of the two, never both for the same value. `localStorage` needs no script tag, so it is enough for a page without AI, and existing `localStorage` code can stay.
- `sessionStorage` lasts only until the page is closed. `indexedDB` and cookies do not work on a published page, although they do in the preview.
- The limit is 1 MB per visitor for the whole page, remembered chats included. Beyond it `set` rejects and `localStorage.setItem` throws `QuotaExceededError`. Show the visitor that saving failed.
- Give everything that keeps growing (notes, log entries, check-ins) one key per item, such as `note:<id>`, and find the items by that prefix. When two devices change the same key, the visitor has to choose one of the two versions, so a list kept in one big array loses entries, and so does a separate index of the items. State of a fixed size, such as the current lesson and the quiz results, can share one key.
- Keys that start with `forsion-chat:` belong to the chat. Do not write or remove them: to reset progress, remove your own keys instead of calling `localStorage.clear()`. Give your keys a prefix and skip the others when you go through `list()`.
- If the check before publishing says that this server cannot keep the data, or that it could not tell, pass that on to the user instead of promising that progress is saved.
- Only that visitor can read the data, and only on this page. It is not a shared database: no leaderboards, no messages between visitors, nothing the author can look up.

## AI calls (identical in both modes)

```js
forsion.mode                       // 'preview' | 'published'
await forsion.user()               // {username, nickname, avatar, tier} | null (null = not signed in)
await forsion.login()              // → user; published: opens Forsion login popup; preview: uses desktop login (rejects if desktop not signed in)
await forsion.models(type?)        // [{id, name, type}]; type 'llm' (default) | 'image'
await forsion.ai.chat({            // → {text, model}
  messages,                        // [{role:'user'|'assistant'|'system', content}] — or use `prompt` (string) instead
  system,                          // optional system prompt
  model,                           // optional; omit → platform default (recommended)
  temperature, maxTokens,          // optional
  onDelta: (d) => {},              // optional streaming callback, receives text increments
  signal                           // optional AbortSignal: rejects with an AbortError; on a published page the whole answer still counts
})
await forsion.ai.agent({           // → {text, session}
  input,                           // the task/request text (required)
  session,                         // optional: pass the returned session back to continue the SAME server-side conversation
  onDelta: (d) => {},              // optional streaming callback (may include interim progress text; `text` is authoritative)
  signal                           // as above
})                                 // the model is decided server-side — there is no model parameter
await forsion.ai.generateImage({ prompt, model?, size?, n?, responseFormat? })
                                   // → {model, images: [{url, b64}]}; responseFormat 'url' (default) | 'b64'
await forsion.ai.status()          // → {payer, agentPayer, remainingToday, state}
                                   // payer: 'author' | 'visitor' | null (unknown); agentPayer: always 'visitor'
                                   // remainingToday: how many times the author still pays for this visitor today; null when not signed in or the visitor pays
                                   // state: 'ok' | 'exhausted' | 'paused' | 'cooldown' | 'off' | 'unknown'; 'preview' in the preview
```

### chat vs agent — pick deliberately

- `ai.chat` = one stateless LLM call. Best for transforms and single-shot generation (parse/normalize/summarize/rewrite). It cannot search the web or run code.
- `ai.agent` = a server-side agent run. The platform keeps the context per `session` (just pass the returned `session` back — no messages array to maintain) and the agent can use web search and sandboxed Python when the task needs them. Best for: tasks needing fresh/online information, multi-step research or computation. For a conversation with those abilities use `<forsion-chat engine="agent">`.
- `ai.agent` costs more and takes longer than `ai.chat` (it may run tools). Don't use it where a single chat call does the job. Model is always the platform default — there is no model parameter.
- Keep each `input` self-contained for the first call of a session (the agent knows nothing about your page); afterwards, follow-ups can be short since the session carries context.

## Minimal working pattern for an AI button

```html
<script src="/forsion-connect.js"></script>
<script>
async function aiNormalize(rawText) {
  if (!window.forsion) throw new Error('请通过 Forsion 预览或 /apps/ 链接打开本页');
  if (!(await forsion.user())) await forsion.login();   // published: popup; preview: desktop login
  const out = document.getElementById('out');
  out.textContent = '';
  const { text } = await forsion.ai.chat({
    system: 'Convert the word list into JSON [{word,meaning,phonetic,example}]. Output JSON only.',
    prompt: rawText,
    onDelta: (d) => { out.textContent += d; },           // live streaming into the UI
  });
  return JSON.parse(text.replace(/^```(json)?|```$/gm, '').trim()); // models may fence JSON — strip defensively
}
</script>
```

## Practical rules

- Omit `model` unless the user explicitly wants a picker — the platform default is configured server-side and you may simply not pass `model` at all (the server fills it in live, so admin changes apply without a page reload). For a picker, list `forsion.models()` ids — the platform may enforce a model whitelist for Connect pages, and a model outside it is rejected with an explicit error; `forsion.models()` already returns only allowed ones, so never hardcode model ids.
- Check `forsion.user()` before calling `ai.*` yourself; on `null`, call `forsion.login()` from a click handler (popup blockers) and surface errors — don't swallow them.
- The chat component shows who pays by itself. For your own AI buttons a short note is good practice; take the wording from `forsion.ai.status()`: `payer` 'visitor' → "AI 功能使用你的 Forsion 账号额度", 'author' → the author pays.
- Keep a non-AI way to do the job where cheap (e.g. plain CSV parsing) so the page still works signed-out, and never present its result as AI output.
- Publishing: the user clicks the Globe (发布) button in Coding Space — no CLI steps. Limits: ≤300 files, ≤5MB/file, with the total size set by the user's plan; `node_modules` and dotfiles are skipped. The publish dialog transpiles `.ts/.tsx`; the `publish_web_page` tool does not. Plain HTML+JS needs no build step at all.
- Store listing (optional): publishing itself needs no review. The public place where every Forsion user can find a published app is the **Forsion Store** — named 「商店」 in the Chinese UI and "Store" in English, opened from the Store icon at the bottom of the ribbon — in its "Web Apps" (网站应用) section of the Forsion store. To be listed there, the user applies from the publish dialog (or Public View) with a one-line summary; platform review is required. Always call it 商店 / Store (never 应用市场, 插件商店 or Market). If asked "怎么上架商店" or where a published page can be shown to all Forsion users, point them there; there is no API for it.
