# Agent-specific skills

Place bundled skills under `<agent>/<skill>/SKILL.md`. Shared skills live in
`../skills/`.

Keep this file even when no agent-specific skills ship. The desktop packager
omits dotfiles and empty directories, while the engine update process expects
this resource directory to exist in the installed application.
