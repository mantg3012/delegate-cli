import SwiftUI

// Icons come from the apps installed on this Mac, so no logo is shipped here.
func iconApps(_ name: String) -> [String] {
  [("antigravity", "com.google.antigravity"), ("gemini", "com.google.GeminiMacOS"), ("claude|haiku|sonnet|opus|fable", "com.anthropic.claudefordesktop"),
   ("gpt", "com.openai.codex"), ("codex", "com.openai.codex")].filter { $0.0.split(separator: "|").contains { name.localizedCaseInsensitiveContains($0) } }.map(\.1)
}

struct ModelIcon: View {
  let name: String
  var body: some View {
    let images = iconApps(name).compactMap { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) }.map { NSWorkspace.shared.icon(forFile: $0.path) }
    HStack(spacing: 2) {
      if images.isEmpty { Image(systemName: "cpu").frame(width: 18, height: 18) }
      ForEach(images.indices, id: \.self) { Image(nsImage: images[$0]).resizable().frame(width: 18, height: 18) }
    }.accessibilityHidden(true)
  }
}

func limitName(_ name: String) -> String {
  name.replacingOccurrences(of: "Weekly limit", with: t("Tuần", "Weekly")).replacingOccurrences(of: "5h limit", with: t("5 giờ", "5 hours"))
}

// A soft plate under the pointer, darker while pressed. Projects, agents and quota lines are quiet: they fill the panel,
// so a plate that comes and goes on them reads as flicker.
struct HoverStyle: ButtonStyle {
  var icon = false, quiet = false
  func makeBody(configuration: Configuration) -> some View { Plate(configuration: configuration, icon: icon, quiet: quiet) }
  struct Plate: View {
    let configuration: Configuration, icon: Bool, quiet: Bool
    @State private var hover = false
    @Environment(\.isEnabled) private var enabled
    var body: some View {
      configuration.label
        .frame(width: icon ? 24 : nil, height: icon ? 24 : nil)
        .padding(.vertical, icon ? 0 : 4).padding(.horizontal, icon ? 0 : 6)
        .background(Color.primary.opacity(!enabled || quiet ? 0 : configuration.isPressed ? 0.2 : hover ? 0.1 : 0), in: RoundedRectangle(cornerRadius: 6))
        .contentShape(Rectangle()).onHover { hover = $0 }
    }
  }
}

struct IconButton: View {
  let title: String, symbol: String, action: () -> Void
  var body: some View {
    Button(title, systemImage: symbol, action: action).labelStyle(.iconOnly).buttonStyle(HoverStyle(icon: true)).foregroundStyle(.secondary).help(title)
  }
}

struct Chevron: View {
  let open: Bool
  var body: some View { Image(systemName: "chevron.right").font(.caption2.bold()).foregroundStyle(.tertiary).rotationEffect(.degrees(open ? 90 : 0)).frame(width: 10) }
}

extension View {
  // Status icons share the axis of the 24 pt icon buttons, which reach 6 pt further right than a row's content.
  func statusColumn() -> some View { frame(width: 24).padding(.trailing, -6) }
  func card() -> some View { padding(4).background(.quinary, in: RoundedRectangle(cornerRadius: 10)) }
}

// name | bar | time to reset | percent, in the same columns on every line
struct LimitLine<Name: View>: View {
  let limit: Limit
  @ViewBuilder let name: Name
  var body: some View {
    HStack(spacing: 8) {
      name.frame(width: 134, alignment: .leading)
      ProgressView(value: Double(min(limit.left, 100)), total: 100).tint(limit.left < 20 ? .red : .accentColor)
      Text(limit.reset).font(.caption).foregroundStyle(.secondary).frame(width: 50, alignment: .trailing)
      Text("\(limit.left)%").monospacedDigit().foregroundStyle(limit.left < 20 ? .red : .primary).frame(width: 42, alignment: .trailing)
    }.lineLimit(1).accessibilityElement(children: .combine)
      .help("\(limit.group) · \(limitName(limit.name))" + (limit.reset.isEmpty ? "" : " · " + t("reset sau", "resets in") + " " + limit.reset))
  }
}

