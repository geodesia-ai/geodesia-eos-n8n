# Tests

26 December 2026. Node.js 22.21.1, `@n8n/node-cli` 1.7.4, `n8n-workflow` 3.7.3, TypeScript 5.9.2, official image `n8nio/n8n:2.49.9` (the tag `stable` of that day), EOS 1.11.0.

## 1. Without network: `npm test`

43 tests passed. The 12 cases of `golden.json` (the same for every Geodesia EOS plugin) give the same view, the same text and the same report, character by character. With a fake EOS: on, think deeper, an EOS without think deeper, off, online check, EOS down, time-out, 401, 429 then ok, 503 until the end, unreadable replies, unknown action, date not valid, more than 64 passages (also with EOS off), a passage too long, the reasoning of the model left out, the key never shown. The node: outputs, options, items, use as a tool, connected model.

## 2. Real EOS: `node test/real_eos.mjs`

With `EOS_URL` and `EOS_API_KEY` in the environment. 19 checks passed with EOS 1.12.1, repeated passage taken out included: true answer accepted, false answer stopped, rewritten once, think deeper, off, no documents, documents loaded, context, prompt, status, receipt, memory, EOS down, wrong key.

## 3. Real n8n

An empty n8n, telemetry off, the package built and installed as the README says, a local Qwen3 4B model and BGE-M3 embeddings behind OpenAI-compatible addresses.

- Credential: right key accepted, with and without `http://`; wrong key and wrong address refused.
- Example workflow: imported by n8n as it is, documents loaded, question asked in the editor and in the public chat page. The true answer is accepted.
- Example workflow with a false answer written in place of the model's: it leaves from *Try Again*, the model rewrites it, the second round is accepted.
- Think deeper: the true answer is accepted; the duration for the hip given for the knee is stopped.
- EOS off, EOS not reachable, wrong key, date not valid: *To Review*, never accepted, and the workflow goes on.
- A model connected to *Rewrite Model*: one rewrite, accepted.
- Search with no results, question without an answer in the documents, 65 passages, two answers in one run.
- The other operations, one by one. Hidden instructions found in a passage.
- Online check: the judgement does not change. In one run the pages were read, in another EOS did not finish in time, and the report says so.
- Tool of the AI Agent, and check after an agent with a vector store tool. The local model server has no tool calls: a small adapter turned the JSON written by the model into a tool call.
- The key does not appear in the n8n log or, in clear, in its database.

The final version passed the unit tests and the main path in n8n again, with EOS 1.11.1. After the last corrections to the client (version, date and identifier of the passages, reasoning of the model, limits of *Load Documents*) only the main path was run again in n8n: documents loaded, true answer accepted, false answer rewritten and accepted.

Screenshots of these runs are in `screenshots/`.

## 4. Linter of n8n: `npm run lint`

1 error and 4 warnings. The error is the licence, which the owner has not chosen: with `MIT` in its place the errors are 0. Warnings: no `homepage` (no public address yet), and the three switches EOS, Think Deeper and Online Check, kept in sight as in Dify instead of inside *Options*.

## Not tested

- n8n Cloud, and the verification by n8n (`@n8n/scan-community-package` reads only packages published on npm).
- Other versions of n8n, queue mode, n8n without Docker, installation from *Settings > Community nodes* (it needs npm).
- The Dockerfile way with `N8N_CUSTOM_EXTENSIONS`: there n8n gives the node another internal name, and the example would not find it.
- An agent with a model that calls tools by itself.
- `N8N_SSRF_PROTECTION_ENABLED`.
- More than one question at the same time.

## 27 December 2026: new fields of EOS
Parts of the question without an answer, suggestion, exception, required check that did not run, sentence not sent online, old text kept until the last piece of a document is in: all tested without network, with the shared cases. The shared Python client was also run on a real EOS that has these fields. Later the same day, with a test build of EOS 1.14 that sends them: `test/real_eos.mjs`, all passed (the client; not inside n8n itself).

## 28 December 2026: the original file
The file goes with the passages (PDF, HTML, Markdown); an older EOS, a file too large, of another kind or that cannot be downloaded leaves the text alone and never stops the loading: tested without network.

Later the same day, inside a real, empty n8n 2.49.9, with a test build of EOS 1.14: *Read File*, *Load Documents* with *Original File in Input Field*, then six answers with Think Deeper on two pages of a public medicine leaflet with tables. EOS read the tables from the file; three true answers left from *Accepted*, three with the number of another cell from *Try Again*. The key was not in the n8n log. One document that had been used before in the tests: it shows that the path works, not how often EOS is right.

## 28 December 2026: two versions of a document, an exception left out

A sentence that is true only in the older version of a document is shown as not confirmed, with the reason. An answer that leaves out an exception of the source is shown with a warning and with what it leaves out. Tested without network, with the shared cases.
