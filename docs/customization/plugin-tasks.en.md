---
title: Local plugin task SDK
description: APIs for plugins to create hidden task sessions, Git workspaces and scheduled automation locally on desktop.
---
# Local plugin task SDK

These APIs run locally on desktop. They require a host build that contains this SDK; the released 2.12.2 does not include them. Feature-detect the interfaces rather than comparing version numbers. The canonical type declarations are in `tangu-agent/plugin-api/tangu-agent.d.ts`.

| API | Contract |
| --- | --- |
| `ctx.tangu.request(engineId,path,options)` | The renderer calls a JSON route of an engine plugin in the same bundle through the host. The host authenticates the request, restricts which routes can be reached and cancels requests when the plugin is disabled; no credentials are returned. The host builds the route prefix from the bundle's install folder name; desktop 2.13.3 and earlier used the manifest `id`, so on those versions every call from a bundle whose folder name differs from its `id` returns 404. |
| `ctx.tangu.openSession(id)` | Loads the hidden task session's real model and configuration, then opens native chat; it does not start a run. |
| `ctx.registerScopedRoutes(register)` | Routes are mounted at `/extensions/<bundle install folder name>/<engineId>` (the folder name on disk wins, not the id the bundle declares). The host checks for a local origin and a signed-in user, and revokes the routes when the plugin is disabled. Use `req.user.userId` as the owner, never an owner supplied in the request body. |
| `ctx.paths.dataDir` | A stable, host-assigned plugin data directory, separate from the installed code. |
| `sdk.runs.context(sessionId,userId)` | Reads saved `sessionId/cwd/modelId/thinkingLevel/approvalMode` metadata from an existing session owned by that user; missing values are `null`. Never reads chat messages. Missing, foreign or empty session/user IDs throw. Disabled plugins, non-local engines and remotely initiated runs are denied. |
| `sdk.runs.start(options)` | Creates a hidden `kind=task` session owned by the plugin. Save your intent first, then submit with a fixed `requestId`; if the outcome is unknown, retry with the same ID. Native approvals and questions remain active. |
| `runs.status/sessionRuns/events/subscribe/stop` | All check plugin and user ownership. `sessionRuns` includes native continuations, events are bounded, and subscriptions are cleaned up when the plugin is disabled. |
| `runs.usage(sessionId,userId)` | Token totals plus the number of unreported runs; missing telemetry from external engines must not be treated as zero. |
| `runs.followupParent(options)` | Continues only the tool-restricted director session linked to the subtask. A fixed request ID prevents duplicates, and native approval still applies. |
| `sdk.engines.list()` | Lists local external engines and their availability; availability does not prove the CLI is signed in. |

`runs.start` accepts `readOnly`, `toolNames` and an external `resumeSessionId`. The tool list may contain only tools owned by the plugin plus an explicit `ask_user`. Native read-only tasks use an exact allowlist of read tools, and native continuations cannot lift it. External read-only mode accepts only explicitly adapted Claude Code/Codex ACP identities and capabilities; unknown adapters are rejected. For Claude, built-in tools and the user's tool configuration are disabled, and scoped MCP calls still go through host approval one by one (including argument edits made while approving); Codex uses its native read-only sandbox. Resuming an external session requires the same engine and working directory, and an adapter that supports session/load. In native tasks started with `preauthorizeOwnTools: true` (whether or not consent is on record), this plugin's on-demand tools listed in `toolNames` are loaded when the task starts instead of waiting for the model to request them; other native tasks ignore the list as before. This does not restrict the core tools the task may use.

### Task pre-authorization and plugin-answered approvals

`runs.start({ ..., preauthorizeOwnTools: true })` is a request, not a grant: in the main loop of that one native task only, this plugin's own tools that declare both `approval: 'command'` and `capabilities.confirmRequired` skip per-call approval (the approval mode counts as auto-edit). Ownership and the declaration are taken from the implementation that actually runs; a same-name tool from the core or another plugin never qualifies. At most once per task: at the first such call (even one `confirmRequired` asks for), the user first sees a host consent card (answerable only in the local UI, never by the plugin), then that call's own confirmation; once declined, the task is not asked again and follows the user's approval setting; a consent record that cannot be read or saved counts as not granted. It is ignored for read-only and external-engine tasks and is not stored in the session, so later tasks do not inherit it. When the plugin is disabled, the engine stops its pre-authorized tasks. Check consent with `runs.preauthConsent(userId)` (`granted` / `granted-all` / `none` / `unknown`) and withdraw it with `runs.revokePreauthConsent(userId)`; an open consent card is then closed as declined.

`preauthorizeOwnTools: 'all'` asks for one more level, "never ask": in that task, calls of those tools that `confirmRequired` would ask for also run directly (sending, deleting, payments and passwords are no longer asked). It needs a separate all-level consent from the user, on its own card that says plainly these actions will run without asking; timing and rules are the same as above (answered only in the local UI, never by the plugin). Without it the task gets the standard level and `confirmRequired` still asks; declining that card leaves an existing standard consent in place. The level applies only to tasks that asked for `'all'`; tasks that asked for the standard level still see `granted`. `runs.revokePreauthConsent(userId, { level: 'all' })` withdraws only this level. Older engines ignore `'all'` (no pre-authorization at all). There is no capability flag: older engines also have `preauthConsent`, and only a `granted-all` answer shows that this engine knows levels. Until then, do not revoke with `{ level: 'all' }`: an older engine ignores the option and withdraws the standard consent too (the strict direction; the user is asked again). Code that only accepts `granted` must treat both `granted` and `granted-all` as consent.

