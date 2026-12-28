// 扩展(ForsionWidget.swift)和助手(WidgetHelper.swift)共用:配置意图「显示 / Show」、它的实体与选单、读宿主写的文件。
// 两边各编一份(desktop/build/widget-macos.cjs),模块名都是 ForsionWidget:助手 decode 桌面实例的配置要认得同一个意图类型。
//   widget-current.json   = {v:1, scope, updatedAt}  当前账号 + 库的标记(摘要,不是账号原文;清空时换成一次性的 x… 值)
//   widget-catalog.json   = {v:1, scope, lang, groups: [{id, name, entries: [{key, name}]}]}  选单(宿主拼,标题跟界面语言)
//   widget-snapshots.json = {v:2, scope, updatedAt, items: {<组件键>: {layout, layoutVersion, title, ...}}}
//   widget-snapshot.json  = {scope?, widgetId?, title?, lines, updatedAt}  旧快照(今日待办)
// 每份都是 App Group(Developer ID 包,助手写)与扩展自身容器(ad-hoc 包,主进程写)各一份。
// 不变量:数据只认 scope 和当前标记一致的那份(取 updatedAt 新的);当前标记解不开 = 不知道 → 什么都不显示;
// 哪儿都没有当前标记(升级前)→ 只认不带 scope 的旧快照。
import AppIntents
import Foundation

/// 缺省显示的那张(没选过 / 升级前就放在桌面上的实例)。
let tasksKey = "builtin:tasks"
let catalogFile = "widget-catalog.json"
let snapshotsFile = "widget-snapshots.json"
let legacyFile = "widget-snapshot.json"
let currentFile = "widget-current.json"
/// 组件键的形态(主进程 desktopWidget.ts 的 ITEM_KEY_RE 同口径;实例只带参数摘要)。
let keyPattern = "^([A-Za-z0-9_:-]+(/[A-Za-z0-9_:-]+)?|pwh:[a-z0-9][a-z0-9-]{0,63}/[a-z0-9][a-z0-9-]{0,47}~[0-9a-f]{32})$"
let scopePattern = "^[sx][0-9a-f]{32}$"
func matches(_ s: String, _ pattern: String) -> Bool { s.range(of: pattern, options: .regularExpression) != nil }

struct Current: Codable { var v: Int; var scope: String; var updatedAt: String? }
struct Snap: Codable {
  var scope: String?
  var widgetId: String?
  var title: String?
  var lines: [String]
  var updatedAt: String?
}
struct Row: Codable { var title: String; var time: String?; var meta: String?; var tone: String?; var done: Bool?; var url: String? }
struct Item: Codable {
  var layout: String
  var layoutVersion: Int?
  var title: String?
  var updatedAt: String?
  var `private`: Bool?
  var count: Int?
  var url: String?
  var rows: [Row]?
  var footer: String?
  var empty: String?
  var value: String?
  var unit: String?
  var label: String?
  var delta: String?
  var tone: String?
  var done: Double?
  var total: Double?
  var meta: String?
  var head: String?
  var text: String?
  var source: String?
  var time: String?
}
/// 严格形状(助手写之前整份按它校验)。
struct Snaps: Codable { var v: Int?; var scope: String?; var updatedAt: String?; var items: [String: Item] }
/// 扩展读:某一张解不开只让那一张显示「更新 Forsion 后显示」,不连坐整份。
struct LenientSnaps: Decodable {
  struct Lossy: Decodable {
    let item: Item
    init(from decoder: Decoder) throws { item = (try? Item(from: decoder)) ?? Item(layout: "unsupported") }
  }
  var v: Int?
  var scope: String?
  var updatedAt: String?
  var items: [String: Lossy]
  var snaps: Snaps { Snaps(v: v, scope: scope, updatedAt: updatedAt, items: items.mapValues { $0.item }) }
}

