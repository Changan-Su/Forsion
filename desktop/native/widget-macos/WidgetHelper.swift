// 主进程(Electron)调不到 WidgetCenter / containerURL:包里带这个小助手(Contents/MacOS/forsion-widget-helper),
// 签名带 application-groups entitlement(desktop/build/widget-macos.cjs)。
//   forsion-widget-helper write <app group id>   从 stdin 读快照 JSON,原子写进 App Group 容器;成功退出 0
//   forsion-widget-helper reload                 WidgetCenter.reloadAllTimelines()
// ad-hoc 签名的包写 group 会被拒(退出 1),主进程退回直接写扩展自身容器。
import WidgetKit
import Foundation

func fail(_ msg: String) -> Never {
  FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
  exit(1)
}

let args = CommandLine.arguments
guard args.count >= 2 else { fail("usage: forsion-widget-helper write <group> | reload") }
switch args[1] {
case "write":
  guard args.count >= 3, !args[2].isEmpty else { fail("missing app group id") }
  let data = FileHandle.standardInput.readDataToEndOfFile()
  guard !data.isEmpty, (try? JSONSerialization.jsonObject(with: data)) != nil else { fail("bad snapshot json") }
  guard let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: args[2]) else { fail("containerURL=nil") }
  do {
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    // atomic:先写临时文件再改名 —— 写失败旧快照原样留着
    try data.write(to: dir.appendingPathComponent("widget-snapshot.json"), options: .atomic)
    print("ok")
  } catch {
    fail("group write failed: \(error.localizedDescription)")
  }
case "reload":
  WidgetCenter.shared.reloadAllTimelines()
  // reloadAllTimelines 是异步投递给 chronod 的,立刻退出偶尔投不出去
  RunLoop.main.run(until: Date().addingTimeInterval(0.5))
  print("ok")
default:
  fail("unknown command \(args[1])")
}
