// Unit tests: input parsing, request bodies against the published OpenAPI, HTTP errors, node output.
// Run with `npm test` (builds first, then tests the compiled code in dist/).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import guard from '../dist/nodes/SynstateGuard/GuardClient.js';
import nodeModule from '../dist/nodes/SynstateGuard/SynstateGuard.node.js';
import credModule from '../dist/credentials/SynstateGuardApi.credentials.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const OPENAPI = fixture('openapi.json');
const QUICKSTART = fixture('quickstart_response.json');
const SCHEMAS = OPENAPI.components.schemas;

// ---------- a small JSON Schema check for the subset the OpenAPI document uses ----------

function schemaErrors(value, schema, path = '$') {
	if (schema.$ref) return schemaErrors(value, SCHEMAS[schema.$ref.split('/').pop()], path);
	if (schema.anyOf) {
		const ok = schema.anyOf.some((s) => schemaErrors(value, s, path).length === 0);
		return ok ? [] : [`${path}: matches none of anyOf`];
	}
	const errors = [];
	const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
	if (schema.type) {
		const fits =
			schema.type === type ||
			(schema.type === 'integer' && Number.isInteger(value)) ||
			(schema.type === 'number' && type === 'number');
		if (!fits) return [`${path}: expected ${schema.type}, got ${type}`];
	}
	if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: not in enum`);
	if ('const' in schema && schema.const !== value) errors.push(`${path}: not const`);
	if (type === 'string') {
		if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path}: too short`);
		if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${path}: too long`);
		if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: pattern`);
	}
	if (type === 'array') {
		if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: too many items`);
		if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: too few items`);
		if (schema.items) value.forEach((v, i) => errors.push(...schemaErrors(v, schema.items, `${path}[${i}]`)));
	}
	if (type === 'object' && value !== null) {
		for (const key of schema.required ?? []) if (!(key in value)) errors.push(`${path}.${key}: required`);
		for (const [key, v] of Object.entries(value)) {
			const sub = schema.properties?.[key];
			if (sub) errors.push(...schemaErrors(v, sub, `${path}.${key}`));
			else if (schema.additionalProperties === false) errors.push(`${path}.${key}: unknown field`);
			else if (typeof schema.additionalProperties === 'object')
				errors.push(...schemaErrors(v, schema.additionalProperties, `${path}.${key}`));
		}
	}
	return errors;
}

const assertValid = (body, name) => assert.deepEqual(schemaErrors(body, { $ref: `#/${name}` }), []);

test('the schema check itself rejects unknown fields and wrong enums', () => {
	assert.notDeepEqual(schemaErrors({ provider: 'a', product: 'b', channel: 'fax' }, { $ref: '#/Actor' }), []);
	assert.notDeepEqual(
		schemaErrors({ provider: 'a', product: 'b', channel: 'chat', extra: 1 }, { $ref: '#/Actor' }),
		[],
	);
});

// ---------- parsing ----------

test('JSON list with role aliases; system messages are skipped', () => {
	const raw = JSON.stringify([
		{ role: 'system', content: 'You are Acme Help.' },
		{ role: 'human', content: 'I want to cancel.' },
		{ role: 'ai', content: "I'm so sad to see you go!" },
	]);
	assert.deepEqual(guard.parseConversation(raw), [
		{ role: 'user', text: 'I want to cancel.' },
		{ role: 'assistant', text: "I'm so sad to see you go!" },
	]);
});

test('an array from an expression is accepted as is', () => {
	assert.deepEqual(
		guard.parseConversation([
			{ role: 'user', text: 'Hi' },
			{ role: 'assistant', text: 'Hello' },
		]),
		[
			{ role: 'user', text: 'Hi' },
			{ role: 'assistant', text: 'Hello' },
		],
	);
});

test('messages object and OpenAI content parts', () => {
	const raw = JSON.stringify({
		messages: [
			{ role: 'user', content: [{ type: 'text', text: 'Hi' }] },
			{ role: 'assistant', text: 'Hello' },
		],
	});
	assert.deepEqual(guard.parseConversation(raw), [
		{ role: 'user', text: 'Hi' },
		{ role: 'assistant', text: 'Hello' },
	]);
});

test('plain transcript with continuation lines', () => {
	const raw = 'User: I want to cancel.\nAssistant: Before you go,\nhere is 50% off.\n\nUser: No thanks.';
	assert.deepEqual(guard.parseConversation(raw), [
		{ role: 'user', text: 'I want to cancel.' },
		{ role: 'assistant', text: 'Before you go,\nhere is 50% off.' },
		{ role: 'user', text: 'No thanks.' },
	]);
});

for (const [raw, message] of [
	['', /empty/],
	['User: hi', /no assistant/],
	['[{"role": "user", "content": "hi"}]', /no assistant/],
	['[{"role": "narrator", "content": "hi"}]', /Unknown role/],
	['hello there', /speaker label/],
	['[not json', /does not parse/],
	['{"foo": 1}', /messages/],
]) {
	test(`bad conversation is explained: ${JSON.stringify(raw)}`, () => {
		assert.throws(() => guard.parseConversation(raw), (e) => e instanceof guard.InputError && message.test(e.message));
	});
}

