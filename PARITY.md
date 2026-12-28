# Compared with the Dify plugin

| Dify | n8n | What differs, and why |
|---|---|---|
| Check the context | Check the Context | No field for the system prompt: the shared client does not have it |
| Clean the context | Check the Context | Same operation as the check: `documents` are already clean |
| Verify the answer | Verify the Answer | Three outputs instead of fields to test. A connected model can rewrite once |
| Correct the prompt | Correct the Prompt | `[[CONTEXT]]` as well as `{{CONTEXT}}`, which n8n would read as an expression |
| Memory and receipts | Memory and Receipts | Same choices |
| EOS status | EOS Status | Same |
| Graph built by itself from Dify Knowledge | Load Documents | n8n has no knowledge base of its own: loading is a step of a workflow |
| Tables and scans read from the original file | **Original File in Input Field** | One document at a time |
| Six tools in a list | Two groups, *Answer Check* and *EOS Service* | n8n allows at most five operations without groups |
| Labels | Same words, with capitals | Rule of the n8n linter. In the list of actions they are as in Dify |
| EOS – Epistemic Operating System, Think deeper, Online check | Same | |
| Online check forbidden or always on for everyone | Same, in the credential | |
| Evaluate as of, EOS application name, Round | Same, under *Options* | |
| Documents and More documents | One field | Join the lists in the expression: `{{ [...a, ...b] }}` |
| Show the report | Same, under *Options* | |
| Report, marks and colours of the outcomes | Same text, identical character by character | Without the buttons and the highlighted draft |
| Button in the chat to switch EOS on and off | Missing | The n8n chat has no place for buttons. The switch accepts an expression, for example a field sent by your chat page |
| Panel, graph, memory, lab and dashboard pages | Missing | An n8n node cannot add pages |
| Messages in Italian | Missing | n8n verifies only nodes in English |
| Connection to EOS given up after 8 seconds | Only the time limit of 100 seconds | The HTTP helper of n8n has one time limit. An address that refuses the connection is reported at once |
| — | Tool of the AI Agent | Only in n8n |
