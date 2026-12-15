import ExpoModulesCore
import UIKit

public class ChatEdgeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ChatEdge")

    View(ChatEdgeView.self) {
      Prop("dark") { (view, dark: Bool) in
        view.overrideUserInterfaceStyle = dark ? .dark : .light
      }
      Prop("strengths") { (view, strengths: [Double]) in
        view.setStrengths(strengths)
      }
    }

    View(ChatScrollAnchor.self) {}

    #if targetEnvironment(simulator)
    Function("measureChatPush") {
      let start = CACurrentMediaTime()
      DispatchQueue.main.async {
        ChatPushSampler(start: start).watch()
      }
    }
    #endif
  }
}

/// UIKit copies the mask onto each part of the effect. Masking an ancestor instead makes the blur disappear.
private final class FadeMask: UIView {
  override class var layerClass: AnyClass { CAGradientLayer.self }
}

final class ChatEdgeView: ExpoView {
  private let blur = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterial))
  private let fade = FadeMask()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    addSubview(blur)
  }

  func setStrengths(_ strengths: [Double]) {
    guard let gradient = fade.layer as? CAGradientLayer else { return }
    gradient.colors = strengths.map { UIColor.white.withAlphaComponent(CGFloat($0)).cgColor }
    applyMask()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard blur.frame != bounds else { return }
    blur.frame = bounds
    applyMask()
  }

  private func applyMask() {
    guard !blur.bounds.isEmpty else { return }
    // The mask has to be assigned again after a rotation or a change in the header's height.
    fade.frame = blur.bounds
    blur.mask = nil
    blur.mask = fade
  }
}

/// The screen's scroll-edge setting can run before the chat mounts its list. Its permanent list header
/// finds the actual enclosing scroll view even under the keyboard controller and a wallpaper.
final class ChatScrollAnchor: ExpoView {
  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard #available(iOS 26.0, *), window != nil else { return }
    var parent = superview
    while let view = parent {
      if let scroll = view as? UIScrollView {
        scroll.topEdgeEffect.isHidden = true
        #if targetEnvironment(simulator)
        ChatPushSampler.list = scroll
        #endif
        return
      }
      parent = view.superview
    }
  }
}
