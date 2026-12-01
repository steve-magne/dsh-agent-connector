/**
 * Incremental UTF-8 NDJSON line parser with line-length protection.
 * Handles split multibyte UTF-8 sequences and partial lines across stream chunks.
 */

import { StringDecoder } from "node:string_decoder";

export const DEFAULT_MAX_LINE_BYTES = 4 * 1024 * 1024;

/**
 * @param {object} options
 * @param {(parsed: unknown, rawLine: string) => void} options.onJson
 * @param {(rawLine: string, error: Error) => void} [options.onMalformed]
 * @param {number} [options.maxLineBytes]
 */
export function createNdjsonParser(options) {
	const onJson = options.onJson;
	const onMalformed =
		typeof options.onMalformed === "function" ? options.onMalformed : () => {};
	const maxLineBytes =
		Number.isFinite(options.maxLineBytes) && options.maxLineBytes > 0
			? options.maxLineBytes
			: DEFAULT_MAX_LINE_BYTES;

	const decoder = new StringDecoder("utf8");
	let buffer = "";
	let overflowed = false;

	function processLine(line) {
		const trimmed = line.trim();
		if (!trimmed) return;
		try {
			const parsed = JSON.parse(trimmed);
			onJson(parsed, trimmed);
		} catch (error) {
			onMalformed(
				trimmed,
				error instanceof Error ? error : new Error(String(error)),
			);
		}
	}

	function push(chunk) {
		const text =
			typeof chunk === "string" ? chunk : decoder.write(Buffer.from(chunk));
		if (!text) return;

		let start = 0;
		for (let i = 0; i < text.length; i += 1) {
			if (text.charCodeAt(i) === 10 /* \n */) {
				const segment = text.slice(start, i);
				start = i + 1;
				if (overflowed) {
					overflowed = false;
					buffer = "";
					continue;
				}
				const line = buffer + segment;
				buffer = "";
				if (Buffer.byteLength(line, "utf8") > maxLineBytes) {
					onMalformed(
						line.slice(0, 256),
						new Error(`NDJSON line exceeded ${maxLineBytes} bytes`),
					);
					continue;
				}
				processLine(line);
			}
		}

		if (start < text.length && !overflowed) {
			buffer += text.slice(start);
			if (Buffer.byteLength(buffer, "utf8") > maxLineBytes) {
				overflowed = true;
				const preview = buffer.slice(0, 256);
				buffer = "";
				onMalformed(
					preview,
					new Error(`NDJSON line exceeded ${maxLineBytes} bytes`),
				);
			}
		}
	}

	function flush() {
		const rem = decoder.end();
		if (rem && !overflowed) buffer += rem;
		if (!overflowed && buffer.length > 0) {
			const line = buffer;
			buffer = "";
			processLine(line);
		}
		buffer = "";
		overflowed = false;
	}

	return { push, flush };
}
