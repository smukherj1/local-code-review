import {
	type KeyboardEvent,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import styles from "./FuzzyFinder.module.css";

/** Maximum number of ranked file matches rendered at once inside `<FuzzyFinder>`. */
const MAX_VISIBLE_RESULTS = 50;

/** Scoring bonus for matching consecutive characters in a candidate path. */
const BONUS_CONSECUTIVE = 16;

/** Scoring bonus for matching at the start of a path or right after a path separator (`/`). */
const BONUS_PATH_BOUNDARY = 14;

/** Scoring bonus for matching right after a word separator (`_`, `-`, `.`) or camelCase boundary. */
const BONUS_WORD_BOUNDARY = 10;

/** Scoring bonus for matching inside the file's basename (after the last `/`). */
const BONUS_BASENAME = 6;

/** Scoring bonus when the character case matches exactly. */
const BONUS_EXACT_CASE = 2;

/** Penalty applied per skipped character between matched positions. */
const PENALTY_GAP = 1;

/** Ranked match entry produced by `rankFuzzyPaths`. */
export type FuzzyMatchResult = {
	/** Matched workspace-relative file path. */
	readonly path: string;
	/** Numeric relevance score (higher is better). */
	readonly score: number;
	/** Sorted 0-based character indices in `path` that matched the query. */
	readonly indices: readonly number[];
};

/** Props for `<FuzzyFinder>`. */
export type FuzzyFinderProps = {
	/** Controls whether the fuzzy-finder modal is open. */
	readonly open: boolean;
	/** Full list of workspace-relative file paths from `GET ui/tree` (U2). */
	readonly files: readonly string[];
	/** Invoked when the Reviewer picks a file from the results. */
	readonly onSelect: (path: string) => void;
	/** Invoked when the Reviewer dismisses the modal (Escape or backdrop click). */
	readonly onClose: () => void;
};

/**
 * Ranks `paths` against `query` using case-insensitive subsequence matching that rewards
 * consecutive runs, path/word/camelCase boundaries, and basename hits.
 *
 * An empty or whitespace-only `query` returns all `paths` in their original order.
 *
 * @param query - User-typed filter string (e.g. `"uiapp"`).
 * @param paths - Candidate workspace-relative paths.
 * @returns Matched paths sorted by descending score, then shorter path, then lexicographical order.
 */
export function rankFuzzyPaths(
	query: string,
	paths: readonly string[],
): FuzzyMatchResult[] {
	const trimmed = query.trim();
	if (trimmed.length === 0) {
		return paths.map((filePath) => ({
			path: filePath,
			score: 0,
			indices: [],
		}));
	}

	const matches: FuzzyMatchResult[] = [];
	for (const filePath of paths) {
		const matched = scoreFuzzyPath(trimmed, filePath);
		if (matched !== null) {
			matches.push(matched);
		}
	}

	matches.sort((a, b) => {
		if (b.score !== a.score) {
			return b.score - a.score;
		}
		if (a.path.length !== b.path.length) {
			return a.path.length - b.path.length;
		}
		return a.path.localeCompare(b.path);
	});
	return matches;
}

/**
 * Modal "Go to file" fuzzy finder covering every file in the Workspace tree (U2).
 *
 * Supports typing to filter, `ArrowUp`/`ArrowDown` to move selection, `Enter` to open,
 * and `Escape` or backdrop click to close.
 *
 * @param props - Open state, workspace file list, select callback, and close callback.
 */
export function FuzzyFinder({
	open,
	files,
	onSelect,
	onClose,
}: FuzzyFinderProps) {
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const inputRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		if (!open) {
			return;
		}
		setQuery("");
		setActiveIndex(0);
		inputRef.current?.focus();
	}, [open]);

	const results = useMemo(
		() => rankFuzzyPaths(query, files).slice(0, MAX_VISIBLE_RESULTS),
		[query, files],
	);

	// Keep the highlighted index within bounds whenever the filtered results shrink.
	const clampedIndex =
		results.length === 0 ? 0 : Math.min(activeIndex, results.length - 1);

	if (!open) {
		return null;
	}

	const handleSelectPath = (filePath: string): void => {
		onSelect(filePath);
		onClose();
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
		if (event.key === "Escape") {
			event.preventDefault();
			onClose();
			return;
		}
		if (event.key === "ArrowDown") {
			event.preventDefault();
			if (results.length > 0) {
				setActiveIndex((prev) => (prev + 1) % results.length);
			}
			return;
		}
		if (event.key === "ArrowUp") {
			event.preventDefault();
			if (results.length > 0) {
				setActiveIndex((prev) => (prev - 1 + results.length) % results.length);
			}
			return;
		}
		if (event.key === "Enter") {
			event.preventDefault();
			const active = results[clampedIndex];
			if (active !== undefined) {
				handleSelectPath(active.path);
			}
		}
	};

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismisses the modal on click
		<div
			className={styles.backdrop}
			role="presentation"
			onClick={(event) => {
				if (event.target === event.currentTarget) {
					onClose();
				}
			}}
		>
			<div
				className={styles.dialog}
				role="dialog"
				aria-modal="true"
				aria-label="Go to file"
				data-testid="fuzzy-finder"
			>
				<input
					ref={inputRef}
					type="text"
					className={styles.input}
					value={query}
					onChange={(event) => {
						setQuery(event.target.value);
						setActiveIndex(0);
					}}
					onKeyDown={handleKeyDown}
					placeholder="Go to file…"
					aria-label="Filter files"
				/>

				{results.length === 0 ? (
					<div className={styles.empty}>No matching files.</div>
				) : (
					<ul className={styles.list} data-testid="fuzzy-finder-results">
						{results.map((match, idx) => {
							const isActive = idx === clampedIndex;
							return (
								<li key={match.path}>
									<button
										type="button"
										className={
											isActive
												? `${styles.item} ${styles.itemActive}`
												: styles.item
										}
										aria-current={isActive ? "true" : undefined}
										data-testid="fuzzy-finder-item"
										onMouseEnter={() => setActiveIndex(idx)}
										onClick={() => handleSelectPath(match.path)}
									>
										{renderHighlightedPath(match.path, match.indices)}
									</button>
								</li>
							);
						})}
					</ul>
				)}
			</div>
		</div>
	);
}

