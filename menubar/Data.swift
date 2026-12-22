// What is running, how much quota is left, and the out-of-desk approvals. Everything comes from the ag, cdx and claude CLIs
// and Claude Code's own session files.
import AppKit
import SwiftUI
import UserNotifications

let languages = ["vi": "Tiếng Việt", "en": "English"]
var language: String {
  UserDefaults.standard.string(forKey: "language") ?? (Locale.preferredLanguages.first?.hasPrefix("vi") == true ? "vi" : "en")
}
func t(_ vi: String, _ en: String) -> String { language == "vi" ? vi : en }

struct Lane: Decodable {
  struct Ask: Decodable { let question: String?, command: String? }
  let at, state, conversation: String
  let model, dir, url: String?
  let ask: Ask?
}
struct CodexThread: Decodable {
  let id, state, title, cwd: String
  let model, now: String?
}
// ~/.claude/sessions/<pid>.json, written by every running Claude Code, whichever app hosts it
struct ClaudeSession: Decodable {
  let pid: Int32
  let sessionId, cwd: String
  let entrypoint, hostSessionId, name, status: String?
  let statusUpdatedAt: Double? // ms
}

enum Target { case claude(pid: Int32, host: String?), pane(String), thread(String) }
struct Agent: Identifiable {
  let id, tool, title, root, model, state: String
  let detail: String?
  let target: Target
  var coordinator = false
  var lastActive: Date?
  var working: Bool { state != "idle" }
  var waiting: Bool { state == "waiting-input" }
}
struct Project: Identifiable {
  let id: String
  let agents: [Agent] // Claude sessions first, then the workers
  var working: Int { agents.filter(\.working).count }
  var lastActive: Date? { agents.compactMap(\.lastActive).max() }
  var name: String { id.isEmpty ? t("Ngoài project", "No project") : URL(fileURLWithPath: id).lastPathComponent }
}
struct Limit: Identifiable, Equatable {
  let group, name, reset: String
  let left: Int
  var id: String { group + name }
}

// "Codex: Weekly limit 84% left Resets in 5d 13h, 5h limit 100% left" (one line per model family)
func parseQuota(_ text: String) -> [Limit] {
  text.split(separator: "\n").flatMap { line -> [Limit] in
    guard let colon = line.firstIndex(of: ":") else { return [] }
    return line[line.index(after: colon)...].matches(of: #/([^,]+?) (\d+)% left(?: Resets in ([^,]+))?/#).map {
      Limit(group: String(line[..<colon]), name: $0.1.trimmingCharacters(in: .whitespaces), reset: $0.3.map(String.init) ?? "", left: Int($0.2) ?? 0)
    }
  }
}

// "Dec 22 at 12pm", "Dec 26 at 7:30am" -> "3h 5m"; empty when the wording is unknown
func timeLeft(_ text: String, zone: String, now: Date = .now) -> String {
  let f = DateFormatter()
  f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = TimeZone(identifier: zone)
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = f.timeZone
  f.defaultDate = calendar.dateInterval(of: .hour, for: now)?.start // gives the missing year, and :00 for "12pm"
  for format in ["MMM d 'at' ha", "MMM d 'at' h:mma"] {
    f.dateFormat = format
    guard var date = f.date(from: text) else { continue }
    if date < now.addingTimeInterval(-86400) { date = calendar.date(byAdding: .year, value: 1, to: date) ?? date }
    let m = max(0, Int(date.timeIntervalSince(now) / 60))
    return m >= 1440 ? "\(m / 1440)d \(m / 60 % 24)h" : m >= 60 ? "\(m / 60)h \(m % 60)m" : "\(m)m"
  }
  return ""
}

