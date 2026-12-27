import Flutter
import UIKit
import LocalAuthentication
import Security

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
      FlutterMethodChannel(name: "point/biometrics", binaryMessenger: registrar.messenger())
        .setMethodCallHandler(PointBiometrics.handle)
    }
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
