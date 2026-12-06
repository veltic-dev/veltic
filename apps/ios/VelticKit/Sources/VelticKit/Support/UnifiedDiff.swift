import Foundation

/// A readable line diff between project main and the working file, with unchanged runs
/// folded to "N unchanged lines".
public struct DiffLine: Sendable, Equatable, Identifiable {
    public enum Kind: Sendable, Equatable { case context, added, removed, gap }
    public var id: Int
    public var kind: Kind
    public var text: String
    public var oldNumber: Int?
    public var newNumber: Int?
}

public enum UnifiedDiff {
    public static let maxLines = 3000

    public static func lines(base: String, content: String, context: Int = 3) -> [DiffLine]? {
        let old = split(base)
        let new = split(content)
        guard old.count <= maxLines, new.count <= maxLines else { return nil }
        let difference = new.difference(from: old)
        var removed = Set<Int>()
        var inserted = Set<Int>()
        for change in difference {
            switch change {
            case .remove(let offset, _, _): removed.insert(offset)
            case .insert(let offset, _, _): inserted.insert(offset)
            }
        }
        var all: [DiffLine] = []
        var i = 0
        var j = 0
        while i < old.count || j < new.count {
            if i < old.count, removed.contains(i) {
                all.append(DiffLine(id: all.count, kind: .removed, text: old[i], oldNumber: i + 1, newNumber: nil))
                i += 1
            } else if j < new.count, inserted.contains(j) {
                all.append(DiffLine(id: all.count, kind: .added, text: new[j], oldNumber: nil, newNumber: j + 1))
                j += 1
            } else if i < old.count, j < new.count {
                all.append(DiffLine(id: all.count, kind: .context, text: new[j], oldNumber: i + 1, newNumber: j + 1))
                i += 1
                j += 1
            } else {
                break
            }
        }
        return fold(all, context: context)
    }

    /// Lines added and removed.
    public static func stats(_ lines: [DiffLine]) -> (added: Int, removed: Int) {
        (lines.filter { $0.kind == .added }.count, lines.filter { $0.kind == .removed }.count)
    }

    static func split(_ text: String) -> [String] {
        guard !text.isEmpty else { return [] }
        var lines = text.components(separatedBy: "\n")
        if lines.last == "" { lines.removeLast() }
        return lines
    }

    /// Keeps `context` lines around each change and replaces longer unchanged runs with a gap.
    static func fold(_ lines: [DiffLine], context: Int) -> [DiffLine] {
        let changed = lines.indices.filter { lines[$0].kind != .context }
        guard !changed.isEmpty else { return [] }
        var keep = Set<Int>()
        for index in changed {
            for k in max(0, index - context)...min(lines.count - 1, index + context) { keep.insert(k) }
        }
        var result: [DiffLine] = []
        var skipped = 0
        for index in lines.indices {
            if keep.contains(index) {
                if skipped > 0 {
                    result.append(DiffLine(id: -index, kind: .gap, text: "\(skipped) unchanged \(skipped == 1 ? "line" : "lines")"))
                    skipped = 0
                }
                result.append(lines[index])
            } else {
                skipped += 1
            }
        }
        if skipped > 0 {
            result.append(DiffLine(id: -lines.count - 1, kind: .gap, text: "\(skipped) unchanged \(skipped == 1 ? "line" : "lines")"))
        }
        return result
    }
}
