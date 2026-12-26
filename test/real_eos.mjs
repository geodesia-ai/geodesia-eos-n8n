// The client against a real EOS. EOS_URL and EOS_API_KEY in the environment. Usage: node test/real_eos.mjs
import { EosClient } from '../dist/nodes/GeodesiaEos/eos.js';

const { EOS_URL, EOS_API_KEY } = process.env;
const with_ = (url, key) =>
	new EosClient(
		async ({ method, url, body, qs, headers, timeout }) => {
			const r = await fetch(url + (qs ? '?' + new URLSearchParams(qs) : ''), {
				method,
				headers: { ...headers, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
				body: body && JSON.stringify(body),
				signal: AbortSignal.timeout(timeout),
			});
			return { status: r.status, body: await r.json() };
		},
		url,
		key,
		'n8n-test',
	);
let bad = 0;
const ok = (name, good, what) => {
	bad += !good;
	console.log(good ? '  ok  ' : ' FAIL ', name, good ? '' : JSON.stringify(what).slice(0, 400));
};

const T = 'The recommended duration of treatment is 10 to 14 days.';
const F = 'The recommended duration of treatment is 60 days.';
const Q = 'How long is the treatment after knee replacement surgery?';
const pageContent = `Knee replacement surgery\n${T}`;
const D = [
	{ document: { pageContent, metadata: { title: 'Leaflet', source: 'leaflet.pdf' } }, score: 1 },
];
const eos = with_(EOS_URL, EOS_API_KEY);

// First of all: EOS 1.11.0 can stop a true sentence of a document that is not in the graph
let r = await eos.loadDocuments(D);
ok('documents loaded', r.complete, r);
let v = await eos.checkAnswer(Q, T, D);
ok('true answer accepted', v.action === 'ACCEPT' && v.deliverable, v);
const evaluation = v.evaluation_id;
v = await eos.checkAnswer(Q, F, D);
ok(
	'false answer stopped',
	v.verified && !v.deliverable && !v.text.includes(F) && v.rewrite_prompt,
	v,
);
v = await eos.checkAnswer(Q, F, D, { rewrite: async () => T });
ok('rewritten once and accepted', v.action === 'ACCEPT' && v.rewritten?.[0] === F, v);
v = await eos.checkAnswer(Q, T, D, { mode: 'think_deeper' });
ok('think deeper', v.action === 'ACCEPT' && v.think_deeper && !v.options_off.length, v);
v = await eos.checkAnswer(Q, F, D, { mode: 'off' });
ok('off', v.action === 'OFF' && v.text === F && !v.verified, v);
v = await eos.checkAnswer(Q, T, []);
ok('no documents = not verified', v.action === 'NOT_VERIFIED', v);
r = await eos.checkContext(Q, D);
ok('context enough', r.enough && r.instructions_checked, r);
r = await eos.checkContext('What is the price of the medicine?', D);
ok('context not enough', !r.enough && !r.error, r);
const parking = {
	text: 'Visitors can park behind the building. The car park closes at 8 pm.',
	title: 'Parking',
};
// The same text from another version of the file: the client itself joins identical passages
const again = { pageContent, metadata: { title: 'Leaflet', source: 'leaflet.pdf', version: '2' } };
r = await eos.checkContext(Q, [parking, ...D, { document: again, score: 1 }]);
ok(
	'repeated passage taken out, off topic one kept (EOS 1.12)',
	r.context_cleaned &&
		r.removed.length === 1 &&
		r.documents.length === D.length + 1 &&
		JSON.stringify(r.documents).includes('car park'),
	r,
);
r = await eos.correctPrompt('Use only this:\n[[CONTEXT]]\nAnswer.', D, F);
ok('prompt corrected', r.verified && r.text.includes('10 to 14'), r);
r = await eos.status();
ok('status', r.ready, r);
r = await eos.receipt(evaluation);
ok('receipt', r.intact && r.valid_signature, r);
for (const what of ['conflicts', 'proposals', 'history', 'to_review']) {
	r = await eos.memory(what);
	ok(what, !r.error, r);
}
v = await with_('http://127.0.0.1:9', 'k').checkAnswer(Q, T, D);
ok('EOS down = NOT_VERIFIED', v.action === 'NOT_VERIFIED' && v.text.includes('not verified'), v);
v = await with_(EOS_URL, 'wrong').checkAnswer(Q, T, D);
ok('wrong key = NOT_VERIFIED', v.action === 'NOT_VERIFIED' && v.error === 'invalid_api_key', v);
console.log('RESULT', bad ? `${bad} FAILED` : 'all passed');
process.exit(bad ? 1 : 0);
