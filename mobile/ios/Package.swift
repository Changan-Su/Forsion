// swift-tools-version: 5.9
import PackageDescription

// Only for `swift test` (npm run test:iosunit): the app compiles the same files through App.xcodeproj, not this package.
// Everything under Unit/Core must build without UIKit and Capacitor.
let package = Package(
    name: "ForsionUnitCore",
    platforms: [.macOS(.v13), .iOS(.v16)],
    targets: [
        .target(name: "UnitCore", path: "App/App/Native/Unit/Core"),
        .testTarget(name: "UnitCoreTests", dependencies: ["UnitCore"], path: "Tests/UnitCoreTests"),
    ]
)
