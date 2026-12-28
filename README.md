<p align="center">
  <a href="https://www.geodesia.ai"><img src="https://raw.githubusercontent.com/geodesia-ai/geodesia-eos-n8n/main/assets/banner.png" alt="Geodesia EOS for n8n: every sentence of an AI answer, checked against your documents" width="100%"></a>
</p>

<p align="center">
  <a href="https://www.geodesia.ai"><img src="https://img.shields.io/badge/website-www.geodesia.ai-0b1b3a?style=for-the-badge" alt="www.geodesia.ai"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/plugin_licence-Apache_2.0-e8b756?style=for-the-badge" alt="Apache 2.0"></a>
</p>

## What is Geodesia EOS?

**EOS, the Epistemic Operating System**, is self-hosted software that stands between your AI assistant and its user. An assistant can sound sure and be wrong: a value taken from a similar product, a rule from the wrong article, a fact that is not in your documents at all. EOS checks the answer before anyone relies on it.

| Step | What EOS does |
|---|---|
| Before the answer | Says whether the passages found are enough, and what to search for |
| After the answer | Judges every sentence: **supported**, **contradicted** or **not in your documents**, with the source |
| When something is wrong | Has the answer rewritten, then checks it again |
| For the record | Can keep a signed receipt of each check |

It works with any language model and runs on your own server, so your documents stay with you. This repository is the **n8n** integration. It needs a running EOS service.

