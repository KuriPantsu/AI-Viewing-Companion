// Read a stream of FFmpeg BMP frames. Each JSON line describes one sampled frame.
import Foundation
import Vision
import ImageIO

let input = FileHandle.standardInput
func readExactly(_ count: Int) throws -> Data {
    var bytes = Data()
    while bytes.count < count {
        guard let chunk = try input.read(upToCount: count - bytes.count), !chunk.isEmpty else { break }
        bytes.append(chunk)
    }
    return bytes
}

struct Line: Encodable {
    let text: String
    let x, y, width, height: CGFloat
}

func recognizeFrame() throws -> Bool {
    let header = try readExactly(6)
    if header.isEmpty { return false }
    guard header.count == 6, header.starts(with: [0x42, 0x4d]) else { throw CocoaError(.fileReadCorruptFile) }
    let length = header[2..<6].reversed().reduce(0) { ($0 << 8) | Int($1) }
    guard (26...12_000_000).contains(length) else { throw CocoaError(.fileReadCorruptFile) }
    var image = header
    image.append(try readExactly(length - 6))
    guard image.count == length else { throw CocoaError(.fileReadCorruptFile) }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US", "ja-JP"]
    request.usesLanguageCorrection = false
    request.minimumTextHeight = 0.009
    try VNImageRequestHandler(data: image).perform([request])
    let lines: [Line] = (request.results ?? []).compactMap { box in
        guard let candidate = box.topCandidates(1).first else { return nil }
        let r = box.boundingBox
        return Line(text: candidate.string, x: r.minX, y: 1 - r.midY, width: r.width, height: r.height)
    }
    FileHandle.standardOutput.write(try JSONEncoder().encode(lines))
    FileHandle.standardOutput.write(Data([10]))
    return true
}

do {
    while try autoreleasepool(invoking: recognizeFrame) {}
} catch {
    FileHandle.standardError.write(Data("文字识别失败：\(error.localizedDescription)\n".utf8))
    exit(1)
}
