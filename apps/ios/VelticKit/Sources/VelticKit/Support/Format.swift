import Foundation

/// Formatting shared by every screen: money, counts, times. Plain words, no dashes.
public enum Format {
    public static func money(_ value: Double) -> String {
        String(format: "$%.2f", value)
    }

    public static func count(_ n: Int, _ one: String, _ many: String? = nil) -> String {
        "\(n) \(n == 1 ? one : (many ?? one + "s"))"
    }

    /* ISO8601DateFormatter is documented as thread safe; it accepts both Z and +00:00. */
    nonisolated(unsafe) private static let fractional: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
    nonisolated(unsafe) private static let whole: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()

    public static func date(_ text: String?) -> Date? {
        guard let text, !text.isEmpty else { return nil }
        return fractional.date(from: text) ?? whole.date(from: text)
    }

    /// "now", "4 min", "2 h", then a weekday or a short date.
    public static func relative(_ text: String?, now: Date = .now) -> String {
        guard let date = date(text) else { return "" }
        let seconds = max(0, now.timeIntervalSince(date))
        if seconds < 60 { return "now" }
        if seconds < 3600 { return "\(Int(seconds / 60)) min" }
        if seconds < 86_400 { return "\(Int(seconds / 3600)) h" }
        let style: Date.FormatStyle =
            seconds < 604_800 ? .dateTime.weekday(.abbreviated) : .dateTime.day().month(.abbreviated)
        return date.formatted(style)
    }

    /// The clock time of an event, 24 hour.
    public static func clock(_ text: String?) -> String {
        guard let date = date(text) else { return "" }
        return date.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits))
    }

    /// "Sunday 25 October" for Home's eyebrow.
    public static func day(_ date: Date = .now) -> String {
        date.formatted(.dateTime.weekday(.wide).day().month(.wide))
    }

    public static func greeting(_ name: String, now: Date = .now) -> String {
        let hour = Calendar.current.component(.hour, from: now)
        let part = hour < 5 ? "Good evening" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"
        let first = name.split(separator: " ").first.map(String.init) ?? name
        return first.isEmpty ? part : "\(part), \(first)"
    }

    /// Initials for an avatar.
    public static func initials(_ name: String) -> String {
        let parts = name.split(separator: " ").prefix(2)
        let letters = parts.compactMap { $0.first }.map { String($0) }.joined()
        return letters.isEmpty ? "?" : letters.uppercased()
    }
}
