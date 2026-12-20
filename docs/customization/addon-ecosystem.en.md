---
title: Plugin add-on guide
description: Provide stable points, register command handlers and review local changes to a calculation.
---
# Plugin add-on guide

An add-on has its own folder and manifest. Set `extends.id` to the base plugin’s package ID. To add a button to the review desk, use a stable point provided by the plugin author. To change what happens when someone chooses Export, register a command handler. Reserve internal changes for an independent calculation such as a review interval. All three approaches leave the installed plugin files intact.

## Provide a stable point for a button

As the base plugin author, give the location a lasting name such as `toolbar`. Declare it in `manifest.json` so Forsion can check it before an update. This fragment belongs in the base plugin’s manifest.

```json
{
  "id": "review-desk",
  "extensionPoints": [{ "name": "toolbar", "kind": "mount" }]
}
```

In the view’s `mount(root)` function, create the toolbar and register its element. You can change the layout and CSS classes while keeping the name and purpose. Register the new element if you replace the toolbar. Call the returned disposer when the view unmounts.

```js
const toolbar = document.createElement('header')
root.append(toolbar)
return ctx.ext?.mount('toolbar', toolbar)
```

Point names must be unique within the package and match `^[a-z0-9][a-z0-9._-]{0,63}$`. In addition to `mount` for elements, use `menu` for menu items, `collection` for append-only lists and `data` for read-only snapshots. Only `data` has a positive integer `version`, which defaults to 1. Update it when the data format changes.

As the add-on author, list the points you use in your own manifest. This example uses the minimum app version from the review desk example. Both `uses.points` and `uses.replace` require a top-level `minAppVersion` and allow up to 32 entries each. The feature may still be off on a compatible version.

```json
{
  "id": "review-help",
  "name": "Review help",
  "version": "1.0.0",
  "apiVersion": 2,
  "minAppVersion": "2.15.3",
  "extends": { "id": "review-desk", "uses": { "points": ["toolbar"] } }
}
```

In the add-on’s `main.js`, create a new button for each view instance. Skip registration only when the host reports that the API is unavailable. Propagate other errors.

```js
try {
  ctx.base.point('toolbar').add(() => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = ctx.getLocale() === 'zh' ? '帮助' : 'Help'
    button.onclick = () => ctx.notify(ctx.getLocale() === 'zh' ? '先选一张卡。' : 'Select a card first.')
    return button
  }, { id: 'help' })
} catch (error) {
  if (error.code !== 'addon-not-implemented') throw error
}
```

If the author has provided no point, you can still insert a button by selector with `ctx.base.view('review').insert(...)`. When you switch to a stable point, remove the selector registration to avoid duplicate buttons.

### What Forsion checks during an update

- Once an update is staged, Forsion compares the manifests for explicit removals, changes of kind and changes of data version at points the add-on uses. Points registered only at runtime must wait until the plugin runs.
- After the update, an incompatible required point pauses the affected add-on or the affected side of an adapter. Pass `optional: true` in the options to `.add()` to skip just that contribution if the point disappears. An explicit `extensionPoints: []` removes all declarations. Omitting the field leaves removal uncertain. An unreadable declaration leaves the last check on record.
- If a check fails, verify the name, kind and data version the author still provides, then update and reload your add-on. Open the relevant view to check buttons that depend on selectors.

## Let users choose who handles a command

List `["export"]` in the add-on’s `extends.uses.replace`, then register once with `ctx.base.commands.replace('export', handler)`. Under Settings › Plugins › Installed plugins, users open the base plugin’s details and choose who handles Export under Add-ons. The choice applies only to this device. The original command runs by default. List order does not select a handler. Handlers cover manual calls by default. To include agent calls, pass `{ agent: true }` as the third argument.

`handler(args, { original, yieldBack })` can handle the request itself, call `await original()` and process the result, or use `return yieldBack()` to return this call to the plugin. The two functions share a single use. If the handler fails or times out before handing the call back, Forsion stops the call. The handler may already have written some data. Once the handler calls `yieldBack()`, the original action determines the outcome even if the handler later fails. Forsion never runs the original action as a fallback or executes it twice. After checking the result, users can select Original to have the base plugin handle the next export.

## Try, confirm and turn off a local internal change

An internal change replaces one independent numeric calculation in one external plugin. The base author can disallow it with `"extensible": { "deep": false }`. Declare both `internals` and `internals-raw` in the add-on’s `capabilities` and `deep.requires`. See [Plugin development](plugin-development.md) for a complete manifest.

1. Set `deep.target` to the package ID, version, entry path, entry hash and function selector. The selector identifies a top-level function with one parameter and pins the hash of its return expression. Write `deep.replace` as a JSON expression. For example, `["round", ["mul", "originalDays", 0.8]]` multiplies the original result by 0.8 and rounds it.
2. Supply the input and both expected results in `deep.samples`. Forsion runs each version in a separate sandbox. All results must match, with at least one change. Users choose Review change, check the samples and the pages that will close, save their work and choose Enable change. When the plugin restarts, reopening the review desk shows 11 days in place of 14.
3. Updating the base plugin pauses the change. The desk uses the original 14 days. The switch remembers the user’s preference. Check the new source, update the target version and any affected hashes and samples, then reload. Once the checks pass, users choose Enable again and confirm the new calculation. To restore 14 days, turn off the add-on, confirm Turn off change and reopen the review desk.

## Enable an internal change from the store

Install both the add-on and its designated base plugin from the store. The desktop app checks the download and extracted files at installation. When loading the add-on and confirming activation, it checks the installed version’s review online. The base listing, package IDs, versions, entry hash and change declaration must match the review. After the samples pass, choose Review change and confirm separately.

Updating, reinstalling or rolling back either package invalidates the previous confirmation. If you are offline or the approval has been withdrawn, reloading restores the original calculation. The switch remembers your preference and you can still turn it off. Go online and reload plugins. If verification still fails, reinstall the approved version from the store.

## When switches are off

Desktop reads the switches at startup. The four desktop switches below default to off and require `pluginAddonsEnabled`. Both store switches also default to off and require `feature_market_addons_enabled`.

| Switch | Behavior when off |
| --- | --- |
| `pluginAddonPointsEnabled` | Base registrations through `ctx.ext` have no effect. `ctx.base.point()` throws `addon-not-implemented`. Plugin details omit stable points. Existing UI selectors still work. |
| `pluginAddonPointSuggestionsEnabled` | Forsion offers no point suggestions. This feature also requires stable points. For eligible store plugins, users can preview a suggestion and decide whether to send it when at least three distinct add-ons use the same undeclared location. |
| `pluginAddonReplaceEnabled` | The handler picker is hidden and the original command runs. `commands.replace()` throws `addon-not-implemented`. Existing `before` and `after` hooks still work. |
| `pluginAddonDeepEnabled` | Review change is hidden and the original calculation runs. An explicit sandbox trial remains available and cannot activate a change. |
| `feature_market_addon_point_suggestions_enabled` | The store does not accept stable point suggestions. |
| `feature_market_addon_deep_enabled` | The store rejects ZIP submissions whose manifest includes `deep`. When store add-ons are enabled, GitHub and npm submissions follow the ordinary add-on submission and review process. No source receives an approval record for internal changes while this switch is off. Turning it on later does not automatically grant approval. |
