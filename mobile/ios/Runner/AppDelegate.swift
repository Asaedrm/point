import Flutter
import UIKit
import LocalAuthentication
import Security
import CoreLocation

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    if let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "PointBiometrics") {
      let location = BranchLocation()
      FlutterMethodChannel(name: "point/branch-location", binaryMessenger: registrar.messenger())
        .setMethodCallHandler(location.handle)
      FlutterMethodChannel(name: "point/sign-in", binaryMessenger: registrar.messenger())
        .setMethodCallHandler { call, result in
          guard call.method == "open" else { result(FlutterMethodNotImplemented); return }
          guard let raw = call.arguments as? String,
                let url = URL(string: raw), url.scheme == "https",
                let host = url.host, ["accounts.google.com", "appleid.apple.com"].contains(host),
                url.user == nil, url.password == nil, url.port == nil, url.fragment == nil
          else { result(FlutterError(code: "browser", message: nil, details: nil)); return }
          UIApplication.shared.open(url, options: [:]) { opened in result(opened) }
        }
      FlutterMethodChannel(name: "point/share", binaryMessenger: registrar.messenger())
        .setMethodCallHandler { call, result in
          guard call.method == "text" else { result(FlutterMethodNotImplemented); return }
          guard let text = call.arguments as? String, !text.isEmpty, text.utf16.count <= 60000,
                let scene = UIApplication.shared.connectedScenes
                  .first(where: { $0.activationState == .foregroundActive }) as? UIWindowScene,
                var owner = scene.windows.first(where: { $0.isKeyWindow })?.rootViewController
          else { result(false); return }
          while let presented = owner.presentedViewController { owner = presented }
          let sheet = UIActivityViewController(activityItems: [text], applicationActivities: nil)
          if let popover = sheet.popoverPresentationController {
            popover.sourceView = owner.view
            popover.sourceRect = CGRect(x: owner.view.bounds.midX, y: owner.view.bounds.midY,
                                        width: 1, height: 1)
            popover.permittedArrowDirections = []
          }
          owner.present(sheet, animated: true)
          result(true)
        }
      FlutterMethodChannel(name: "point/biometrics", binaryMessenger: registrar.messenger())
        .setMethodCallHandler(PointBiometrics.handle)
    }
  }
}

private final class BranchLocation: NSObject, CLLocationManagerDelegate {
  private var manager: CLLocationManager?
  private var reply: FlutterResult?
  private var timer: Timer?

  func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    if call.method == "cancel" {
      finish(nil, reason: "cancelled")
      result(nil)
      return
    }
    guard call.method == "current" else { result(FlutterMethodNotImplemented); return }
    guard reply == nil else { result(FlutterError(code: "busy", message: nil, details: nil)); return }
    reply = result
    let source = CLLocationManager()
    manager = source
    source.desiredAccuracy = kCLLocationAccuracyHundredMeters
    source.delegate = self
    // The initial delegate callback also handles existing permissions.
  }

  private func authorize(_ source: CLLocationManager, _ status: CLAuthorizationStatus) {
    guard source === manager else { return }
    switch status {
    case .notDetermined:
      source.requestWhenInUseAuthorization()
    case .authorizedAlways, .authorizedWhenInUse:
      guard timer == nil else { return }
      timer = Timer.scheduledTimer(withTimeInterval: 20, repeats: false) { [weak self] _ in
        self?.finish(nil)
      }
      source.requestLocation()
    default:
      finish(nil, reason: "denied")
    }
  }

  @available(iOS 14.0, *)
  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    authorize(manager, manager.authorizationStatus)
  }

  func locationManager(_ manager: CLLocationManager, didChangeAuthorization status: CLAuthorizationStatus) {
    if #available(iOS 14.0, *) { return }
    authorize(manager, status)
  }

  func locationManager(_ source: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    guard source === manager else { return }
    guard let fix = locations.last, fix.horizontalAccuracy >= 0,
          abs(fix.timestamp.timeIntervalSinceNow) < 60 else { finish(nil); return }
    finish([fix.coordinate.latitude, fix.coordinate.longitude])
  }

  func locationManager(_ source: CLLocationManager, didFailWithError error: Error) {
    if source === manager { finish(nil) }
  }

  private func finish(_ coordinates: [Double]?, reason: String = "unavailable") {
    guard let result = reply else { return }
    reply = nil
    timer?.invalidate()
    timer = nil
    manager?.delegate = nil
    manager?.stopUpdatingLocation()
    manager = nil
    if let value = coordinates { result(value) }
    else { result(FlutterError(code: reason, message: nil, details: nil)) }
  }
}

private enum PointBiometrics {
  static let item: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "point.pos.biometric.v1",
    kSecAttrAccount as String: "session"
  ]

  static func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    let context = LAContext()
    context.localizedFallbackTitle = ""
    let failure = FlutterError(code: "unavailable", message: nil, details: nil)
    switch call.method {
    case "available":
      result(context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil))
    case "clear":
      let status = SecItemDelete(item as CFDictionary)
      result(status == errSecSuccess || status == errSecItemNotFound ? nil : failure)
    case "save":
      guard let value = call.arguments as? String,
            let access = SecAccessControlCreateWithFlags(nil,
              kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .biometryCurrentSet, nil)
      else { result(failure); return }
      context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics,
                             localizedReason: "Activa el acceso rápido a Cobrario") { ok, _ in
        DispatchQueue.main.async {
          guard ok else {
            result(FlutterError(code: "cancelled", message: nil, details: nil))
            return
          }
          var query = item
          query[kSecValueData as String] = Data(value.utf8)
          query[kSecAttrAccessControl as String] = access
          SecItemDelete(item as CFDictionary)
          if SecItemAdd(query as CFDictionary, nil) == errSecSuccess {
            result(true)
          } else { result(failure) }
        }
      }
    case "read":
      DispatchQueue.global(qos: .userInitiated).async {
        var query = item
        context.localizedReason = "Confirma tu identidad para entrar a Cobrario"
        query[kSecUseAuthenticationContext as String] = context
        query[kSecReturnData as String] = true
        var object: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &object)
        DispatchQueue.main.async {
          if status == errSecSuccess, let data = object as? Data,
             let value = String(data: data, encoding: .utf8) {
            result(value)
          } else {
            result(FlutterError(code: status == errSecItemNotFound ? "unavailable" : "cancelled",
                                message: nil, details: nil))
          }
        }
      }
    default: result(FlutterMethodNotImplemented)
    }
  }
}