### Live control in voice calls

On the local engine a plugin can take over "live control" in voice calls with `ctx.sdk.voice.provideLiveControl(provider)`: once the person turns the switch on in the call window, tasks handed to Tangu in that call go to your provider. One provider per engine (throws when another enabled plugin has one); it is removed when your plugin is disabled. The provider has four methods: `availability(userId)` returns `ready`, `companion-off` or `unavailable` (a throw or any other value counts as `unavailable`, and the switch in the call is greyed out); `start(task, sink)` starts the task (when this call already has one running, confirm it stopped before starting the new one) and returns its `runId`; `stop(userId, callId)` stops this call's task and returns `true` once confirmed; `callEnded(userId, callId)` is called on hang-up or a dropped call: stop its task and put your surface away. `sink.progress(line)` sends one short progress line (the call model may say it; lines that come too fast are dropped), and `sink.hangUp()` means the person hung up on your native surface, which ends the call.

Start the task with `runs.start({ ..., voiceGrant: task.grant })`: the engine mints the grant once for your plugin, valid for 60 seconds until a run is created. The run lands in the call's own chat session (approval and consent cards show there), this turn's user message is what was said in the call, and your `prompt` reaches the model only as an extra instruction for this run; the session's settings are not changed. `sessionId` must be omitted or be the call's session; `agentSlug`, `engineId`, `planMode`, `readOnly`, `resumeSessionId` and `parentSessionId` are refused. `toolNames`, `modelId` and `preauthorizeOwnTools` work as usual (without `modelId`, Forsion's default model, as for your other tasks). Calls from the phone or the web, through the server gateway, do not have this path and do not show the switch.


`confirmRequired(args, call)` is called only in this plugin's pre-authorization tasks and only for its own implementation; elsewhere it is not called and the tool follows the user's approval setting. A non-empty string means a person must confirm (the string is shown on the card); throwing or returning anything else also asks. It beats pre-authorization, session "always allow", custom allow rules and full-auto; unattended and remote tasks reject the call. In the task's main loop such a card can be approved only through the plugin (`runs.answerApproval(..., 'approve', { source: 'native-gesture' })`, only for a real click or key press the user made on your own native surface); the host card offers reject only. Sub-agent calls are still checked, but their cards are ordinary host cards the plugin cannot answer. `call.preauthorized` is the same test the engine uses to skip per-call approval. The approved call runs with `ctx.userConfirmedCall === true`; re-check the target before acting.

`runs.approvals(runId, userId)` lists pending approvals in this plugin's tasks; `canApprove` / `canReject` match `answerApproval`'s rule exactly. Older engines lack these methods: feature-detect them and otherwise ask the user to handle approvals in Forsion.

## Reusing the current session's project and model

Read the active session ID from `ctx.tangu?.agentStatus?.()?.sessionId` in the renderer and pass it through `ctx.tangu.request` to your bundle's engine route. That route must call `ctx.sdk.runs.context` with the host-authenticated `req.user.userId`, never a user ID from the request body:

```js
// Inside a handler registered with ctx.registerScopedRoutes:
const context = await ctx.sdk.runs.context(req.body.sessionId, req.user.userId)
res.json(context)
```

Feature-detect `typeof ctx.sdk.runs?.context === 'function'` on older hosts. A new-chat draft has no session ID. If no ID exists or `cwd` is `null`, ask the user to select a project; never guess a home or default working directory. This is a saved session snapshot, excluding unsaved composer drafts. Missing model, thinking or approval settings stay `null`; an unknown nonempty approval mode is restricted to `readonly` under the host's rules. Reading a normal session's metadata grants no permission to run in it or read its messages. Create a separate task with `runs.start`; do not reuse the source ID as the task's `sessionId`. `approvalMode` is informational and grants no authorization to a new task; execution still uses `runs.start`'s project approval settings and native approval flow.

To supply inference through an external source while retaining the native loop, register a [plugin model provider](plugin-model-providers.en.md), then select its namespaced model ID in `runs.start`.

## Workspaces and automation

`sdk.workspaces.prepare` creates a Git worktree owned by the plugin; `inspect(id,userId)` returns the diff and revision; `merge(id,userId,revision)` merges only what the user inspected and requires a clean, unchanged destination, and conflicts stay in the task worktree; `archive(id,userId)` moves the workspace aside, keeps ignored and untracked files, and can recover after an interrupted move. Merge and archive take the native task maintenance lock on both the source and destination directories and refuse if they cannot get it. These locks are not distributed across multiple engine processes on the same machine.

```js
sdk.workspaces.prepare({id,userId,cwd,baseRef?,trust?})
```

`sdk.automation.save(key,input)` requires local UI authorization, uses native trigger storage and schedule history, and can call only tools this plugin declares as `automationSafe`; the ID is always `plugin:<owner>:<key>`. `remove(key)` revokes this plugin's triggers, including from an approved Stop tool. `notify(userId,title,body)` writes to the Inbox and is not forwarded to external message channels. Your plugin is responsible for validating the trigger origin and authorization nonce, and for handling missed slots and overlapping runs.

## Desktop MCP

Desktop MCP's `plugin_tools` / `plugin_call` list and run only tools in the final resolved set that come from an enabled plugin and explicitly declare `capabilities.externalMcp`; the host's external MCP switch must also be on. Read-only tools run directly. Write tools create a native run awaiting approval, which supports Stop, editing the approved arguments, and a recheck right before the call that the tool has not been revoked. A disabled plugin's declaration can never indirectly expose a core tool of the same name.