**Learn more at [www.geodesia.ai](https://www.geodesia.ai).**

---

# Geodesia EOS for n8n

This node checks AI answers against your documents, sentence by sentence.

- **Before the answer** it says whether the passages found are enough, what is missing, and whether a document contains hidden instructions.
- **After the answer** it says which sentences your documents support, which they contradict and which could not be confirmed. Accepted answers, answers to try again and answers to review leave the node from three different outputs.

The judgement is made by EOS (Epistemic Operating System), a separate service. This node connects n8n to it; it does not contain EOS or any model. Your own model writes the answers.

![The example workflow](screenshots/workflow.png)

## Requirements

- A running EOS service that n8n can reach, and its key. Tested with EOS 1.11.0 and 1.11.1.
- A self-hosted n8n. Tested with 2.49.9.

## Install

The package is not on npm: build the file, then install it in your n8n.

1. Build it (Node.js 22 or newer):

       npm install && npm run build && npm pack

2. Copy the file into the n8n container, install it and restart. `n8n` is the name of your container:

       docker cp n8n-nodes-geodesia-eos-0.1.0.tgz n8n:/tmp/
       docker exec n8n sh -c 'mkdir -p ~/.n8n/nodes && cd ~/.n8n/nodes && npm install --omit=peer --ignore-scripts /tmp/n8n-nodes-geodesia-eos-0.1.0.tgz'
       docker restart n8n

   The node stays in the n8n data volume. Without Docker, run the same `npm install` in `~/.n8n/nodes` of the user that runs n8n.

3. In n8n create the credential **Geodesia EOS API**. n8n tests address and key when you save.

| Field | What to enter |
|---|---|
| EOS Address | IP or name with the port, for example `192.168.1.20:8791`. Without `http://` or `https://`, `http://` is used. |
| EOS Key | The key of your EOS service |
| EOS Application Name | Default `n8n`. Keeps the memory of different applications apart. |
| Online Check | Let the node choose, always on, or never |

If n8n runs in a container, `127.0.0.1` is the container itself: use the name of the EOS container on a shared Docker network, or the address of the machine. If your administrator set `N8N_SSRF_PROTECTION_ENABLED`, private addresses are blocked until the EOS address is allowed.

**n8n Cloud** accepts only community nodes verified by n8n. This one is not verified, and it was not tried there. Verification asks for the MIT licence, a public GitHub repository and publication on npm; EOS would also have to be reachable from the internet.

## Example

Import `example/geodesia_eos_chat.json` (*Import from file*), then choose your credentials and your models in the nodes *Embeddings* and *Your model*.

1. Run *Load documents (run once)*. It fills the vector store and the EOS graph with five example passages.
2. Open the chat and ask: *How long is the treatment after knee replacement surgery?*

```
Chat → Search the documents → Check the context → Write the answer → Verify the answer → Chat reply
                                                                      ↑              ↓ Try Again
                                                                      └── Rewrite the answer (once)
```

![The answer in the chat](screenshots/public_chat.png)

## Operations

| Operation | What it does |
|---|---|
| **Check the Context** | Are the passages enough? What is missing, suggested searches, hidden instructions. `documents` holds the clean context: without the passages that are repeated or carry hidden instructions (`removed` says which and why), with those added from the EOS graph: give these to your model and to *Verify the Answer*. |
| **Verify the Answer** | Checks every sentence and chooses the output |
| **Correct the Prompt** | From your prompt with `[[CONTEXT]]` once, the documents and the wrong answer, a corrected prompt |
| **Load Documents** | Loads whole documents into the EOS graph: all the passages of each, in reading order |
| **Memory and Receipts** | Conflicts, proposals, history, reviews to do, signed receipt |
| **EOS Status** | Is EOS ready, and which modules are on |

**Documents From** says where the passages are. *Previous Items*: each input item is a passage, as the vector store nodes give them, and the node runs once for all. *JSON Field*: a list in an expression, and the node runs once for each item.

### Outputs of Verify the Answer

| Output | `action` | What to do |
|---|---|---|
| **Accepted** | `ACCEPT` without reserve | Show the answer |
| **Try Again** | `REGENERATE`, `RETRIEVE` | Rewrite with `rewrite_prompt`, or search again with `searches` |
| **To Review** | Everything else: accepted with a flag, `VERIFY`, `REVIEW`, `ABSTAIN`, `NOT_VERIFIED`, `OFF` | Show `output`, or call a person |

Main fields: `output` (text for the chat, with the report), `text` (without the report), `report`, `deliverable`, `sentences`, `missing`, `searches`, `safe_answer`, `rewrite_prompt`, `evaluation_id`, `receipt_id`. **Treat an answer as verified only when `deliverable` is true.** `verified` means that EOS gave a judgement, not that the answer is right.

### Options

- **EOS – Epistemic Operating System**: off = EOS is not called and nothing is checked. The answer leaves from *To Review*, with "nobody checked this answer".
- **Think Deeper**: the same model also reads again the article or section that a sentence names. Slower and stricter: it can also stop true sentences.
- **Online Check**: a second look on the web, only if your EOS has it switched on. It never changes the check on your documents.
- **Evaluate as of**, **Show the Report**, **EOS Application Name**, **Round** are under *Options*. A date that is not valid gives `NOT_VERIFIED`.

### Rewriting

Two ways. Connect a chat model to **Rewrite Model**: the node rewrites once by itself and checks again. Or build the loop yourself, as in the example, and set *Round* to `{{ $runIndex }}`.

### With the AI Agent

- **After the agent** (every answer is checked): in the agent turn on *Return Intermediate Steps*, and give *Verify the Answer* the documents `{{ $json.intermediateSteps.map((s) => s.observation) }}`.
- **As a tool of the agent**: add *Geodesia EOS Tool*. There is one output, with the outcome in `action`. An agent follows an instruction, it is not forced to: when every answer must be checked, use the first way.

## True, but for another case

With EOS on, every accepted sentence is read once more together with the question. A sentence that the document does say, but about another product, patient, rule or condition, is shown as not verified, and the report says what it holds for when EOS can tell. This reading needs EOS 1.8 or newer. It can also stop a few true sentences: in our own small test, labelled by an AI, EOS accepted 83 true sentences out of 89 without it and 78 with it, while the sentences about another case that got through went from 15 to 5 out of 34.

## What EOS says beside the outcome

With a recent EOS the report also says:
- **The answer does not cover the whole question:** you asked two things and the answer has only one. It is not delivered as verified, and the part without an answer is named.
- **⚠️ The source adds…:** the sentence is right, but the source has an exception that the answer does not mention.
- **💡 The document gives…:** the value that the document has instead of the wrong one. It is a suggestion to check, not a verification.
- **A check that your rules require could not run:** the answer is not delivered as verified.
- **🔒 Not sent online:** the online check found private data (an e-mail address, a phone number, a key, a term on your list) and kept the sentence inside.

An older EOS does not say these things, and everything else works as before.

## The clean context

With *Check the Context*, EOS takes out of the passages found those that are **repeated** or carry **hidden instructions**, and says which and why in `removed`.

- EOS decides, not the plugin. It needs EOS 1.12 or later: with an earlier one, or if EOS does not reply, nothing is taken out and `context_cleaned` is false.
- Passages that are off topic stay. Taking them out did not make the answers better in our test: out of 400 questions 19 answers got better and 24 got worse, read blind by an AI.
- A passage on the same subject but about another case (for example the dose for children when the question is about adults) counts as on topic. The check of the answer looks at that.

## What leaves your network

The node contacts only the EOS address in the credential: question, passages with titles and dates, answer. EOS stores a signed receipt and updates its memory. With *Online Check* on, EOS sends sentences and references to the web, never your documents. When EOS is off, nothing is sent.

n8n itself asks npm about the community nodes shown in its editor, by package name.

## Tables and scans: the original file

In a passage of plain text a table loses its rows and columns. With the original file EOS reads headings, pages and tables cell by cell, and reads scanned pages with text recognition (OCR) on its own machine. EOS does not keep the file.

In *Load Documents* open the options and write in **Original File in Input Field** the name of the binary field that holds the file, for example `data`. The result says what EOS read of it, or why it was not used.

- It needs EOS 1.14 or later. With an older EOS, or a file it cannot use, the text is loaded alone, as before.
- **PDF, HTML and Markdown**, up to 11 MB and 2,000 passages for each document. Word and Excel files are not read: export them to PDF.
- What EOS cannot read with certainty is marked as not readable and never used to confirm a sentence.
- **Scans can still be misread.** On 44 scanned pages of public documents, the wrong numbers taken as certain were 0 in about 2,150 at 200 dpi, 3 in about 2,120 at 150 dpi and 11 in about 1,810 at 110 dpi. Between 5% and 19% of the numbers were not read. Below 140 dpi EOS says that the scan is coarse. In a scanned table without lines, rows can be misaligned.
- A scanned page takes 3 to 15 seconds, depending on the machine. After 4 minutes the remaining pages are left unread, and EOS says how many.

## Limits

- EOS can be wrong. Keep a person in charge of decisions that matter.
- If EOS does not answer within 100 seconds, the result is `NOT_VERIFIED`, never "verified", and the workflow goes on: use the outputs, not the errors of n8n.
- Load your documents with *Load Documents*, whole. EOS reads accepted sentences again on the whole document; EOS 1.11.0 can stop a true sentence when its document was never loaded (corrected in 1.11.1).
- At most 64 passages for each check.
- A search that finds nothing stops an n8n workflow. Turn on *Always Output Data* in the settings of the search node, as in the example.
- The answer appears after the check, not word by word.

Differences from the Dify plugin: [PARITY.md](PARITY.md). What was tested: [TESTS.md](TESTS.md).

## Licence

Licence: **Apache 2.0**, see [LICENSE](LICENSE). It covers this integration only: the Geodesia EOS service it connects to is a commercial product, see [www.geodesia.ai](https://www.geodesia.ai).
