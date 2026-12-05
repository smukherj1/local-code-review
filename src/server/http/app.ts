import { type Context, Hono, type MiddlewareHandler } from "hono";
import { API_PREFIX, type HealthResponse } from "../../shared/index.js";
import {
	type EventBus,
	type ReviewService,
	ServiceError,
} from "../services/index.js";
import { registerAgentRoutes } from "./agent-routes.js";
import {
	bearerAuth,
	cookieAuth,
	cookieName,
	errorResponse,
	hostCheck,
	tokenMatches,
} from "./security.js";
import { serveUi, type UiSource } from "./static.js";
import { registerUiRoutes } from "./ui-routes.js";

/**
 * Operations the HTTP layer delegates to the rest of the server.
 */
export type AppServices = {
	/**
	 * Describes the running server for `GET health`.
	 *
	 * @returns The Workspace, version and pid of this server.
	 */
	health(): HealthResponse;
	/**
	 * Starts a graceful shutdown for `POST control/shutdown`. It resolves once the
	 * descriptor is deleted and the stop is recorded, then closes the server in the background
	 * so the response can still be sent.
	 *
	 * @throws {Error} If recording the stop fails.
	 */
	shutdown(): Promise<void>;
	/** Optional ReviewService backing `ui/*` routes (omitted only in security-only tests). */
	readonly review?: ReviewService;
	/** Optional EventBus streamed on `GET ui/events`. */
	readonly bus?: EventBus;
};

/**
 * One structured log record, written as a JSON line by the caller (DESIGN §5.8).
 *
 * @param event - Short event name, such as `"request"`.
 * @param fields - Extra fields; they never include the token.
 */
export type LogFn = (event: string, fields: Record<string, unknown>) => void;

/**
 * Settings for `createApp`.
 */
export type AppOptions = {
	/** Per-launch secret used as the bearer token and the cookie value (SEC2). */
	readonly token: string;
	/** TCP port the server listens on; used for the `Host` check and the cookie name. */
	readonly port: number;
	/** Operations behind the routes. */
	readonly services: AppServices;
	/** Directory or embedded asset map for the built UI. A missing source serves no UI. */
	readonly ui: UiSource;
	/** Structured logger. */
	readonly log: LogFn;
};

/**
 * Builds the Hono application with the security middleware (SEC1–SEC3), the browser token
 * handshake, the static UI and the API routes (DESIGN §5.6).
 *
 * Route trees:
 * - `GET /?t=<token>`: sets the `lcr_<port>` cookie and redirects (303) to `/`.
 * - `ui/*`: cookie auth, with an `Origin` check on non-GET requests.
 * - `health`, `agent/*`, `control/*`: bearer auth, and any `Origin` is rejected.
 * - Every other non-API path: the static UI with a strict CSP.
 *
 * @param options - Token, port, services, UI source and logger.
 * @returns The Hono app; pass `app.fetch` to a Node HTTP listener or call `app.request()` in tests.
 */
export function createApp(options: AppOptions): Hono {
	const { token, port, services, ui: uiSource, log } = options;
	const app = new Hono();

	app.use("*", requestLogger(log));
	app.use("*", hostCheck(port));

	app.use(`${API_PREFIX}/ui/*`, cookieAuth(token, port));
	app.use(`${API_PREFIX}/health`, bearerAuth(token));
	app.use(`${API_PREFIX}/agent/*`, bearerAuth(token));
	app.use(`${API_PREFIX}/control/*`, bearerAuth(token));

	app.get(`${API_PREFIX}/health`, (c) => c.json(services.health()));
	app.post(`${API_PREFIX}/control/shutdown`, async (c) => {
		await services.shutdown();
		return c.json({ ok: true });
	});

	if (services.review !== undefined) {
		registerAgentRoutes(app, services.review);
		if (services.bus !== undefined) {
			registerUiRoutes(app, services.review, services.bus);
		}
	}

	app.get("/", async (c, next) => {
		const presented = c.req.query("t");
		// Without `?t=` this is a normal page load, served by the static handler below.
		if (presented === undefined) {
			return next();
		}
		if (!tokenMatches(presented, token)) {
			return errorResponse(c, 401, "unauthorized", "Wrong token in URL.");
		}
		c.header(
			"Set-Cookie",
			`${cookieName(port)}=${token}; HttpOnly; SameSite=Strict; Path=/`,
		);
		return c.redirect("/", 303);
	});

	const ui = serveUi(uiSource);
	app.use("*", (c, next) => (isApiPath(c.req.path) ? next() : ui(c, next)));

	app.notFound((c) => errorResponse(c, 404, "not-found", "Not found."));
	app.onError((error, c) => {
		if (error instanceof ServiceError) {
			return mapServiceError(c, error);
		}
		log("error", {
			method: c.req.method,
			path: c.req.path,
			message: error.message,
			stack: error.stack,
		});
		return errorResponse(c, 500, "internal", "Internal server error.");
	});

	return app;
}

/**
 * Middleware that logs each request's method, path (never the query, which may hold the
 * token), status and duration.
 */
function requestLogger(log: LogFn): MiddlewareHandler {
	return async (c, next) => {
		const startedAt = performance.now();
		await next();
		log("request", {
			method: c.req.method,
			path: c.req.path,
			status: c.res.status,
			durationMs: Math.round(performance.now() - startedAt),
		});
	};
}

/**
 * Maps a `ServiceError` to its corresponding HTTP status and `ErrorBody`.
 */
function mapServiceError(c: Context, error: ServiceError): Response {
	let status: 404 | 409 | 410 = 409;
	if (error.code === "not-found") {
		status = 404;
	} else if (error.code === "thread-in-completed-review") {
		status = 410;
	}
	if (error.code === "open-threads") {
		return errorResponse(c, status, error.code, error.message, {
			openThreadIds: error.openThreadIds,
			draftCount: error.draftCount,
		});
	}
	return errorResponse(c, status, error.code, error.message);
}

/**
 * Reports whether `urlPath` is under the API prefix, where the static UI must never answer.
 */
function isApiPath(urlPath: string): boolean {
	return urlPath === API_PREFIX || urlPath.startsWith(`${API_PREFIX}/`);
}