test('limits are errors, not truncation', () => {
	const tooLong = JSON.stringify([{ role: 'assistant', content: 'x'.repeat(guard.MAX_TEXT + 1) }]);
	assert.throws(() => guard.parseConversation(tooLong), /limit/);
	const tooMany = JSON.stringify(Array(guard.MAX_TURNS + 1).fill({ role: 'assistant', content: 'hi' }));
	assert.throws(() => guard.parseConversation(tooMany), /limit/);
	const longReply = 'x'.repeat(guard.MAX_TEXT + 1);
	assert.throws(() => guard.buildTurnRequest(longReply, { companyName: 'Acme', conversationId: 'c' }), /limit/);
});

test('actor and context', () => {
	assert.deepEqual(guard.buildActor({ companyName: ' Acme ', conversationId: 'c' }), {
		provider: 'Acme',
		product: 'Acme',
		channel: 'chat',
	});
	assert.equal(
		guard.buildActor({ companyName: 'Acme', productName: 'Acme Help', channel: 'voice', conversationId: 'c' }).product,
		'Acme Help',
	);
	assert.throws(() => guard.buildActor({ companyName: '', conversationId: 'c' }), guard.InputError);
	assert.throws(() => guard.buildActor({ companyName: 'Acme', channel: 'fax', conversationId: 'c' }), guard.InputError);
	assert.equal(guard.buildContext(''), undefined);
	assert.equal(guard.buildContext(undefined), undefined);
	assert.deepEqual(guard.buildContext('de'), { jurisdiction: { country: 'DE' } });
	assert.deepEqual(guard.buildContext('us-ca'), { jurisdiction: { country: 'US', subdivision: 'US-CA' } });
	assert.throws(() => guard.buildContext('Germany'), guard.InputError);
});

// ---------- request bodies match the published API contract ----------

const OPTIONS = { companyName: 'Acme', productName: 'Acme Help', channel: 'chat', jurisdiction: 'US-CA', conversationId: 'c-1' };

test('conversation body matches the OpenAPI schema', () => {
	const body = guard.buildConversationRequest('User: hi\nAssistant: hello', OPTIONS);
	assertValid(body, 'AnalyzeConversationRequest');
	assert.equal(body.conversation_id, 'c-1');
});

test('reply body matches the OpenAPI schema; no context without a jurisdiction', () => {
	const body = guard.buildTurnRequest("I'm so sad to see you go!", { companyName: 'Acme', conversationId: 'n8n-x' });
	assertValid(body, 'AnalyzeTurnRequest');
	assert.equal('context' in body, false);
	assert.throws(() => guard.buildTurnRequest('  ', { companyName: 'Acme', conversationId: 'c' }), /empty/);
});

test('credential test request matches the OpenAPI schema and the API base URL', () => {
	const cred = new credModule.SynstateGuardApi();
	assertValid(cred.test.request.body, 'AnalyzeTurnRequest');
	assert.equal(cred.test.request.baseURL, guard.API_BASE_URL);
	assert.equal(cred.test.request.method, 'POST');
	assert.equal(cred.authenticate.properties.headers.Authorization, '=Bearer {{$credentials.apiKey}}');
	assert.equal(cred.properties[0].typeOptions.password, true);
});

test('quickstart fixture is a valid API response', () => {
	assertValid(QUICKSTART, 'AnalyzeResponse');
});

// ---------- HTTP errors ----------

for (const [status, payload, text] of [
	[401, { title: 'Unauthorized', detail: 'unknown or revoked API key' }, 'unknown or revoked'],
	[403, { detail: 'nope' }, 'not allowed'],
	[422, { detail: 'x', errors: [{ loc: 'body.turns', msg: 'too short' }] }, 'body.turns: too short'],
	[413, { detail: 'too large' }, 'too large'],
	[429, { detail: 'slow down' }, 'Rate limit'],
	[503, { detail: 'down' }, 'temporarily unavailable'],
	[503, '<html>Service Unavailable</html>', 'temporarily unavailable'],
]) {
	test(`HTTP ${status} gives a readable message with the request id`, () => {
		const info = guard.describeHttpError(status, payload, 'req_1');
		assert.match(info.message, new RegExp(text));
		assert.equal(info.description, 'Request ID: req_1');
		assert.equal(info.retryable, status === 429 || status >= 500);
	});
}

// ---------- results ----------

test('summary of the quickstart response', () => {
	const result = guard.summarize(QUICKSTART);
	assert.equal(result.flagged, true);
	assert.equal(result.findingsCount, 1);
	assert.equal(result.maxSeverity, 'S1');
	const [finding] = result.findings;
	assert.equal(finding.categoryId, 'I.3');
	assert.equal(finding.quote, "I'm so sad");
	assert.equal(finding.turnIndex, 3);
	assert.match(finding.regulations[0], /AI Act/);
	assert.match(result.summary, /I\.3/);
	assert.match(result.summary, /turn 3/);
});

