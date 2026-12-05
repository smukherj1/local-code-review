import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
	AddCommentRequestSchema,
	API_PREFIX,
	CompleteReviewRequestSchema,
	CreateThreadRequestSchema,
	EditCommentRequestSchema,
	FileQuerySchema,
	SetPendingStatusRequestSchema,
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

	app.get(`${uiPrefix}/file`, async (c) => {
		const parsed = FileQuerySchema.safeParse({
			snapshot: c.req.query("snapshot"),
			path: c.req.query("path"),
			side: c.req.query("side"),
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
