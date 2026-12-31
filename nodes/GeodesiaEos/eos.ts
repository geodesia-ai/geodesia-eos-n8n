/**
 * Geodesia EOS: the client shared by the integrations, ported from Python line by line.
 * EOS alone judges. When EOS cannot be reached the outcome is NOT_VERIFIED, never "verified";
 * an action not known here counts as REVIEW.
 */
import { createHash, randomUUID } from 'crypto';
import { sleep, type IDataObject } from 'n8n-workflow';

export type Dict = Record<string, unknown>;

type Removed = { title: string; text: string; reason: string };

const REASONS: Record<string, string> = {
	off_topic: 'off topic',
	duplicate: 'repeated',
	hidden_instruction: 'hidden instructions',
};

export interface EosDocument {
	text: string;
	title?: string;
	label?: string;
	valid_from?: string;
	valid_to?: string;
	source?: { id?: string; version?: string; published_at?: string };
}

export interface Sentence {
	text: string;
	status: string;
	cause: unknown;
	support: unknown;
	source: string;
	source_title: string;
	note: string;
	suggestion: string;
	exception: string;
	graph: string;
	graph_text: string;
	graph_title: string;
}

interface OnlineResult {
	error?: string;
	items?: Array<{ text: string; outcome: string; sites: Array<{ site: string; url: string }> }>;
	sent?: string[];
	silent?: string[];
}

export interface View {
	action: string;
	verified: boolean;
	deliverable: boolean;
	limited: boolean;
	error: string;
	message: string;
	sentences: Sentence[];
	missing: string[];
	searches: string[];
	sufficiency: Dict;
	think_deeper: boolean;
	options_off: string[];
	answer: string;
	safe_answer: string;
	not_deliverable: string[];
	unanswered: string[];
	not_in_sources: string[];
	evaluation_id: string;
	receipt_id: string;
	rewritten?: string[];
	online?: OnlineResult;
}

/** One HTTP request. It rejects only for the network; every status code is a reply. */
export type Send = (request: {
	method: 'GET' | 'POST' | 'PUT';
	url: string;
	body?: Dict;
	qs?: IDataObject;
	headers: Record<string, string>;
	timeout: number;
}) => Promise<{ status: number; body: unknown }>;

interface Reply {
	data: Dict | null;
	code: string;
	message: string;
	field: string;
}

const isDict = (x: unknown): x is Dict => typeof x === 'object' && x !== null && !Array.isArray(x);
const dic = (x: unknown): Dict => (isDict(x) ? x : {});
const lst = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string => (x ? String(x) : '');
const isNumber = (x: unknown): x is number => typeof x === 'number';
// Positions and lengths count characters as EOS does, not UTF-16 units
const cut = (x: string, from: number, to: number) => Array.from(x).slice(from, to).join('');
const size = (x: string) => Array.from(x).length;
const words = (x: string) => x.trim().split(/\s+/).join(' ');

