// readr-define: reads {"text","context"} JSON on stdin, prints {"meaning","source"} JSON on stdout.
// Tries Apple Foundation Models (on-device, macOS 26+), then Dictionary Services.
import CoreServices
import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

struct DefineInput: Decodable {
	let text: String
	let context: String?
}

struct DefineOutput: Encodable {
	let meaning: String?
	let source: String
}

func emit(_ output: DefineOutput) -> Never {
	let data = (try? JSONEncoder().encode(output)) ?? Data("{\"meaning\":null,\"source\":\"none\"}".utf8)
	FileHandle.standardOutput.write(data)
	FileHandle.standardOutput.write(Data("\n".utf8))
	exit(0)
}

/// Collapses whitespace and keeps at most `maxSentences` sentences / `maxChars` characters.
func trimToLines(_ raw: String, maxSentences: Int = 2, maxChars: Int = 280) -> String {
	let collapsed = raw.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
	var sentences: [String] = []
	collapsed.enumerateSubstrings(in: collapsed.startIndex..<collapsed.endIndex, options: .bySentences) {
		sub, _, _, stop in
		if let sub = sub?.trimmingCharacters(in: .whitespaces), !sub.isEmpty { sentences.append(sub) }
		if sentences.count >= maxSentences { stop = true }
	}
	var result = sentences.isEmpty ? collapsed : sentences.joined(separator: " ")
	if result.count > maxChars {
		result = String(result.prefix(maxChars - 1)).trimmingCharacters(in: .whitespaces) + "…"
	}
	return result
}

/// Drops the "headword | pronunciation |" prefix, usage examples and trailing sections.
func cleanDictionaryEntry(_ raw: String) -> String {
	var entry = raw.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
	if let header = entry.range(of: #"^[^|]*\|[^|]*\|\s*"#, options: .regularExpression) {
		entry.removeSubrange(header)
	}
	for marker in [":", " • ", " DERIVATIVES", " ORIGIN", " PHRASES", " PHRASAL VERBS"] {
		if let cut = entry.range(of: marker) { entry = String(entry[..<cut.lowerBound]) }
	}
	return entry.trimmingCharacters(in: .whitespaces)
}

func dictionaryDefinition(_ text: String) -> String? {
	let term = text as NSString
	let range = CFRange(location: 0, length: term.length)
	guard let unmanaged = DCSCopyTextDefinition(nil, term as CFString, range) else { return nil }
	let definition = unmanaged.takeRetainedValue() as String
	let trimmed = trimToLines(cleanDictionaryEntry(definition))
	return trimmed.isEmpty ? nil : trimmed
}

func modelExplanation(_ text: String, context: String?) async -> String? {
	#if canImport(FoundationModels)
	if #available(macOS 26.0, *) {
		let model = SystemLanguageModel.default
		guard case .available = model.availability else { return nil }
		let session = LanguageModelSession(
			model: model,
			instructions: """
				You explain words and phrases for a reader. Reply with one or two short, plain \
				sentences that explain what the selection means in its context. No preamble, \
				no quotes, no lists, no markdown.
				"""
		)
		var prompt = "Selection: \(text)"
		if let context, !context.isEmpty { prompt += "\nSurrounding text: \(context)" }
		do {
			let response = try await session.respond(to: prompt)
			let trimmed = trimToLines(response.content)
			return trimmed.isEmpty ? nil : trimmed
		} catch {
			return nil
		}
	}
	#endif
	return nil
}

let inputData = FileHandle.standardInput.readDataToEndOfFile()
guard let input = try? JSONDecoder().decode(DefineInput.self, from: inputData) else {
	FileHandle.standardError.write(Data("invalid input\n".utf8))
	exit(2)
}
let text = input.text.trimmingCharacters(in: .whitespacesAndNewlines)
if text.isEmpty { emit(DefineOutput(meaning: nil, source: "none")) }

if ProcessInfo.processInfo.environment["READR_DEFINE_DISABLE_MODEL"] != "1",
	let meaning = await modelExplanation(text, context: input.context)
{
	emit(DefineOutput(meaning: meaning, source: "apple-intelligence"))
}
if let meaning = dictionaryDefinition(text) {
	emit(DefineOutput(meaning: meaning, source: "dictionary"))
}
emit(DefineOutput(meaning: nil, source: "none"))
