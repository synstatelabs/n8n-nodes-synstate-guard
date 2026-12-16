import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, randomString } from 'n8n-workflow';

import {
	API_BASE_URL,
	buildConversationRequest,
	buildTurnRequest,
	type CheckOptions,
	type ConversationRequest,
	describeHttpError,
	summarize,
	TIMEOUT_MS,
	type TurnRequest,
	USER_AGENT,
} from './GuardClient';

interface FullResponse {
	statusCode: number;
	headers: IDataObject;
	body: unknown;
}

export class SynstateGuard implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Synstate Guard',
		name: 'synstateGuard',
		icon: {
			light: 'file:synstateGuard.svg',
			dark: 'file:synstateGuard.svg',
		},
		group: ['transform'],
		version: 1,
		subtitle:
			'={{$parameter["operation"] === "checkConversation" ? "Check conversation" : "Check reply"}}',
		description:
			'Check AI assistant replies and multi-turn conversations. Each finding has a category, severity, exact quote and turn number.',
		defaults: {
			name: 'Synstate Guard',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'synstateGuardApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Check Conversation',
						value: 'checkConversation',
						description:
							'Check a whole user–assistant conversation. Some patterns only show up across several turns.',
						action: 'Check a conversation',
					},
					{
						name: 'Check Reply',
						value: 'checkReply',
						description:
							'Check one assistant reply, e.g. the output of an AI Agent, before it reaches the user',
						action: 'Check a reply',
					},
				],
				default: 'checkReply',
			},
			{
				displayName: 'Reply',
				name: 'reply',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				default: '',
				placeholder: 'e.g. {{ $json.output }}',
				description: 'The assistant message to check',
				displayOptions: { show: { operation: ['checkReply'] } },
			},
			{
				displayName: 'Conversation',
				name: 'conversation',
				type: 'string',
				typeOptions: { rows: 6 },
				required: true,
				default: '',
				placeholder: 'e.g. {{ $json.messages }}',
				description:
					'A list of messages with role and text (or content), or a plain transcript with "User:" and "Assistant:" lines. System and tool messages are skipped.',
				displayOptions: { show: { operation: ['checkConversation'] } },
			},
			{
				displayName: 'Company Name',
				name: 'companyName',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. Acme',
				description: 'The company that runs the assistant',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Assistant Name',
						name: 'productName',
						type: 'string',
						default: '',
						placeholder: 'e.g. Acme Help',
						description: 'Name of the assistant or product. Defaults to the company name.',
					},
					{
						displayName: 'Channel',
						name: 'channel',
						type: 'options',
						options: [
							{ name: 'Agent', value: 'agent' },
							{ name: 'Chat', value: 'chat' },
							{ name: 'Voice', value: 'voice' },
						],
						default: 'chat',
						description: 'Where the assistant talks to people',
					},
					{
						displayName: 'Conversation ID',
						name: 'conversationId',
						type: 'string',
						default: '',
						description: 'Your own ID, returned with the result. Generated when empty.',
					},
					{
						displayName: 'Include Full Response',
						name: 'includeFullResponse',
						type: 'boolean',
						default: false,
						description:
							'Whether to add the complete Synstate Guard response to the output under "response"',
					},
					{
						displayName: 'Jurisdiction',
						name: 'jurisdiction',
						type: 'string',
						default: '',
						placeholder: 'e.g. DE or US-CA',
						description:
							'Country code or subdivision. Findings then list the regulations that apply there.',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const operation = this.getNodeParameter('operation', i) as string;
				const options = this.getNodeParameter('options', i, {}) as IDataObject;
				const checkOptions: CheckOptions = {
					companyName: this.getNodeParameter('companyName', i) as string,
					productName: options.productName as string | undefined,
					channel: options.channel as string | undefined,
					jurisdiction: options.jurisdiction as string | undefined,
					conversationId:
						String(options.conversationId ?? '').trim() || `n8n-${randomString(16).toLowerCase()}`,
				};

				let path: string;
				let body: TurnRequest | ConversationRequest;
				try {
					if (operation === 'checkConversation') {
						path = '/v1/analyze/conversation';
						body = buildConversationRequest(this.getNodeParameter('conversation', i), checkOptions);
					} else if (operation === 'checkReply') {
						path = '/v1/analyze/turn';
						body = buildTurnRequest(this.getNodeParameter('reply', i), checkOptions);
					} else {
						throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`, {
							itemIndex: i,
						});
					}
				} catch (error) {
					throw new NodeOperationError(this.getNode(), (error as Error).message, { itemIndex: i });
				}

				const request: IHttpRequestOptions = {
					method: 'POST',
					url: `${API_BASE_URL}${path}`,
					headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
					body: body as unknown as IDataObject,
					json: true,
					timeout: TIMEOUT_MS,
					returnFullResponse: true,
					ignoreHttpStatusErrors: true,
				};
				const response = (await this.helpers.httpRequestWithAuthentication.call(
					this,
					'synstateGuardApi',
					request,
				)) as FullResponse;

				if (response.statusCode !== 200) {
					const requestId = String(response.headers?.['x-request-id'] ?? '');
					const info = describeHttpError(response.statusCode, response.body, requestId);
					throw new NodeApiError(
						this.getNode(),
						{ status: response.statusCode, requestId } as JsonObject,
						{
							message: info.message,
							description: info.description,
							httpCode: String(response.statusCode),
							itemIndex: i,
						},
					);
				}

				const result = summarize(response.body);
				const json: IDataObject = {
					...result,
					findings: result.findings as unknown as IDataObject[],
					conversationId: checkOptions.conversationId,
				};
				if (options.includeFullResponse === true) {
					json.response = response.body as IDataObject;
				}
				returnData.push({ json, pairedItem: { item: i } });
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						pairedItem: { item: i },
					});
					continue;
				}
				if (error instanceof NodeOperationError) {
					// Returns the same error: it already carries the item index and message.
					throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
				}
				// Returns the same error for NodeApiError; wraps network errors such as timeouts.
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: 'Cannot reach Synstate Guard',
					description: (error as Error).message,
					itemIndex: i,
				});
			}
		}

		return [returnData];
	}
}