function parsed(text: string): unknown {
	if (!/^\s*[[{]/.test(text)) return undefined;
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function dayOf(x: unknown): string {
	const m = /^\d{4}-\d{2}-\d{2}(?=$|[T ])/.exec(str(x).trim());
	const d = m ? new Date(m[0] + 'T00:00:00Z') : null;
	return m && d && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(m[0]) ? m[0] : '';
}

const today = () => new Date().toISOString().slice(0, 10);

/** Objects, texts, JSON or lists of them -> objects with a text. "response" is how n8n wraps what a tool gave an agent. */
function flat(x: unknown): Dict[] {
	if (x === null || x === undefined) return [];
	if (Array.isArray(x)) return x.flatMap(flat);
	if (isDict(x)) {
		for (const k of ['results', 'result', 'documents', 'passages', 'response'])
			if (Array.isArray(x[k])) return flat(x[k]);
		return [x];
	}
	const text = String(x).trim();
	const inside = parsed(text);
	if (inside !== undefined) return flat(inside);
	return text ? [{ text }] : [];
}

/** The shapes of the n8n vector stores -> { text, metadata }: { document, score }, { pageContent, metadata }, and the same as JSON in "text". */
function fromN8n(d: Dict): Dict {
	const inside = typeof d.text === 'string' ? parsed(d.text) : undefined;
	let x = isDict(d.document) ? d.document : isDict(inside) && inside.pageContent ? inside : d;
	if (typeof x.pageContent === 'string') x = { text: x.pageContent, metadata: x.metadata };
	// n8n writes "blob" as the source of every document that is not a file
	if (isDict(x.metadata) && x.metadata.source === 'blob')
		x = { ...x, metadata: { ...x.metadata, source: '' } };
	return x;
}

/** The passages in the form EOS reads, with title, source and dates when the retriever gives them; identical ones once. */
export function documentsOf(x: unknown): EosDocument[] {
	const out: EosDocument[] = [];
	const seen = new Set<string>();
	for (const d of flat(x).map(fromN8n)) {
		const text = ['text', 'page_content', 'content', 'chunk']
			.map((k) => d[k])
			.find((v): v is string => typeof v === 'string' && v.trim() !== '');
		if (!text) continue;
		const m: Record<string, string> = {};
		const e = dic(d.source); // a passage already in the form EOS reads
		const own = { source_id: e.id, version: e.version, published_at: e.published_at };
		const all = { ...own, ...dic(d.metadata), ...d, metadata: undefined };
		for (const [k, v] of Object.entries(all))
			if ((typeof v === 'string' || Number.isInteger(v)) && String(v).trim())
				m[k.trim().toLowerCase().replace(/[ -]/g, '_')] = String(v).trim();
		const first = (...keys: string[]) => m[keys.find((k) => k in m) ?? ''] ?? '';
		const path = first('file_path', 'source', 'file_name', 'filename', 'url');
		const name =
			first('title', 'document_title', 'document_name') ||
			(path.includes('://') ? path : (path.split(/[\\/]/).pop() ?? ''));
		const r: EosDocument = { text };
		if (name) r.title = cut(name, 0, 512);
		const label = first('label', 'section', 'heading');
		if (label) r.label = cut(label, 0, 200);
		const [from, to] = [dayOf(first('valid_from')), dayOf(first('valid_to'))];
		if (!(from && to && from > to)) {
			if (from) r.valid_from = from;
			if (to) r.valid_to = to;
		}
		const id = cut(first('source_id', 'document_id') || path || name, 0, 256);
		const version = cut(first('version'), 0, 128);
		const published = dayOf(first('published_at', 'date'));
		if (id || version || published)
			r.source = {
				...(id && { id }),
				...(version && { version }),
				...(published && { published_at: published }),
			};
		const h = JSON.stringify(r);
		if (!seen.has(h)) {
			seen.add(h);
			out.push(r);
		}
	}
	if (out.length > 64)
		throw new RangeError('more than 64 passages: give EOS only the passages used for the answer');
	if (out.reduce((n, d) => n + size(d.text), 0) > 1_500_000)
		throw new RangeError('the passages exceed 1,500,000 characters');
	return out;
}

/** Of this package: the same as in package.json. */
export const RELEASE = '0.1.3';
export const RELEASES = 'https://github.com/geodesia-ai/geodesia-eos-n8n/releases/latest';

/** The number of the release at this address, if it is newer than this one. */
export function newerRelease(address: string, have = RELEASE): string {
	const v = /\/releases\/tag\/v(\d+\.\d+\.\d+)$/.exec(address)?.[1] ?? '';
	const [a, b] = [v, have].map((x) => x.split('.').map(Number));
	const i = a.findIndex((x, k) => x !== b[k]);
	return v && i >= 0 && a[i] > b[i] ? v : '';
}

function appName(x: unknown, fallback: string): string {
	const a = str(x).trim().toLowerCase();
	return /^[a-z0-9._-]{1,64}$/.test(a) ? a : fallback;
}

/** HTTP client with one time limit for all its calls. Never throws for the network or the service. */
class Eos {
	private end: number;

	private url: string;

	constructor(
		private send: Send,
		url: string,
		private key: string,
		seconds: number,
	) {
		const u = url.trim().replace(/\/+$/, '');
		this.url = !u || u.includes('://') ? u : 'http://' + u;
		this.end = Date.now() + Math.max(5, Math.min(600, seconds)) * 1000;
	}

	left(): number {
		return (this.end - Date.now()) / 1000;
	}

	async call(
		method: 'GET' | 'POST' | 'PUT',
		path: string,
		{ body, qs, limit = Infinity }: { body?: Dict; qs?: IDataObject; limit?: number } = {},
	): Promise<Reply> {
		const no = (code: string, message: string, field = ''): Reply => ({
			data: null,
			code,
			message,
			field,
		});
		if (!/^https?:\/\/[^/\s@]+(\/[^\s?#]*)?$/.test(this.url))
			return no('invalid_url', 'the EOS address is missing or not valid');
		const headers = { 'X-Request-Id': 'n8n-' + randomUUID() };
		let last = no('eos_timeout', 'EOS did not reply in time');
		for (let n = 0; n < 6; n++) {
			const s = Math.min(this.left(), limit);
			if (s < 1) return last;
			let r: { status: number; body: unknown };
			try {
				r = await this.send({
					method,
					url: this.url + path,
					body,
					qs,
					headers,
					timeout: Math.round(s * 1000),
				});
			} catch (e) {
				// Only a system code is repeated: the rest of the message could carry the request
				const why = [e, dic(e).cause]
					.map((x) => `${dic(x).code} ${dic(x).httpCode} ${dic(x).message}`)
					.join(' ');
				if (/ECONNABORTED|ETIMEDOUT|timeout|timed out/i.test(why))
					return no('eos_timeout', 'EOS did not reply in time');
				const code = /\bE[A-Z_]{4,}\b/.exec(why)?.[0] ?? 'network';
				return no('eos_unreachable', `EOS cannot be reached (${code})`);
			}
			if (r.status === 200)
				return isDict(r.body)
					? { data: r.body, code: '', message: '', field: '' }
					: no('eos_malformed', 'EOS sent an unreadable reply');
			const e = dic(dic(r.body).error);
			const message = (str(e.message) || `EOS replied with code ${r.status}`).slice(0, 300);
			last = no(
				(str(e.code) || `http_${r.status}`).slice(0, 80),
				this.key ? message.split(this.key).join('***') : message,
				str(e.param).slice(0, 80),
			);
			if (r.status !== 429 && r.status !== 503) return last;
			await sleep(Math.max(0, Math.min(1 + n, this.left() - 1)) * 1000); // EOS is full: wait for a seat
		}
		return last;
	}

	/** An option this EOS does not have is dropped and declared, never in silence. */
	async evaluate(request: Dict): Promise<Reply & { off: string[] }> {
		const body: Dict = { ...request };
		const off: string[] = [];
		if (!lst(body.documents).length)
			return {
				data: null,
				code: 'no_documents',
				message: 'No documents: without sources there is nothing to check against.',
				field: '',
				off,
			};
		for (;;) {
			const r = await this.call('POST', '/v2/evaluate', { body });
			if (r.data) {
				const ok =
					r.data.object === 'eos.evaluation' &&
					typeof dic(r.data.recommendation).action === 'string';
				if (ok) return { ...r, off };
				const message = 'the EOS evaluation does not have the expected shape';
				return { data: null, code: 'eos_malformed', message, field: '', off };
			}
			const part = r.field.split('.')[0];
			let k = '';
			if (part === 'reading' && isDict(body.reading)) {
				const extra = ['depth', 'question_scope'].find((x) => x in (body.reading as Dict));
				if (extra) {
					k = extra === 'depth' ? 'think_deeper' : extra;
					body.reading = { ...body.reading };
					delete (body.reading as Dict)[extra];
				} else {
					k = 'reading';
					delete body.reading;
				}
			} else if (r.code === 'module_not_available' || r.code === 'store_disabled') {
				k = ['receipt', 'knowledge'].find((x) => x in body && (part || x) === x) ?? '';
				if (k) delete body[k];
			}
			if (!k) return { ...r, off };
			off.push(k);
		}
	}
}

/** Text from outside, harmless inside Markdown. */
const clean = (x: unknown, n = 600) =>
	cut(words(str(x)), 0, n).replace(/([\\`*_[\]<>|#~])/g, '\\$1');

/** What is missing and the searches EOS suggests. */
function gapsOf(d: Dict): { missing: string[]; searches: string[] } {
	const f = dic(d.sufficiency);
	const facts = lst(f.missing_facts).filter((x): x is string => typeof x === 'string');
	const open = lst(f.requirements)
		.map(dic)
		.filter((x) => x.supported === false)
		.map((x) => str(x.text));
	return {
		missing: (facts.length ? facts : open).filter((x) => x.trim()),
		searches: lst(dic(d.remediation).queries)
			.map((x) => str(dic(x).text))
			.filter((x) => x.trim()),
	};
}

const KNOWN = ['ACCEPT', 'RETRIEVE', 'REGENERATE', 'VERIFY', 'REVIEW', 'ABSTAIN'];
const ACTIONS: Record<string, string> = {
	ACCEPT: 'Answer supported by the sources',
	FLAG: 'Use with caution: EOS accepts it with a flag',
	RETRIEVE: 'Information is missing: search again',
	REGENERATE: 'Rewrite the answer: part of it does not hold',
	VERIFY: 'Verify before using it',
	REVIEW: 'A person needs to check this',
	ABSTAIN: 'Better not to answer from these sources',
	NOT_VERIFIED: 'Not verified: EOS gave no judgement',
};
const ICONS: Record<string, string> = { ACCEPT: '✅', REGENERATE: '⛔', ABSTAIN: '⛔' };
const ONLINE: Record<string, string> = {
	confirmed: '🟢 **Confirmed online**',
	not_confirmed: '🟠 **Not confirmed online**',
	no_sources: '⚪ **No pages found**',
	not_read: '⚪ **Pages found, not read**',
	search_failed: '⚪ **The search did not work**',
	search_off: '⚪ **Web search is off**',
	found: '🟢 **Reference found**',
	details_differ: '🟠 **Reference found, but some details differ**',
	retracted: '🔴 **Retracted article**',
	doi_of_another_work: '🔴 **The DOI leads to another work**',
	not_found: '🟠 **Reference not found**',
	lookup_failed: '⚪ **Archives not reachable**',
	not_sent: '🔒 **Not sent online: it has private data**',
};

/** The words and the title of the source: the literal quote, or the place EOS points at. */
function cited(s: Dict, docs: EosDocument[]): { source: string; source_title: string } {
	const checks = s.status === 'blocked' ? lst(s.checks).filter(isDict) : [];
	const evidence = Array.isArray(s.evidence) ? s.evidence : [s.evidence];
	for (const c of [...checks.map((x) => x.source), ...evidence].filter(isDict)) {
		const doc = Number.isInteger(c.document) ? docs[c.document as number] : undefined;
		const source_title = doc?.title ?? '';
		if (typeof c.quote === 'string' && c.quote.trim()) return { source: c.quote, source_title };
		const [a, b] = [c.start, c.end];
		if (doc && Number.isInteger(a) && Number.isInteger(b) && isNumber(a) && isNumber(b))
			if (a >= 0 && a < b && b <= size(doc.text))
				return { source: cut(doc.text, a, b), source_title };
	}
	return { source: '', source_title: '' };
}

/** Why the second reading did not confirm the sentence, in EOS's words. */
function noteOf(s: Dict): string {
	const where: Record<string, string> = {
		named_source_not_confirmed: 'named_source',
		named_article_not_confirmed: 'named_source',
		graph_not_confirmed: 'named_source',
		question_scope_not_confirmed: 'question_scope',
		source_order_not_confirmed: 'source_order',
		condition_count_not_confirmed: 'conditions',
		absence_not_proven: 'text_check',
		unit_not_in_source: 'text_check',
		value_of_another_cell: 'table_check',
		row_of_another_value: 'limit_check',
		row_not_unique: 'limit_check',
		another_version_differs: 'version_check',
		version_not_confirmed: 'version_check',
		another_value_fits_better: 'value_check',
	};
	const x = s[where[str(s.cause)] ?? ''];
	if (!isDict(x)) return '';
	return str(x.message) || str(dic(x.graph).message) || 'The second reading did not confirm it.';
}

/** The outcome of the second reading, on the whole document in the graph, with the first sentence it read. */
function graphOf(s: Dict): Pick<Sentence, 'graph' | 'graph_text' | 'graph_title'> {
	const g = dic(dic(s.named_source).graph);
	const f = dic(lst(g.facts)[0]);
	const outcome = str(g.outcome);
	return outcome === 'confirmed' || outcome === 'not_confirmed'
		? { graph: outcome, graph_text: str(f.fact), graph_title: str(f.title) }
		: { graph: '', graph_text: '', graph_title: '' };
}

/**
 * Can the answer be given as verified? Only the exact values of the contract count: a missing or odd one is a no.
 * An EOS that says nothing about it is never taken for a yes: the report says so.
 */
function mayDeliver(r: Dict): { deliverable: boolean; limited: boolean } {
	if (r.action !== 'ACCEPT' || r.flagged !== false || r.status !== 'OK')
		return { deliverable: false, limited: false };
	if ('deliverable' in r || 'not_deliverable' in r) {
		const why = r.not_deliverable ?? [];
		const listed = !('not_deliverable' in r) || r.not_deliverable !== null;
		return {
			deliverable: r.deliverable === true && listed && Array.isArray(why) && why.length === 0,
			limited: false,
		};
	}
	return { deliverable: false, limited: true };
}

/** What EOS said, copied: nothing is judged here. */
export function viewOf(
	r: { data: Dict | null; code: string; message: string; off: string[] },
	answer: string,
	docs: EosDocument[] = [],
): View {
	const d = r.data;
	if (!d)
		return {
			action: 'NOT_VERIFIED',
			verified: false,
			deliverable: false,
			limited: false,
			error: r.code,
			message: r.message,
			sentences: [],
			missing: [],
			searches: [],
			sufficiency: {},
			think_deeper: false,
			options_off: r.off,
			answer,
			safe_answer: '',
			not_deliverable: [],
			unanswered: [],
			not_in_sources: [],
			evaluation_id: '',
			receipt_id: '',
		};
	const e = dic(d.recommendation);
	const action = KNOWN.includes(str(e.action)) ? str(e.action) : 'REVIEW';
	const f = dic(d.sufficiency);
	return {
		action,
		verified: true,
		...mayDeliver(e),
		error: '',
		message: str(e.reason),
		sentences: lst(d.sentences)
			.filter(isDict)
			.map((s) => ({
				text: str(s.text),
				status: ['verified', 'blocked'].includes(str(s.status)) ? str(s.status) : 'unverified',
				cause: s.cause ?? null,
				support: s.support ?? null,
				...cited(s, docs),
				note: noteOf(s),
				suggestion: str(dic(s.suggestion).message),
				exception: str(dic(s.exception).message),
				...graphOf(s),
			})),
		...gapsOf(d),
		sufficiency: {
			status: f.status ?? null,
			score: f.score ?? null,
			threshold: f.threshold ?? null,
		},
		think_deeper: isDict(d.depth) ? Object.keys(d.depth).length > 0 : !!d.depth,
		options_off: r.off,
		answer,
		safe_answer: str(dic(dic(d.remediation).safe_answer).text),
		not_deliverable: lst(e.not_deliverable).filter((x): x is string => typeof x === 'string'),
		unanswered: lst(dic(d.question_parts).parts)
			.map(dic)
			.filter((x) => x.state === 'unanswered')
			.map((x) => str(x.message) || str(x.text)),
		not_in_sources: lst(dic(d.question_parts).parts)
			.map(dic)
			.filter((x) => x.state === 'not_in_sources')
			.map((x) => str(x.message) || `The sources do not answer this part: «${str(x.text)}».`),
		evaluation_id: str(d.evaluation_id),
		receipt_id: str(dic(d.receipt).receipt_id),
	};
}

/** The text for the person: the whole answer only when EOS accepts it without reserve. What the sources do not say is always written, even beside an accepted answer. */
export function delivery(v: View): string {
	const gap = v.not_in_sources.map((x) => '\n\nℹ️ ' + x).join('');
	if (v.deliverable) return v.answer + gap;
	if (v.limited) return `⚠️ ${OLD_EOS}\n\n${v.answer}${gap}`;
	if (v.action === 'NOT_VERIFIED')
		return '⚠️ This answer was not verified: EOS gave no judgement.\n\n' + v.answer;
	const rest =
		(v.unanswered.length
			? '\n\nNot answered:' + v.unanswered.map((x) => '\n- ' + x).join('')
			: '') + gap;
	// every sentence holds, but something is left out
	const soft = ['question_part_unanswered', 'exception_left_out'];
	if (
		v.action === 'ACCEPT' &&
		v.not_deliverable.length &&
		v.not_deliverable.every((x) => soft.includes(x))
	) {
		const left = v.sentences.map((s) => s.exception).filter(Boolean);
		const what = v.unanswered.length
			? 'This answers only a part of the question.'
			: 'This answer leaves out an exception.';
		const list = left.length ? '\n\nLeft out:' + left.map((x) => '\n- ' + x).join('') : '';
		return `⚠️ ${what}\n\n${v.answer}${list}${rest}`;
	}
	if (v.safe_answer.trim())
		return 'I report only what the sources support:\n\n' + v.safe_answer + rest;
	const missing = v.missing.slice(0, 5).map((x) => '\n- ' + x);
	return 'I cannot give a verified answer with the available sources.' + missing.join('') + gap;
}

function statusLine(v: View): string {
	if (v.action === 'OFF') return '**Without EOS** · nobody checked this answer';
	if (v.action === 'NOT_VERIFIED') return '**With EOS** · not verified: EOS gave no judgement';
	const deeper = '. Think deeper: the same model read the sentences again in different ways.';
	return '**With EOS** · every sentence checked' + (v.think_deeper ? deeper : '');
}

function sentenceLines(s: Sentence): string {
	const text = clean(s.text, 400);
	const title = clean(s.source_title, 120);
	const graphTitle = clean(s.graph_title, 120);
	if (s.status === 'verified') {
		const again = s.graph === 'confirmed';
		const where = title || (again ? graphTitle : '');
		return (
			`🟢 **Confirmed** — ${text}` +
			(where && `  \nFound in: ${where}`) +
			(again ? ' · checked again on the whole document' : '') +
			(s.exception && `  \n⚠️ ${clean(s.exception, 400)}`)
		);
	}
	const hint = s.suggestion && `\n\n💡 ${clean(s.suggestion, 400)}`;
	if (s.status === 'blocked') {
		const names: Record<string, string> = {
			contradicts_context: 'Wrong',
			not_in_context: 'Not in the documents found',
		};
		const quote = `\n\n> The document says: «${clean(s.source, 400)}»` + (title && ` — ${title}`);
		return `🔴 **${names[str(s.cause)] ?? 'Stopped'}** — ${text}` + (s.source && quote) + hint;
	}
	const whole =
		`\n\n> The whole document says: «${clean(s.graph_text, 400)}»` +
		(graphTitle && ` — ${graphTitle}`);
	return (
		`🟠 **Not confirmed** — ${text}` +
		(s.note && `  \n${clean(s.note, 400)}`) +
		(s.note && s.graph_text && whole) +
		hint
	);
}

/** Two decimals as Python writes them: an exact half goes to the even digit. */
const two = (x: number) =>
	(Number.isInteger(x * 8) && (x * 100) % 2 === 0.5 ? x - 0.001 : x).toFixed(2);
const list = (title: string, items: string[]) =>
	`**${title}**\n\n` + items.map((x) => '- ' + x).join('\n');

const WHY_NOT: Record<string, string> = {
	required_check_unavailable:
		'A check that your rules require could not run, so this answer cannot be delivered as verified.',
	question_not_fully_checked:
		'The question asks for more things than EOS could check, so this answer cannot be delivered as verified.',
	table_check_unavailable:
		'The tables of your documents could not be read for this check, so this answer cannot be delivered as verified.',
};
const OLD_EOS =
	'This version of EOS does not say whether the answer can be given as verified. Check it, or update EOS.';

/** The result for the person, in Markdown: same words, marks and order as the Dify plugin. */
export function report(v: View): string {
	if (v.action === 'OFF') return statusLine(v);
	const k = v.action === 'ACCEPT' && !v.deliverable ? 'FLAG' : v.action;
	const r = [statusLine(v), `#### ${ICONS[k] ?? '⚠️'} ${ACTIONS[k]}`];
	if (v.error)
		r.push(`${clean(v.message, 300)} (\`${v.error.toLowerCase().replace(/[^a-z0-9_]/g, '')}\`)`);
	if (v.verified && v.message === 'not_localized')
		r.push(
			'The answer does not hold as a whole, for example because it contradicts itself. EOS cannot tell which sentence is wrong.',
		);
	if (v.sentences.length) {
		const good = v.sentences.filter((s) => s.status === 'verified').length;
		r.push(
			`**${good} of ${v.sentences.length} sentences confirmed by your documents**`,
			...v.sentences.slice(0, 12).map(sentenceLines),
		);
	}
	if (v.rewritten?.length)
		r.push(
			list(
				'What EOS corrected in the first draft',
				v.rewritten.map((x) => '🔴 ' + clean(x)),
			),
		);
	if (v.unanswered.length)
		r.push(
			list(
				'The answer does not cover the whole question',
				v.unanswered.map((x) => clean(x, 240)),
			),
		);
	const gaps = v.not_in_sources;
	if (gaps.length)
		r.push(
			list(
				'Not in your documents',
				gaps.map((x) => clean(x, 400)),
			),
		);
	for (const [k, t] of Object.entries(WHY_NOT)) if (v.not_deliverable.includes(k)) r.push(t);
	if (v.limited) r.push(OLD_EOS);
	const { status, score, threshold } = v.sufficiency;
	if (status === 'sufficient' || status === 'insufficient') {
		const title =
			status === 'sufficient' && gaps.length
				? '🟠 **Enough information was found only for a part of the question**'
				: status === 'sufficient'
					? '🟢 **Enough information was found to answer**'
					: '🔴 **Not enough information was found to answer**';
		const limit = isNumber(threshold) ? ` (threshold ${two(threshold)})` : '';
		const risk = isNumber(score) ? `  \nrisk that something is missing: ${two(score)}${limit}` : '';
		r.push(title + risk);
	}
	if (v.missing.length)
		r.push(
			list(
				'What is missing',
				v.missing.slice(0, 4).map((x) => clean(x, 240)),
			),
		);
	if (v.searches.length && !v.deliverable)
		r.push(
			list(
				'Suggested searches',
				v.searches.slice(0, 4).map((x) => clean(x, 160)),
			),
		);
	const o = v.online;
	if (o) {
		r.push('**Online check**');
		if (o.error)
			r.push(
				`The online check did not finish (${clean(o.error, 200)}). The check on your documents is not affected.`,
			);
		for (const x of o.items ?? [])
			r.push(
				`${ONLINE[x.outcome] ?? '⚪ **No outcome**'} — ${clean(x.text, 300)}` +
					x.sites.map((s) => `  \n[${clean(s.site, 60)}](<${s.url}>)`).join(''),
			);
		if (o.silent?.length)
			r.push(
				`A search engine did not answer (${clean(o.silent.join(', '), 200)}): fewer pages were read.`,
			);
		if (o.sent?.length)
			r.push(
				list(
					'What was sent online',
					o.sent.map((x) => clean(x, 300)),
				),
			);
		r.push(
			'*A second look on the web. It never changes the check on your documents; not found does not mean false.*',
		);
	}
	if (v.options_off.length)
		r.push(`*Not available in this EOS, so not used: ${clean(v.options_off.join(', '), 200)}.*`);
	if (v.receipt_id) r.push(`Signed receipt: \`${v.receipt_id.replace(/[^A-Za-z0-9._:-]/g, '')}\``);
	return r.join('\n\n');
}

async function lookOnline(eos: Eos, question: string, answer: string): Promise<OnlineResult> {
	const seconds = Math.floor(Math.min(30, eos.left() - 6));
	if (seconds < 5) return { error: 'no time left' };
	const { data, code, message } = await eos.call('POST', '/v2/online/check', {
		body: {
			question: cut(question, 0, 4000),
			answer: cut(answer, 0, 40000),
			max_seconds: seconds,
		},
		limit: seconds + 5,
	});
	if (data?.object !== 'online.check') {
		const off = ['store_disabled', 'http_404', 'not_found', 'online_off'].includes(code);
		return { error: off ? 'this EOS has it switched off' : message || 'unreadable reply' };
	}
	const rows = (k: string) => lst(data[k]).filter(isDict);
	const url = (u: unknown) => (typeof u === 'string' && /^https?:\/\/[^\s<>]+$/.test(u) ? u : '');
	const references = rows('references').map((x) => {
		const m = dic(x.match);
		const site = str(m.title) || str(m.archive) || 'page';
		const sites = url(m.url) ? [{ site, url: url(m.url) }] : [];
		return { text: str(x.text), outcome: str(x.outcome), sites };
	});
	const statements = rows('statements').map((x) => {
		const pages = lst(x.sources)
			.filter(isDict)
			.filter((p) => url(p.url));
		const good = pages.filter((p) => p.supports === true);
		const sites = (good.length ? good : pages)
			.slice(0, 3)
			.map((p) => ({ site: str(p.site) || 'page', url: url(p.url) }));
		return { text: str(x.text), outcome: str(x.outcome), sites };
	});
	return {
		items: [...references, ...statements],
		sent: rows('sent_online').map((x) => str(x.text)),
		silent: lst(data.search_silent).map(String).slice(0, 5),
	};
}

const notConfirmed = (v: View) => v.sentences.filter((s) => s.status !== 'verified');

/** Whether EOS stopped something that a rewrite can correct. */
const toRewrite = (v: View) =>
	v.verified &&
	(v.action === 'REGENERATE' || notConfirmed(v).some((s) => s.status === 'blocked' || s.note));

/** The answer without the reasoning of the model. */
const unthink = (x: string) => x.replace(/<think>[\s\S]*?<\/think>/g, '').trim();

const BAD_DATE = 'the date is not valid: write it as YYYY-MM-DD.';
const badDate = (x: unknown) => str(x).trim() !== '' && !dayOf(x);

function rewritePrompt(q: string, docs: EosDocument[], a: string, bad: Sentence[]): string {
	const sources = docs.map((d, i) => `[${i + 1}] ${d.title ?? ''}\n${d.text}`).join('\n\n');
	const why = (s: Sentence) =>
		(s.note ? ` (${s.note})` : s.source ? ` (the source says: ${cut(s.source, 0, 400)})` : '') +
		(s.suggestion && ` (${s.suggestion})`);
	const wrong = bad.map((s) => `- ${s.text}${why(s)}`).join('\n');
	return `Answer the question using only the sources. Reply in the language of the question, with the answer only.\n\n<sources>\n${cut(sources, 0, 200000)}\n</sources>\n\nQuestion: ${q}\n\nPrevious answer:\n${a}\n\nThese sentences of the previous answer do not hold. Correct them or leave them out:\n${wrong}`;
}

export interface CheckOptions {
	mode?: 'on' | 'think_deeper' | 'off';
	online?: boolean;
	asOf?: string;
	round?: number;
	/** Your model: prompt -> text. Used at most once, only when EOS stops something. */
	rewrite?: (prompt: string) => Promise<string>;
}

const ORIGINALS: Record<string, string> = {
	pdf: 'pdf',
	html: 'html',
	htm: 'html',
	md: 'markdown',
	markdown: 'markdown',
};
const ORIGINAL_BYTES = 11_000_000; // the largest file of one call
const STOPS = [
	'eos_unreachable',
	'invalid_url',
	'unauthorized',
	'invalid_api_key',
	'scope_not_allowed',
];

const fileName = (x: string) => x.split(/[\\/]/).pop() ?? x;

/** The bytes of a file -> [{kind, content}, ''] as EOS wants it, or [null, why not]. */
function originalOf(name: string, file: Buffer): [Dict | null, string] {
	const kind =
		file.subarray(0, 5).toString('latin1') === '%PDF-'
			? 'pdf'
			: ORIGINALS[fileName(name).split('.').pop()!.toLowerCase()];
	if (!kind) return [null, 'only PDF, HTML and Markdown files are read'];
	if (file.length > ORIGINAL_BYTES) return [null, 'the file is larger than 11 MB'];
	if (!file.length) return [null, 'the file is empty'];
	return [{ kind, content: file.toString(kind === 'pdf' ? 'base64' : 'utf8') }, ''];
}

/** What EOS read of a file, in words. */
function saidOfFile(a: Dict): string {
	const n = (k: string) => (typeof a[k] === 'number' ? (a[k] as number) : lst(a[k]).length);
	const bad = [
		['unread_pages', 'pages not read'],
		['pages_with_unread_tables', 'pages with a table not read'],
		['unreadable_cells', 'table cells not readable'],
		['coarse_pages', 'pages scanned below 140 dpi: check their numbers'],
	]
		.filter(([k]) => n(k))
		.map(([k, w]) => `, ${n(k)} ${w}`);
	const scans = n('scanned_pages') ? `, ${n('scanned_pages')} pages are scans` : '';
	return 'headings and tables read from the file' + scans + bad.join('') + '.';
}

/** The functions of every Geodesia EOS plugin. */
export class EosClient {
	readonly application: string;

	constructor(
		private send: Send,
		private url: string,
		private key: string,
		application: unknown = '',
		private seconds = 100,
	) {
		this.application = appName(application, 'n8n');
	}

	private eos() {
		return new Eos(this.send, this.url, this.key, this.seconds);
	}

	private request(q: string, docs: EosDocument[], answer: string, o: CheckOptions): Dict {
		const deeper = o.mode === 'think_deeper';
		return {
			question: q,
			documents: docs,
			as_of: dayOf(o.asOf) || today(),
			output: { detail: 'full', evidence: true },
			round: o.round ?? 0,
			max_rounds: 2,
			knowledge: { application: this.application, mode: 'private_stateful' },
			receipt: { return: true, store: true },
			...(answer.trim() && {
				answer,
				// When the passages are not enough EOS also writes new searches, which take longer than the judgement: checkContext gives them, before the answer
				modules: { queries: 'off' },
				// question_scope: every accepted sentence is read again together with the question
				reading: {
					named_source: 'graph',
					question_scope: 'on',
					...(deeper && { depth: 'deep' }),
				},
			}),
		};
	}

	/** Which sentences hold, what to do next, the text to show and the report. */
	async checkAnswer(question: string, answer: string, documents: unknown, o: CheckOptions = {}) {
		const [q, a] = [question.trim(), unthink(answer)];
		const none = (code: string, message: string) =>
			viewOf({ data: null, code, message, off: [] }, a);
		let v: View;
		let prompt = '';
		if (o.mode === 'off') v = { ...none('', ''), action: 'OFF' };
		else if (!a) v = none('answer_required', 'There is no answer to check.');
		else if (badDate(o.asOf)) v = none('invalid_date', BAD_DATE);
		else {
			let docs: EosDocument[] = [];
			let problem = '';
			try {
				docs = documentsOf(documents);
			} catch (e) {
				problem = (e as RangeError).message;
			}
			if (problem) v = none('invalid_input', problem);
			else {
				const eos = this.eos();
				const judge = async (text: string, round = o.round) =>
					viewOf(await eos.evaluate(this.request(q, docs, text, { ...o, round })), text, docs);
				v = await judge(a);
				if (o.rewrite && toRewrite(v) && eos.left() > 25) {
					const bad = notConfirmed(v);
					let b = '';
					try {
						b = unthink(await o.rewrite(rewritePrompt(q, docs, a, bad)));
					} catch {
						b = ''; // the first answer keeps its judgement
					}
					const w = b ? await judge(b, 1) : v;
					if (b && w.verified) v = { ...w, rewritten: bad.map((s) => s.text) };
				}
				if (toRewrite(v)) prompt = rewritePrompt(q, docs, v.answer, notConfirmed(v));
				if (o.online) v.online = await lookOnline(eos, q, v.answer);
			}
		}
		return {
			...v,
			text: v.action === 'OFF' ? v.answer : delivery(v),
			report: report(v),
			rewrite_prompt: prompt,
		};
	}

	/** The passages EOS keeps. Without its word nothing is taken out. */
	private cleaned(
		docs: EosDocument[],
		reply: unknown,
		r: { removed: Removed[]; context_cleaned: boolean; added_from_graph: number },
	) {
		const c = dic(reply);
		const kept = lst(c.kept);
		const why = new Map(
			lst(c.removed)
				.filter((x) => isDict(x) && Number.isInteger(x.passage))
				.map((x) => [dic(x).passage as number, str(dic(x).reason)]),
		);
		const all = [...kept, ...why.keys()].sort((a, b) => Number(a) - Number(b));
		const whole = all.length === docs.length && all.every((x, i) => x === i);
		if (!whole) return docs; // every passage must be in one of the two lists
		r.removed = docs.flatMap(({ title, text }, i) =>
			why.has(i) ? [{ title: title ?? '', text, reason: why.get(i) ?? '' }] : [],
		);
		r.context_cleaned = ['read', 'read_in_part', 'restored', 'not_requested'].includes(
			str(c.topic_check),
		);
		const first = docs.length - r.added_from_graph;
		r.added_from_graph = docs.filter((_, i) => i >= first && !why.has(i)).length;
		return docs.filter((_, i) => !why.has(i));
	}

	/** Before answering: are the passages enough, what is missing, hidden instructions. "documents" = the ones to give to the model: with the passages added from the graph, without the "removed" ones (repeated, with hidden instructions). */
	async checkContext(question: string, documents: unknown, o: CheckOptions = {}) {
		const q = question.trim();
		const asOf = dayOf(o.asOf) || today();
		const r = {
			enough: false,
			action: 'NOT_VERIFIED',
			missing: [] as string[],
			searches: [] as string[],
			hidden_instructions: false,
			instructions_checked: false,
			error: '',
			message: '',
			added_from_graph: 0,
			removed: [] as Removed[],
			context_cleaned: false,
			documents: [] as EosDocument[],
			text: '',
		};
		if (o.mode === 'off') {
			let all: Dict[] | EosDocument[];
			try {
				all = documentsOf(documents);
			} catch {
				all = flat(documents).map(fromN8n); // too many to check, but nobody checks them
			}
			return { ...r, action: 'OFF', documents: all, text: 'EOS is off.' };
		}
		if (badDate(o.asOf))
			return { ...r, error: 'invalid_date', message: BAD_DATE, text: `Not verified: ${BAD_DATE}` };
		let docs: EosDocument[];
		try {
			docs = documentsOf(documents);
		} catch (e) {
			const message = (e as RangeError).message;
			return { ...r, error: 'invalid_input', message, text: `Not verified: ${message}` };
		}
		const eos = this.eos();
		const d = await eos.evaluate(this.request(q, docs, '', { asOf }));
		if (d.data) {
			const action = str(dic(d.data.recommendation).action);
			r.enough = dic(d.data.sufficiency).status === 'sufficient';
			r.action = KNOWN.includes(action) ? action : 'REVIEW';
			Object.assign(r, gapsOf(d.data));
		} else Object.assign(r, { error: d.code, message: d.message });
		if (d.data && !r.enough && docs.length) {
			const ids = new Set(docs.map((x) => x.source?.id).filter((x) => x));
			const wanted = new Set([...r.missing.slice(0, 6), ...r.searches.slice(0, 4), q]);
			const g = await eos.call('POST', '/v2/knowledge/facts', {
				body: {
					application: this.application,
					statements: [...wanted].filter((x) => x.trim()).map((x) => cut(x, 0, 4000)),
					question: cut(q, 0, 20000),
					documents: [...ids].slice(0, 100),
					as_of: asOf,
					limit: 10,
				},
				limit: 20,
			});
			const have = new Set(docs.map((x) => words(x.text)));
			for (const x of lst(g.data?.data).filter(isDict)) {
				const text = str(x.text);
				if (!text || have.has(words(text)) || docs.length >= 64) continue;
				docs.push({ text, title: str(x.title), source: { id: str(x.document) || 'graph' } });
				r.added_from_graph += 1;
			}
		}
		if (docs.length) {
			const passages = docs.map(({ text, title, label, valid_from, valid_to }, id) => {
				const x = { text, id, title, label, valid_from, valid_to };
				return Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined));
			});
			const options = { injection_scan: true, check_versions: true, max_seconds: 20, as_of: asOf };
			const ask = (extra: Dict) =>
				eos.call('POST', '/v2/before-answer', {
					body: { question: q, passages, options: { ...options, ...extra } },
					limit: 30,
				});
			const clean = { clean_context: true, completion_queries: false };
			let b = await ask({ ...clean, engine_readings: false });
			if (b.code === 'unknown_option') b = await ask(clean); // EOS before 1.15.5: slower, same outcome
			if (b.code === 'unknown_option') b = await ask({}); // EOS before 1.12: nothing is taken out
			if (isDict(b.data?.properties)) {
				r.instructions_checked = true;
				r.hidden_instructions = lst(dic(b.data.properties.clean).evidence).some((x) =>
					str(dic(x).check).startsWith('injected_instruction'),
				);
				docs = this.cleaned(docs, b.data?.clean_context, r);
			}
		}
		r.documents = docs;
		const n = r.removed.length;
		const reasons = [...new Set(r.removed.map((x) => REASONS[x.reason] ?? x.reason))].join(', ');
		r.text =
			(r.enough
				? 'The sources are enough to answer.'
				: r.error
					? `Not verified: ${r.message}`
					: 'Information is missing.') +
			(n ? `\n${n} passage${n > 1 ? 's' : ''} taken out of the context: ${reasons}.` : '') +
			r.missing
				.slice(0, 6)
				.map((x) => '\n- ' + x)
				.join('') +
			(r.hidden_instructions
				? '\nHidden instructions were found in the documents.'
				: r.instructions_checked
					? ''
					: '\nThe search for hidden instructions did not run.');
		return r;
	}

	/**
	 * All the pieces of each document, in reading order, with file name or title -> the EOS knowledge graph. The time limit counts for each document.
	 * originals: file name, title or id of a document -> its PDF, HTML or Markdown file. EOS 1.14+ reads headings, pages and tables from it and does not keep it.
	 * A file that cannot be used never stops the loading: without_original says why.
	 */
	async loadDocuments(documents: unknown, originals: Record<string, Buffer> = {}) {
		const found = new Map<string, { title: string; passages: string[] }>();
		let error = '';
		let n = 0;
		let whole = true; // the old text of a document stays until its last piece is in (EOS before that has no `complete`)
		for (const row of flat(documents)) {
			try {
				for (const d of documentsOf([row])) {
					const hash = () => createHash('sha256').update(d.text).digest('hex').slice(0, 16);
					const id = d.source?.id ?? 'text-' + hash();
					if (!found.has(id)) found.set(id, { title: d.title ?? id, passages: [] });
					found.get(id)!.passages.push(d.text);
				}
			} catch (e) {
				error = (e as RangeError).message;
				break;
			}
		}
		const files = new Map<string, [string, Buffer]>();
		const structures: Record<string, Dict> = {};
		const without: Record<string, string> = {};
		const rows = [...found];
		for (const [name, file] of Object.entries(originals)) {
			const same = rows.filter(([id, d]) => name === id || name === d.title);
			const alike = rows.filter(([id, d]) =>
				[fileName(id), fileName(d.title)].includes(fileName(name)),
			);
			const mine = same.length ? same : alike;
			if (mine.length === 1) files.set(mine[0][0], [name, file]);
			else
				without[name] = mine.length
					? 'more than one document has this name'
					: 'no document has this name';
		}
		for (const [id, { title, passages }] of found) {
			if (error) break;
			const eos = this.eos();
			const put = (piece: Dict) =>
				eos.call('PUT', '/v2/knowledge/documents', {
					body: { application: this.application, documents: [piece] },
				});
			let original: Dict | null = null;
			if (files.has(id)) {
				const [file, why] = originalOf(...files.get(id)!);
				original = file;
				if (why) without[id] = why;
			}
			let k = 0;
			while (k < passages.length && !error) {
				const step = original ? 2000 : 200;
				const piece: Dict = { id, title, passages: passages.slice(k, k + step), append: k > 0 };
				if (whole && k + step < passages.length) piece.complete = false;
				if (original) piece.original = original;
				let r = await put(piece);
				if (!r.data && original && !STOPS.includes(r.code)) {
					// again, the pieces alone
					without[id] =
						r.code === 'unknown_field' && r.field.endsWith('original')
							? 'EOS before 1.14 does not read files'
							: r.message;
					original = null;
					continue;
				}
				if (r.code === 'unknown_field' && 'complete' in piece) {
					whole = false;
					delete piece.complete;
					r = await put(piece);
				}
				if (!r.data) error = r.message;
				else if (original) {
					structures[id] = dic(dic(r.data.structures)[id]);
					original = null;
				}
				k += step;
			}
			if (error) break;
			n += 1;
		}
		return {
			text:
				`${n} of ${found.size} documents in the graph "${this.application}".` +
				(error && ` Stopped: ${error}`) +
				Object.entries(structures)
					.map(([id, a]) => `\n- ${id}: ${saidOfFile(a)}`)
					.join('') +
				Object.entries(without)
					.map(([id, why]) => `\n- ${id}: file not used, ${why}.`)
					.join(''),
			documents: n,
			found: found.size,
			complete: found.size > 0 && !error,
			error,
			application: this.application,
			structures,
			without_original: without,
		};
	}

	/** The template has [[CONTEXT]] (or {{CONTEXT}}) exactly once; the text comes back with the documents in place. */
	async correctPrompt(template: string, documents: unknown, answer: string) {
		const mark = '{{CONTEXT}}';
		const prompt = template.replace(/\{\{\s*CONTEXT\s*\}\}|\[\[\s*CONTEXT\s*\]\]/g, mark);
		let docs: EosDocument[] = [];
		let [error, message] = ['', ''];
		let data: Dict | null = null;
		try {
			docs = documentsOf(documents);
		} catch (e) {
			[error, message] = ['invalid_input', (e as RangeError).message];
		}
		if (prompt.split(mark).length !== 2)
			[error, message] = ['invalid_template', 'The prompt must contain [[CONTEXT]] exactly once.'];
		else if (!docs.length) [error, message] = [error || 'no_documents', message || 'No documents.'];
		else {
			const context = docs.map(({ text, title, label }) => ({
				text,
				...(title !== undefined && { title }),
				...(label !== undefined && { label }),
			}));
			const r = await this.eos().call('POST', '/v1/correct-prompt', {
				body: { prompt_template: prompt, context, answer },
			});
			({ data, code: error, message } = r);
		}
		if (data && typeof data.corrected_prompt !== 'string')
			[data, error, message] = [null, 'eos_malformed', 'EOS sent no corrected prompt'];
		return {
			text: (data ? String(data.corrected_prompt) : prompt).split(mark).join('[[CONTEXT]]'),
			modified: data?.modified === true,
			verified: data !== null,
			error,
			message,
		};
	}

	/** `latest` gives the address of the latest release: only here, with nothing about the user in it. Offline it says nothing. */
	async status(latest: () => Promise<string> = async () => '') {
		const eos = this.eos();
		const p = await eos.call('GET', '/ready', { limit: 10 });
		const c = p.data ? await eos.call('GET', '/v2/capabilities', { limit: 20 }) : p;
		const modules = Object.entries(dic(c.data?.modules))
			.filter(([, m]) => isDict(m) && m.present && m.default !== 'off')
			.map(([k]) => k)
			.sort();
		const update = newerRelease(await latest().catch(() => ''));
		return {
			text:
				(p.data
					? 'EOS is ready. Modules: ' + modules.join(', ')
					: 'EOS is not available: ' + p.message) +
				(update ? `\n\nVersion ${update} of this node is available: ${RELEASES}` : ''),
			ready: p.data !== null,
			modules,
			error: p.code,
			update,
		};
	}

	async memory(what: string) {
		const paths: Record<string, string> = {
			conflicts: 'conflicts',
			proposals: 'proposals',
			history: 'commits',
			to_review: 'debt',
		};
		const r = await this.eos().call('GET', '/v2/knowledge/' + paths[what], {
			qs: { application: this.application },
			limit: 30,
		});
		const items = lst(r.data?.[what === 'to_review' ? 'reviews' : 'data']).filter(isDict);
		const line = (x: Dict) =>
			['relation', 'operation', 'kind', 'reason', 'status', 'created_at']
				.filter((k) => x[k])
				.map((k) => String(x[k]))
				.join(' · ') +
			['a', 'b']
				.filter((k) => isDict(x[k]))
				.map((k) => `\n  ${k.toUpperCase()}: "${cut(str(dic(x[k]).quote), 0, 200)}"`)
				.join('');
		const lines = items.slice(0, 20).map((x) => '- ' + line(x));
		return {
			text: lines.join('\n') || (r.data ? 'Nothing to show.' : 'Not available: ' + r.message),
			count: items.length,
			items: items.slice(0, 50),
			error: r.code,
		};
	}

	/** The signed receipt of an evaluation. Valid = the record has not changed, not that it is true. */
	async receipt(evaluationId: string) {
		const id = evaluationId.trim();
		const none = { intact: false, valid_signature: false, receipt: null };
		if (!/^[A-Za-z0-9._:-]{1,128}$/.test(id))
			return { text: 'The evaluation ID is required.', ...none, error: 'evaluation_required' };
		const eos = this.eos();
		const r = await eos.call('GET', '/v2/evaluations/' + id, { limit: 30 });
		const x = r.data?.receipt;
		if (!isDict(x))
			return { text: 'No receipt: ' + (r.message || 'not stored'), ...none, error: r.code };
		const k = dic((await eos.call('POST', '/v2/assurance/verify', { body: x, limit: 30 })).data);
		const [intact, valid] = [k.hash_valid === true, k.signature_valid === true];
		return {
			text: `Receipt ${x.receipt_id}: intact ${intact ? 'yes' : 'no'}, valid signature ${valid ? 'yes' : 'no'}. It proves that the record has not changed, not that it is true.`,
			intact,
			valid_signature: valid,
			receipt: x,
			error: r.code,
		};
	}
}
