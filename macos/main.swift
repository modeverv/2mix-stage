// 2MIX STAGE — native macOS shell.
// Starts the bundled Python server (Resources/server) on a free port and shows the UI in a WKWebView.
import AppKit
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    var server: Process?
    var outPipe = Pipe()
    var buffer = ""
    var serverURL: URL?
    let splash = NSTextField(labelWithString: "♪ 2MIX STAGE を起動中…")

    func applicationDidFinishLaunching(_ note: Notification) {
        buildMenu()
        buildWindow()
        startServer()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ note: Notification) {
        server?.terminate()
    }

    // MARK: - window

    func buildWindow() {
        let cfg = WKWebViewConfiguration()
        cfg.mediaTypesRequiringUserActionForPlayback = []
        cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")
        webView = WKWebView(frame: .zero, configuration: cfg)
        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        webView.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1320, height: 860),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "2MIX STAGE"
        // A real (dark) title bar: drag it to move the window.
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .visible
        window.isMovableByWindowBackground = false
        window.backgroundColor = NSColor(red: 0.043, green: 0.039, blue: 0.071, alpha: 1)
        window.minSize = NSSize(width: 1000, height: 640)
        window.setFrameAutosaveName("MainWindow")
        if !window.setFrameUsingName("MainWindow") { window.center() }
        window.contentView = webView
        window.appearance = NSAppearance(named: .darkAqua)

        splash.textColor = NSColor(white: 0.7, alpha: 1)
        splash.font = .systemFont(ofSize: 15, weight: .medium)
        splash.translatesAutoresizingMaskIntoConstraints = false
        webView.addSubview(splash)
        NSLayoutConstraint.activate([
            splash.centerXAnchor.constraint(equalTo: webView.centerXAnchor),
            splash.centerYAnchor.constraint(equalTo: webView.centerYAnchor),
        ])
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "2MIX STAGE について", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "2MIX STAGE を隠す", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "2MIX STAGE を終了", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu

        let editItem = NSMenuItem(); main.addItem(editItem)
        let edit = NSMenu(title: "編集")
        edit.addItem(withTitle: "取り消す", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "カット", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "コピー", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "ペースト", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "すべてを選択", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit

        let ctlItem = NSMenuItem(); main.addItem(ctlItem)
        let ctl = NSMenu(title: "コントロール")
        ctl.addItem(withTitle: "再生 / 一時停止", action: #selector(cmdPlay), keyEquivalent: "p")
        ctl.addItem(withTitle: "次の曲", action: #selector(cmdNext), keyEquivalent: String(Character(UnicodeScalar(NSRightArrowFunctionKey)!)))
        ctl.addItem(withTitle: "前の曲", action: #selector(cmdPrev), keyEquivalent: String(Character(UnicodeScalar(NSLeftArrowFunctionKey)!)))
        ctl.addItem(.separator())
        ctl.addItem(withTitle: "新着を集める", action: #selector(cmdCollect), keyEquivalent: "r")
        ctl.addItem(withTitle: "検索", action: #selector(cmdSearch), keyEquivalent: "f")
        ctl.addItem(.separator())
        ctl.addItem(withTitle: "ライブラリのフォルダを開く", action: #selector(cmdOpenData), keyEquivalent: "")
        ctl.addItem(withTitle: "Chrome で開く（ニコニコも自動再生）", action: #selector(cmdOpenChrome), keyEquivalent: "o")
        ctlItem.submenu = ctl

        let winItem = NSMenuItem(); main.addItem(winItem)
        let win = NSMenu(title: "ウインドウ")
        win.addItem(withTitle: "しまう", action: #selector(NSWindow.miniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: "フルスクリーン", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f").keyEquivalentModifierMask = [.command, .control]
        win.addItem(withTitle: "再読み込み", action: #selector(cmdReload), keyEquivalent: "")
        winItem.submenu = win
        NSApp.windowsMenu = win
        NSApp.mainMenu = main
    }

    func js(_ code: String) { webView.evaluateJavaScript(code, completionHandler: nil) }
    @objc func cmdPlay() { js("togglePlay()") }
    @objc func cmdNext() { js("next(false)") }
    @objc func cmdPrev() { js("prev()") }
    @objc func cmdCollect() { js("document.getElementById('collectBtn').click()") }
    @objc func cmdSearch() { js("document.getElementById('q').focus()") }
    @objc func cmdReload() { if let u = serverURL { webView.load(URLRequest(url: u)) } }
    @objc func cmdOpenChrome() {
        guard let u = serverURL else { return }
        for app in ["Google Chrome", "Microsoft Edge", "Brave Browser"] where FileManager.default.fileExists(atPath: "/Applications/\(app).app") {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            p.arguments = ["-na", app, "--args", "--app=\(u.absoluteString)", "--window-size=1320,860"]
            try? p.run()
            return
        }
        NSWorkspace.shared.open(u)
    }
    @objc func cmdOpenData() {
        NSWorkspace.shared.open(FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".karaoke2mix"))
    }

    // MARK: - python server

    func startServer() {
        guard let res = Bundle.main.resourceURL?.appendingPathComponent("server") else { return fail("Resources/server がありません") }
        let p = Process()
        // Login shell so Homebrew / mise / pyenv python3 on the user's PATH is found.
        p.executableURL = URL(fileURLWithPath: "/bin/zsh")
        p.arguments = ["-lc", "exec python3 -u app.py --port 0 --no-open --exit-with-parent"]
        p.currentDirectoryURL = res
        p.standardOutput = outPipe
        p.standardError = outPipe
        outPipe.fileHandleForReading.readabilityHandler = { [weak self] h in
            let data = h.availableData
            guard !data.isEmpty, let s = String(data: data, encoding: .utf8) else { return }
            DispatchQueue.main.async { self?.onOutput(s) }
        }
        p.terminationHandler = { [weak self] proc in
            DispatchQueue.main.async {
                if self?.serverURL == nil { self?.fail("サーバーが起動できませんでした (exit \(proc.terminationStatus))\n\(self?.buffer.suffix(800) ?? "")") }
            }
        }
        do { try p.run(); server = p } catch { fail("python3 を起動できません: \(error.localizedDescription)") }
    }

    func onOutput(_ s: String) {
        buffer += s
        if buffer.count > 20000 { buffer = String(buffer.suffix(10000)) }
        guard serverURL == nil, let r = buffer.range(of: #"READY (http://\S+)"#, options: .regularExpression) else { return }
        let urlStr = String(buffer[r].dropFirst("READY ".count))
        guard let u = URL(string: urlStr) else { return }
        serverURL = u
        webView.load(URLRequest(url: u))
    }

    func fail(_ msg: String) {
        splash.stringValue = "起動エラー"
        let a = NSAlert()
        a.messageText = "2MIX STAGE を起動できませんでした"
        a.informativeText = msg + "\n\npython3 (3.9 以上) がインストールされているか確認してください。"
        a.runModal()
        NSApp.terminate(nil)
    }

    // MARK: - web delegates

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { splash.isHidden = true }

    // target=_blank links (元ページを開く) → default browser
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = action.request.url { NSWorkspace.shared.open(u) }
        return nil
    }

    // Keep the top frame on the local server; anything else opens in the browser.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.targetFrame?.isMainFrame == true, let u = action.request.url,
           let host = u.host, host != "localhost", host != "127.0.0.1" {
            NSWorkspace.shared.open(u)
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
