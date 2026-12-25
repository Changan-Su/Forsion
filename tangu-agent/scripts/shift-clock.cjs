// 把当前时间平移到 SHIFT_TO(UTC 时刻),复现只在某个时段失败的测试。用 --require 载入,时间照常往前走:
//   TZ=UTC SHIFT_TO=2026-12-24T23:50:00Z NODE_OPTIONS="--require $PWD/scripts/shift-clock.cjs" npx vitest run <测试文件>
// 只改 Date;SQLite 的 CURRENT_TIMESTAMP 和 performance.now() 仍是真实时间。
const RealDate = globalThis.Date;
const to = process.env.SHIFT_TO;
if (to) {
  const offset = RealDate.parse(to) - RealDate.now();
  if (Number.isNaN(offset)) throw new Error(`SHIFT_TO 不是有效时刻:${to}`);
  globalThis.Date = class Date extends RealDate {
    constructor(...args) {
      if (args.length) super(...args);
      else super(RealDate.now() + offset);
    }
    static now() { return RealDate.now() + offset; }
  };
}