/**
 * Finds the highest-scoring subsequence match of `query` in `candidate` via dynamic programming.
 */
function scoreFuzzyPath(
	query: string,
	candidate: string,
): FuzzyMatchResult | null {
	const qLen = query.length;
	const cLen = candidate.length;
	if (qLen === 0 || qLen > cLen) {
		return null;
	}

	const qLower = query.toLowerCase();
	const cLower = candidate.toLowerCase();

	// Fast subsequence existence check before allocating DP tables.
	let probe = 0;
	for (let c = 0; c < cLen && probe < qLen; c += 1) {
		if (cLower[c] === qLower[probe]) {
			probe += 1;
		}
	}
	if (probe < qLen) {
		return null;
	}

	const basenameStart = candidate.lastIndexOf("/") + 1;
	const NEG_INF = -1_000_000;

	// dp[q][c] = best score matching query[0..q] ending at candidate[c].
	const dp: number[][] = Array.from({ length: qLen }, () =>
		new Array<number>(cLen).fill(NEG_INF),
	);
	const prevCol: number[][] = Array.from({ length: qLen }, () =>
		new Array<number>(cLen).fill(-1),
	);

	for (let c = 0; c < cLen; c += 1) {
		if (cLower[c] === qLower[0]) {
			const row0 = dp[0];
			if (row0 !== undefined) {
				row0[c] = characterBonus(query, candidate, 0, c, basenameStart);
			}
		}
	}

	for (let q = 1; q < qLen; q += 1) {
		const prevRow = dp[q - 1];
		const curRow = dp[q];
		const curPrev = prevCol[q];
		if (
			prevRow === undefined ||
			curRow === undefined ||
			curPrev === undefined
		) {
			continue;
		}

		let bestPrevScore = NEG_INF;
		let bestPrevIdx = -1;

		for (let c = q; c < cLen; c += 1) {
			const prevVal = prevRow[c - 1] ?? NEG_INF;
			if (prevVal > NEG_INF) {
				// Account for gap decay as `c` advances past `c - 1`.
				const decayedBest =
					bestPrevScore > NEG_INF ? bestPrevScore - PENALTY_GAP : NEG_INF;
				if (prevVal >= decayedBest) {
					bestPrevScore = prevVal;
					bestPrevIdx = c - 1;
				} else {
					bestPrevScore = decayedBest;
				}
			} else if (bestPrevScore > NEG_INF) {
				bestPrevScore -= PENALTY_GAP;
			}

			if (cLower[c] !== qLower[q] || bestPrevIdx === -1) {
				continue;
			}

			const baseBonus = characterBonus(query, candidate, q, c, basenameStart);
			let bestForC = bestPrevScore + baseBonus;
			let chosenPrev = bestPrevIdx;

			// Explicitly check consecutive match (`c - 1 -> c`) with the consecutive bonus.
			if (prevVal > NEG_INF) {
				const consecutiveScore = prevVal + baseBonus + BONUS_CONSECUTIVE;
				if (consecutiveScore >= bestForC) {
					bestForC = consecutiveScore;
					chosenPrev = c - 1;
				}
			}

			curRow[c] = bestForC;
			curPrev[c] = chosenPrev;
		}
	}

	const lastRow = dp[qLen - 1];
	if (lastRow === undefined) {
		return null;
	}

	let bestEnd = -1;
	let bestScore = NEG_INF;
	for (let c = qLen - 1; c < cLen; c += 1) {
		const val = lastRow[c] ?? NEG_INF;
		if (val > bestScore) {
			bestScore = val;
			bestEnd = c;
		}
	}
	if (bestEnd === -1) {
		return null;
	}

	const indices: number[] = new Array<number>(qLen);
	let cur = bestEnd;
	for (let q = qLen - 1; q >= 0; q -= 1) {
		indices[q] = cur;
		const prevRowCols = prevCol[q];
		cur = prevRowCols?.[cur] ?? -1;
	}

	// Slightly prefer shorter overall paths when alignment scores are otherwise close.
	const finalScore = bestScore - cLen * 0.1;
	return { path: candidate, score: finalScore, indices };
}

