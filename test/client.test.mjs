// The client against fixed replies and a fake EOS: no network outside this computer.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { after, beforeEach, test } from 'node:test';
import { delivery, documentsOf, EosClient, newerRelease, RELEASE, report, viewOf } from '../dist/nodes/GeodesiaEos/eos.js';

const golden = JSON.parse(readFileSync(new URL('./golden.json', import.meta.url), 'utf8'));
const KEY = 'secret-key-123';
const Q = 'How long is the treatment?';
const T = 'The recommended duration of treatment is 10 to 14 days.';
const F = 'The treatment lasts 60 days.';
const DOC = [{ pageContent: T, metadata: { title: 'Leaflet', source: 'leaflet.pdf' } }];
const accept = golden.find((x) => x.name === 'accept').reply;
const regenerate = golden.find((x) => x.name === 'regenerate').reply;

let calls = [];
let answers; // path -> function(body, times this path was called) -> [status, body]
const server = createServer((req, res) => {
	let data = '';
	req.on('data', (x) => (data += x));
	req.on('end', () => {
		const path = req.url.split('?')[0];
		const body = data ? JSON.parse(data) : null;
		calls.push({ method: req.method, url: req.url, path, body, auth: req.headers.authorization });
		const [status, reply] = answers[path]
			? answers[path](body, calls.filter((x) => x.path === path).length)
			: [404, { error: { code: 'not_found', message: 'no such path' } }];
		res.writeHead(status, { 'Content-Type': 'application/json' });
		res.end(typeof reply === 'string' ? reply : JSON.stringify(reply));
	});
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
after(() => server.close());
const URL_ = `127.0.0.1:${server.address().port}`;

const send = async ({ method, url, body, qs, headers, timeout }) => {
	const r = await fetch(url + (qs ? '?' + new URLSearchParams(qs) : ''), {
		method,
		headers: { ...headers, Authorization: 'Bearer ' + KEY },
		body: body && JSON.stringify(body),
		signal: AbortSignal.timeout(timeout),
	});
	const text = await r.text();
	try {
		return { status: r.status, body: JSON.parse(text) };
	} catch {
		return { status: r.status, body: text };
	}
};
const client = (url = URL_, seconds = 100) => new EosClient(send, url, KEY, 'test', seconds);

beforeEach(() => {
	calls = [];
	answers = { '/v2/evaluate': () => [200, accept] };
});

for (const g of golden)
	test('golden: ' + g.name, () => {
		const [code, message] = g.error ?? ['', ''];
		const v = viewOf({ data: g.reply, code, message, off: [] }, g.answer, g.documents);
		if (g.name === 'off') v.action = 'OFF';
		assert.deepEqual(v, g.view);
		assert.equal(g.name === 'off' ? v.answer : delivery(v), g.text);
		assert.equal(report(v), g.report);
	});

test('on: accepted, and what is sent', async () => {
	const v = await client().checkAnswer(Q, T, DOC, { asOf: '2026-01-02' });
	assert.equal(v.action, 'ACCEPT');
	assert.equal(v.text, T);
	assert.equal(v.rewrite_prompt, '');
	const { body, auth } = calls[0];
	assert.equal(auth, 'Bearer ' + KEY);
	assert.equal(body.as_of, '2026-01-02');
	assert.deepEqual(body.knowledge, { application: 'test', mode: 'private_stateful' });
	assert.deepEqual(body.reading, { named_source: 'graph', question_scope: 'on' });
	assert.deepEqual(body.documents, [{ text: T, title: 'Leaflet', source: { id: 'leaflet.pdf' } }]);
});

test('as_of is always sent; a date that is not valid is said, not replaced', async () => {
	await client().checkAnswer(Q, T, DOC, { asOf: ' ' });
	assert.match(calls[0].body.as_of, /^\d{4}-\d{2}-\d{2}$/);
	for (const asOf of ['tomorrow', '2025-02-31', '05/06/2025']) {
		const v = await client().checkAnswer(Q, T, DOC, { asOf });
		assert.deepEqual([v.action, v.error], ['NOT_VERIFIED', 'invalid_date']);
		const c = await client().checkContext(Q, DOC, { asOf });
		assert.deepEqual([c.action, c.error, c.enough], ['NOT_VERIFIED', 'invalid_date', false]);
	}
	assert.equal(calls.length, 1);
});

test('stopped as a whole: a rewrite is possible even without a wrong sentence', async () => {
	const whole = golden.find((x) => x.name === 'not_localized');
	answers['/v2/evaluate'] = () => [200, whole.reply];
	const v = await client().checkAnswer(Q, whole.answer, DOC);
	assert.match(v.report, /The answer does not hold as a whole/);
	assert.equal(v.rewrite_prompt !== '', v.action === 'REGENERATE');
});

test('think deeper, and an EOS without it', async () => {
	await client().checkAnswer(Q, T, DOC, { mode: 'think_deeper' });
	assert.equal(calls[0].body.reading.depth, 'deep');
	answers['/v2/evaluate'] = (b) =>
		b.reading.depth
			? [422, { error: { code: 'invalid', message: 'no', param: 'reading.depth' } }]
			: [200, accept];
	const v = await client().checkAnswer(Q, T, DOC, { mode: 'think_deeper' });
	assert.equal(v.action, 'ACCEPT');
	assert.deepEqual(v.options_off, ['think_deeper']);
	assert.match(v.report, /Not available in this EOS, so not used: think\\_deeper/);
});

test('off: EOS is not called', async () => {
	const v = await client().checkAnswer(Q, F, DOC, { mode: 'off', online: true });
	assert.equal(calls.length, 0);
	assert.equal(v.action, 'OFF');
	assert.equal(v.verified, false);
	assert.equal(v.deliverable, false);
	assert.equal(v.report, '**Without EOS** · nobody checked this answer');
	assert.equal((await client().checkContext(Q, DOC, { mode: 'off' })).action, 'OFF');
	assert.equal(calls.length, 0);
});

test('online check: added to the report, never changes the judgement', async () => {
	answers['/v2/online/check'] = () => [
		200,
		{
			object: 'online.check',
			references: [{ text: 'Rossi 2020', outcome: 'retracted', match: { url: 'javascript:x' } }],
			statements: [
				{
					text: T,
					outcome: 'confirmed',
					sources: [
						{ url: 'https://a.example/x', site: 'a', supports: false },
						{ url: 'https://b.example/y', site: 'b', supports: true },
					],
				},
			],
			sent_online: [{ text: 'treatment duration' }],
		},
	];
	const v = await client().checkAnswer(Q, T, DOC, { online: true });
	assert.equal(v.action, 'ACCEPT');
	assert.deepEqual(v.online.items[0].sites, []);
	assert.deepEqual(v.online.items[1].sites, [{ site: 'b', url: 'https://b.example/y' }]);
	assert.match(v.report, /🔴 \*\*Retracted article\*\* — Rossi 2020/);
	assert.match(v.report, /\*\*What was sent online\*\*\n\n- treatment duration/);
	delete answers['/v2/online/check'];
	const w = await client().checkAnswer(Q, T, DOC, { online: true });
	assert.equal(w.action, 'ACCEPT');
	assert.match(w.report, /did not finish \(this EOS has it switched off\)/);
});

test('one rewrite with the model of the host', async () => {
	answers['/v2/evaluate'] = (b) => [200, b.answer === T ? accept : regenerate];
	let prompts = [];
	const rewrite = async (p) => (prompts.push(p), `<think>hm</think>${T}`);
	const v = await client().checkAnswer(Q, F, DOC, { rewrite });
	assert.equal(prompts.length, 1);
	assert.ok(prompts[0].includes(`- ${F} (the source says: ${T})`));
	assert.equal(v.action, 'ACCEPT');
	assert.equal(v.text, T);
	assert.equal(calls[1].body.round, 1);
	assert.match(v.report, /What EOS corrected in the first draft/);
	// a model that fails: the first judgement stays, and the prompt is given for a loop
	const fail = async () => {
		throw new Error('model down');
	};
	const w = await client().checkAnswer(Q, F, DOC, { rewrite: fail });
	assert.equal(w.action, 'REGENERATE');
	assert.ok(w.rewrite_prompt.includes('These sentences of the previous answer do not hold'));
});

test('EOS down', async () => {
	const v = await client('127.0.0.1:9').checkAnswer(Q, T, DOC);
	assert.equal(v.action, 'NOT_VERIFIED');
	assert.equal(v.error, 'eos_unreachable');
	assert.match(v.text, /^⚠️ This answer was not verified/);
	assert.equal((await client('').checkAnswer(Q, T, DOC)).error, 'invalid_url');
	assert.equal((await client('127.0.0.1:9').status()).ready, false);
	const r = await client('127.0.0.1:9').loadDocuments(DOC);
	assert.equal(r.complete, false);
	assert.match(r.text, /^0 of 1 documents .* Stopped: EOS cannot be reached/);
});

test('time-out', async () => {
	const slow = async () => {
		throw Object.assign(new Error('timeout of 100 ms exceeded'), { code: 'ECONNABORTED' });
	};
	const v = await new EosClient(slow, URL_, KEY).checkAnswer(Q, T, DOC);
	assert.equal(v.action, 'NOT_VERIFIED');
	assert.equal(v.error, 'eos_timeout');
});

test('401: the key is never shown', async () => {
	answers['/v2/evaluate'] = () => [
		401,
		{ error: { code: 'invalid_api_key', message: `bad key ${KEY}` } },
	];
	const v = await client().checkAnswer(Q, T, DOC);
	assert.equal(v.action, 'NOT_VERIFIED');
	assert.equal(v.error, 'invalid_api_key');
	assert.ok(!JSON.stringify(v).includes(KEY));
	// not even when the network error carries the whole request
	const leak = async () => {
		throw Object.assign(new Error(`failed: Bearer ${KEY}`), { config: { headers: KEY } });
	};
	const w = await new EosClient(leak, URL_, KEY).checkAnswer(Q, T, DOC);
	assert.equal(w.error, 'eos_unreachable');
	assert.ok(!JSON.stringify(w).includes(KEY));
});

test('429 then ok; 503 until the time is over', async () => {
	answers['/v2/evaluate'] = (b, n) => (n === 1 ? [429, {}] : [200, accept]);
	assert.equal((await client().checkAnswer(Q, T, DOC)).action, 'ACCEPT');
	assert.equal(calls.length, 2);
	answers['/v2/evaluate'] = () => [503, { error: { code: 'busy', message: 'full' } }];
	const v = await client(URL_, 5).checkAnswer(Q, T, DOC);
	assert.equal(v.action, 'NOT_VERIFIED');
	assert.equal(v.error, 'busy');
});

test('unreadable replies are never "verified"', async () => {
	for (const reply of ['not json', '[]', '{}', '{"object":"eos.evaluation"}']) {
		answers['/v2/evaluate'] = () => [200, reply];
		const v = await client().checkAnswer(Q, T, DOC);
		assert.equal(v.action, 'NOT_VERIFIED');
		assert.equal(v.error, 'eos_malformed');
	}
});

test('more than 64 passages, no passages, no answer', async () => {
	const many = Array.from({ length: 65 }, (_, i) => ({ text: 'p' + i }));
	const v = await client().checkAnswer(Q, T, many);
	assert.equal(v.action, 'NOT_VERIFIED');
	assert.match(v.report, /more than 64 passages/);
	assert.equal((await client().checkAnswer(Q, T, [{}])).error, 'no_documents');
	assert.equal((await client().checkAnswer(Q, ' ', DOC)).error, 'answer_required');
	assert.equal(calls.length, 0);
});

test('documents in the shapes n8n gives', () => {
	const want = [{ text: T, title: 'Leaflet', source: { id: 'leaflet.pdf' } }];
	const inside = JSON.stringify(DOC[0]);
	assert.deepEqual(documentsOf(DOC), want);
	assert.deepEqual(documentsOf([{ document: DOC[0], score: 0.7 }]), want); // vector store, Get Many
	assert.deepEqual(documentsOf([{ type: 'text', text: inside }]), want); // vector store as a tool
	assert.deepEqual(documentsOf([JSON.stringify([{ type: 'text', text: inside }])]), want); // intermediateSteps
	assert.deepEqual(
		documentsOf([JSON.stringify([{ response: [{ type: 'text', text: inside }] }])]),
		want,
	); // AI Agent 3
	assert.deepEqual(documentsOf(JSON.stringify(DOC)), want);
	assert.deepEqual(documentsOf([...DOC, ...DOC]), want);
	assert.deepEqual(documentsOf([{ pageContent: 'a', metadata: { source: 'blob', loc: {} } }]), [
		{ text: 'a' },
	]);
	const dated = { text: 'a', valid_from: '2025-01-01', valid_to: '2024-01-01', date: '2025-02-31' };
	assert.deepEqual(documentsOf(dated), [{ text: 'a' }]);
});

test('positions count characters, not UTF-16 units', () => {
	const reply = structuredClone(regenerate);
	reply.sentences[1].checks[0].source = { document: 0, start: 2, end: 5 };
	const v = viewOf({ data: reply, code: '', message: '', off: [] }, F, [{ text: '💊 abc def' }]);
	assert.equal(v.sentences[1].source, 'abc');
});

test('check the context: hidden instructions and passages from the graph', async () => {
	const low = golden.find((x) => x.name === 'retrieve').reply;
	answers = {
		'/v2/evaluate': () => [200, low],
		'/v2/before-answer': () => [
			200,
			{ properties: { clean: { evidence: [{ check: 'injected_instruction_x' }] } } },
		],
		'/v2/knowledge/facts': () => [
			200,
			{ data: [{ text: T }, { text: 'It costs 5 euro.', title: 'Prices', document: 'p' }] },
		],
	};
	const r = await client().checkContext(Q, DOC);
	assert.equal(r.enough, false);
	assert.deepEqual(r.missing, ['the price']);
	assert.equal(r.hidden_instructions, true);
	assert.equal(r.added_from_graph, 1);
	assert.equal(r.documents.length, 2);
	assert.equal(
		r.text,
		'Information is missing.\n- the price\nHidden instructions were found in the documents.',
	);
	const facts = calls.find((x) => x.path === '/v2/knowledge/facts').body;
	assert.deepEqual(facts.statements, ['the price', 'price', Q]);
	assert.deepEqual(facts.documents, ['leaflet.pdf']);
});

test('check the context: what EOS takes out does not reach the model', async () => {
	const accept = golden.find((x) => x.name === 'accept').reply;
	const cut = { kept: [1], removed: [{ passage: 0, reason: 'off_topic' }], topic_check: 'read' };
	const parking = { text: 'Visitor parking is behind the building.', title: 'Parking' };
	const clean = (clean_context) => ({
		'/v2/evaluate': () => [200, accept],
		'/v2/before-answer': (b) => [
			200,
			{ properties: { clean: {} }, ...(b.options.clean_context ? { clean_context } : {}) },
		],
	});
	answers = clean(cut);
	let r = await client().checkContext(Q, [parking, ...DOC]);
	assert.deepEqual(r.documents, documentsOf(DOC));
	assert.deepEqual(r.removed, [{ ...parking, reason: 'off_topic' }]);
	assert.equal(r.context_cleaned, true);
	assert.match(r.text, /1 passage taken out of the context: off topic\./);
	answers = clean({ ...cut, kept: [] }); // one passage in neither list: EOS is not believed
	r = await client().checkContext(Q, [parking, ...DOC]);
	assert.deepEqual([r.documents.length, r.removed, r.context_cleaned], [2, [], false]);
	answers['/v2/before-answer'] = (b) =>
		b.options.clean_context
			? [400, { error: { code: 'unknown_option', message: 'no' } }]
			: [200, { properties: { clean: {} } }];
	r = await client().checkContext(Q, [parking, ...DOC]);
	assert.deepEqual([r.documents.length, r.instructions_checked], [2, true]);
	const asked = []; // EOS before 1.15.5 does not know engine_readings: the same outcome, asked again without it
	answers['/v2/before-answer'] = (b) => {
		asked.push(b.options);
		return 'engine_readings' in b.options
			? [400, { error: { code: 'unknown_option', message: 'no' } }]
			: [200, { properties: { clean: {} }, clean_context: cut }];
	};
	r = await client().checkContext(Q, [parking, ...DOC]);
	assert.deepEqual([asked.map((o) => o.engine_readings), r.removed.length], [[false, undefined], 1]);
});

test('an answer is judged in one reading: the searches come from the check of the context', async () => {
	const asked = [];
	const { reply } = golden.find((x) => x.name === 'regenerate');
	answers['/v2/evaluate'] = (b) => {
		asked.push([!!b.answer, b.modules?.queries]);
		return [200, reply];
	};
	await client().checkAnswer(Q, T, DOC);
	await client().checkContext(Q, DOC);
	assert.deepEqual(asked, [
		[true, 'off'],
		[false, undefined],
	]);
});

test('load documents, memory, receipt, status, prompt', async () => {
	answers = {
		'/v2/knowledge/documents': () => [200, {}],
		'/v2/knowledge/conflicts': () => [
			200,
			{ data: [{ relation: 'conflict', a: { quote: 'x' }, b: { quote: 'y' } }] },
		],
		'/v2/evaluations/ev_1': () => [200, { receipt: { receipt_id: 'rc_1' } }],
		'/v2/assurance/verify': () => [200, { hash_valid: true, signature_valid: true }],
		'/ready': () => [200, {}],
		'/v2/capabilities': () => [
			200,
			{
				modules: {
					b: { present: true },
					a: { present: true },
					c: { present: true, default: 'off' },
				},
			},
		],
		'/v1/correct-prompt': (b) => [
			200,
			{ corrected_prompt: b.prompt_template + ' Not 60 days.', modified: true },
		],
	};
	const many = Array.from({ length: 250 }, (_, i) => ({ text: 'p' + i, source: 'a.txt' }));
	const r = await client().loadDocuments([...many, { text: 'other' }]);
	assert.deepEqual([r.documents, r.found, r.complete], [2, 2, true]);
	assert.deepEqual(
		calls.map((x) => [x.body.documents[0].passages.length, x.body.documents[0].append]),
		[
			[200, false],
			[50, true],
			[1, false],
		],
	);
	const m = await client().memory('conflicts');
	assert.equal(m.text, '- conflict\n  A: "x"\n  B: "y"');
	assert.equal(calls.at(-1).url, '/v2/knowledge/conflicts?application=test');
	const c = await client().receipt('ev_1');
	assert.deepEqual([c.intact, c.valid_signature], [true, true]);
	assert.equal((await client().receipt('../x')).error, 'evaluation_required');
	assert.deepEqual((await client().status()).modules, ['a', 'b']);
	const p = await client().correctPrompt('Use: [[CONTEXT]]', DOC, F);
	assert.equal(p.text, 'Use: [[CONTEXT]] Not 60 days.');
	assert.equal((await client().correctPrompt('none', DOC, F)).error, 'invalid_template');
});

test('passages already in the form EOS reads keep identifier, version and date', () => {
	const source = { id: 'a.pdf', version: '2', published_at: '2025-01-02' };
	const passage = { text: 'a', title: 'A', source };
	assert.deepEqual(documentsOf([passage]), [passage]);
});

test('the reasoning of the model is not part of the answer', async () => {
	const v = await client().checkAnswer(Q, `<think>60 days?</think>\n${T}`, DOC);
	assert.equal(calls[0].body.answer, T);
	assert.equal(v.text, T);
	assert.equal((await client().checkAnswer(Q, '<think>x</think>', DOC)).error, 'answer_required');
});

test('EOS off with more than 64 passages: they go on', async () => {
	const many = Array.from({ length: 70 }, (_, i) => ({ document: { pageContent: 'p' + i } }));
	const r = await client().checkContext(Q, many, { mode: 'off' });
	assert.deepEqual([r.action, r.error, r.documents.length], ['OFF', '', 70]);
	assert.equal(r.documents[69].text, 'p69');
	assert.equal(calls.length, 0);
});

test('load documents: a passage too long stops with a clear error; the time limit is for each document', async () => {
	answers['/v2/knowledge/documents'] = () => [200, {}];
	const long = await client().loadDocuments([{ text: 'a' }, { text: 'x'.repeat(1_500_001) }]);
	assert.equal(long.complete, false);
	assert.match(long.text, /Stopped: the passages exceed 1,500,000 characters/);
	assert.equal(calls.length, 0);
	// three documents of 4.5 seconds each, with a limit of 5 seconds
	const now = Date.now;
	let late = 0;
	Date.now = () => now() + late;
	try {
		const slow = async () => ((late += 4500), { status: 200, body: {} });
		const r = await new EosClient(slow, URL_, KEY, 'test', 5).loadDocuments([
			{ text: 'a' },
			{ text: 'b' },
			{ text: 'c' },
		]);
		assert.deepEqual([r.documents, r.complete], [3, true]);
	} finally {
		Date.now = now;
	}
});

test('load documents: the original file goes with the pieces, and one that EOS does not read never stops them', async () => {
	const D = Array.from({ length: 450 }, (_, i) => ({ text: 'p' + i, source: 'docs/a.pdf' }));
	const pdf = Buffer.from('%PDF-1.7 x');
	const sent = () =>
		calls.map(({ body }) => body.documents[0]).map((d) => ['original' in d, d.passages.length, d.append]);
	answers['/v2/knowledge/documents'] = () => [
		200,
		{ structures: { 'docs/a.pdf': { scanned_pages: [1], unreadable_cells: 2 } } },
	];
	let r = await client().loadDocuments(D, { 'a.pdf': pdf });
	assert.deepEqual(sent(), [[true, 450, false]]);
	assert.deepEqual(calls[0].body.documents[0].original, {
		kind: 'pdf',
		content: pdf.toString('base64'),
	});
	assert.match(r.text, /1 pages are scans, 2 table cells not readable/);
	calls.length = 0;
	answers['/v2/knowledge/documents'] = (x) =>
		'original' in x.documents[0]
			? [400, { error: { code: 'unknown_field', param: 'documents[0].original', message: 'no' } }]
			: [200, {}];
	r = await client().loadDocuments(D, { 'a.pdf': pdf });
	assert.equal(r.complete, true);
	assert.deepEqual(sent(), [
		[true, 450, false],
		[false, 200, false],
		[false, 200, true],
		[false, 50, true],
	]);
	assert.match(r.text, /file not used, EOS before 1.14/);
	r = await client().loadDocuments(D, { 'b.pdf': pdf });
	assert.match(r.text, /b.pdf: file not used, no document has this name/);
});

test('the status says if there is a newer release', async () => {
	const tag = 'https://github.com/geodesia-ai/geodesia-eos-n8n/releases/tag/v';
	assert.equal(RELEASE, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
	for (const [at, have, is] of [
		[tag + '0.10.0', '0.9.9', '0.10.0'],
		[tag + '0.1.9', '0.2.0', ''],
		[tag + '1.0.0', '1.0.0', ''],
		['https://github.com/login', '0.0.1', ''],
		['', '0.0.1', ''],
	])
		assert.equal(newerRelease(at, have), is);
	const s = await client().status(async () => tag + '99.0.0');
	assert.equal(s.update, '99.0.0');
	assert.match(s.text, /Version 99\.0\.0 of this node is available/);
	assert.equal((await client().status(() => Promise.reject(new Error('offline')))).update, '');
});
