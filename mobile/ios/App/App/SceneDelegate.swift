import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = DenmokuBridgeViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

/// 2MIX STAGE デンモク: the connect screen (bundled) navigates the WebView to the desktop's
/// http://<ip>:<port>/denmoku.html. A left-edge swipe goes back in WebView history, i.e. back to the
/// connect screen ("接続先を変える") without injecting anything into the remote page.
class DenmokuBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        webView?.allowsBackForwardNavigationGestures = true
        webView?.isOpaque = false
        webView?.backgroundColor = UIColor(red: 0x0b / 255, green: 0x0a / 255, blue: 0x12 / 255, alpha: 1)
        webView?.scrollView.backgroundColor = webView?.backgroundColor
    }
}
