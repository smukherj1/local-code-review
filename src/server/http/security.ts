import { createHash, timingSafeEqual } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { ErrorCode } from "../../shared/index.js";

/** Content-Security-Policy sent with every response: same-origin only, no inline scripts (C8). */
const CONTENT_SECURITY_POLICY = "default-src 'self'; connect-src 'self'";

/** HTTP methods that never change state and so skip the `Origin` check on `ui/*` (SEC3). */
const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

/** Prefix of the `Authorization` header value carrying the bearer token. */
const BEARER_PREFIX = "Bearer ";

/**
 * Returns the name of the browser cookie that carries the token for the server on `port`.
 * The name includes the port because cookies are scoped by host, not port (SEC2).
 *
 * @param port - TCP port of the server.
 * @returns Cookie name `lcr_<port>`.
 */
export function cookieName(port: number): string {
	return `lcr_${port}`;
}

/**
 * Compares a presented token with the server token in constant time.
 *
 * @param presented - Token sent by the client, or `undefined` if none was sent.
 * @param token - The server's per-launch token.
 * @returns `true` only if both are present and equal.
 */
export function tokenMatches(
	presented: string | undefined,
	token: string,
): boolean {
	if (presented === undefined) {
		return false;
	}
	// Hashing first gives equal-length inputs, so the comparison leaks no length information.
	const a = createHash("sha256").update(presented).digest();
	const b = createHash("sha256").update(token).digest();
	return timingSafeEqual(a, b);
}

/**
 * Optional structured detail fields included on specific API error responses.
 */
export type ErrorResponseDetails = {
	/** Zod validation issues included on `400 invalid-request` responses. */
	readonly issues?: readonly unknown[];
	/** Open Thread ids included on `409 open-threads` responses (R3). */
	readonly openThreadIds?: readonly number[];
	/** Unsubmitted Draft count included on `409 open-threads` responses (R3). */
	readonly draftCount?: number;
};

/**
 * Builds the JSON error response shared by every API failure: `{ error: { code, message, ... } }`.
 *
 * @param c - Hono request context.
 * @param status - HTTP status code.
 * @param code - Closed error code.
 * @param message - Human-readable explanation.
 * @param extra - Optional Zod validation issues array or structured `ErrorResponseDetails`.
 * @returns The response to send.
 */
export function errorResponse(
	c: Context,
	status: 400 | 401 | 403 | 404 | 409 | 410 | 500,
	code: ErrorCode,
	message: string,
	extra?: readonly unknown[] | ErrorResponseDetails,
): Response {
	const error: Record<string, unknown> = { code, message };
	if (Array.isArray(extra)) {
		error.issues = extra;
	} else if (extra !== undefined) {
		const details = extra as ErrorResponseDetails;
		if (details.issues !== undefined) {
			error.issues = details.issues;
		}
		if (details.openThreadIds !== undefined) {
			error.openThreadIds = details.openThreadIds;
		}
		if (details.draftCount !== undefined) {
			error.draftCount = details.draftCount;
		}
	}
	return c.json({ error }, status);
}

/**
 * Middleware that rejects any request whose `Host` is not exactly `127.0.0.1:<port>` or
 * `localhost:<port>`, blocking DNS rebinding (SEC3). It also sets the CSP and other
 * hardening headers on every response.
 *
 * @param port - TCP port the server listens on.
 * @returns Middleware answering 403 `forbidden` on a bad or missing `Host`.
 */
export function hostCheck(port: number): MiddlewareHandler {
	const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
	return async (c, next) => {
		const host = c.req.header("host");
		if (host === undefined || !allowedHosts.has(host)) {
			return errorResponse(c, 403, "forbidden", "Host header not allowed.");
		}
		await next();
		c.header("Content-Security-Policy", CONTENT_SECURITY_POLICY);
		c.header("X-Content-Type-Options", "nosniff");
		c.header("Referrer-Policy", "no-referrer");
	};
}

/**
 * Middleware for the cookie-authenticated `ui/*` tree, which acts as the Reviewer.
 * A non-GET request must carry `Origin: http://<Host>` (SEC3), then the `lcr_<port>`
 * cookie must hold the token (SEC2).
 *
 * Precondition: `hostCheck` already ran, so `Host` is one of the allowed values.
 *
 * @param token - The server's per-launch token.
 * @param port - TCP port the server listens on.
 * @returns Middleware answering 403 `forbidden` or 401 `unauthorized` on failure.
 */
export function cookieAuth(token: string, port: number): MiddlewareHandler {
	const name = cookieName(port);
	return async (c, next) => {
		if (!SAFE_METHODS.has(c.req.method)) {
			const origin = c.req.header("origin");
			if (origin !== `http://${c.req.header("host")}`) {
				return errorResponse(c, 403, "forbidden", "Origin not allowed.");
			}
		}
		if (!tokenMatches(getCookie(c, name), token)) {
			return errorResponse(c, 401, "unauthorized", "Missing or wrong cookie.");
		}
		await next();
	};
}

/**
 * Middleware for the bearer-authenticated trees (`agent/*`, `control/*`, `health`).
 * These are never called from a browser, so any `Origin` header is rejected (SEC3); then
 * `Authorization: Bearer <token>` must match.
 *
 * @param token - The server's per-launch token.
 * @returns Middleware answering 403 `forbidden` or 401 `unauthorized` on failure.
 */
export function bearerAuth(token: string): MiddlewareHandler {
	return async (c, next) => {
		if (c.req.header("origin") !== undefined) {
			return errorResponse(
				c,
				403,
				"forbidden",
				"Browser requests are not allowed on this route.",
			);
		}
		const header = c.req.header("authorization");
		const presented = header?.startsWith(BEARER_PREFIX)
			? header.slice(BEARER_PREFIX.length)
			: undefined;
		if (!tokenMatches(presented, token)) {
			return errorResponse(
				c,
				401,
				"unauthorized",
				"Missing or wrong bearer token.",
			);
		}
		await next();
	};
}
