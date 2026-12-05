import type { Context, Hono } from "hono";
import {
	AddCommentRequestSchema,
	AGENT_LABEL_HEADER,
	AgentLabelSchema,
	API_PREFIX,
	AuthorStatusRequestSchema,
	DEFAULT_AGENT_LABEL,
} from "../../shared/index.js";
import type { ReviewService } from "../services/index.js";
import { parseJsonBody, parseThreadIdParam } from "./parse.js";
import { errorResponse } from "./security.js";

/**
 * Registers all bearer-authenticated Author routes under `/api/v1/agent/*` (DESIGN §5.6).
 *
 * Precondition: `bearerAuth` middleware is already mounted on `${API_PREFIX}/agent/*`.
 *
 * @param app - Hono application instance.
 * @param review - Application service handling Author operations.
 */
export function registerAgentRoutes(app: Hono, review: ReviewService): void {
	const agentPrefix = `${API_PREFIX}/agent`;

	app.get(`${agentPrefix}/pending`, async (c) => {
		const pending = await review.author.pending();
		return c.json(pending);
	});

	app.get(`${agentPrefix}/threads/:id`, async (c) => {
		const threadId = parseThreadIdParam(c.req.param("id"));
		if (threadId === null) {
			return errorResponse(
				c,
				400,
				"invalid-request",
				"Thread id must be a positive integer.",
			);
		}
		const thread = await review.author.getThread(threadId);
		return c.json(thread);
	});

	app.post(`${agentPrefix}/threads/:id/comments`, async (c) => {
		const threadId = parseThreadIdParam(c.req.param("id"));
		if (threadId === null) {
			return errorResponse(
				c,
				400,
				"invalid-request",
				"Thread id must be a positive integer.",
			);
		}
		const label = parseAgentLabelHeader(c);
		if (!label.ok) {
			return label.response;
		}
		const parsed = await parseJsonBody(c, AddCommentRequestSchema);
		if (!parsed.ok) {
			return parsed.response;
		}
		const comment = review.author.addComment(
			threadId,
			parsed.data.body,
			label.value,
		);
		return c.json(comment, 201);
	});

	app.post(`${agentPrefix}/threads/:id/resolve`, async (c) =>
		handleAuthorStatus(c, review, "resolve"),
	);

	app.post(`${agentPrefix}/threads/:id/reopen`, async (c) =>
		handleAuthorStatus(c, review, "reopen"),
	);
}

/**
 * Result of extracting and validating the `X-Lcr-Agent` request header.
 */
type ParsedLabel =
	| { readonly ok: true; readonly value: string }
	| { readonly ok: false; readonly response: Response };

/**
 * Reads `X-Lcr-Agent` (defaulting to `"agent"` when absent) and validates that it is
 * 1–64 printable characters (DESIGN §5.6).
 */
function parseAgentLabelHeader(c: Context): ParsedLabel {
	const raw = c.req.header(AGENT_LABEL_HEADER);
	if (raw === undefined) {
		return { ok: true, value: DEFAULT_AGENT_LABEL };
	}
	const parsed = AgentLabelSchema.safeParse(raw);
	if (!parsed.success) {
		return {
			ok: false,
			response: errorResponse(
				c,
				400,
				"invalid-request",
				`Invalid ${AGENT_LABEL_HEADER} header: must be 1–64 printable characters.`,
				parsed.error.issues,
			),
		};
	}
	return { ok: true, value: parsed.data };
}

/**
 * Shared handler for `POST agent/threads/:id/resolve` and `POST agent/threads/:id/reopen`.
 */
async function handleAuthorStatus(
	c: Context,
	review: ReviewService,
	action: "resolve" | "reopen",
): Promise<Response> {
	const threadId = parseThreadIdParam(c.req.param("id"));
	if (threadId === null) {
		return errorResponse(
			c,
			400,
			"invalid-request",
			"Thread id must be a positive integer.",
		);
	}
	const label = parseAgentLabelHeader(c);
	if (!label.ok) {
		return label.response;
	}
	const parsed = await parseJsonBody(c, AuthorStatusRequestSchema, {
		allowEmpty: true,
	});
	if (!parsed.ok) {
		return parsed.response;
	}
	const result =
		action === "resolve"
			? await review.author.resolve(threadId, label.value, parsed.data.body)
			: await review.author.reopen(threadId, label.value, parsed.data.body);
	return c.json(result);
}
