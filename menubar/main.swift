// Delegate Bar: which agents are running in which project, and how much quota is left.
import AppKit

func selftest() throws {
  let q = parseQuota("Gemini Models: Weekly limit 59% left Resets in 3h 22m, 5h limit 8% left\nCodex: no limits reported")
  precondition(q == [Limit(group: "Gemini Models", name: "Weekly limit", reset: "3h 22m", left: 59), Limit(group: "Gemini Models", name: "5h limit", reset: "", left: 8)], "\(q)")
  let json = #"[{"at":"A/pane-1","state":"waiting-input","conversation":"(2) Fix - NFC - my-app","dir":"/x/my-app","ask":{"command":"rm x","options":[]}},{"at":"A/pane-2","state":"idle","conversation":"Chat - Outside of Project"}]"#
  let a = agents(lanes: try JSONDecoder().decode([Lane].self, from: Data(json.utf8)))
  precondition(a[0].title == "Fix - NFC" && a[0].detail == "rm x" && a[0].waiting && a[0].root == "/x/my-app", "\(a[0])")
  precondition(a[1].title == "Chat - Outside of Project" && !a[1].working, "\(a[1])")
  let now = ISO8601DateFormatter().date(from: "2026-12-22T09:00:00+07:00")!
  let c = parseClaude("Current session: 0% used\nCurrent week (all models): 32% used · resets Dec 26 at 7am (Asia/Saigon)\nCurrent week (Fable): 95% used · resets Dec 22 at 12:30pm (Asia/Saigon)\n  84%  Start fresh", now: now)
  precondition(c.map(\.name) == ["5h limit", "Weekly limit", "Weekly limit · Fable"] && c.map(\.left) == [100, 68, 5] && c.map(\.reset) == ["", "3d 22h", "3h 30m"], "\(c)")
  precondition(timeLeft("Dec 22 at 12pm", zone: "Asia/Saigon", now: now.addingTimeInterval(-180)) == "3h 3m")
  precondition(timeLeft("Jan 2 at 9am", zone: "Asia/Saigon", now: now) == "11d 0h" && timeLeft("soon", zone: "Asia/Saigon") == "")
  precondition(iconApps("Claude and GPT models").count == 2 && iconApps("Gemini Helium High") == ["com.google.GeminiMacOS"] && iconApps("x").isEmpty && iconApps("haiku") == ["com.anthropic.claudefordesktop"])
  // a worktree's worker joins the project of the main checkout, under its Claude session
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("delegate-bar-\(getpid())")
  defer { try? FileManager.default.removeItem(at: tmp) }
  try FileManager.default.createDirectory(at: tmp.appendingPathComponent("app/.git"), withIntermediateDirectories: true)
  try FileManager.default.createDirectory(at: tmp.appendingPathComponent("lane/src"), withIntermediateDirectories: true)
  try "gitdir: \(tmp.path)/app/.git/worktrees/lane\n".write(to: tmp.appendingPathComponent("lane/.git"), atomically: true, encoding: .utf8)
  let root = projectRoot(tmp.path + "/lane/src")
  precondition(root == tmp.path + "/app" && projectRoot(tmp.path + "/app") == root, root)
  func agent(_ id: String, _ root: String, _ state: String, coordinator: Bool = false) -> Agent {
    Agent(id: id, tool: "", title: id, root: root, model: "", state: state, detail: nil, target: .thread(id), coordinator: coordinator)
  }
  let g = group([agent("w1", "/b", "running"), agent("c", "/b", "idle", coordinator: true), agent("w2", "/b", "waiting-input"), agent("x", "/a", "idle")])
  precondition(g.first { $0.id == "/b" }!.agents.map(\.id) == ["c", "w2", "w1"], "\(g)")
  func rested(_ id: String, _ minutes: Double) -> Project {
    var a = agent(id, id, "idle"); a.lastActive = now.addingTimeInterval(-minutes * 60); return Project(id: id, agents: [a])
  }
  let list = g + [rested("/5m", 5), rested("/2m", 2), rested("/50m", 50), rested("/61m", 61)]
  func ids(_ pinned: Set<String>) -> [[String]] { let r = arrange(list, pinned: pinned, now: now); return [r.main.map(\.id), r.more.map(\.id)] }
  precondition(ids([]) == [["/b", "/2m", "/5m"], ["/50m", "/61m", "/a"]], "\(ids([]))")
  precondition(ids(["/61m", "/gone"]) == [["/61m", "/gone", "/b"], ["/2m", "/5m", "/50m", "/a"]], "\(ids(["/61m", "/gone"]))")
  precondition([nil, "idle", "busy", "waiting"].map(claudeState) == ["idle", "idle", "running", "waiting-input"])
  precondition(idleText(now.addingTimeInterval(-3 * 86400 - 60), now: now) == t("nghỉ 3 ngày", "idle 3d"))
  print("ok")
}

if CommandLine.arguments.contains("--selftest") { try selftest(); exit(0) }
MainActor.assumeIsolated { NSApplication.shared.delegate = StatusBar.shared }
NSApplication.shared.setActivationPolicy(.accessory)
NSApplication.shared.run()