// One subscription. Closed: its tightest limit. Open: every limit, by model family.
struct QuotaSection: View {
  let name: String, limits: [Limit]
  @AppStorage private var open: Bool
  init(name: String, limits: [Limit]) {
    self.name = name; self.limits = limits
    _open = AppStorage(wrappedValue: false, "open " + name)
  }
  var body: some View {
    let groups = limits.map(\.group).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
    VStack(alignment: .leading, spacing: 4) {
      if let low = limits.min(by: { $0.left < $1.left }) {
        Button { open.toggle() } label: {
          LimitLine(limit: low) { HStack(spacing: 6) { Chevron(open: open); ModelIcon(name: name); Text(name) } }
        }.buttonStyle(HoverStyle(quiet: true)).accessibilityValue(open ? t("Đang mở", "Open") : t("Đang đóng", "Closed"))
      }
      if open {
        ForEach(groups, id: \.self) { group in
          if groups.count > 1 { HStack(spacing: 6) { ModelIcon(name: group); Text(group) }.font(.caption).foregroundStyle(.secondary).padding(.leading, 22) }
          ForEach(limits.filter { $0.group == group }) { l in LimitLine(limit: l) { Text(limitName(l.name)).foregroundStyle(.secondary).padding(.leading, 40) }.padding(.horizontal, 6) }
        }.font(.callout)
      }
    }
  }
}

struct AgentRow: View {
  let agent: Agent, open: () -> Void
  private var status: (text: String, color: Color, symbol: String) {
    switch agent.state {
    case "waiting-input": (t("Chờ duyệt", "Needs approval"), .orange, "hand.raised.fill")
    case "running": (t("Đang chạy", "Running"), .green, "play.circle.fill")
    case "idle-bg": (t("Chạy nền", "In background"), .teal, "gearshape.2.fill")
    case "queued": (t("Xếp hàng", "Queued"), .blue, "hourglass")
    default: (t("Rảnh", "Idle"), .secondary, "moon.zzz.fill")
    }
  }
  var body: some View {
    Button(action: open) {
      HStack(alignment: .top, spacing: 8) {
        // the line ties a worker to the Claude session above it
        if !agent.coordinator { Rectangle().fill(.quaternary).frame(width: 2).padding(.leading, 8) }
        ModelIcon(name: agent.model)
        VStack(alignment: .leading, spacing: 1) {
          HStack(spacing: 5) {
            Text(agent.title).lineLimit(1).foregroundStyle(agent.working ? .primary : .secondary)
            Spacer(minLength: 8)
            // idle is the quiet default: only its icon, so what runs stands out
            Group {
              if agent.working { Text(status.text) }
              Image(systemName: status.symbol).statusColumn()
            }.font(.caption).foregroundStyle(status.color)
          }
          if !agent.coordinator { Text("\(agent.tool) · \(agent.model)").font(.caption).foregroundStyle(.secondary).lineLimit(1) }
          if let d = agent.detail, !d.isEmpty { Text(d).font(.caption.monospaced()).foregroundStyle(agent.waiting ? .primary : .secondary).lineLimit(agent.waiting ? 2 : 1) }
        }
      }.fixedSize(horizontal: false, vertical: true)
    }
    .buttonStyle(HoverStyle(quiet: true))
    .help(agent.title + "\n" + (agent.detail.map { $0 + "\n" } ?? "") + status.text + " · " + t("Bấm để mở chat", "Click to open the chat"))
    .accessibilityElement(children: .combine).accessibilityAddTraits(.isButton).accessibilityValue(status.text)
  }
}

struct ProjectSection: View {
  let project: Project
  @ObservedObject var model: Model
  let close: () -> Void
  @AppStorage private var expanded: Bool
  @State private var hover = false
  init(project: Project, model: Model, close: @escaping () -> Void) {
    self.project = project; self.model = model; self.close = close
    _expanded = AppStorage(wrappedValue: true, "open project " + project.id)
  }
  // how many wait, how many run; at rest, for how long
  private var summary: [(text: String, color: Color, symbol: String, label: String)] {
    let waiting = project.agents.filter(\.waiting).count, running = project.working - waiting
    if project.working == 0 {
      let rest = project.lastActive.map { idleText($0) } ?? ""
      return [(rest, .secondary, "moon.zzz.fill", project.agents.isEmpty ? t("Chưa có agent", "No agents") : t("Nghỉ", "Idle") + " " + rest)]
    }
    return [("\(waiting)", .orange, "hand.raised.fill", t("\(waiting) chờ duyệt", "\(waiting) waiting for approval")),
            ("\(running)", .green, "play.circle.fill", t("\(running) đang chạy", "\(running) running"))].filter { $0.0 != "0" }
  }
  private var pinned: Bool { model.pinned.contains(project.id) }
  private var pinTitle: String { pinned ? t("Bỏ ghim", "Unpin") : t("Ghim lên đầu", "Pin to top") }
  private var hideTitle: String { t("Ẩn project (tự hiện lại khi có agent chạy)", "Hide project (returns when an agent works in it)") }
  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 0) {
        Button { expanded.toggle() } label: {
          HStack(spacing: 6) {
            Chevron(open: expanded)
            Text(project.name).fontWeight(.semibold).lineLimit(1)
            if pinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary).accessibilityLabel(t("Đã ghim", "Pinned")) }
            Spacer()
            HStack(spacing: 10) {
              ForEach(summary, id: \.symbol) { s in
                // only the last icon sits in the status column; one before it stays close to its own number
                HStack(spacing: 5) {
                  Text(s.text).monospacedDigit()
                  if s.symbol == summary.last?.symbol { Image(systemName: s.symbol).statusColumn() } else { Image(systemName: s.symbol) }
                }.font(.caption).foregroundStyle(s.color).accessibilityElement(children: .ignore).accessibilityLabel(s.label)
              }
            }.opacity(hover ? 0 : 1)
          }
        }.buttonStyle(HoverStyle(quiet: true)).help(([project.id] + summary.map(\.label)).joined(separator: "\n")).accessibilityValue(expanded ? t("Đang mở", "Open") : t("Đang đóng", "Closed"))
      }
      .frame(height: 26)
      // over the status text, not beside it: nothing moves when the pointer comes or goes
      .overlay(alignment: .trailing) {
        HStack(spacing: 0) {
          IconButton(title: pinTitle, symbol: pinned ? "pin.slash" : "pin") { model.pin(project) }
          if project.working == 0 { IconButton(title: hideTitle, symbol: "xmark") { model.hide(project) } }
        }.opacity(hover ? 1 : 0).allowsHitTesting(hover)
      }
      if expanded { ForEach(project.agents) { a in AgentRow(agent: a) { model.open(a); close() } } }
    }
    .card().onHover { hover = $0 }
    // the same actions without a pointer over the card, for the keyboard and VoiceOver
    .contextMenu {
      Button(pinTitle) { model.pin(project) }
      if project.working == 0 { Button(t("Ẩn project", "Hide project")) { model.hide(project) } }
    }
  }
}

