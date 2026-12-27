import Foundation
import UIKit

/// The server's address and the sign-in token, read by native code itself. Neither is taken from the page: a script that
/// could name the address could have the phone's credentials sent anywhere.
struct NativeConfig: UnitEnvironment {
    /// `public/forsion-native.json`, written by the build (mobile/vite.config.ts). nil when missing or not acceptable.
    let apiBase: String? = {
        guard let file = Bundle.main.url(forResource: "forsion-native", withExtension: "json", subdirectory: "public"),
              let data = try? Data(contentsOf: file),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return RelayPaths.checkApiBase(object["apiBase"] as? String)
    }()

    /// Where @capacitor/preferences keeps what mobile/src/capacitorAuth.ts stores.
    var token: String? {
        let token = UserDefaults.standard.string(forKey: "CapacitorStorage.forsion_token")
        return token?.isEmpty == false ? token : nil
    }

    /// "iPhone" or "iPad": since iOS 16 the name the user gave the phone needs an entitlement from Apple.
    let deviceName = UIDevice.current.model
}
