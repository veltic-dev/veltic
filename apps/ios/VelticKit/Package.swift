// swift-tools-version: 6.2
import PackageDescription

/* The companion's logic: the /v1 client, models, sign-in, realtime and the feature view
   models. The app target only holds SwiftUI views. No third-party dependencies. */
let package = Package(
    name: "VelticKit",
    platforms: [.iOS(.v26), .macOS(.v15)],
    products: [.library(name: "VelticKit", targets: ["VelticKit"])],
    targets: [
        .target(name: "VelticKit"),
        .testTarget(
            name: "VelticKitTests",
            dependencies: ["VelticKit"],
            resources: [.copy("Fixtures")]
        ),
    ]
)
