import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class GeodesiaEosApi implements ICredentialType {
	name = 'geodesiaEosApi';

	displayName = 'Geodesia EOS API';

	icon: Icon = {
		light: 'file:../nodes/GeodesiaEos/geodesiaEos.svg',
		dark: 'file:../nodes/GeodesiaEos/geodesiaEos.svg',
	};

	documentationUrl = 'https://docs.n8n.io/integrations/community-nodes/installation/';

	properties: INodeProperties[] = [
		{
			displayName: 'EOS Address',
			name: 'url',
			type: 'string',
			required: true,
			default: '',
			placeholder: 'e.g. 192.168.1.20:8791',
			description: 'IP or name, with the port. Without http:// or https://, http:// is used.',
		},
		{
			displayName: 'EOS Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
		},
		{
			displayName: 'EOS Application Name',
			name: 'application',
			type: 'string',
			default: 'n8n',
			description:
				'Keeps the memory of different applications apart. Lowercase letters, digits, ".", "_" and "-", up to 64 characters; any other name is replaced by "n8n".',
		},
		{
			displayName: 'Online Check',
			name: 'online',
			type: 'options',
			options: [
				{ name: 'Let the Node Choose', value: 'choose' },
				{ name: 'Always On', value: 'always' },
				{ name: 'Never', value: 'never' },
			],
			default: 'choose',
			description:
				'The online check sends sentences and references to the web, never your documents',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: { headers: { Authorization: '=Bearer {{$credentials.apiKey}}' } },
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL:
				'={{ ($credentials.url.includes("://") ? "" : "http://") + $credentials.url.trim().replace(/\\/+$/, "") }}',
			url: '/v2/capabilities',
		},
	};
}
