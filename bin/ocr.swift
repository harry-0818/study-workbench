// 本机 OCR：调用 macOS Vision 框架识别图片文字（中英文）
// 用法：ocr <图片路径>
// 输出：JSON { text, lines: [...], avgConfidence }

import AppKit
import Foundation
import Vision

func fail(_ message: String, _ code: Int32) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(code)
}

let args = CommandLine.arguments
guard args.count >= 2 else { fail("usage: ocr <image-path>", 2) }
let path = args[1]
let rawMode = args.contains("--raw")

guard let image = NSImage(contentsOfFile: path) else {
    fail("cannot read image: \(path)", 3)
}
var rect = NSRect(origin: .zero, size: image.size)
guard let cgImage = image.cgImage(forProposedRect: &rect, context: nil, hints: nil) else {
    fail("cannot decode image", 3)
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = !rawMode
request.recognitionLanguages = ["zh-Hans", "en-US"]
if #available(macOS 13.0, *) {
    request.automaticallyDetectsLanguage = true
}

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
do {
    try handler.perform([request])
} catch {
    fail("vision failed: \(error.localizedDescription)", 4)
}

struct Fragment {
    let text: String
    let box: CGRect
    let confidence: Float
}

var fragments: [Fragment] = []
for observation in (request.results ?? []) {
    guard let candidate = observation.topCandidates(1).first else { continue }
    let text = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { continue }
    fragments.append(Fragment(text: text, box: observation.boundingBox, confidence: candidate.confidence))
}

// 按视觉行合并：Vision 的坐标原点在左下角
fragments.sort { a, b in
    if abs(a.box.midY - b.box.midY) > 0.01 { return a.box.midY > b.box.midY }
    return a.box.minX < b.box.minX
}

func isCJK(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.value {
    case 0x3000...0x303F, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xF900...0xFAFF, 0xFF00...0xFFEF:
        return true
    default:
        return false
    }
}

func needsSpace(_ left: String, _ right: String) -> Bool {
    guard let last = left.unicodeScalars.last, let first = right.unicodeScalars.first else { return false }
    if isCJK(last) || isCJK(first) { return false }
    if ",.;:!?)]}%".contains(Character(first)) { return false }
    if "([{".contains(Character(last)) { return false }
    return true
}

var lines: [String] = []
var groups: [(midY: Double, height: Double, items: [Fragment])] = []

for fragment in fragments {
    if var last = groups.last, abs(last.midY - fragment.box.midY) < max(0.006, last.height * 0.45) {
        last.items.append(fragment)
        last.midY = (last.midY + fragment.box.midY) / 2
        last.height = max(last.height, fragment.box.height)
        groups[groups.count - 1] = last
    } else {
        groups.append((midY: fragment.box.midY, height: fragment.box.height, items: [fragment]))
    }
}

for group in groups {
    let ordered = group.items.sorted { $0.box.minX < $1.box.minX }
    var line = ""
    for item in ordered {
        if line.isEmpty {
            line = item.text
        } else if needsSpace(line, item.text) {
            line += " " + item.text
        } else {
            line += item.text
        }
    }
    if !line.isEmpty { lines.append(line) }
}

let confidences = fragments.map { Double($0.confidence) }
let average = confidences.isEmpty ? 0 : confidences.reduce(0, +) / Double(confidences.count)

let payload: [String: Any] = [
    "text": lines.joined(separator: "\n"),
    "lines": lines,
    "avgConfidence": (average * 1000).rounded() / 1000,
]

guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
      let json = String(data: data, encoding: .utf8) else {
    fail("cannot encode result", 5)
}
print(json)