/// forsion:// 链接只收可打印 ASCII(宿主 forsionUrl 同口径)。
func urlOk(_ s: String?) -> Bool {
  guard let s else { return true }
  return s.count <= 512 && s.lowercased().hasPrefix("forsion://") && s.unicodeScalars.allSatisfy { $0.value >= 0x21 && $0.value <= 0x7e }
}
func itemOk(_ it: Item) -> Bool {
  (it.count ?? 0) >= 0 && urlOk(it.url) && (it.rows ?? []).allSatisfy { urlOk($0.url) }
    && [it.done, it.total].allSatisfy { $0 == nil || ($0!.isFinite && $0! >= 0 && $0! <= 1e9) }
}
func scopeOk(_ s: String?) -> Bool { s.map { matches($0, scopePattern) } ?? false }

struct CatalogEntry: Codable { var key: String; var name: String }
struct CatalogGroup: Codable { var id: String; var name: String; var entries: [CatalogEntry] }
struct Catalog: Codable {
  var v: Int?
  var scope: String?
  var lang: String?
  var updatedAt: String?
  var groups: [CatalogGroup]
  func name(for key: String) -> String? {
    for g in groups { if let e = g.entries.first(where: { $0.key == key }) { return e.name } }
    return nil
  }
}

func parseDate(_ s: String?) -> Date? {
  guard let s else { return nil }
  let f = ISO8601DateFormatter()
  f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  if let d = f.date(from: s) { return d }
  f.formatOptions = [.withInternetDateTime]
  return f.date(from: s)
}

/// App Group 容器(扩展 Info.plist 的 ForsionAppGroup)。
func groupDir(_ group: String?) -> URL? {
  guard let group, !group.isEmpty else { return nil }
  return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
}

/// 两处都读、只留 accept 认的、取 updatedAt 新的那份;解不开的一份当没有(不拿它顶掉另一份)。
func loadNewest<T: Decodable>(_ type: T.Type, file: String, group: String?, own: URL?, stamp: (T) -> String?, accept: (T) -> Bool = { _ in true }) -> T? {
  func decode(_ dir: URL?) -> T? {
    guard let dir, let data = try? Data(contentsOf: dir.appendingPathComponent(file)) else { return nil }
    guard let v = try? JSONDecoder().decode(T.self, from: data), accept(v) else { return nil }
    return v
  }
  let a = decode(groupDir(group))
  let b = decode(own)
  guard let a else { return b }
  guard let b else { return a }
  return (parseDate(stamp(b)) ?? .distantPast) > (parseDate(stamp(a)) ?? .distantPast) ? b : a
}

/// 当前标记:哪处有文件却解不开 = 不知道;哪儿都没有 = 升级前(absent);否则取新的那份。
enum ScopeState: Equatable { case unknown, absent, tag(String) }
func currentScope(group: String?, own: URL?) -> ScopeState {
  var found: [Current] = []
  for dir in [groupDir(group), own] {
    guard let url = dir?.appendingPathComponent(currentFile) else { continue }
    if !FileManager.default.fileExists(atPath: url.path) { continue }
    guard let data = try? Data(contentsOf: url), let c = try? JSONDecoder().decode(Current.self, from: data), scopeOk(c.scope) else { return .unknown }
    found.append(c)
  }
  guard let newest = found.max(by: { (parseDate($0.updatedAt) ?? .distantPast) < (parseDate($1.updatedAt) ?? .distantPast) }) else { return .absent }
  return .tag(newest.scope)
}
/// 各组件快照 / 清单:只认和当前标记一致的(没有当前标记 = 不认,升级前的豁免只给旧快照)。
func scopeMatches(_ scope: String?, _ cur: ScopeState) -> Bool {
  if case .tag(let t) = cur { return scope == t }
  return false
}
/// 旧快照认不认:和当前标记一致才认;哪儿都没有当前标记(升级前)只认不带标记的;不知道 → 不认。
func scopeAccepts(_ scope: String?, _ cur: ScopeState) -> Bool {
  switch cur {
  case .unknown: return false
  case .absent: return scope == nil
  case .tag(let t): return scope == t
  }
}

