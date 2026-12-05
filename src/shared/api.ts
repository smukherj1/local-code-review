import { z } from "zod";
import packageJson from "../../package.json" with { type: "json" };

/** Version of this lcr build; the CLI and the server must agree on it (DESIGN §5.7). */
export const PACKAGE_VERSION: string = packageJson.version;

/** Path prefix shared by every API route (DESIGN §5.6). */
export const API_PREFIX = "/api/v1";

/**
 * Closed set of machine-readable error codes returned in API error bodies.
 * - `"invalid-request"` (400): Request body, query, or path parameter failed schema validation.
 * - `"unauthorized"` (401): The cookie or bearer token is missing or wrong (SEC2).
 * - `"forbidden"` (403): The `Host` or `Origin` header failed the security checks (SEC3).
 * - `"not-found"` (404): No route or resource matches the request.
 * - `"invalid-state"` (409): Operation is disallowed in the resource's current state.
 * - `"base-missing"` (409): The Base SHA supplied when starting a Review no longer exists.
 * - `"open-threads"` (409): Completing a Review with Open Threads without `confirm: true`.
 * - `"thread-in-completed-review"` (410): Target Thread belongs to a Completed Review.
 * - `"internal"` (500): An unexpected server failure; details are in the server log.
 */
export const ErrorCode = z.enum([
	"invalid-request",
	"unauthorized",
	"forbidden",
	"not-found",
	"invalid-state",
	"base-missing",
	"open-threads",
	"thread-in-completed-review",
	"internal",
]);

/** Machine-readable error code; see `ErrorCode` for the members. */
export type ErrorCode = z.infer<typeof ErrorCode>;

/** Body of every API error response: `{ error: { code, message, issues?, openThreadIds?, draftCount? } }`. */
export const ErrorBody = z.object({
	error: z.object({
		/** Closed error classification. */
		code: ErrorCode,
		/** Human-readable explanation of what failed. */
		message: z.string(),
		/** Optional Zod validation issues included on `400 invalid-request` responses. */
		issues: z.array(z.unknown()).optional(),
		/** Optional Open Thread ids included on `409 open-threads` responses (R3). */
		openThreadIds: z.array(z.number().int().min(1)).optional(),
		/** Optional unsubmitted Draft count included on `409 open-threads` responses (R3). */
		draftCount: z.number().int().min(0).optional(),
	}),
});

/** Error response body; see `ErrorBody`. */
export type ErrorBody = z.infer<typeof ErrorBody>;

/** Response of `GET health`, used by the CLI to prove a server is alive (DESIGN §5.7). */
export const HealthResponse = z.object({
	/** Canonical path of the Workspace the server serves. */
	workspace: z.string(),
	/** lcr version of the running server. */
	version: z.string(),
	/** Process id of the running server. */
	pid: z.number().int(),
});

/** `GET health` response; see `HealthResponse`. */
export type HealthResponse = z.infer<typeof HealthResponse>;

/**
 * Contents of `<data>/server.json`, written by the server once it listens (DS4, DESIGN §5.7).
 * The CLI reads it to find the server's port and token (W5).
 */
export const ServerDescriptor = z.object({
	/** Process id of the server. */
	pid: z.number().int(),
	/** TCP port the server listens on, on `127.0.0.1`. */
	port: z.number().int().min(1).max(65535),
	/** Per-launch secret: the bearer token and the browser cookie value (SEC2). */
	token: z.string().min(1),
	/** Canonical path of the Workspace the server serves. */
	workspace: z.string(),
	/** lcr version of the server. */
	version: z.string(),
	/** Start time in milliseconds since the Unix epoch. */
	startedAt: z.number(),
});

/** `server.json` contents; see `ServerDescriptor`. */
export type ServerDescriptor = z.infer<typeof ServerDescriptor>;
