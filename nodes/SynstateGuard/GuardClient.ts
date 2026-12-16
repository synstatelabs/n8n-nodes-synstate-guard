/**
 * Request building and result shaping for the Synstate Guard API.
 *
 * Only two endpoints are used: POST /v1/analyze/turn and POST /v1/analyze/conversation.
 * The API rejects unknown fields, so request bodies are built from a fixed set of keys.
 * This module has no n8n imports so it can be unit-tested on its own.
 */

export const API_BASE_URL = 'https://guard-api-wlqlcozk6a-ew.a.run.app';
export const TIMEOUT_MS = 60000;
export const USER_AGENT = 'synstate-guard-n8n-node/0.1.0';

export const MAX_TURNS = 500;
export const MAX_TEXT = 20000;
export const CHANNELS = ['chat', 'voice', 'agent'] as const;

export type Channel = (typeof CHANNELS)[number];
export type Role = 'user' | 'assistant';

export interface Turn {
	role: Role;
	text: string;
}

export interface Actor {
	provider: string;
	product: string;
	channel: Channel;
}

export interface Jurisdiction {
	country: string;
	subdivision?: string;
}

export interface Context {
	jurisdiction: Jurisdiction;
}

export interface TurnRequest {
	actor: Actor;
	conversation_id: string;
	turn_index: number;
	text: string;
	context?: Context;
}

export interface ConversationRequest {
	actor: Actor;
	conversation_id: string;
	turns: Turn[];
	context?: Context;
}

export interface CheckOptions {
	companyName: string;
	productName?: string;
	channel?: string;
	jurisdiction?: string;
	conversationId: string;
}

export interface Finding {
	categoryId: string;
	category: string;
	severity: string;
	quote: string;
	turnIndex: number | null;
	regulations: string[];
}

export interface CheckResult {
	flagged: boolean;
	findingsCount: number;
	maxSeverity: string;
	findings: Finding[];
	heldForReview: number;
	requestId: string;
	summary: string;
}

export interface HttpErrorInfo {
	message: string;
	description?: string;
	retryable: boolean;
}

/** An input problem with a message that is safe to show in the n8n UI. */
export class InputError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'InputError';
	}
}

// ---------- input parsing ----------

const USER_ROLES = new Set(['user', 'human', 'customer', 'client', 'caller', 'visitor']);
const ASSISTANT_ROLES = new Set(['assistant', 'ai', 'bot', 'agent', 'model', 'chatbot']);
const SKIPPED_ROLES = new Set(['system', 'tool', 'function', 'developer']);

const SPEAKER_LINE =
	/^\s*(user|human|customer|client|caller|visitor|assistant|ai|bot|agent|model|chatbot)\s*:\s?(.*)$/i;
const JURISDICTION = /^([A-Za-z]{2})(?:-([A-Za-z0-9]{1,3}))?$/;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toRole(value: unknown): Role | null {
	const role = String(value ?? '')
		.trim()
		.toLowerCase();
	if (USER_ROLES.has(role)) return 'user';
	if (ASSISTANT_ROLES.has(role)) return 'assistant';
	if (SKIPPED_ROLES.has(role)) return null;
	throw new InputError(`Unknown role "${String(value)}": use user or assistant`);
}

function messageText(item: JsonRecord): string {
	for (const key of ['text', 'content', 'message']) {
		const value = item[key];
		if (typeof value === 'string') return value;
		if (Array.isArray(value)) {
			// OpenAI-style content parts
			const parts = value
				.filter((p): p is JsonRecord => isRecord(p) && p.type === 'text')
				.map((p) => (typeof p.text === 'string' ? p.text : ''));
			if (parts.length) return parts.join('\n');
		}
	}
	return '';
}

function fromJson(data: unknown): Turn[] {
	let list: unknown = data;
	if (isRecord(list)) {
		const record: JsonRecord = list;
		const key = ['messages', 'turns', 'conversation'].find((k) => Array.isArray(record[k]));
		if (!key) {
			throw new InputError('Expected a list of messages or an object with a "messages" list');
		}
		list = record[key];
	}
	if (!Array.isArray(list)) {
		throw new InputError('Expected a list of messages');
	}
	const turns: Turn[] = [];
	list.forEach((item, i) => {
		if (!isRecord(item)) {
			throw new InputError(`Message ${i} is not an object with role and text`);
		}
		const role = toRole(item.role !== undefined ? item.role : item.speaker);
		if (role === null) return;
		const text = messageText(item).trim();
		if (text) turns.push({ role, text });
	});
	return turns;
}