struct SettingRow<Control: View>: View {
  let title: String, symbol: String
  @ViewBuilder let control: Control
  var body: some View {
    HStack(spacing: 8) {
      Image(systemName: symbol).foregroundStyle(.secondary).frame(width: 18).accessibilityHidden(true)
      Text(title).lineLimit(1)
      Spacer(minLength: 8)
      control.labelsHidden().controlSize(.small).accessibilityLabel(title)
    }.frame(height: 30).padding(.horizontal, 6)
  }
}

struct Settings: View {
  @ObservedObject var model: Model
  @AppStorage("language") private var lang = language
  @AppStorage("awayHours") private var hours = 2
  @AppStorage("notify") private var notify = true
  var body: some View {
    VStack(spacing: 0) {
      SettingRow(title: t("Ngôn ngữ", "Language"), symbol: "globe") {
        Picker("", selection: $lang) { ForEach(["vi", "en"], id: \.self) { Text(languages[$0]!).tag($0) } }.pickerStyle(.segmented).fixedSize()
      }
      Divider()
      SettingRow(title: t("Thông báo khi chờ duyệt", "Notify when approval is needed"), symbol: "bell") { Toggle("", isOn: $notify).toggleStyle(.switch) }
      Divider()
      SettingRow(title: t("Out of desk tự tắt sau", "Out of desk ends after"), symbol: "timer") {
        Picker("", selection: $hours) { ForEach([1, 2, 4, 8], id: \.self) { Text(t("\($0) giờ", $0 == 1 ? "1 hour" : "\($0) hours")).tag($0) } }.fixedSize()
      }
      Divider()
      SettingRow(title: t("Lệnh được tự duyệt", "Auto-approved commands"), symbol: "checklist") { Button(t("Sửa…", "Edit…")) { model.show { try approveFile() } } }
      Divider()
      SettingRow(title: t("Nhật ký duyệt", "Approval log"), symbol: "doc.text") {
        Button(t("Mở…", "Open…")) { model.show { approvalLog } }.disabled(!FileManager.default.fileExists(atPath: approvalLog.path))
      }
    }.font(.callout)
  }
}

