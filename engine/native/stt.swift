import AVFAudio
import Foundation
import Speech

// AetherCut 음성 인식 도우미 (macOS 26+, Mac 안에서만 동작 · 인터넷 전송 없음)
// 사용법: aethercut-stt <16kHz 모노 wav> [언어, 기본 ko-KR]
// 출력(표준출력, JSON): {"locale":"ko_KR","segments":[{"start","end","text","words":[{"start","end","text","conf"}]}]}
// 종료 코드: 2 사용법 오류 · 3 지원하지 않는 언어 · 5 이 Mac에서 음성 인식 불가 · 1 기타 오류
struct Word: Codable { let start: Double; let end: Double; let text: String; let conf: Double? }
struct Seg: Codable { let start: Double; let end: Double; let text: String; let words: [Word] }
struct Out: Codable { let locale: String; let segments: [Seg] }

func fail(_ m: String, _ code: Int32) -> Never {
  FileHandle.standardError.write((m + "\n").data(using: .utf8)!)
  exit(code)
}

@main struct STT {
  static func main() async {
    let args = CommandLine.arguments
    guard args.count >= 2 else { fail("usage: aethercut-stt <audio.wav> [locale]", 2) }
    guard SpeechTranscriber.isAvailable else { fail("SPEECH_UNAVAILABLE", 5) }
    let want = Locale(identifier: args.count > 2 ? args[2] : "ko-KR")
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: want) else { fail("UNSUPPORTED_LOCALE", 3) }
    let transcriber = SpeechTranscriber(
      locale: locale, transcriptionOptions: [], reportingOptions: [],
      attributeOptions: [.audioTimeRange, .transcriptionConfidence])
    do {
      let file = try AVAudioFile(forReading: URL(fileURLWithPath: args[1]))
      let analyzer = try await SpeechAnalyzer(inputAudioFile: file, modules: [transcriber], finishAfterFile: true)
      var segs: [Seg] = []
      for try await r in transcriber.results {
        var words: [Word] = []
        for run in r.text.runs {
          guard let tr = run.audioTimeRange else { continue }
          let w = String(r.text[run.range].characters).trimmingCharacters(in: .whitespacesAndNewlines)
          if w.isEmpty { continue }
          words.append(Word(start: tr.start.seconds, end: tr.end.seconds, text: w, conf: run.transcriptionConfidence))
        }
        let text = String(r.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
        segs.append(Seg(start: r.range.start.seconds, end: r.range.end.seconds, text: text, words: words))
      }
      _ = analyzer
      FileHandle.standardOutput.write(try JSONEncoder().encode(Out(locale: locale.identifier, segments: segs)))
    } catch {
      fail("ERROR: \(error)", 1)
    }
  }
}