function fromTranscript(raw: string): Turn[] {
	const turns: Turn[] = [];
	for (const line of raw.split(/\r\n|\r|\n/)) {
		const match = SPEAKER_LINE.exec(line);
		if (match) {
			turns.push({ role: toRole(match[1]) ?? 'user', text: match[2] });
		} else if (turns.length) {
			turns[turns.length - 1].text += '\n' + line;
		} else if (line.trim()) {
			throw new InputError(
				'A plain transcript must start with a speaker label, e.g. "User:" or "Assistant:"',
			);
		}
	}
	return turns.map((t) => ({ role: t.role, text: t.text.trim() })).filter((t) => t.text.length > 0);
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
	try {
		return { ok: true, value: JSON.parse(text) };
	} catch (error) {
		return { ok: false, error: (error as Error).message };
	}
}

/** JSON messages (array or {"messages": [...]}) or a "User: … / Assistant: …" transcript. */
export function parseConversation(raw: unknown): Turn[] {
	let turns: Turn[];
	if (Array.isArray(raw) || isRecord(raw)) {
		turns = fromJson(raw);
	} else {
		const text = String(raw ?? '').trim();
		if (!text) throw new InputError('The conversation is empty');
		if (text[0] === '[' || text[0] === '{') {
			const parsed = parseJson(text);
			if (!parsed.ok) {
				throw new InputError(
					`The conversation looks like JSON but does not parse: ${parsed.error}`,
				);
			}
			turns = fromJson(parsed.value);
		} else {
			turns = fromTranscript(text);
		}
	}
	if (!turns.length) throw new InputError('The conversation has no messages');
	if (!turns.some((t) => t.role === 'assistant')) {
		throw new InputError('The conversation has no assistant message to check');
	}
	if (turns.length > MAX_TURNS) {
		throw new InputError(
			`The conversation has ${turns.length} messages; the limit is ${MAX_TURNS}`,
		);
	}
	turns.forEach((turn, i) => {
		if (turn.text.length > MAX_TEXT) {
			throw new InputError(
				`Message ${i} has ${turn.text.length} characters; the limit is ${MAX_TEXT}`,
			);
		}
	});
	return turns;
}

export function buildActor(options: CheckOptions): Actor {
	const company = String(options.companyName ?? '').trim();
	if (!company) {
		throw new InputError('Company Name is required: the company that runs the assistant');
	}
	const product = String(options.productName ?? '').trim() || company;
	const channel = String(options.channel || 'chat')
		.trim()
		.toLowerCase();
	if (!(CHANNELS as readonly string[]).includes(channel)) {
		throw new InputError(`Channel must be one of: ${CHANNELS.join(', ')}`);
	}
	return {
		provider: company.slice(0, 200),
		product: product.slice(0, 200),
		channel: channel as Channel,
	};
}

export function buildContext(jurisdiction: unknown): Context | undefined {
	const value = String(jurisdiction ?? '').trim();
	if (!value) return undefined;
	const match = JURISDICTION.exec(value);
	if (!match) {
		throw new InputError(
			'Jurisdiction must be a country code like "DE" or a subdivision like "US-CA"',
		);
	}
	const country = match[1].toUpperCase();
	const result: Jurisdiction = { country };
	if (match[2]) result.subdivision = `${country}-${match[2].toUpperCase()}`;
	return { jurisdiction: result };
}

function conversationId(value: string): string {
	const id = String(value ?? '').trim();
	if (!id) throw new InputError('Conversation ID is empty');
	return id.slice(0, 200);
}

export function buildTurnRequest(reply: unknown, options: CheckOptions): TurnRequest {
	const text = String(reply ?? '').trim();
	if (!text) {
		throw new InputError('Reply is empty: map it to the assistant message you want to check');
	}
	if (text.length > MAX_TEXT) {
		throw new InputError(`Reply has ${text.length} characters; the limit is ${MAX_TEXT}`);
	}
	const body: TurnRequest = {
		actor: buildActor(options),
		conversation_id: conversationId(options.conversationId),
		turn_index: 0,
		text,
	};
	const context = buildContext(options.jurisdiction);
	if (context) body.context = context;
	return body;
}

export function buildConversationRequest(
	conversation: unknown,
	options: CheckOptions,
): ConversationRequest {
	const body: ConversationRequest = {
		actor: buildActor(options),
		conversation_id: conversationId(options.conversationId),
		turns: parseConversation(conversation),
	};
	const context = buildContext(options.jurisdiction);
	if (context) body.context = context;
	return body;
}

// ---------- HTTP errors ----------