struct Panel: View {
  @ObservedObject var model: Model
  var close: () -> Void = {}
  @AppStorage("open Quota") private var quotaOpen = true
  @AppStorage("language") private var lang = language
  @State private var settings = false
  @State private var showMore = false
  @State private var listHeight: CGFloat = 0
  private var quotas: [Account] {
    (model.claude + [Account(id: "Antigravity", limits: model.agQuota), Account(id: "Codex", limits: model.codexQuota)]).filter { !$0.limits.isEmpty }
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      header
      if settings { Settings(model: model).card() }
      away
      VStack(spacing: 4) {
        ScrollView { projects.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { listHeight = $0 } }.frame(height: min(listHeight, 400))
        moreButton
      }
      quota
      ForEach(model.errors.sorted(by: <), id: \.key) { Text("\($0.key): \($0.value)").font(.caption).foregroundStyle(.red).lineLimit(3) }
    }
    .id(lang) // t() is not observed: a new language rebuilds every text
    .focusEffectDisabled() // the first button is focused when the panel opens, which drew a ring around it
    .padding(12).frame(width: 380)
  }

  private var header: some View {
    HStack(spacing: 2) {
      Text(model.working == 0 ? t("Không có agent đang chạy", "No agents running") : t("\(model.working) agent đang chạy", model.working == 1 ? "1 agent running" : "\(model.working) agents running")).font(.headline)
      Spacer()
      IconButton(title: t("Cài đặt", "Settings"), symbol: settings ? "gearshape.fill" : "gearshape") { settings.toggle() }
      IconButton(title: t("Thoát Delegate Bar", "Quit Delegate Bar"), symbol: "power") { NSApplication.shared.terminate(nil) }
    }.padding(.leading, 10).padding(.trailing, 4)
  }

  private var away: some View {
    HStack(spacing: 8) {
      Image(systemName: "figure.walk").frame(width: 18).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 1) {
        Text("Out of desk")
        if let until = model.awayUntil {
          Text(t("Tự duyệt lệnh trong danh sách tới", "Approving listed commands until") + " " + until.formatted(date: .omitted, time: .shortened) + t(" · chỉ Antigravity", " · Antigravity only"))
            .font(.caption).foregroundStyle(.orange)
        }
      }
      Spacer(minLength: 8)
      Toggle("Out of desk", isOn: Binding(get: { model.awayUntil != nil }, set: { model.setAway($0) })).labelsHidden().toggleStyle(.switch).controlSize(.small)
    }.padding(.horizontal, 6).frame(minHeight: 30).card()
  }

  private var projects: some View {
    let (main, more) = model.projects
    return VStack(alignment: .leading, spacing: 6) {
      if main.isEmpty { Text(t("Không có project nào hoạt động trong 1 giờ qua.", "No project was active in the last hour.")).font(.callout).foregroundStyle(.secondary).padding(.leading, 10) }
      ForEach(main) { ProjectSection(project: $0, model: model, close: close) }
      if showMore {
        ForEach(more) { ProjectSection(project: $0, model: model, close: close) }
        if !model.hidden.isEmpty {
          Button(t("Hiện lại \(model.hidden.count) project đã ẩn", "Restore \(model.hidden.count) hidden projects")) { model.hidden = [] }.buttonStyle(HoverStyle()).font(.callout).foregroundStyle(.secondary).padding(.horizontal, 4)
        }
      }
    }
  }

  @ViewBuilder private var moreButton: some View {
    let more = model.projects.more, running = more.filter { $0.working > 0 }.count, count = more.count + model.hidden.count
    if count > 0 {
      Button { showMore.toggle() } label: {
        HStack(spacing: 6) {
          Chevron(open: showMore)
          Text(showMore ? t("Thu gọn", "Show less") : t("Xem thêm \(count) project", count == 1 ? "Show 1 more project" : "Show \(count) more projects") + (running > 0 ? t(" (\(running) đang chạy)", " (\(running) running)") : ""))
          Spacer()
        }.font(.callout).foregroundStyle(.secondary)
      }.buttonStyle(HoverStyle()).padding(.horizontal, 4)
    }
  }

  private var quota: some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 4) {
        Button { quotaOpen.toggle() } label: {
          HStack(spacing: 6) {
            Chevron(open: quotaOpen)
            Text(t("Quota còn lại", "Quota left")).fontWeight(.semibold)
            Spacer()
            // closed: the tightest limit of each subscription, so a low one still shows
            if !quotaOpen {
              ForEach(quotas) { q in
                let left = q.limits.map(\.left).min() ?? 0
                HStack(spacing: 3) { ModelIcon(name: q.id); Text("\(left)%").font(.callout).monospacedDigit().foregroundStyle(left < 20 ? .red : .primary) }
                  .help(q.id).accessibilityElement(children: .ignore).accessibilityLabel("\(q.id): \(left)%")
              }
            } else if let at = model.quotaAt { Text(at, style: .time).font(.caption).foregroundStyle(.secondary) }
          }
        }.buttonStyle(HoverStyle(quiet: true)).accessibilityValue(quotaOpen ? t("Đang mở", "Open") : t("Đang đóng", "Closed"))
        if model.loadingQuota { ProgressView().controlSize(.small).frame(width: 24, height: 24) }
        else { IconButton(title: t("Làm mới quota", "Refresh quota"), symbol: "arrow.clockwise") { Task { await model.refreshQuota(force: true) } } }
      }
      if quotaOpen { ForEach(quotas) { QuotaSection(name: $0.id, limits: $0.limits) } }
    }.card()
  }
}
