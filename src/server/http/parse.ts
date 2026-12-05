import type { Context } from "hono";
import type { z } from "zod";
import { errorResponse } from "./security.js";

/**
 * Result of parsing and validating a JSON request body against a Zod schema.
 */
export type ParsedBody<T> =
	| {
			/** Indicates the request body parsed and validated cleanly. */
			readonly ok: true;
			/** Validated payload. */
			readonly data: T;
	  }
	| {
			/** Indicates parsing or validation failed. */
			readonly ok: false;
			/** Pre-formatted `400 invalid-request` HTTP response. */
			readonly response: Response;
	  };

/**
 * Parses JSON from `c.req` and validates it against `schema`, returning a 400 `invalid-request`
 * response with Zod issues on failure.
 *
 * When `allowEmpty` is `true`, a request with an empty body is treated as `{}` before schema
 * validation (used by `POST agent/threads/:id/resolve` and `reopen` when no Comment is sent).
 *
 * @param c - Hono request context.
 * @param schema - Zod schema to validate the parsed JSON against.
 * @param options - Optional `{ allowEmpty }` flag.
 * @returns Validated data or a 400 `Response`.
 */
export async function parseJsonBody<T>(
	c: Context,
	schema: z.ZodType<T>,
	options?: { readonly allowEmpty?: boolean },
): Promise<ParsedBody<T>> {
	let raw: unknown;
	try {
		const text = await c.req.text();
		if (text.trim().length === 0 && options?.allowEmpty === true) {
			raw = {};
		} else {
			raw = JSON.parse(text);
		}
	} catch {
		return {
			ok: false,
			response: errorResponse(
				c,
				400,
				"invalid-request",
				"Request body must be valid JSON.",
			),
		};
	}

	const parsed = schema.safeParse(raw);
	if (!parsed.success) {
		return {
			ok: false,
			response: errorResponse(
				c,
				400,
				"invalid-request",
				"Request body failed validation.",
				parsed.error.issues,
			),
		};
	}

	return { ok: true, data: parsed.data };
}

/**
 * Parses a positive integer Thread id route parameter, returning `null` for non-integer values.
 *
 * @param raw - Raw route parameter string.
 * @returns Positive safe integer Thread id, or `null` if invalid.
 */
export function parseThreadIdParam(raw: string | undefined): number | null {
	if (raw === undefined || !/^[1-9]\d*$/.test(raw)) {
		return null;
	}
	const parsed = Number(raw);
	return Number.isSafeInteger(parsed) ? parsed : null;
}