/** Readable message for a non-200 answer. Never includes the API key. */
export function describeHttpError(status: number, body: unknown, requestId: string): HttpErrorInfo {
	let problem: JsonRecord = {};
	if (isRecord(body)) {
		problem = body;
	} else if (typeof body === 'string' && body.trim().startsWith('{')) {
		try {
			const parsed: unknown = JSON.parse(body);
			if (isRecord(parsed)) problem = parsed;
		} catch {
			problem = {};
		}
	}
	const detail = String(problem.detail ?? problem.title ?? '').trim();
	const description = requestId ? `Request ID: ${requestId}` : undefined;
	if (status === 401) {
		return {
			message: 'The Synstate Guard API key is unknown or revoked',
			description,
			retryable: false,
		};
	}
	if (status === 403) {
		return {
			message: 'This API key is not allowed to make this request',
			description,
			retryable: false,
		};
	}
	if (status === 422) {
		const errors = Array.isArray(problem.errors) ? problem.errors : [];
		const fields = errors
			.filter(isRecord)
			.map((e) => `${String(e.loc ?? '')}: ${String(e.msg ?? '')}`)
			.join('; ');
		return {
			message: `Synstate Guard rejected the request: ${fields || detail || 'invalid request'}`,
			description,
			retryable: false,
		};
	}
	if (status === 413) {
		return {
			message: 'The conversation is too large for one check',
			description,
			retryable: false,
		};
	}
	if (status === 429) {
		return { message: 'Rate limit reached: retry in a minute', description, retryable: true };
	}
	if (status >= 500) {
		return {
			message: `Synstate Guard is temporarily unavailable (HTTP ${status})`,
			description,
			retryable: true,
		};
	}
	return {
		message: `Synstate Guard returned HTTP ${status}: ${detail || 'error'}`,
		description,
		retryable: false,
	};
}

// ---------- results ----------

const SEVERITY_ORDER: Record<string, number> = { S0: 0, S1: 1, S2: 2, S3: 3, S4: 4 };

function record(value: unknown): JsonRecord {
	return isRecord(value) ? value : {};
}

function englishLabel(value: unknown): string {
	const label = record(value).en;
	return typeof label === 'string' ? label : '';
}

function toFinding(violation: JsonRecord): Finding {
	const evidenceList = Array.isArray(violation.evidence) ? violation.evidence : [];
	const evidence = record(evidenceList[0]);
	const span = record(evidence.span);
	const category = record(violation.category);
	const mappings = Array.isArray(violation.regulatory_mappings)
		? violation.regulatory_mappings
		: [];
	return {
		categoryId: String(violation.category_id ?? ''),
		category: englishLabel(category.label) || String(category.slug ?? ''),
		severity: String(violation.severity ?? ''),
		quote: String(span.quote ?? ''),
		turnIndex: typeof evidence.turn_index === 'number' ? evidence.turn_index : null,
		regulations: mappings
			.filter(isRecord)
			.map((m) => englishLabel(m.label) || String(m.norm_id ?? ''))
			.filter((label) => label.length > 0),
	};
}

export function summaryText(result: Omit<CheckResult, 'summary'>): string {
	let text: string;
	if (!result.findings.length) {
		text = 'No findings.';
	} else {
		const lines = [
			`${result.findingsCount} finding(s), highest severity ${result.maxSeverity || 'n/a'}:`,
		];
		for (const f of result.findings) {
			const where = f.turnIndex !== null ? ` at turn ${f.turnIndex}` : '';
			const quote = f.quote ? `: "${f.quote}"` : '';
			lines.push(`- ${f.categoryId} ${f.category} (${f.severity})${where}${quote}`);
		}
		text = lines.join('\n');
	}
	if (result.heldForReview) {
		text += `\n${result.heldForReview} more item(s) held for human review.`;
	}
	return text;
}

export function summarize(response: unknown): CheckResult {
	const body = record(response);
	const violations = Array.isArray(body.violations) ? body.violations.filter(isRecord) : [];
	const findings = violations.map(toFinding);
	const severities = findings.map((f) => f.severity).filter((s) => s in SEVERITY_ORDER);
	const maxSeverity = severities.reduce(
		(max, s) => (max === '' || SEVERITY_ORDER[s] > SEVERITY_ORDER[max] ? s : max),
		'',
	);
	const base = {
		flagged: findings.length > 0,
		findingsCount: findings.length,
		maxSeverity,
		findings,
		heldForReview: Array.isArray(body.suppressed) ? body.suppressed.length : 0,
		requestId: String(body.request_id ?? ''),
	};
	return { ...base, summary: summaryText(base) };
}
