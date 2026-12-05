import {
	API_PREFIX,
	HealthResponse,
	type ServerDescriptor,
} from "../../shared/index.js";

/** Upper bound on one health check, so CLI commands fail fast when no server answers (W6). */
const HEALTH_TIMEOUT_MS = 1_500;

/**
 * Checks whether the server described by `descriptor` is alive and serves `workspace`
 * (DESIGN §5.7). A pid check alone is not enough because pids are reused, so this calls
 * `GET health` with the descriptor's token.
 *
 * @param descriptor - Contents of `server.json`.
 * @param workspace - Canonical Workspace path the server must report.
 * @returns The health response if the server answered with 200 for this Workspace, else `null`
 *   (connection refused, timeout, wrong token, malformed body or another Workspace).
 */
export async function probeServer(
	descriptor: ServerDescriptor,
	workspace: string,
): Promise<HealthResponse | null> {
	try {
		const response = await fetch(
			`http://127.0.0.1:${descriptor.port}${API_PREFIX}/health`,
			{
				headers: { authorization: `Bearer ${descriptor.token}` },
				signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
			},
		);
		if (!response.ok) {
			return null;
		}
		const parsed = HealthResponse.safeParse(await response.json());
		if (!parsed.success || parsed.data.workspace !== workspace) {
			return null;
		}
		return parsed.data;
	} catch {
		// Any network failure means no healthy server is listening.
		return null;
	}
}
