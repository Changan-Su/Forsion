# Stopping and time limits (engine plugins)

## A tool that is stopped

Pass `ctx.signal` to file reads, network requests and other cancellable operations, and clean up on abort.

- When the user presses Stop, the engine stops waiting at once for tools whose `capabilities.sideEffect` is `'read'` or `'none'`. All other tools, including those that declare nothing, get about three seconds to clean up and report.
- When only `capabilities.defaultTimeoutMs` runs out, every tool gets those three seconds.
- Results that arrive later are ignored. The code itself may still be running, and it keeps its write lock until it finishes.

## Activation

- **限时**:import + `activate` 合计限时 30s,超时按激活失败处理(设置页显示错因);超时的 `activate` / `deactivate` 宿主不会再等,但在它真正结束前**不会**再激活同一个插件(防止迟到的收尾清掉新实例),结束后自动补上。activate 里别等永远不回的连接 —— 连不上就先返回、后台重试。