/** Computes the positional bonus for matching `query[q]` at `candidate[c]`. */
function characterBonus(
	query: string,
	candidate: string,
	q: number,
	c: number,
	basenameStart: number,
): number {
	let bonus = 0;
	if (c === 0 || candidate[c - 1] === "/") {
		bonus += BONUS_PATH_BOUNDARY;
	} else {
		const prevChar = candidate[c - 1] ?? "";
		const curChar = candidate[c] ?? "";
		if (
			prevChar === "_" ||
			prevChar === "-" ||
			prevChar === "." ||
			(isLowerAscii(prevChar) && isUpperAscii(curChar))
		) {
			bonus += BONUS_WORD_BOUNDARY;
		}
	}
	if (c >= basenameStart) {
		bonus += BONUS_BASENAME;
	}
	if (query[q] === candidate[c]) {
		bonus += BONUS_EXACT_CASE;
	}
	return bonus;
}

/** Returns true when `ch` is an ASCII lowercase letter. */
function isLowerAscii(ch: string): boolean {
	return ch >= "a" && ch <= "z";
}

/** Returns true when `ch` is an ASCII uppercase letter. */
function isUpperAscii(ch: string): boolean {
	return ch >= "A" && ch <= "Z";
}

/** Renders `filePath` with matched character positions wrapped in `<mark>`. */
function renderHighlightedPath(filePath: string, indices: readonly number[]) {
	if (indices.length === 0) {
		return <span>{filePath}</span>;
	}
	const matched = new Set(indices);
	const parts: React.ReactNode[] = [];
	let buffer = "";
	let bufferHighlighted = false;

	const flush = (endIdx: number): void => {
		if (buffer.length === 0) {
			return;
		}
		if (bufferHighlighted) {
			parts.push(
				<mark key={endIdx} className={styles.highlight}>
					{buffer}
				</mark>,
			);
		} else {
			parts.push(<span key={endIdx}>{buffer}</span>);
		}
		buffer = "";
	};

	for (let i = 0; i < filePath.length; i += 1) {
		const isHit = matched.has(i);
		if (buffer.length > 0 && isHit !== bufferHighlighted) {
			flush(i);
		}
		bufferHighlighted = isHit;
		buffer += filePath[i] ?? "";
	}
	flush(filePath.length);
	return <span className={styles.pathText}>{parts}</span>;
}
