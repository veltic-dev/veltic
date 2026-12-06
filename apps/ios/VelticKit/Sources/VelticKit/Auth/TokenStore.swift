import Foundation
import Security

/// Where the session token lives. On the phone that is the Keychain, one item per instance,
/// readable after first unlock and never synced or backed up to another device.
public protocol TokenStore: Sendable {
    func read(instance: URL) -> String?
    func save(_ token: String, instance: URL) throws
    func delete(instance: URL)
}

public struct KeychainTokenStore: TokenStore {
    public let service: String

    public init(service: String = "dev.veltic.companion.session") {
        self.service = service
    }

    private func query(_ instance: URL) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: InstanceURL.key(instance),
        ]
    }

    public func read(instance: URL) -> String? {
        var query = query(instance)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    public func save(_ token: String, instance: URL) throws {
        delete(instance: instance)
        var query = query(instance)
        query[kSecValueData as String] = Data(token.utf8)
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else { throw TokenStoreError.keychain(status) }
    }

    public func delete(instance: URL) {
        SecItemDelete(query(instance) as CFDictionary)
    }
}

public enum TokenStoreError: Error, Equatable {
    case keychain(OSStatus)
}

/// For tests and the mock app.
public final class MemoryTokenStore: TokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var tokens: [String: String] = [:]

    public init(_ tokens: [String: String] = [:]) {
        self.tokens = tokens
    }

    public func read(instance: URL) -> String? {
        lock.withLock { tokens[InstanceURL.key(instance)] }
    }

    public func save(_ token: String, instance: URL) throws {
        lock.withLock { tokens[InstanceURL.key(instance)] = token }
    }

    public func delete(instance: URL) {
        _ = lock.withLock { tokens.removeValue(forKey: InstanceURL.key(instance)) }
    }
}

/// The instance the app talks to: https://app.veltic.dev unless changed under Advanced.
public enum InstanceURL {
    public static let hosted = URL(string: "https://app.veltic.dev")!

    /// Accepts "app.veltic.dev", "https://app.veltic.dev/", "http://192.168.1.5:8787" and
    /// returns the origin, or nil when it isn't a usable http(s) address.
    public static func normalize(_ text: String) -> URL? {
        var value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return nil }
        if !value.contains("://") {
            let local = value.hasPrefix("localhost") || value.hasPrefix("127.") || value.hasPrefix("192.168.")
                || value.hasPrefix("10.") || value.contains(".local")
            value = (local ? "http://" : "https://") + value
        }
        guard var components = URLComponents(string: value),
            let scheme = components.scheme?.lowercased(), ["http", "https"].contains(scheme),
            let host = components.host, !host.isEmpty
        else { return nil }
        components.scheme = scheme
        components.path = ""
        components.query = nil
        components.fragment = nil
        return components.url
    }

    /// "app.veltic.dev" or "192.168.1.5:8787", for labels.
    public static func label(_ url: URL) -> String {
        guard let host = url.host() else { return url.absoluteString }
        return url.port.map { "\(host):\($0)" } ?? host
    }

    static func key(_ url: URL) -> String {
        normalize(url.absoluteString)?.absoluteString ?? url.absoluteString
    }
}
