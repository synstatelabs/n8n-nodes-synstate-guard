import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class SynstateGuardApi implements ICredentialType {
	name = 'synstateGuardApi';

	displayName = 'Synstate Guard API';

	icon: Icon = {
		light: 'file:../nodes/SynstateGuard/synstateGuard.svg',
		dark: 'file:../nodes/SynstateGuard/synstateGuard.svg',
	};

	documentationUrl =
		'https://github.com/synstatelabs/n8n-nodes-synstate-guard?tab=readme-ov-file#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			description:
				'Your Synstate Guard API key. To get one, write to us at https://synstatelabs.com/contact/.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	// The API has no key-info endpoint, so the test checks one short, neutral assistant line.
	// The analysis endpoints store nothing.
	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://guard-api-wlqlcozk6a-ew.a.run.app',
			url: '/v1/analyze/turn',
			method: 'POST',
			body: {
				actor: { provider: 'Synstate', product: 'n8n credential check', channel: 'chat' },
				conversation_id: 'n8n-credential-check',
				turn_index: 0,
				text: 'Thanks for your message. How can I help?',
			},
		},
	};
}
