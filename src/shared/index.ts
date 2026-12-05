/**
 * Package name constant shared across CLI and server components.
 */
export const PACKAGE_NAME = "lcr";

export type {
	AuthorAnchor,
	AuthorPendingResponse,
	AuthorStatusRequest,
	AuthorStatusResponse,
	AuthorThread,
	AuthorThreadCode,
} from "./agent-api.js";
export {
	AGENT_LABEL_HEADER,
	AgentLabelSchema,
	AuthorAnchorSchema,
	AuthorPendingResponseSchema,
	AuthorStatusRequestSchema,
	AuthorStatusResponseSchema,
	AuthorThreadCodeSchema,
	AuthorThreadSchema,
	DEFAULT_AGENT_LABEL,
	MAX_AGENT_LABEL_LENGTH,
	TodoEmptyReasonSchema,
} from "./agent-api.js";
export type { Anchor, Relocation, Side } from "./anchor.js";
export { ANCHOR_CONTEXT_LINES } from "./anchor.js";
export {
	API_PREFIX,
	ErrorBody,
	ErrorCode,
	HealthResponse,
	PACKAGE_VERSION,
	ServerDescriptor,
} from "./api.js";
export type {
	DiffLine,
	DiffLineKind,
	DiffResult,
	FileContent,
	FileDiff,
	FileDiffStatus,
	Hunk,
	Sha,
	SubmoduleChange,
} from "./diff.js";
export type {
	CommentState,
	PendingStatusChange,
	Role,
	ThreadKind,
	ThreadStatus,
	TodoEmptyReason,
} from "./review.js";
export type {
	FindServerOptions,
	ServerHandle,
	StartResult,
	StartServerOptions,
	TextSink,
} from "./server.js";
export type {
	AddCommentRequest,
	CommentDto,
	CompleteReviewRequest,
	CompleteReviewResponse,
	CreateThreadRequest,
	DeleteCommentResponse,
	DiffResponse,
	EditCommentRequest,
	FileContentResponse,
	FileQuery,
	ReviewerStateResponse,
	ReviewSummary,
	SetPendingStatusRequest,
	SubmitResponse,
	ThreadDto,
	ThreadPosition,
	UiEvent,
} from "./ui-api.js";
export {
	AddCommentRequestSchema,
	CommentDtoSchema,
	CommentStateSchema,
	CompleteReviewRequestSchema,
	CompleteReviewResponseSchema,
	CreateThreadRequestSchema,
	DeleteCommentResponseSchema,
	EditCommentRequestSchema,
	FileQuerySchema,
	PendingStatusChangeSchema,
	ReviewerStateResponseSchema,
	ReviewSummarySchema,
	RoleSchema,
	SetPendingStatusRequestSchema,
	SideSchema,
	SubmitResponseSchema,
	ThreadDtoSchema,
	ThreadPositionSchema,
	ThreadStatusSchema,
	UiEventSchema,
} from "./ui-api.js";
