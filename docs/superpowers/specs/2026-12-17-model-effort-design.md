# Model, effort and context in Io's sessions

Date: 2026-12-17 · Status: approved in conversation, awaiting spec review

## Why

Work sessions use most of the plan's session limit. Measured over 14 work-session transcripts (1,064 model calls):

- Cost is calls × context size. One session ran 204 calls at an average of about 186k tokens, re-reading 38M
  tokens. Sessions reached 355k tokens and never compacted.
- Sessions span several issues; a batch sends every finding into one conversation.
- Resuming after the prompt cache expired (about an hour) re-caches the whole conversation: 295k tokens after a
  five-day gap, 238k after a restart.
- A call starts at 40–55k tokens. About 10k of that is user-scope plugins, skills and MCP tools.
- Every work-session turn runs on Opus at medium effort, from "what's the status?" to a redesign.
- PR analysis already scales with the task, but its "8 files or fewer" rule sends most PRs to Opus: verify costs
  $0.50–2.00 on Opus against $0.14–0.36 on Sonnet (SDK estimates), and one analysis moves the meter 3–12%.

Tool output is not the problem: Bash results average about 460 tokens, and images cost 1–3k each.

## Goals

- Each session runs on a fitting model and effort. In work sessions Claude decides through its instructions, and
  the user can step in.
- Context stays small: one issue per session, compaction and fresh starts are one click away, and resuming a
  large cold session is a choice rather than an accident.

Not in scope: trimming user-scope plugins (about 6% of tokens, needs a per-plugin switch) and changes to other
repositories' instruction files.

## Policy

| Operation | Model / effort | Chosen by |
|---|---|---|
| Work session | Sonnet, effort Auto (starts at high) | Claude via `set_effort`; user via the chip |
| `io-explore` subagent | Sonnet medium | fixed |
| `io-checks` subagent | Sonnet medium | fixed |
| `io-light` subagent | Haiku low | fixed; Claude uses it for light writing |
| Intent | Sonnet low | unchanged |
| Verify / Flow, documentation only | Sonnet low | `chooseExplainModel` |
| Verify / Flow, normal | Sonnet high, no file-count rule | `chooseExplainModel` |
| Verify / Flow, large | Opus medium above a size set by the evaluation; Opus high for the largest | `chooseExplainModel` |
| Comments | Sonnet low | unchanged |
| Rewrite | Haiku low | unchanged |
| Self-edit | Sonnet high | Settings, and the chip in the sidebar |

Haiku is never a whole-session model, but Claude may hand it light tasks through `io-light`. Every model is still
selectable in Settings. Ids come from `MODEL_IDS`, never the CLI's aliases.

## Work sessions

### Instructions

Appended to the existing work-session instructions in `src/work/session.ts`. Every token is paid on every call,
so the text stays this short:

```
How to spend effort
Match the work to the request; most turns are small, so keep them small.
- Questions, status and quick replies: answer from what you already know or one or two
  lookups. Lead with the answer in a few sentences; don't recap what you did.
- Finding things across the repository: use the io-explore agent and keep its
  conclusion, not file contents. Read a file yourself when you are about to change it
  or its exact lines matter.
- Builds, tests and linters: use the io-checks agent. Run the checks for what you
  changed before the full suite.
- Light writing that needs none of this conversation, such as a document draft or a
  summary of given text: use the io-light agent.
- Writing code: do it yourself, as the smallest change that does the job.
- Effort: call set_effort to raise it when the work needs careful reasoning (a design
  choice, a subtle bug, a change across many files) and lower it when you are back to
  routine steps, with a one-line reason. If the user has pinned it, keep that level.
- Once your first analysis or plan is done, reconsider the model: Sonnet suits most
  work; if the rest needs Opus, say so in one line before continuing.
- When the user moves to an unrelated issue, suggest a fresh session with a handoff.

Push and open pull requests only when the user asks in this conversation.
```

The existing sentence "the user pushes from Io after reviewing your commits" is removed.

### Subagents

Passed as `agents` to `query()`:

| Agent | Model / effort | Tools | Returns |
|---|---|---|---|
| `io-explore` | Sonnet medium | Read, Grep, Glob, read-only Bash | Its conclusion with `file:line` references, at most about 300 words |
| `io-checks` | Sonnet medium, `omitClaudeMd` | Bash, Read | "Pass", or each failure with file, line and the first relevant error lines, at most 40 lines |
| `io-light` | Haiku low | Read, Write, Edit | The file written, or the text asked for |

Neither `io-explore` nor `io-checks` edits files; both say so in their prompts and leave out edit tools.

### `set_effort`

An SDK MCP tool on an `io` server in the work session: `set_effort({ level: 'low' | 'medium' | 'high' | 'xhigh',
reason })`.

- When effort is Auto it applies the level with `applyFlagSettings({ effortLevel })`, records it on the session and
  emits an `effort` event. The event shows as a step in the transcript ("Claude raised effort to high: …") and
  updates the chip.
- When the user has pinned effort it changes nothing and answers "Effort is pinned to <level> by the user."
- `max` is only available to the user.

### Session record

`WorkSessionRecord` gains:

