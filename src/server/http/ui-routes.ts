import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
	AddCommentRequestSchema,
	API_PREFIX,
	CompleteReviewRequestSchema,
	CreateThreadRequestSchema,
	DiffFileQuerySchema,
	EditCommentRequestSchema,
	FileQuerySchema,
	SetPendingStatusRequestSchema,
	TreeQuerySchema,
} from "../../shared/index.js";
import type { EventBus, ReviewService } from "../services/index.js";
import { parseJsonBody, parseThreadIdParam } from "./parse.js";
import { errorResponse } from "./security.js";

/**
 * Registers all cookie-authenticated Reviewer routes under `/api/v1/ui/*` (DESIGN §5.6).
 *
 * Precondition: `cookieAuth` middleware is already mounted on `${API_PREFIX}/ui/*`.
 *
 * @param app - Hono application instance.
 * @param review - Application service handling Reviewer operations.
 * @param bus - In-process EventBus streamed by `GET ui/events`.
 */
export function registerUiRoutes(
	app: Hono,
	review: ReviewService,
	bus: EventBus,
): void {
	const uiPrefix = `${API_PREFIX}/ui`;

	app.get(`${uiPrefix}/state`, (c) => c.json(review.reviewer.getState()));

	app.get(`${uiPrefix}/diff`, async (c) => {
		const diff = await review.reviewer.getDiff();
		return c.json(diff);
	});

	app.get(`${uiPrefix}/diff/file`, async (c) => {
		const parsed = DiffFileQuerySchema.safeParse({
			snapshot: c.req.query("snapshot"),
			path: c.req.query("path"),
		});
		if (!parsed.success) {
			return errorResponse(
				c,
				400,
				"invalid-request",
				"Invalid query parameters for ui/diff/file.",
				parsed.error.issues,
			);
		}
		const result = await review.reviewer.getDiffFile(parsed.data);
		return c.json(result);
	});

	app.get(`${uiPrefix}/file`, async (c) => {
		const rawForce = c.req.query("force");
		const parsedForce = parseBooleanQueryParam(rawForce);
		const parsed = FileQuerySchema.safeParse({
			snapshot: c.req.query("snapshot"),
			path: c.req.query("path"),
			side: c.req.query("side"),
			force: parsedForce,
		});
		if (!parsed.success) {
			return errorResponse(
				c,
				400,
				"invalid-request",
				"Invalid query parameters for ui/file.",
				parsed.error.issues,
			);
		}
		const content = await review.reviewer.readFile(parsed.data);
		if (content.kind === "missing") {
			return errorResponse(c, 404, "not-found", "File not found in tree.");
		}
		return c.json(content);
	});

	app.get(`${uiPrefix}/tree`, async (c) => {
		const parsed = TreeQuerySchema.safeParse({
			snapshot: c.req.query("snapshot"),
		});
		if (!parsed.success) {
			return errorResponse(
				c,
				400,
				"invalid-request",
				"Invalid query parameters for ui/tree.",
				parsed.error.issues,
			);
		}
		const tree = await review.reviewer.getTree(parsed.data);
		return c.json(tree);
	});

	app.post(`${uiPrefix}/threads`, async (c) => {
		const parsed = await parseJsonBody(c, CreateThreadRequestSchema);
		if (!parsed.ok) {
			return parsed.response;
		}
		const thread = await review.reviewer.createThread(parsed.data);
		return c.json(thread, 201);
	});

	app.post(`${uiPrefix}/threads/:id/comments`, async (c) => {
		const threadId = parseThreadIdParam(c.req.param("id"));
		if (threadId === null) {
			return errorResponse(
				c,
				400,
				"invalid-request",
				"Thread id must be a positive integer.",
			);
		}
		const parsed = await parseJsonBody(c, AddCommentRequestSchema);
		if (!parsed.ok) {
			return parsed.response;
		}
		const comment = review.reviewer.addComment(threadId, parsed.data.body);
		return c.json(comment, 201);
	});

	app.patch(`${uiPrefix}/comments/:id`, async (c) => {
		const parsed = await parseJsonBody(c, EditCommentRequestSchema);
		if (!parsed.ok) {
			return parsed.response;
		}
		const comment = review.reviewer.editComment(
			c.req.param("id"),
			parsed.data.body,
		);
		return c.json(comment);
	});

	app.delete(`${uiPrefix}/comments/:id`, (c) => {
		const result = review.reviewer.deleteComment(c.req.param("id"));
		return c.json(result);
	});

	app.put(`${uiPrefix}/threads/:id/pending-status`, async (c) => {
		const threadId = parseThreadIdParam(c.req.param("id"));
		if (threadId === null) {
			return errorResponse(
				c,
				400,
				"invalid-request",
				"Thread id must be a positive integer.",
			);
		}
		const parsed = await parseJsonBody(c, SetPendingStatusRequestSchema);
		if (!parsed.ok) {
			return parsed.response;
		}
		const thread = review.reviewer.setPendingStatus(
			threadId,
			parsed.data.change,
		);
		return c.json(thread);
	});

	app.delete(`${uiPrefix}/threads/:id/pending-status`, (c) => {
		const threadId = parseThreadIdParam(c.req.param("id"));
		if (threadId === null) {
			return errorResponse(
				c,
				400,
				"invalid-request",
				"Thread id must be a positive integer.",
			);
		}
		const thread = review.reviewer.clearPendingStatus(threadId);
		return c.json(thread);
	});

	app.post(`${uiPrefix}/submit`, (c) => {
		const result = review.reviewer.submit();
		return c.json(result);
	});

	app.post(`${uiPrefix}/review/complete`, async (c) => {
		const parsed = await parseJsonBody(c, CompleteReviewRequestSchema);
		if (!parsed.ok) {
			return parsed.response;
		}
		const result = review.reviewer.completeReview(parsed.data.confirm);
		return c.json(result);
	});

	app.get(`${uiPrefix}/events`, (c) => handleUiEvents(c, bus));
}

/**
 * Parses an optional boolean query flag (`"1"`/`"true"` -> `true`, `"0"`/`"false"` -> `false`,
 * `undefined` -> `undefined`; any other string is returned as-is so Zod rejects it with 400).
 */
function parseBooleanQueryParam(value: string | undefined): unknown {
	if (value === undefined) {
		return undefined;
	}
	if (value === "1" || value === "true") {
		return true;
	}
	if (value === "0" || value === "false") {
		return false;
	}
	return value;
}

/**
 * Streams `EventBus` invalidation events over SSE until the client disconnects or the bus closes.
 */
function handleUiEvents(c: Context, bus: EventBus): Response {
	return streamSSE(c, async (stream) => {
		let resolveClosed: () => void = () => undefined;
		const closed = new Promise<void>((resolve) => {
			resolveClosed = resolve;
		});

		const unsubscribeEvents = bus.subscribe((event) => {
			void stream
				.writeSSE({
					event: event.type,
					data: JSON.stringify(event),
				})
				.catch(() => {
					// Disconnect cleanup runs in onAbort.
				});
		});

		const cleanup = (): void => {
			unsubscribeEvents();
			unsubscribeClose();
			resolveClosed();
		};

		const unsubscribeClose = bus.onClose(cleanup);
		stream.onAbort(cleanup);

		// Flush SSE headers immediately so EventSource/fetch resolves before the first event fires.
		await stream.write(": connected\n\n");
		await closed;
	});
}
