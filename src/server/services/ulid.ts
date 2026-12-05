import { randomBytes } from "node:crypto";

/** Crockford Base32 alphabet used for ULID encoding (excludes I, L, O, U). */
const ENCODING = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Length of the 48-bit millisecond timestamp prefix in Crockford Base32 characters. */
const TIME_CHARS = 10;

/** Length of the 80-bit random suffix in Crockford Base32 characters. */
const RANDOM_CHARS = 16;

/** Number of random bytes needed to encode 16 Base32 characters (80 bits). */
const RANDOM_BYTE_COUNT = 10;

/**
 * Generates a 26-character lexicographically sortable ULID using Node's `crypto.randomBytes`.
 *
 * @param nowMs - Epoch timestamp in milliseconds; defaults to `Date.now()`.
 * @returns A 26-character Crockford Base32 ULID string.
 */
export function ulid(nowMs: number = Date.now()): string {
	return `${encodeTime(nowMs)}${encodeRandom(randomBytes(RANDOM_BYTE_COUNT))}`;
}

/**
 * Encodes a 48-bit millisecond timestamp into 10 Crockford Base32 characters.
 */
function encodeTime(nowMs: number): string {
	let remaining = Math.max(0, Math.floor(nowMs));
	const chars = new Array<string>(TIME_CHARS);
	for (let i = TIME_CHARS - 1; i >= 0; i -= 1) {
		chars[i] = ENCODING[remaining % 32] ?? "0";
		remaining = Math.floor(remaining / 32);
	}
	return chars.join("");
}

/**
 * Encodes 10 random bytes (80 bits) into 16 Crockford Base32 characters (5 bits each).
 */
function encodeRandom(bytes: Buffer): string {
	const chars = new Array<string>(RANDOM_CHARS);
	let bitBuffer = 0;
	let bitCount = 0;
	let outIndex = 0;

	for (const byte of bytes) {
		bitBuffer = (bitBuffer << 8) | byte;
		bitCount += 8;
		while (bitCount >= 5 && outIndex < RANDOM_CHARS) {
			bitCount -= 5;
			chars[outIndex] = ENCODING[(bitBuffer >>> bitCount) & 0x1f] ?? "0";
			outIndex += 1;
		}
	}

	return chars.join("");
}