// claude -p "/usage": "Current week (all models): 32% used · resets Dec 26 at 7am (Asia/Saigon)"
func parseClaude(_ text: String, now: Date = .now) -> [Limit] {
  text.matches(of: #/Current (session|week)(?: \(([^)]+)\))?: (\d+)% used(?: · resets ([^(\n]+) \(([^)]+)\))?/#).map { m in
    let scope = m.2.map(String.init) ?? "all models"
    return Limit(group: "Claude", name: m.1 == "session" ? "5h limit" : "Weekly limit" + (scope == "all models" ? "" : " · \(scope)"),
                 reset: m.4.map { timeLeft(String($0), zone: String(m.5 ?? ""), now: now) } ?? "", left: max(0, 100 - (Int(m.3) ?? 0)))
  }
}

struct Account: Identifiable { let id: String, limits: [Limit] }

// Every signed-in Claude Code profile: ~/.claude, and ~/.claude-<name> made with CLAUDE_CONFIG_DIR=… claude auth login.
func claudeAccounts() async throws -> [Account] {
  struct Auth: Decodable { let loggedIn: Bool, subscriptionType: String? }
  let home = NSHomeDirectory()
  let extra = try FileManager.default.contentsOfDirectory(atPath: home).filter { $0.hasPrefix(".claude-") }.sorted()
    .filter { var dir: ObjCBool = false; return FileManager.default.fileExists(atPath: "\(home)/\($0)", isDirectory: &dir) && dir.boolValue }
  var out: [Account] = []
  for profile in [nil] + extra.map(Optional.some) {
    // the default profile must run without the variable: setting it, even to ~/.claude, selects another stored login
    let env = profile.map { ["CLAUDE_CONFIG_DIR": "\(home)/\($0)"] } ?? [:]
    guard let data = try? await cli("claude", "auth", "status", env: env), let auth = try? JSONDecoder().decode(Auth.self, from: data), auth.loggedIn else { continue }
    // a local command: no model call, no tokens. Hooks and MCP servers are off so that nothing else starts.
    let usage = try await cli("claude", "-p", "/usage", "--no-session-persistence", "--strict-mcp-config", "--settings", #"{"disableAllHooks":true}"#, env: env)
    let limits = parseClaude(String(decoding: usage, as: UTF8.self))
    if limits.isEmpty { throw CLIError(errorDescription: t("claude /usage không trả về hạn mức nào (định dạng đổi?)", "claude /usage returned no limits (format changed?)")) }
    var name = "Claude " + (auth.subscriptionType ?? "").capitalized
    if out.contains(where: { $0.id == name }) { name += " (\(profile?.dropFirst(".claude-".count) ?? ""))" }
    out.append(Account(id: name, limits: limits))
  }
  return out
}

// The repository a folder belongs to; a linked worktree counts as its main checkout.
func projectRoot(_ path: String) -> String {
  var dir = URL(fileURLWithPath: path).standardizedFileURL
  while dir.path != "/" {
    let git = dir.appendingPathComponent(".git")
    var isDir: ObjCBool = false
    if FileManager.default.fileExists(atPath: git.path, isDirectory: &isDir) {
      if !isDir.boolValue, let text = try? String(contentsOf: git, encoding: .utf8), let cut = text.range(of: "/.git/worktrees/") {
        return String(text[..<cut.lowerBound]).replacingOccurrences(of: "gitdir: ", with: "")
      }
      return dir.path
    }
    dir.deleteLastPathComponent()
  }
  return path
}

private func rank(_ a: Agent) -> Int { a.waiting ? 0 : a.working ? 1 : 2 }

func group(_ agents: [Agent]) -> [Project] {
  Dictionary(grouping: agents, by: \.root).map { root, list in
    Project(id: root, agents: list.sorted { ($0.coordinator ? 0 : 1, rank($0), $0.id) < ($1.coordinator ? 0 : 1, rank($1), $1.id) })
  }
}

// The list shows every pinned project, then the most recent ones up to 3 in all. A project that rested for an hour,
// and whatever does not fit, goes to "more". Waiting and working projects come first, so they are the last to be cut.
func arrange(_ projects: [Project], pinned: Set<String>, now: Date = .now) -> (main: [Project], more: [Project]) {
  func key(_ p: Project) -> (Int, Int, Double, String) {
    (pinned.contains(p.id) ? 0 : 1, p.agents.map(rank).min() ?? 2, -(p.lastActive?.timeIntervalSince1970 ?? 0), p.id)
  }
  let missing = pinned.subtracting(projects.map(\.id)).map { Project(id: $0, agents: []) }
  let sorted = (projects + missing).sorted { key($0) < key($1) }
  let fresh = sorted.filter { !pinned.contains($0.id) && ($0.working > 0 || $0.lastActive.map { now.timeIntervalSince($0) < 3600 } ?? false) }
  let shown = pinned.union(fresh.prefix(max(0, 3 - pinned.count)).map(\.id))
  return (sorted.filter { shown.contains($0.id) }, sorted.filter { !shown.contains($0.id) })
}

func idleText(_ since: Date, now: Date = .now) -> String {
  let m = max(0, Int(now.timeIntervalSince(since) / 60))
  return m >= 1440 ? t("nghỉ \(m / 1440) ngày", "idle \(m / 1440)d") : m >= 60 ? t("nghỉ \(m / 60) giờ", "idle \(m / 60)h") : t("nghỉ \(m) phút", "idle \(m)m")
}

// When an Antigravity chat last wrote to its database. New writes sit in the -wal file until a checkpoint.
func chatActivity(_ url: String?) -> Date? {
  guard let id = url?.firstMatch(of: #/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/#)?.0 else { return nil }
  let db = NSHomeDirectory() + "/.gemini/antigravity/conversations/\(id).db"
  return [db, db + "-wal"].compactMap { (try? FileManager.default.attributesOfItem(atPath: $0))?[.modificationDate] as? Date }.max()
}

func agents(lanes: [Lane]) -> [Agent] {
  lanes.map { l in
    var title = l.conversation.replacing(#/^\(\d+\)\s*/#, with: "")
    // "<chat> - <project>": the project is the group's title
    if l.dir != nil, let cut = title.range(of: " - ", options: .backwards) { title = String(title[..<cut.lowerBound]) }
    return Agent(id: "ag " + l.at, tool: "Antigravity", title: title, root: l.dir.map(projectRoot) ?? "", model: l.model ?? "", state: l.state,
                 detail: l.ask.map { $0.command ?? $0.question ?? "" }, target: .pane(l.at), lastActive: chatActivity(l.url))
  }
}

func claudeState(_ status: String?) -> String {
  guard let status, status != "idle" else { return "idle" }
  return status.contains("wait") ? "waiting-input" : "running"
}

// Claude sessions that are still running, each followed by its own subagents at work.
func claudeAgents(home: String = NSHomeDirectory()) -> [Agent] {
  struct Meta: Decodable { let description, agentType, model: String?, finished: Bool? }
  let fm = FileManager.default, dir = home + "/.claude/sessions"
  return (((try? fm.contentsOfDirectory(atPath: dir)) ?? []).filter { $0.hasSuffix(".json") }).flatMap { file -> [Agent] in
    // `claude -p` runs (this app's own quota reads too) are not sessions someone works in
    guard let data = fm.contents(atPath: "\(dir)/\(file)"), let s = try? JSONDecoder().decode(ClaudeSession.self, from: data),
          kill(s.pid, 0) == 0, s.entrypoint?.hasPrefix("sdk") != true else { return [] }
    let root = projectRoot(s.cwd), target = Target.claude(pid: s.pid, host: s.hostSessionId)
    let session = Agent(id: "claude " + s.sessionId, tool: "Claude", title: s.name ?? "Claude", root: root, model: "Claude", state: claudeState(s.status),
                        detail: nil, target: target, coordinator: true, lastActive: s.statusUpdatedAt.map { Date(timeIntervalSince1970: $0 / 1000) })
    let slug = s.cwd.replacing(#/[^A-Za-z0-9]/#, with: "-"), subs = "\(home)/.claude/projects/\(slug)/\(s.sessionId)/subagents"
    let workers = ((try? fm.contentsOfDirectory(atPath: subs)) ?? []).filter { $0.hasSuffix(".meta.json") }.compactMap { name -> Agent? in
      // shortcut: a killed subagent never gets "finished", so one whose log is silent for 10 min is skipped
      let log = subs + "/" + name.replacingOccurrences(of: ".meta.json", with: ".jsonl")
      guard let written = (try? fm.attributesOfItem(atPath: log))?[.modificationDate] as? Date, -written.timeIntervalSinceNow < 600,
            let data = fm.contents(atPath: subs + "/" + name), let m = try? JSONDecoder().decode(Meta.self, from: data), m.finished != true else { return nil }
      return Agent(id: "sub " + name, tool: "Claude sub-agent", title: m.description ?? m.agentType ?? name, root: root, model: m.model ?? "Claude",
                   state: "running", detail: nil, target: target)
    }
    return [session] + workers
  }
}

struct CLIError: LocalizedError { let errorDescription: String? }

// An app opened from Finder has no shell PATH; build.sh stores where node, ag, cdx, codex and claude were found.
func cli(_ args: String..., env: [String: String] = [:]) async throws -> Data {
  try await withCheckedThrowingContinuation { done in
    DispatchQueue.global().async {
      let p = Process(), out = Pipe(), err = Pipe()
      p.executableURL = URL(fileURLWithPath: "/usr/bin/env")
      p.arguments = args
      let path = Bundle.main.object(forInfoDictionaryKey: "DelegatePath") as? String ?? ""
      p.environment = ProcessInfo.processInfo.environment.merging(["PATH": path + ":/usr/bin:/bin:/usr/sbin:/sbin"]) { $1 }.merging(env) { $1 }
      p.currentDirectoryURL = FileManager.default.temporaryDirectory
      p.standardOutput = out; p.standardError = err
      do { try p.run() } catch { return done.resume(throwing: error) }
      let kill = DispatchWorkItem { p.terminate() }
      DispatchQueue.global().asyncAfter(deadline: .now() + 30, execute: kill)
      let data = out.fileHandleForReading.readDataToEndOfFile()
      let message = String(decoding: err.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
      p.waitUntilExit(); kill.cancel()
      if p.terminationStatus == 0 { return done.resume(returning: data) }
      let line = message.split(separator: "\n").first.map(String.init) ?? "\(args[0]) exit \(p.terminationStatus)"
      done.resume(throwing: CLIError(errorDescription: line))
    }
  }
}

// The app that hosts a process: the desktop app or terminal a Claude session runs in.
@MainActor func hostApp(of pid: Int32) -> NSRunningApplication? {
  var pid = pid
  while pid > 1 {
    if let app = NSRunningApplication(processIdentifier: pid), app.activationPolicy == .regular { return app }
    var info = kinfo_proc(), size = MemoryLayout<kinfo_proc>.stride, mib = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
    pid = info.kp_eproc.e_ppid
  }
  return nil
}

let supportFolder = URL.applicationSupportDirectory.appendingPathComponent("Delegate Bar")
let approvalLog = supportFolder.appendingPathComponent("approvals.log")
// The commands out of desk may approve; the user edits this copy.
func approveFile() throws -> URL {
  let file = supportFolder.appendingPathComponent("approve.txt")
  if !FileManager.default.fileExists(atPath: file.path) {
    guard let seed = Bundle.main.url(forResource: "approve", withExtension: "txt") else { throw CLIError(errorDescription: "approve.txt missing") }
    try FileManager.default.createDirectory(at: supportFolder, withIntermediateDirectories: true)
    try FileManager.default.copyItem(at: seed, to: file)
  }
  return file
}
func log(_ line: String) throws {
  try FileManager.default.createDirectory(at: supportFolder, withIntermediateDirectories: true)
  if !FileManager.default.fileExists(atPath: approvalLog.path) { try Data().write(to: approvalLog) }
  let h = try FileHandle(forWritingTo: approvalLog)
  defer { try? h.close() }
  try h.seekToEnd()
  try h.write(contentsOf: Data("\(Date.now.formatted(.iso8601)) \(line)\n".utf8))
}

@MainActor final class Model: ObservableObject {
  @Published var claudeSide: [Agent] = []
  @Published var ag: [Agent] = []
  @Published var codex: [Agent] = []
  @Published var errors: [String: String] = [:]
  @Published var agQuota: [Limit] = []
  @Published var codexQuota: [Limit] = []
  @Published var claude: [Account] = []
  @Published var quotaAt: Date?
  @Published var loadingQuota = false
  @Published private(set) var awayUntil: Date? // kept in memory only: quitting the app ends out of desk
  // projects removed from the list; one comes back by itself as soon as an agent works in it
  @Published var hidden = Set(UserDefaults.standard.stringArray(forKey: "hidden projects") ?? []) {
    didSet { UserDefaults.standard.set(hidden.sorted(), forKey: "hidden projects") }
  }
  @Published var pinned = Set(UserDefaults.standard.stringArray(forKey: "pinned projects") ?? []) {
    didSet { UserDefaults.standard.set(pinned.sorted(), forKey: "pinned projects") }
  }
  private var awake: NSObjectProtocol?
  private var refreshing: Task<Void, Never>?
  private var notified: Set<String> = []

  var all: [Agent] { claudeSide + ag + codex }
  var projects: (main: [Project], more: [Project]) { arrange(group(all).filter { !hidden.contains($0.id) }, pinned: pinned) }
  var working: Int { all.filter(\.working).count }
  var waiting: Bool { all.contains(where: \.waiting) }

  init() {
    Task { while true { await refresh(); try? await Task.sleep(for: .seconds(10)) } }
  }

  private func attempt<T>(_ key: String, _ work: () async throws -> T) async -> T? {
    do { let v = try await work(); errors[key] = nil; return v } catch { errors[key] = error.localizedDescription; return nil }
  }

  // The timer and an opened panel can ask at the same time; they share one read, so no card is answered twice.
  func refresh() async {
    if let refreshing { return await refreshing.value }
    let task = Task { await read() }
    refreshing = task
    await task.value
    refreshing = nil
  }

  // a tool that is not on this Mac is left out, not reported as an error every 10 s
  private var hasAntigravity: Bool { NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.google.antigravity") != nil }
  private var hasCodex: Bool { FileManager.default.fileExists(atPath: NSHomeDirectory() + "/.codex") }

  private func readLanes() async -> [Agent] {
    guard hasAntigravity else { return [] }
    return await attempt("Antigravity") { agents(lanes: try JSONDecoder().decode([Lane].self, from: try await cli("ag", "lanes", "--json"))) } ?? []
  }

  private func read() async {
    async let a = readLanes()
    async let c = !hasCodex ? [] : attempt("Codex") {
      try JSONDecoder().decode([CodexThread].self, from: try await cli("cdx", "active")).map {
        Agent(id: "cdx " + $0.id, tool: "Codex", title: $0.title, root: projectRoot($0.cwd), model: $0.model ?? "Codex", state: $0.state, detail: $0.now, target: .thread($0.id))
      }
    }
    var lanes = await a
    if let until = awayUntil, until <= .now { setAway(false) }
    if awayUntil != nil && lanes.contains(where: \.waiting) {
      await approve()
      lanes = await readLanes()
    }
    (ag, codex, claudeSide) = (lanes, await c ?? [], claudeAgents())
    let back = hidden.intersection(all.filter(\.working).map(\.root))
    if !back.isEmpty { hidden.subtract(back) }
    notifyWaiting()
  }

  private func approve() async {
    struct Answer: Decodable { let at, conversation, command, result: String }
    _ = await attempt("Out of desk") {
      let out = String(decoding: try await cli("ag", "approve", try approveFile().path), as: UTF8.self)
      for line in out.split(separator: "\n") {
        let r = try JSONDecoder().decode(Answer.self, from: Data(line.utf8))
        try log("\(r.result == "ok" ? "approved once" : "not approved (\(r.result))") | \(r.conversation) | \(r.command)")
      }
    }
  }

  func setAway(_ on: Bool) {
    if let awake { ProcessInfo.processInfo.endActivity(awake) }
    awake = on ? ProcessInfo.processInfo.beginActivity(options: .idleSystemSleepDisabled, reason: "Out of desk") : nil
    let hours = UserDefaults.standard.integer(forKey: "awayHours")
    awayUntil = on ? .now.addingTimeInterval(Double(hours > 0 ? hours : 2) * 3600) : nil
    if on { Task { await refresh() } }
  }

  private func notifyWaiting() {
    let now = all.filter(\.waiting), keys = Set(now.map { $0.id + ($0.detail ?? "") })
    defer { notified = keys }
    guard UserDefaults.standard.object(forKey: "notify") as? Bool ?? true, Bundle.main.bundleIdentifier != nil else { return }
    for a in now where !notified.contains(a.id + (a.detail ?? "")) {
      let n = UNMutableNotificationContent()
      n.title = t("Agent chờ duyệt", "Agent waiting for approval") + ": " + a.title
      n.body = a.detail ?? a.tool
      n.sound = .default
      Task {
        let center = UNUserNotificationCenter.current()
        if (try? await center.requestAuthorization(options: [.alert, .sound])) == true { try? await center.add(UNNotificationRequest(identifier: a.id, content: n, trigger: nil)) }
      }
    }
  }

  func pin(_ p: Project) { if pinned.remove(p.id) == nil { pinned.insert(p.id) } }
  func hide(_ p: Project) { pinned.remove(p.id); hidden.insert(p.id) }

  func show(_ file: () throws -> URL) {
    do { NSWorkspace.shared.open(try file()) } catch { errors["Out of desk"] = error.localizedDescription }
  }

  func open(_ agent: Agent) {
    Task {
      _ = await attempt(t("Mở chat", "Open chat")) {
        switch agent.target {
        case .pane(let at): _ = try await cli("ag", "show", env: ["AG_PANE": at])
        case .thread(let id): _ = try await cli("cdx", "open", id)
        case .claude(let pid, let host):
          guard let app = hostApp(of: pid) else { throw CLIError(errorDescription: t("không tìm thấy app đang chạy phiên này", "the app that runs this session was not found")) }
          // several Claude apps can be open: the link must go to the one that hosts the session
          if let host, let bundle = app.bundleURL, let url = URL(string: "claude://code/continue?session=\(host)") {
            try await NSWorkspace.shared.open([url], withApplicationAt: bundle, configuration: NSWorkspace.OpenConfiguration())
          } else { app.activate() }
        }
      }
    }
  }

  // ag quota opens a menu inside Antigravity for ~2 s, so read it only when asked for, never while a question is on screen.
  func refreshQuota(force: Bool = false) async {
    if loadingQuota || (!force && quotaAt.map { -$0.timeIntervalSinceNow < 300 } ?? false) { return }
    loadingQuota = true
    defer { loadingQuota = false }
    await refresh()
    async let c = !hasCodex ? [] : attempt("Quota Codex") { parseQuota(String(decoding: try await cli("cdx", "quota"), as: UTF8.self)) }
    async let cl = attempt("Quota Claude") { try await claudeAccounts() }
    if hasAntigravity && !ag.contains(where: \.waiting) && errors["Antigravity"] == nil {
      if let q = await attempt("Quota Antigravity", { parseQuota(String(decoding: try await cli("ag", "quota"), as: UTF8.self)) }) { agQuota = q }
    }
    if let q = await c { codexQuota = q }
    if let q = await cl { claude = q }
    quotaAt = .now
  }
}
