import AVFoundation
import Foundation
import Vision

// AetherCut 화면 글자 인식 도우미 (Mac 내장 Vision · 인터넷 전송 없음)
// 사용법: aethercut-ocr <영상 파일> [초당 장수, 기본 4]
// 출력(표준출력, JSON): {"interval":0.25,"width":..,"height":..,"frames":[{"t":0.0,"lines":[{"text","conf","x","y","w","h"}]}]}
//   x·y·w·h 는 화면 대비 비율(0~1), y 는 위쪽 기준.
// 종료 코드: 2 사용법 오류 · 6 이 영상 형식을 열 수 없음 · 1 기타 오류
struct Line: Codable { let text: String; let conf: Double; let x: Double; let y: Double; let w: Double; let h: Double }
struct Frame: Codable { let t: Double; let lines: [Line] }
struct Out: Codable { let interval: Double; let width: Int; let height: Int; let frames: [Frame] }

func fail(_ m: String, _ code: Int32) -> Never {
  FileHandle.standardError.write((m + "\n").data(using: .utf8)!)
  exit(code)
}

func recognize(_ image: CGImage) throws -> [Line] {
  let req = VNRecognizeTextRequest()
  req.recognitionLevel = .accurate
  req.recognitionLanguages = ["ko-KR", "en-US"]
  req.usesLanguageCorrection = true
  req.minimumTextHeight = 0.012
  try VNImageRequestHandler(cgImage: image, options: [:]).perform([req])
  return (req.results ?? []).compactMap { o in
    guard let c = o.topCandidates(1).first else { return nil }
    let b = o.boundingBox  // 아래쪽 기준 → 위쪽 기준으로 바꾼다
    return Line(text: c.string, conf: Double(c.confidence), x: b.minX, y: 1 - b.maxY, w: b.width, h: b.height)
  }
}

@main struct OCR {
  static func main() async {
    let args = CommandLine.arguments
    guard args.count >= 2 else { fail("usage: aethercut-ocr <video> [fps]", 2) }
    let per = args.count > 2 ? max(1, Double(args[2]) ?? 4) : 4
    let asset = AVURLAsset(url: URL(fileURLWithPath: args[1]))
    do {
      guard let track = try await asset.loadTracks(withMediaType: .video).first else { fail("NO_VIDEO", 6) }
      let natural = try await track.load(.naturalSize)
      let transform = try await track.load(.preferredTransform)
      let size = natural.applying(transform)
      let duration = try await asset.load(.duration).seconds
      let gen = AVAssetImageGenerator(asset: asset)
      gen.appliesPreferredTrackTransform = true
      gen.requestedTimeToleranceBefore = .zero
      gen.requestedTimeToleranceAfter = .zero
      gen.maximumSize = CGSize(width: 1080, height: 1920)
      var frames: [Frame] = []
      let step = 1 / per
      var t = 0.0
      while t < duration - 0.01 {
        let (img, _) = try await gen.image(at: CMTime(seconds: t, preferredTimescale: 600))
        frames.append(Frame(t: (t * 1000).rounded() / 1000, lines: try recognize(img)))
        t += step
      }
      let out = Out(interval: step, width: Int(abs(size.width)), height: Int(abs(size.height)), frames: frames)
      FileHandle.standardOutput.write(try JSONEncoder().encode(out))
    } catch {
      fail("ERROR: \(error)", (error as NSError).domain == AVFoundationErrorDomain ? 6 : 1)
    }
  }
}