/// 扩展里:group 取自己 Info.plist,自身容器 = NSHomeDirectory()。助手里两样都拿不到 → 清单读不到(实体照样按 id 造)。
func extensionGroup() -> String? { Bundle.main.object(forInfoDictionaryKey: "ForsionAppGroup") as? String }
func ownDir() -> URL? {
  let home = URL(fileURLWithPath: NSHomeDirectory())
  // 只认沙盒里的自身容器(…/Library/Containers/<扩展 id>/Data);助手不在沙盒里,别去读用户主目录下的同名文件
  return home.path.contains("/Library/Containers/") ? home : nil
}
func loadCatalog() -> Catalog? {
  let cur = currentScope(group: extensionGroup(), own: ownDir())
  return loadNewest(Catalog.self, file: catalogFile, group: extensionGroup(), own: ownDir(), stamp: { $0.updatedAt }, accept: { scopeMatches($0.scope, cur) })
}

/// 界面语言:清单里写的优先(跟 Forsion 的界面语言),没有清单跟系统。
func uiZh(_ cat: Catalog?) -> Bool {
  if let lang = cat?.lang { return lang == "zh" }
  return (Locale.preferredLanguages.first ?? "").hasPrefix("zh")
}

func builtinName(_ key: String, zh: Bool) -> String? {
  switch key {
  case tasksKey: return zh ? "今日待办" : "Today’s tasks"
  case "builtin:week": return zh ? "本周日程" : "This week"
  default: return nil
  }
}

@available(macOS 14.0, *)
struct WidgetChoice: AppEntity {
  static var typeDisplayRepresentation: TypeDisplayRepresentation = "Widget"
  static var defaultQuery = WidgetChoiceQuery()
  var id: String
  var name: String
  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

@available(macOS 14.0, *)
struct WidgetChoiceQuery: EntityQuery {
  /// 按 id 造实体,不按清单过滤:插件停用 / 清单读不到时桌面上那个仍认得自己选的是哪张(显示最后一份 + 「打开 Forsion」),
  /// 不被打回缺省。
  func entities(for identifiers: [String]) async throws -> [WidgetChoice] {
    let cat = loadCatalog()
    let zh = uiZh(cat)
    return identifiers.map { WidgetChoice(id: $0, name: cat?.name(for: $0) ?? builtinName($0, zh: zh) ?? "Forsion") }
  }
  /// 系统「编辑小组件」里的选单:按清单分组(内置 / 各插件 / 固定的);清单读不到只给内置两张。
  func suggestedEntities() async throws -> IntentItemCollection<WidgetChoice> {
    let cat = loadCatalog()
    let zh = uiZh(cat)
    let groups = cat?.groups.filter { !$0.entries.isEmpty } ?? [
      CatalogGroup(id: "builtin", name: zh ? "内置" : "Built-in", entries: [tasksKey, "builtin:week"].map { CatalogEntry(key: $0, name: builtinName($0, zh: zh)!) }),
    ]
    return IntentItemCollection(sections: groups.map { g in
      IntentItemSection(LocalizedStringResource(stringLiteral: g.name), items: g.entries.map { e in
        IntentItem(WidgetChoice(id: e.key, name: e.name), title: LocalizedStringResource(stringLiteral: e.name))
      })
    })
  }
  func defaultResult() async -> WidgetChoice? {
    WidgetChoice(id: tasksKey, name: builtinName(tasksKey, zh: uiZh(loadCatalog()))!)
  }
}

@available(macOS 14.0, *)
struct ShowWidgetIntent: WidgetConfigurationIntent {
  static var title: LocalizedStringResource = "Forsion"
  static var description = IntentDescription("Choose which Forsion widget to show")
  /// 没选过(nil)= 今日待办:#1500 起就放在桌面上的实例升级后照旧
  @Parameter(title: "Show")
  var choice: WidgetChoice?
  init() {}
}

/// 桌面实例的组件键:没选过 = 今日待办。
@available(macOS 14.0, *)
func choiceKey(_ intent: ShowWidgetIntent?) -> String {
  if let id = intent?.choice?.id, !id.isEmpty { return id }
  return tasksKey
}
