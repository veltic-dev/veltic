import SwiftUI
import UIKit
import VelticKit

/// The companion's palette: the mockups' dark neutral tokens (mockups-mvp/styles.css) with
/// their light counterparts. Lavender marks selection, mint healthy activity, amber attention;
/// primary actions use the near-white primary, never lavender.
enum Palette {
    static let bg = dynamic(light: 0xF7F7F9, dark: 0x191A1D)
    static let panel = dynamic(light: 0xFFFFFF, dark: 0x1E1F23)
    static let raised = dynamic(light: 0xF1F1F4, dark: 0x25262B)
    static let raisedHover = dynamic(light: 0xEAEAEF, dark: 0x2A2B31)
    static let sunken = dynamic(light: 0xF0F0F3, dark: 0x17181B)
    static let borderSoft = dynamic(light: 0xEBEBEF, dark: 0x2A2B31)
    static let border = dynamic(light: 0xE0E0E6, dark: 0x36383E)
    static let borderStrong = dynamic(light: 0x80838E, dark: 0x676A75)
    static let text = dynamic(light: 0x1A1B1F, dark: 0xEDEDEF)
    static let muted = dynamic(light: 0x5F626C, dark: 0x999CA8)
    static let faint = dynamic(light: 0x868994, dark: 0x6C6F7A)
    static let accent = dynamic(light: 0x5A5FD0, dark: 0xB5BAF5)
    static let accentBg = dynamic(light: 0xE4E5FB, dark: 0x303044)
    static let accentWash = dynamic(light: 0xF0F0FD, dark: 0x2A2A38)
    static let accentText = dynamic(light: 0x3C40A3, dark: 0xCFD0EE)
    static let green = dynamic(light: 0x217A4E, dark: 0x91D8B3)
    static let amber = dynamic(light: 0x8F5C08, dark: 0xEDC184)
    static let amberWash = dynamic(light: 0xFCF5E7, dark: 0x25221B)
    static let amberLine = dynamic(light: 0xEAD5A6, dark: 0x5A4A2C)
    static let onAmber = dynamic(light: 0xFFFFFF, dark: 0x1A1B1F)
    static let red = dynamic(light: 0xC0373F, dark: 0xEF9B9E)
    static let redLine = dynamic(light: 0xEFC6C8, dark: 0x5A3538)
    static let primary = dynamic(light: 0x1C1D22, dark: 0xE5E5EB)
    static let onPrimary = dynamic(light: 0xFFFFFF, dark: 0x191A1D)
    static let addedBg = dynamic(light: 0xE5F3EA, dark: 0x1C2A23)
    static let removedBg = dynamic(light: 0xFBE9EA, dark: 0x2D1E20)

    static func dynamic(light: UInt32, dark: UInt32) -> Color {
        Color(UIColor { traits in
            UIColor(hex: traits.userInterfaceStyle == .dark ? dark : light)
        })
    }

    /// The project identity colors (ID_COLORS in packages/shared).
    static func project(_ key: String?) -> Color {
        let hex: UInt32 =
            switch key {
            case "sage": 0x5FA47F
            case "clay": 0xC4865F
            case "sky": 0x5B9BD5
            case "rose": 0xD0708F
            case "amber": 0xD2A040
            case "teal": 0x45A79E
            case "slate": 0x8A90A0
            default: 0x8E8BE3
            }
        return Color(UIColor(hex: hex))
    }

    static func status(_ status: WorkspaceStatus, atLimit: Bool = false) -> Color {
        switch status {
        case .running, .starting: green
        case .waiting: amber
        case .paused: atLimit ? amber : faint
        case .failed: red
        case .done: accent
        case .stopped, .unknown: faint
        }
    }
}

extension UIColor {
    convenience init(hex: UInt32) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

extension WorkspaceStatus {
    /// The label a row shows, with "Limit reached" for an agent paused at its limit.
    func tag(atLimit: Bool) -> String {
        if self == .paused, atLimit { return "Limit reached" }
        return label
    }
}

extension View {
    /// The app background behind scroll views and lists.
    func screenBackground() -> some View {
        background(Palette.bg.ignoresSafeArea())
    }
}