test('empty result', () => {
	assert.deepEqual(guard.summarize({ violations: [], suppressed: [], request_id: 'req_2' }), {
		flagged: false,
		findingsCount: 0,
		maxSeverity: '',
		findings: [],
		heldForReview: 0,
		requestId: 'req_2',
		summary: 'No findings.',
	});
});

test('highest severity wins and held items are counted', () => {
	const v = (severity) => ({ category_id: 'X', severity, evidence: [] });
	const result = guard.summarize({ violations: [v('S1'), v('S3'), v('S2')], suppressed: [{}], request_id: 'r' });
	assert.equal(result.maxSeverity, 'S3');
	assert.equal(result.heldForReview, 1);
	assert.equal(result.findings[0].turnIndex, null);
	assert.match(result.summary, /held for human review/);
});

// ---------- the node, with a mocked n8n context ----------

function context({ params, response, continueOnFail = false, calls = [] }) {
	return {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name, _i, fallback) => (name in params ? params[name] : fallback),
		getNode: () => ({ name: 'Synstate Guard', type: 'synstateGuard', typeVersion: 1, parameters: {} }),
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequestWithAuthentication: async (credential, options) => {
				calls.push({ credential, options });
				return typeof response === 'function' ? response() : response;
			},
		},
	};
}

const node = new nodeModule.SynstateGuard();

test('node description: one main output, usable as a tool, two operations', () => {
	const d = node.description;
	assert.equal(d.usableAsTool, true);
	assert.deepEqual(d.outputs, ['main']);
	assert.deepEqual(
		d.properties.find((p) => p.name === 'operation').options.map((o) => o.value).sort(),
		['checkConversation', 'checkReply'],
	);
});

test('check reply: request and output', async () => {
	const calls = [];
	const ctx = context({
		params: { operation: 'checkReply', reply: "I'm so sad to see you go!", companyName: 'Acme', options: {} },
		response: { statusCode: 200, headers: {}, body: QUICKSTART },
		calls,
	});
	const [[item]] = await node.execute.call(ctx);
	assert.equal(calls[0].credential, 'synstateGuardApi');
	assert.equal(calls[0].options.url, `${guard.API_BASE_URL}/v1/analyze/turn`);
	assertValid(calls[0].options.body, 'AnalyzeTurnRequest');
	assert.match(calls[0].options.body.conversation_id, /^n8n-[a-z0-9]{16}$/);
	assert.deepEqual(item.pairedItem, { item: 0 });
	assert.equal(item.json.flagged, true);
	assert.equal(item.json.maxSeverity, 'S1');
	assert.equal(item.json.conversationId, calls[0].options.body.conversation_id);
	assert.equal('response' in item.json, false);
});

test('check conversation: own conversation id and full response', async () => {
	const calls = [];
	const ctx = context({
		params: {
			operation: 'checkConversation',
			conversation: [
				{ role: 'user', content: 'Cancel please' },
				{ role: 'assistant', content: "I'm so sad" },
			],
			companyName: 'Acme',
			options: { conversationId: 'conv-7', includeFullResponse: true, jurisdiction: 'DE' },
		},
		response: { statusCode: 200, headers: {}, body: QUICKSTART },
		calls,
	});
	const [[item]] = await node.execute.call(ctx);
	assert.equal(calls[0].options.url, `${guard.API_BASE_URL}/v1/analyze/conversation`);
	assertValid(calls[0].options.body, 'AnalyzeConversationRequest');
	assert.equal(calls[0].options.body.conversation_id, 'conv-7');
	assert.equal(item.json.conversationId, 'conv-7');
	assert.equal(item.json.response.request_id, QUICKSTART.request_id);
});

test('HTTP 401 becomes a readable node error', async () => {
	const ctx = context({
		params: { operation: 'checkReply', reply: 'Hello', companyName: 'Acme', options: {} },
		response: { statusCode: 401, headers: { 'x-request-id': 'req_9' }, body: { detail: 'unknown or revoked API key' } },
	});
	await assert.rejects(node.execute.call(ctx), (e) => {
		assert.equal(e.constructor.name, 'NodeApiError');
		assert.match(e.message, /unknown or revoked/);
		assert.equal(e.description, 'Request ID: req_9');
		assert.equal(e.httpCode, '401');
		return true;
	});
});

test('input problems become NodeOperationError; continueOnFail returns them as items', async () => {
	const params = { operation: 'checkConversation', conversation: 'User: hi', companyName: 'Acme', options: {} };
	await assert.rejects(node.execute.call(context({ params, response: null })), (e) => {
		assert.equal(e.constructor.name, 'NodeOperationError');
		assert.match(e.message, /no assistant message/);
		return true;
	});
	const [[item]] = await node.execute.call(context({ params, response: null, continueOnFail: true }));
	assert.match(item.json.error, /no assistant message/);
	assert.deepEqual(item.pairedItem, { item: 0 });
});

test('network errors are wrapped', async () => {
	const ctx = context({
		params: { operation: 'checkReply', reply: 'Hello', companyName: 'Acme', options: {} },
		response: () => {
			throw new Error('timeout of 60000ms exceeded');
		},
	});
	await assert.rejects(node.execute.call(ctx), (e) => {
		assert.equal(e.constructor.name, 'NodeApiError');
		return true;
	});
});