```ts
model: 'haiku' | 'sonnet' | 'opus';
effort: { level: Effort; pinned: boolean; reason: string | null };
handoffFrom: string | null; // the session this one was started from
```

Records without these fields read as the Settings default, unpinned. On resume `start()` uses the record's model
and level, so choices survive restarts and idle closes.

## Work toolbar

```
[Auto mode ▾]  [S5.5 ▮▮▮▯▯]  [◔ 212k ▾]   Working… [Stop]        feat/x · 2 ahead
```

### Model and effort chip

- **Display:** the short model name (`H5.5`, `S5.5`, `O5.5`), taken from `MODEL_IDS`.
- **Effort bars:** five bars coloured with tokens: cyan low, green medium, yellow high, orange xhigh, pink max.
  The bar count carries the level in grayscale. The tooltip and `aria-label` say it in words, e.g. "Sonnet 5.5,
  high effort, chosen by Claude".
- **Auto marker:** a small "A" when effort is on Auto.
- **Popover, opened on click:**
  - Model: Haiku · Sonnet · Opus. If the context is over 50k, it warns that a switch re-caches it ("Switching
    re-caches ~212k tokens").
  - Effort: Auto · low · medium · high · xhigh · max.
  - The reason line from the last `set_effort`.
- **What a choice does:** it is sticky for the session and applies live through `setModel()` and
  `applyFlagSettings()`. Choosing a level pins effort, and choosing Auto unpins it.

### Context pill

- **Size:** the main thread's context on its last call (input plus cache read plus cache write), shown as a ring
  that fills toward 200k. It is taken from the last assistant message's usage and carried on the `result` event.
- **Menu actions:**
  - **Compact conversation** sends `/compact` as a message.
  - **Fresh session with handoff** starts a new session; see Handoff.
  - **Fresh session** starts a new session in the same checkout with nothing carried over.

### Nudge above the composer

Shown when either is true:

- the session has been idle for more than 60 minutes and its context is over 100k, or
- its context is over 150k.

It offers the pill's three actions plus Continue, says which applies ("This conversation is 230k tokens and its
cache expired, so your next message re-reads all of it"), and dismissing it hides it until the next threshold.

### Handoff

- **Warm** (the last call was under 55 minutes ago): Io asks the session for a handoff of at most 200 words (goal,
  what is done, what is open, key files). The new session carries it in its instructions, so no call runs until the user writes.
- **Cold:** Io builds the handoff itself, at no model cost, from:
  - the record's title and PR
  - `git log` since the session started
  - uncommitted files
  - the last three user messages
- **The new session** keeps the same checkout, PR, mode, model and effort, and records `handoffFrom`. The old
  session stays in the list.

### Batches

"Start batch work" starts one session per finding. Each first message is built by Io from the PR, the branch,
the finding and its note, so it needs no model call. All the sessions are created at once and listed together,
but each sends its first message only when the user opens it, so findings never run in parallel unasked.

### Push

- The Push button and `pushBranch()`'s endpoint are removed.
- Work sessions get an `ask` permission rule for `Bash(git push*)` and `Bash(gh pr create*)`, so whatever the
  permission mode, the user approves each push in the conversation.
- The branch status text stays.
- `CLAUDE.md`'s Work sessions section is reworded to match: pushing and opening PRs happen only when the user asks
  in the conversation, and each needs the user's approval in a permission prompt.

## PR analysis

- **Model choice:** `chooseExplainModel` drops the file-count condition and uses the policy table above.
- **Evaluation before the thresholds change:**
  - Re-run verify with Sonnet high on 4–5 stored PRs that ran on Opus medium, using a throwaway script that does not
    save runs.
  - Compare verdicts claim by claim.
  - The thresholds move only if Sonnet's verdicts agree on nearly every claim and it misses no partial or missing
    verdict that Opus found. Otherwise the Opus line goes where the results put it.
  - The script and its output are not committed (they quote private code).
- **Prompts:** `VERIFY_SYSTEM` and `FLOW_SYSTEM` gain: "Read only what a verdict depends on; stop reading once every
  verdict is settled."

## Self-edit

- **Default:** `SELF_EDIT_MODEL` becomes Sonnet high. The checks gate and discard-on-failure are unchanged.
- **Chip:** the chat sidebar header shows the same chip, reading and writing the `selfEdit` override in Settings.

## Checks before building

1. Whether an `applyFlagSettings` effort change mid-session keeps the prompt cache. If it does not, `set_effort`
   still ships, but the instructions ask Claude to change effort only at the start of a new piece of work.
2. Whether SDK-defined `agents` with their own model and effort run as defined inside a work session that loads
   user, project and local settings.

## Testing

- **Unit tests:**
  - `chooseExplainModel` thresholds
  - the record defaults for old sessions
  - `set_effort` when pinned and when on Auto
  - context-size extraction from usage
  - the nudge conditions
  - the cold handoff builder (from fixtures)
  - batch message building per finding
- **Manual run in the app:**
  - chip changes apply live and survive resume
  - Compact and both fresh-session paths
  - push asks for approval in Auto mode
  - the self-edit chip
