// The node as n8n calls it: outputs, items, options, use as a tool. EOS is a function.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { GeodesiaEos } from '../dist/nodes/GeodesiaEos/GeodesiaEos.node.js';

const golden = JSON.parse(readFileSync(new URL('./golden.json', import.meta.url), 'utf8'));
const reply = (name) => golden.find((x) => x.name === name).reply;
const T = 'The recommended duration of treatment is 10 to 14 days.';
const DOC = { document: { pageContent: T, metadata: { title: 'Leaflet' } }, score: 0.8 };

async function run(parameters, { evaluation = reply('accept'), model, ...more } = {}) {
	const requests = [];
	const defaults = { question: 'How long?', answer: T, eosActive: true, documentsFrom: 'items' };
	const context = {
		getInputData: () => (more.items ?? [DOC]).map((json) => ({ json })),
		getNodeParameter: (name, _i, fallback) => ({ ...defaults, ...parameters })[name] ?? fallback,
		getNode: () => ({ name: 'EOS', type: more.type ?? 'n8n-nodes-geodesia-eos.geodesiaEos' }),
		getCredentials: async () => ({
			url: 'eos.example.com',
			apiKey: 'secret-key-123',
			application: 'n8n',
			online: more.online ?? 'choose',
		}),
		async getInputConnectionData() {
			if (more.modelError) throw more.modelError;
			return model;
		},
		continueOnFail: () => more.continueOnFail ?? false,
		helpers: {
			async httpRequestWithAuthentication(name, o) {
				assert.equal(name, 'geodesiaEosApi');
				assert.ok(!('Authorization' in o.headers));
				requests.push(o);
				return { statusCode: 200, body: o.url.endsWith('/evaluate') ? evaluation : {} };
			},
		},
	};
	const out = await new GeodesiaEos().execute.call(context);
	return { out, requests, sizes: out.map((x) => x.length), first: out.flat()[0]?.json };
}
const verify = (parameters, more) => run({ operation: 'verifyAnswer', ...parameters }, more);

test('the outcome chooses the output', async () => {
	const where = {
		accept: [1, 0, 0],
		think_deeper: [1, 0, 0],
		regenerate: [0, 1, 0],
		retrieve: [0, 1, 0],
		flagged: [0, 0, 1],
		unknown_action: [0, 0, 1],
	};
	for (const [name, sizes] of Object.entries(where))
		assert.deepEqual((await verify({}, { evaluation: reply(name) })).sizes, sizes, name);
	assert.deepEqual((await verify({}, { evaluation: 'broken' })).sizes, [0, 0, 1]);
	const off = await verify({ eosActive: false });
	assert.deepEqual([off.sizes, off.requests.length], [[0, 0, 1], 0]);
	assert.match(off.first.output, /nobody checked this answer/);
});

test('as a tool of the AI Agent everything is on the only output', async () => {
	const type = 'n8n-nodes-geodesia-eos.geodesiaEosTool';
	const r = await verify({}, { evaluation: reply('regenerate'), type });
	assert.deepEqual(r.sizes, [1]);
	assert.equal(r.first.action, 'REGENERATE');
});

test('show the report', async () => {
	const on = await verify({});
	assert.equal(on.first.output, `${T}\n\n---\n\n${on.first.report}`);
	const off = await verify({ options: { showReport: false } });
	assert.equal(off.first.output, T);
	assert.match(off.first.report, /Answer supported by the sources/);
	const none = await verify({ eosActive: false, options: { showReport: false } });
	assert.match(none.first.output, /nobody checked this answer/);
});

test('options and address', async () => {
	const options = { application: 'legal', asOf: '2025-05-06', round: 1 };
	const { requests, first } = await verify({ thinkDeeper: true, options });
	const { url, body } = requests[0];
	assert.equal(url, 'http://eos.example.com/v2/evaluate');
	assert.equal(body.knowledge.application, 'legal');
	assert.deepEqual([body.as_of, body.round, body.reading.depth], ['2025-05-06', 1, 'deep']);
	assert.equal(first.round, 1);
});

test('online check: the credential can forbid it or keep it on', async () => {
	const online = (r) => r.requests.some((x) => x.url.endsWith('/v2/online/check'));
	assert.equal(online(await verify({})), false);
	assert.equal(online(await verify({ onlineCheck: true })), true);
	assert.equal(online(await verify({ onlineCheck: true }, { online: 'never' })), false);
	assert.equal(online(await verify({}, { online: 'always' })), true);
});

test('a connected model rewrites once', async () => {
	let n = 0;
	const model = { invoke: async () => (n++, { content: [{ type: 'text', text: T }] }) };
	const r = await verify({}, { evaluation: reply('regenerate'), model });
	assert.equal(n, 1);
	assert.equal(r.requests.length, 2);
	assert.equal(r.first.rewritten.length, 2);
});

test('previous items = one run; JSON field = one run for each item', async () => {
	const items = [DOC, { document: { pageContent: 'Another passage.' } }];
	const one = await verify({}, { items });
	assert.deepEqual(one.sizes, [1, 0, 0]);
	assert.equal(one.requests[0].body.documents.length, 2);
	assert.deepEqual(one.out[0][0].pairedItem, [{ item: 0 }, { item: 1 }]);
	const two = await verify({ documentsFrom: 'json', documents: [DOC] }, { items });
	assert.deepEqual(two.sizes, [2, 0, 0]);
	assert.deepEqual(two.out[0][1].pairedItem, { item: 1 });
});

test('the other operations answer on one output', async () => {
	for (const p of [
		{ operation: 'checkContext' },
		{ operation: 'correctPrompt', promptTemplate: '[[CONTEXT]]' },
		{ operation: 'loadDocuments' },
		{ operation: 'memory', what: 'conflicts' },
		{ operation: 'memory', what: 'receipt', evaluationId: 'ev_1' },
		{ operation: 'status' },
	]) {
		const r = await run(p);
		assert.deepEqual(r.sizes, [1], JSON.stringify(p));
		assert.equal(typeof r.first.text, 'string');
	}
});

test('an unexpected fault never ends on the accepted output', async () => {
	const modelError = new Error('model not reachable');
	await assert.rejects(verify({}, { modelError }), /model not reachable/);
	const r = await verify({}, { modelError, continueOnFail: true });
	assert.deepEqual(r.sizes, [0, 0, 1]);
});
