import type {
	IExecuteFunctions,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { EosClient, RELEASES, type CheckOptions, type Dict, type Send } from './eos';

/** Verify the Answer has three outputs; every other operation has one. */
const ACCEPTED = 0;
const TRY_AGAIN = 1;
const TO_REVIEW = 2;

const showFor = (...operation: string[]): INodeProperties['displayOptions'] => ({
	show: { operation },
});

export class GeodesiaEos implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Geodesia EOS',
		name: 'geodesiaEos',
		icon: { light: 'file:geodesiaEos.svg', dark: 'file:geodesiaEos.svg' },
		group: ['transform'],
		version: 1,
		subtitle:
			'={{ { checkContext: "Check the context", verifyAnswer: "Verify the answer", correctPrompt: "Correct the prompt", loadDocuments: "Load documents", memory: "Memory and receipts", status: "EOS status" }[$parameter["operation"]] }}',
		description: 'Checks AI answers against your documents, sentence by sentence',
		defaults: { name: 'Geodesia EOS' },
		usableAsTool: true,
		inputs: `={{ $parameter.operation === "verifyAnswer" ? ["${NodeConnectionTypes.Main}", { type: "${NodeConnectionTypes.AiLanguageModel}", displayName: "Rewrite Model", maxConnections: 1, required: false }] : ["${NodeConnectionTypes.Main}"] }}`,
		outputs: `={{ $parameter.operation === "verifyAnswer" ? [{ type: "${NodeConnectionTypes.Main}", displayName: "Accepted" }, { type: "${NodeConnectionTypes.Main}", displayName: "Try Again" }, { type: "${NodeConnectionTypes.Main}", displayName: "To Review" }] : ["${NodeConnectionTypes.Main}"] }}`,
		credentials: [{ name: 'geodesiaEosApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Answer Check', value: 'answerCheck' },
					{ name: 'EOS Service', value: 'service' },
				],
				default: 'answerCheck',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['answerCheck'] } },
				options: [
					{
						name: 'Check the Context',
						value: 'checkContext',
						action: 'Check the context',
						description:
							'Before the answer: are the sources enough? What is missing? Hidden instructions?',
					},
					{
						name: 'Correct the Prompt',
						value: 'correctPrompt',
						action: 'Correct the prompt',
						description:
							'Turns the sentences that do not hold into a corrected prompt for your model',
					},
					{
						name: 'Verify the Answer',
						value: 'verifyAnswer',
						action: 'Verify the answer',
						description:
							'After the answer: which sentences hold, with the evidence, and what to do next',
					},
				],
				default: 'verifyAnswer',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['service'] } },
				options: [
					{
						name: 'EOS Status',
						value: 'status',
						action: 'Get EOS status',
						description: 'Is EOS ready, and what is switched on?',
					},
					{
						name: 'Load Documents',
						value: 'loadDocuments',
						action: 'Load documents',
						description: 'Loads whole documents into the EOS knowledge graph',
					},
					{
						name: 'Memory and Receipts',
						value: 'memory',
						action: 'Memory and receipts',
						description: 'Conflicts between sources, proposals, history, signed receipts',
					},
				],
				default: 'loadDocuments',
			},
			{
				displayName: 'EOS – Epistemic Operating System',
				name: 'eosActive',
				type: 'boolean',
				default: true,
				displayOptions: showFor('checkContext', 'verifyAnswer'),
				description:
					'Whether EOS checks. Off = EOS is not called and nothing is checked. It can follow a variable of the chat.',
			},
			{
				displayName: 'Think Deeper',
				name: 'thinkDeeper',
				type: 'boolean',
				default: false,
				displayOptions: showFor('verifyAnswer'),
				description:
					'Whether the same model also reads again the article or section that a sentence names. Slower and stricter: it can also stop true sentences.',
			},
			{
				displayName: 'Online Check',
				name: 'onlineCheck',
				type: 'boolean',
				default: false,
				displayOptions: showFor('verifyAnswer'),
				description:
					'Whether to take a second look on the web, after the check on your documents. It looks up the references in public archives and the sentences on web pages, read by the same model. The sentences and references are sent online; your documents are not.',
			},
			{
				displayName: 'Question',
				name: 'question',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. {{ $json.chatInput }}',
				displayOptions: showFor('checkContext', 'verifyAnswer'),
				description: "The user's question",
			},
			{
				displayName: 'Prompt with [[CONTEXT]] Once',
				name: 'promptTemplate',
				type: 'string',
				typeOptions: { rows: 5 },
				required: true,
				default: '',
				displayOptions: showFor('correctPrompt'),
				description: 'The prompt of your model. [[CONTEXT]] marks the place of the documents.',
			},
			{
				displayName: 'Answer to Verify',
				name: 'answer',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				default: '',
				placeholder: 'e.g. {{ $json.text }}',
				displayOptions: showFor('verifyAnswer'),
				description: 'The answer to verify, word for word',
			},
			{
				displayName: 'Answer Already Written',
				name: 'answer',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				default: '',
				displayOptions: showFor('correctPrompt'),
				description: 'The answer EOS stopped',
			},
			{
				displayName: 'Documents From',
				name: 'documentsFrom',
				type: 'options',
				required: true,
				options: [
					{
						name: 'JSON Field',
						value: 'json',
						description: 'A list of passages. The node runs once for each input item.',
					},
					{
						name: 'Previous Items',
						value: 'items',
						description:
							'Each input item is a passage, as the vector store nodes give them. The node runs once for all the items.',
					},
				],
				default: 'items',
				displayOptions: showFor('checkContext', 'loadDocuments', 'verifyAnswer', 'correctPrompt'),
				description: 'Where the passages are',
			},
			{
				displayName: 'Documents',
				name: 'documents',
				type: 'json',
				required: true,
				default: '',
				placeholder: "e.g. {{ $('Check the context').first().json.documents }}",
				displayOptions: {
					show: {
						operation: ['checkContext', 'loadDocuments', 'verifyAnswer', 'correctPrompt'],
						documentsFrom: ['json'],
					},
				},
				description:
					'The same passages the model was given: a list of objects with "pageContent" or "text" and, if you have them, "metadata", "title", "source", "valid_from", "valid_to"',
			},
			{
				displayName: 'What to Read',
				name: 'what',
				type: 'options',
				required: true,
				options: [
					{ name: 'Conflicts', value: 'conflicts' },
					{ name: 'History', value: 'history' },
					{ name: 'Proposals', value: 'proposals' },
					{ name: 'Reviews to Do', value: 'to_review' },
					{ name: 'Signed Receipt', value: 'receipt' },
				],
				default: 'conflicts',
				displayOptions: showFor('memory'),
			},
			{
				displayName: 'Evaluation Identifier',
				name: 'evaluationId',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. {{ $json.evaluation_id }}',
				displayOptions: { show: { operation: ['memory'], what: ['receipt'] } },
				description: 'The evaluation_id given by "Verify the Answer"',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				displayOptions: showFor('checkContext', 'loadDocuments', 'memory', 'verifyAnswer'),
				options: [
					{
						displayName: 'EOS Application Name',
						name: 'application',
						type: 'string',
						default: '',
						description: 'Empty = the one in the credentials',
					},
					{
						displayName: 'Evaluate as of (YYYY-MM-DD)',
						name: 'asOf',
						type: 'string',
						default: '',
						displayOptions: { show: { '/operation': ['checkContext', 'verifyAnswer'] } },
						description: 'Judge as of this date. Empty = today.',
					},
					{
						displayName: 'Original File in Input Field',
						name: 'originalField',
						type: 'string',
						default: '',
						placeholder: 'e.g. data',
						displayOptions: { show: { '/operation': ['loadDocuments'] } },
						description:
							'Name of the binary field with the PDF, HTML or Markdown file of the document. EOS 1.14+ reads headings, pages and tables from it and does not keep it.',
					},
					{
						displayName: 'Round (0 = First)',
						name: 'round',
						type: 'number',
						typeOptions: { minValue: 0, maxValue: 10 },
						default: 0,
						displayOptions: { show: { '/operation': ['verifyAnswer'] } },
						description: 'In a rewrite loop use {{ $runIndex }}',
					},
					{
						displayName: 'Show the Report',
						name: 'showReport',
						type: 'boolean',
						default: true,
						displayOptions: { show: { '/operation': ['verifyAnswer'] } },
						description:
							'Whether "output", the text for the chat, ends with the result sentence by sentence. "report" always has it.',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const operation = this.getNodeParameter('operation', 0) as string;
		// An AI Agent reads the first output only
		const branches = operation === 'verifyAnswer' && !this.getNode().type.endsWith('Tool');
		const out: INodeExecutionData[][] = branches ? [[], [], []] : [[]];
		const credentials = await this.getCredentials('geodesiaEosApi');

		const send: Send = async (request) => {
			const options: IHttpRequestOptions = {
				...request,
				json: true,
				returnFullResponse: true,
				ignoreHttpStatusErrors: true,
				disableFollowRedirect: true,
			};
			const reply = await this.helpers.httpRequestWithAuthentication.call(
				this,
				'geodesiaEosApi',
				options,
			);
			return { status: reply.statusCode, body: reply.body };
		};

		// The public page of the releases, without the EOS key
		const latest = async () => {
			const reply = await this.helpers.httpRequest({
				method: 'HEAD',
				url: RELEASES,
				timeout: 3000,
				returnFullResponse: true,
				ignoreHttpStatusErrors: true,
				disableFollowRedirect: true,
			});
			return String(reply.headers.location ?? '');
		};

		const run = async (i: number): Promise<{ json: Dict; output: number }> => {
			const text = (name: string) => String(this.getNodeParameter(name, i, '') ?? '');
			const flag = (name: string) => this.getNodeParameter(name, i, false) === true;
			const options = this.getNodeParameter('options', i, {}) as {
				application?: string;
				asOf?: string;
				originalField?: string;
				round?: number;
				showReport?: boolean;
			};
			const eos = new EosClient(
				send,
				String(credentials.url ?? ''),
				String(credentials.apiKey ?? ''),
				options.application || credentials.application,
			);
			const documents = () =>
				this.getNodeParameter('documentsFrom', i) === 'items'
					? items.map((x) => x.json)
					: this.getNodeParameter('documents', i);

			switch (operation) {
				case 'checkContext': {
					const mode = flag('eosActive') ? 'on' : 'off';
					const o: CheckOptions = { mode, asOf: options.asOf };
					return { json: await eos.checkContext(text('question'), documents(), o), output: 0 };
				}
				case 'correctPrompt':
					return {
						json: await eos.correctPrompt(text('promptTemplate'), documents(), text('answer')),
						output: 0,
					};
				case 'loadDocuments': {
					const field = options.originalField?.trim();
					const files: Record<string, Buffer> = {};
					const all = this.getNodeParameter('documentsFrom', i) === 'items';
					for (const n of field ? (all ? items.keys() : [i]) : []) {
						const name = items[n].binary?.[field!]?.fileName;
						if (name && !files[name])
							files[name] = await this.helpers.getBinaryDataBuffer(n, field!);
					}
					return { json: await eos.loadDocuments(documents(), files), output: 0 };
				}
				case 'memory': {
					const what = text('what');
					const json =
						what === 'receipt' ? await eos.receipt(text('evaluationId')) : await eos.memory(what);
					return { json, output: 0 };
				}
				case 'status':
					return { json: await eos.status(latest), output: 0 };
			}

			const o: CheckOptions = {
				mode: !flag('eosActive') ? 'off' : flag('thinkDeeper') ? 'think_deeper' : 'on',
				online:
					credentials.online === 'always' ||
					(credentials.online !== 'never' && flag('onlineCheck')),
				asOf: options.asOf,
				round: options.round,
			};
			if (branches && o.mode !== 'off') {
				const model = (await this.getInputConnectionData(
					NodeConnectionTypes.AiLanguageModel,
					i,
				)) as { invoke(prompt: string): Promise<{ content?: unknown } | string> } | undefined;
				if (model)
					o.rewrite = async (prompt) => {
						const reply = await model.invoke(prompt);
						const content = typeof reply === 'string' ? reply : reply.content;
						return Array.isArray(content)
							? content.map((x) => String(x?.text ?? '')).join('')
							: String(content ?? '');
					};
			}
			const v = await eos.checkAnswer(text('question'), text('answer'), documents(), o);
			// With EOS off the first line of the report stays: nobody checked this answer
			const shown = options.showReport !== false || v.action === 'OFF';
			const json = {
				output: shown ? `${v.text}\n\n---\n\n${v.report}` : v.text,
				round: o.round ?? 0,
				...v,
			};
			const again = v.action === 'REGENERATE' || v.action === 'RETRIEVE';
			return { json, output: v.deliverable ? ACCEPTED : again ? TRY_AGAIN : TO_REVIEW };
		};

		const once =
			['checkContext', 'loadDocuments', 'verifyAnswer', 'correctPrompt'].includes(operation) &&
			this.getNodeParameter('documentsFrom', 0) === 'items';
		for (let i = 0; i < (once ? 1 : items.length); i++) {
			const pairedItem = once ? items.map((_, item) => ({ item })) : { item: i };
			try {
				const { json, output } = await run(i);
				out[branches ? output : 0].push({
					json: json as INodeExecutionData['json'],
					pairedItem,
				});
			} catch (error) {
				if (!this.continueOnFail())
					throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
				out[branches ? TO_REVIEW : 0].push({
					json: { error: (error as Error).message },
					pairedItem,
				});
			}
		}
		return out;
	}
}
