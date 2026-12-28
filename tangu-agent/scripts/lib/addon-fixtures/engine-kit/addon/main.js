// The desktop half does nothing: the fixture is about the engine half.
const s = globalThis.__engineKit || (globalThis.__engineKit = { up: 0, down: 0 })
s.up++
return () => { s.down++ }
