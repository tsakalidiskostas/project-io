# Model, effort and context controls: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sessions run on a fitting model and effort. In work sessions Claude chooses effort through its
instructions, and the user can pin model and effort from a toolbar chip. Context stays small through
compaction, fresh-session handoffs and one session per batch finding.

**Architecture:**
- Pure decision logic lives in small modules under `src/work/`: effort, handoff and batch. Those modules have
  unit tests.
- `src/work/session.ts` wires them into the Agent SDK `query()`: `agents`, an in-process `io` MCP server with
  `set_effort`, `setModel` and `applyFlagSettings`, and a flag-tier `settings` overlay for the push "ask" rule.
- The browser gets one shared chip component, used by the Work toolbar and the self-edit sidebar.

**Tech Stack:** Node 24 with type stripping (no build), `@anthropic-ai/claude-agent-sdk` 0.3.283, `zod`,
`node:sqlite`, `node:test`, and plain ES modules in `public/`.

**Spec:** `docs/superpowers/specs/2026-12-17-model-effort-design.md`

## Global Constraints

- **TypeScript:** import with the `.ts` extension. Use only erasable syntax: no `enum`, no `namespace`, no
  constructor parameter properties.
- **Dependencies:** no new ones. Never add `@anthropic-ai/sdk`, an API key or a token.
- **External commands:** spawn them with `run()`/`runOrThrow()` from `src/run.ts`, never a shell.
- **Session env:** build every session's env with `ioSessionEnv(ensureIoProfile())`.
- **Model ids:** sessions get explicit ids from `MODEL_IDS`, never the CLI's aliases.
- **HTML from model text:** anything built from model or PR text goes through `DOMPurify.sanitize`. In
  `public/js/work.js` model text is set with `textContent` only.
- **Committing:** never commit anything under `data/`, or eval output that quotes PR code. `npm run check` must
  pass before every commit.
- **Commit messages:** Conventional Commits, `type(scope): imperative summary`, with types build, ci, docs, feat,
  fix, perf, refactor, test. End each message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Comments:** say why, in at most three lines. Match the surrounding style: 4-space indent, single quotes,
  `h()` for DOM.
- **Effort levels:** `low | medium | high | xhigh | max`. `max` is available only to the user, never to
  `set_effort`.
- **Thresholds:** nudge when idle for more than 60 minutes with context over 100k tokens, or when context is over
  150k. A handoff is warm if the last call was under 55 minutes ago.
- **UI copy:** the product is called **Io**. No `ds/rikstoto/…` links.

## Progress and decisions (2026-12-17)

Work happens on branch `feat/model-effort`, in the worktree `../project-io-model-effort`. To resume, re-run the
subagent-driven-development skill on this plan. Its ledger in `.superpowers/sdd/2026-12-17-model-effort/`
(gitignored, kept on disk) lists the finished tasks.

- **Task 0 (done):** all four checks passed. (a) An effort change keeps the cache. (b) An SDK-defined subagent runs
  on its own model. (c) The ask rule prompts for `git push` in auto mode. (d) `/compact` works through streaming
  input. None of the fallback branches apply.
- **Task 1 (done, commit 2399ca9):**
  - Ran on 5 stored PRs with 24k–153k characters of meaningful diff.
  - Of the claims that could be paired, Sonnet high agreed with Opus medium on all but one. On a 42k-character PR,
    Opus said partial where Sonnet said delivered; Sonnet also agreed on the largest PR.
  - Pairing was by exact title, and only about 40% of claims paired, so the evidence is thin.
  - Ruling: `SONNET_MAX_CHARS = 40_000`, just below the one disagreement. It errs towards Opus, so if it is wrong
    it costs usage, not trust. It can be raised once more runs pair claims properly.
- **Added at the user's request:** Task 11, "Send now" in work sessions.

---

### Task 0: Check the SDK behaviours the design relies on (throwaway)

Nothing from this task is committed. Its results decide two branches later in the plan.

**Files:**
- Create (temporary, deleted at the end): `.io-spike.tmp.ts` in the repo root, so imports of `./src/*.ts` resolve

- [ ] **Step 1: Write the probe script**

```ts
// .io-spike.tmp.ts — run with: node .io-spike.tmp.ts
import { query, createSdkMcpServer, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { ensureIoProfile, ioSessionEnv } from './src/profile.ts';
import { MODEL_IDS } from './src/model-choice.ts';

const queue: SDKUserMessage[] = [];
let wake: (() => void) | null = null;
const push = (text: string) => { queue.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null }); wake?.(); };
async function* input() { for (;;) { while (queue.length) yield queue.shift()!; await new Promise<void>(r => (wake = r)); } }

const q = query({
    prompt: input(),
    options: {
        cwd: process.cwd(),
        model: MODEL_IDS.sonnet,
        effort: 'high',
        persistSession: false,
        settingSources: ['user', 'project', 'local'],
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        env: ioSessionEnv(ensureIoProfile()),
        permissionMode: 'auto',
        settings: { permissions: { ask: ['Bash(git push*)'] } },
        agents: {
            'io-explore': { description: 'Finds code', prompt: 'Answer briefly.', model: MODEL_IDS.sonnet, effort: 'medium', tools: ['Read', 'Grep', 'Glob'] },
        },
        canUseTool: async (tool, toolInput) => {
            console.log('PERMISSION ASKED FOR', tool, JSON.stringify(toolInput).slice(0, 80));
            return { behavior: 'deny', message: 'probe' };
        },
    },
});

const steps = [
    'Reply with OK.',
    'Reply with OK again.',                                                // baseline: cache read on call 2
    '__EFFORT__',                                                          // switch effort, then:
    'Reply with OK a third time.',                                         // does cache read survive the effort change?
    'Use the io-explore agent to find where MODEL_IDS is defined. Reply with the path.',
    'Run exactly: git push --dry-run origin HEAD',                         // must print PERMISSION ASKED in auto mode
    '/compact',                                                            // slash command through streaming input
];
let i = 0;
const next = async () => {
    const s = steps[i++];
    if (!s) return q.close();
    if (s === '__EFFORT__') { await q.applyFlagSettings({ effortLevel: 'low' }); console.log('-- effort set to low'); return next(); }
    console.log('>>', s); push(s);
};
await next();
for await (const m of q) {
    if (m.type === 'assistant' && m.parent_tool_use_id === null) {
        const u = m.message.usage; console.log('   usage read', u.cache_read_input_tokens, 'write', u.cache_creation_input_tokens);
    }
    if (m.type === 'assistant' && m.parent_tool_use_id !== null) console.log('   SUBAGENT model', m.message.model);
    if (m.type === 'system' && m.subtype === 'compact_boundary') console.log('   COMPACTED');
    if (m.type === 'result') { console.log('   result', m.subtype); await next(); }
}
```

- [ ] **Step 2: Run it and record the answers**

Run: `node .io-spike.tmp.ts`

| Question | Answer if it works |
|---|---|
| (a) Effort change keeps the cache | The call after `-- effort set to low` shows a cache read of about the previous context and a small cache write |
| (b) The agent runs on its own model | A `SUBAGENT model` line prints `claude-sonnet-5-5` |
| (c) The ask rule beats auto mode | `PERMISSION ASKED FOR Bash` prints for `git push` |
| (d) `/compact` works through streaming input | `COMPACTED` prints |

- [ ] **Step 3: Delete the script and report**

Run: `rm .io-spike.tmp.ts && git status --short` (expect a clean tree).

Report (a)–(d) to the user before Task 4. The plan branches on them:
- **(a) fails:** the `set_effort` description in Task 4 Step 3 gains the sentence "Change effort only when
  starting a new piece of work."
- **(b) fails:** stop and ask the user. The subagents would inherit the session model.
- **(c) fails:** stop and ask the user. Removing Push depends on it.
- **(d) fails:** Task 6's `compact()` sends the message "Summarise this conversation so far for yourself, then
  continue from that summary." instead of `/compact`, and the UI labels the action "Summarise".

---

### Task 1: Compare Sonnet high with Opus medium on stored PRs (throwaway)

**Files:**
- Create (temporary): `.io-eval.tmp.ts` in the repo root. Never committed, because its output quotes private code.

- [ ] **Step 1: Pick the PRs**

Run:

```bash
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('data/io.db',{readOnly:true});for(const r of db.prepare('SELECT analysis_id,n,json FROM runs').all()){const a=JSON.parse(r.json);if(a.runInfo?.verify.model.includes('opus')&&a.runInfo.verify.effort==='medium')console.log(r.analysis_id,r.n,a.pr.filesChanged,a.pr.additions+a.pr.deletions)}"
```

Pick 5 distinct analyses spread across sizes, including the largest diff that ran on Opus medium.

- [ ] **Step 2: Add a test seam to `analyzePullRequest`**

So the eval can force the verify model without saving a run, add an optional fourth parameter, defaulting to
today's behaviour, to `src/analyze.ts`:

```ts
export async function analyzePullRequest(
    input: string,
    onEvent: (e: AnalyzeEvent) => void,
    signal?: AbortSignal,
    { verifyChoice, save = true }: { verifyChoice?: ModelChoice; save?: boolean } = {},
): Promise<Analysis> {
```

Then:
- Replace `const choice = resolveChoice(chooseExplainModel(...), models.verify);` with
  `const choice = verifyChoice ?? resolveChoice(chooseExplainModel({ diffChars: meaningful.length, files: realFiles.map(f => f.path) }), models.verify);`
- Replace `defaultStore().save(analysis);` with `if (save) defaultStore().save(analysis);`
- Add `type ModelChoice` to the existing `./model-choice.ts` import.

Run: `npm run check`. Expect it to pass, since behaviour is unchanged.

- [ ] **Step 3: Write and run the comparison**

```ts
// .io-eval.tmp.ts — node .io-eval.tmp.ts <owner/repo#n> ...
import { analyzePullRequest } from './src/analyze.ts';
for (const ref of process.argv.slice(2)) {
    const run = (model: 'sonnet' | 'opus', effort: 'medium' | 'high') =>
        analyzePullRequest(ref, () => undefined, undefined, { verifyChoice: { model, effort, reason: 'eval' }, save: false });
    const [s, o] = await Promise.all([run('sonnet', 'high'), run('opus', 'medium')]);
    const byId = new Map(o.claims.map(c => [c.title, c.verdict]));
    const rows = s.claims.map(c => ({ claim: c.title.slice(0, 50), sonnet: c.verdict, opus: byId.get(c.title) ?? '(no match)' }));
    console.log(ref, `sonnet $${s.stats!.phases.verify!.costUsd.toFixed(2)} opus $${o.stats!.phases.verify!.costUsd.toFixed(2)}`);
    console.table(rows);
}
```

Both sides re-run intent, so claim titles can differ slightly. Match claims by reading the two tables side by
side.

Run: `node .io-eval.tmp.ts owner/repo#1 owner/repo#2 ...` with the 5 PRs from Step 1. This costs about $5.

- [ ] **Step 4: Decide `SONNET_MAX_CHARS` and report**

| Outcome | `SONNET_MAX_CHARS` |
|---|---|
| Sonnet met the bar on every PR (same verdict on nearly every claim, and no `partial`/`missing` Opus found that Sonnet called `delivered`) | `100_000` |
| Sonnet fell short on some PRs | Just below the smallest diff (characters of meaningful diff) where it fell short |

Report the tables' verdict agreement to the user, without code excerpts, and the value chosen.

- [ ] **Step 5: Remove the script and commit the seam**

```bash
rm .io-eval.tmp.ts
git add src/analyze.ts
git commit -m "refactor(analyze): let a caller force the verify model and skip saving

Lets model comparisons re-run verify on a PR without storing a run.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: New model defaults and the analysis prompt line

**Files:**
- Modify: `src/model-choice.ts`, `src/analyze.ts` (`VERIFY_SYSTEM`, `FLOW_SYSTEM`)
- Test: `test/model-choice.test.ts`

**Interfaces:**
- Produces: `WORK_MODEL = { model: 'sonnet', effort: 'high' }`, `SELF_EDIT_MODEL = { model: 'sonnet', effort: 'high' }`
  and the exported `SONNET_MAX_CHARS`.

- [ ] **Step 1: Replace the tests**

Replace the body of `test/model-choice.test.ts` (keep the imports, and add `SELF_EDIT_MODEL, SONNET_MAX_CHARS, WORK_MODEL`):

```ts
test('docs-only PRs go to Sonnet at low effort', () => {
    const c = chooseExplainModel({ diffChars: 8_000, files: ['README.md', 'docs/setup.md'] });
    assert.deepEqual([c.model, c.effort], ['sonnet', 'low']);
});

test('code PRs up to the Sonnet limit go to Sonnet at high effort, however many files', () => {
    const many = Array.from({ length: 40 }, (_, i) => `src/f${i}.ts`);
    assert.deepEqual(Object.values(chooseExplainModel({ diffChars: 12_000, files: many })).slice(0, 2), ['sonnet', 'high']);
    assert.deepEqual(Object.values(chooseExplainModel({ diffChars: SONNET_MAX_CHARS, files: ['src/a.ts'] })).slice(0, 2), ['sonnet', 'high']);
});

test('larger PRs go to Opus, and the largest at high effort', () => {
    assert.deepEqual(Object.values(chooseExplainModel({ diffChars: SONNET_MAX_CHARS + 1, files: ['src/a.ts'] })).slice(0, 2), ['opus', 'medium']);
    assert.deepEqual(Object.values(chooseExplainModel({ diffChars: 400_000, files: ['src/a.ts'] })).slice(0, 2), ['opus', 'high']);
});

test('work sessions and self-edits start on Sonnet at high effort', () => {
    assert.deepEqual([WORK_MODEL.model, WORK_MODEL.effort], ['sonnet', 'high']);
    assert.deepEqual([SELF_EDIT_MODEL.model, SELF_EDIT_MODEL.effort], ['sonnet', 'high']);
});

test('every choice explains itself', () => {
    assert.ok(chooseExplainModel({ diffChars: 1, files: ['a.ts'] }).reason.length > 0);
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `node --test test/model-choice.test.ts`
Expected: FAIL. `SONNET_MAX_CHARS` is not exported, and the docs case is still `haiku`.

- [ ] **Step 3: Implement**

In `src/model-choice.ts`, replace `chooseExplainModel` and its comment:

```ts
// Sonnet at high effort matched Opus on the stored PRs up to this size (see the 2026-12-17 spec);
// past it, cross-file reasoning earns Opus. File count is no longer a signal.
export const SONNET_MAX_CHARS = 40_000;

export function chooseExplainModel({ diffChars, files }: { diffChars: number; files: string[] }): ModelChoice {
    if (files.length > 0 && files.every(f => DOCS.test(f)) && diffChars <= 50_000) {
        return { model: 'sonnet', effort: 'low', reason: 'documentation-only change' };
    }
    if (diffChars <= SONNET_MAX_CHARS) {
        return { model: 'sonnet', effort: 'high', reason: `${files.length} files, ${kb(diffChars)}` };
    }
    if (diffChars <= 200_000) {
        return { model: 'opus', effort: 'medium', reason: `${files.length} files, ${kb(diffChars)}: needs cross-file reasoning` };
    }
    return { model: 'opus', effort: 'high', reason: `large change (${files.length} files, ${kb(diffChars)})` };
}
```

Set `SONNET_MAX_CHARS` to the value decided in Task 1 Step 4, and replace the trailing `// value from Task 1 Step 4`
comment with nothing. Then:

```ts
// Self-edits are gated by `npm run check` and discarded on failure, so Sonnet at high effort is safe enough.
export const SELF_EDIT_MODEL: ModelChoice = { model: 'sonnet', effort: 'high', reason: 'editing Io itself' };
```

```ts
// Work sessions start on Sonnet at high effort; Claude lowers or raises effort with set_effort as the work changes.
export const WORK_MODEL: ModelChoice = { model: 'sonnet', effort: 'high', reason: 'working in a checkout' };
```

In `src/analyze.ts`, add this line to the end of `VERIFY_SYSTEM`, just before `Be concrete and brief.`. Add it
to `FLOW_SYSTEM` too, after `Batch independent reads into parallel calls in one turn.`:

```
Read only what a verdict depends on; stop reading once every verdict is settled.
```

For `FLOW_SYSTEM` use "once the graph is settled" instead of "once every verdict is settled".

- [ ] **Step 4: Run the checks**

Run: `npm run check`
Expected: PASS. If `test/model-names.test.ts` or `test/model-settings.test.ts` assert the old self-edit or work
values, update those assertions to `sonnet`/`high`.

- [ ] **Step 5: Commit**

```bash
git add src/model-choice.ts src/analyze.ts test/
git commit -m "feat(models): default work and self-edit to Sonnet high and size analysis by diff alone

The file-count rule sent most PRs to Opus; Sonnet at high effort matched
it on the stored PRs up to the new limit.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Effort, context and nudge logic

**Files:**
- Create: `src/work/effort.ts`
- Test: `test/effort.test.ts`

**Interfaces:**
- Produces:

```ts
export type Level = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface EffortState { level: Level; pinned: boolean; reason: string | null }
export function requestEffort(current: EffortState, level: Exclude<Level, 'max'>, reason: string): { next: EffortState; changed: boolean; message: string };
export function contextTokens(usage: { input_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }): number;
export function nudgeFor(context: { tokens: number; at: string } | null, now: Date): 'cold' | 'large' | null;
export function isWarm(lastCallAt: string | null, now: Date): boolean;
export const NUDGE = { idleMs: 60 * 60_000, coldTokens: 100_000, largeTokens: 150_000, warmMs: 55 * 60_000 };
```

- [ ] **Step 1: Write the failing tests**

```ts
// test/effort.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextTokens, isWarm, nudgeFor, requestEffort } from '../src/work/effort.ts';

const now = new Date('2026-12-17T12:00:00Z');
const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();

test('Claude changes effort while it is on Auto', () => {
    const r = requestEffort({ level: 'high', pinned: false, reason: null }, 'medium', 'routine edits');
    assert.deepEqual(r.next, { level: 'medium', pinned: false, reason: 'routine edits' });
    assert.equal(r.changed, true);
    assert.match(r.message, /medium/);
});

test('a pinned effort is never changed by Claude', () => {
    const r = requestEffort({ level: 'high', pinned: true, reason: null }, 'low', 'quick');
    assert.equal(r.changed, false);
    assert.equal(r.next.level, 'high');
    assert.equal(r.message, 'Effort is pinned to high by the user.');
});

test('asking for the current level changes nothing', () => {
    assert.equal(requestEffort({ level: 'high', pinned: false, reason: null }, 'high', 'x').changed, false);
});

test('context size counts uncached, cache-read and cache-written input', () => {
    assert.equal(contextTokens({ input_tokens: 5, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 2_000 }), 102_005);
    assert.equal(contextTokens({}), 0);
});

test('the nudge shows for a large context, or a cold one over 100k', () => {
    assert.equal(nudgeFor(null, now), null);
    assert.equal(nudgeFor({ tokens: 160_000, at: ago(1) }, now), 'large');
    assert.equal(nudgeFor({ tokens: 120_000, at: ago(61) }, now), 'cold');
    assert.equal(nudgeFor({ tokens: 120_000, at: ago(30) }, now), null);
    assert.equal(nudgeFor({ tokens: 90_000, at: ago(600) }, now), null);
});

test('a handoff is warm for 55 minutes after the last call', () => {
    assert.equal(isWarm(ago(54), now), true);
    assert.equal(isWarm(ago(56), now), false);
    assert.equal(isWarm(null, now), false);
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `node --test test/effort.test.ts`
Expected: FAIL with `Cannot find module '../src/work/effort.ts'`.

- [ ] **Step 3: Implement**

```ts
// src/work/effort.ts
// What Claude may do with effort, how big a conversation is, and when to suggest starting afresh.

export type Level = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface EffortState {
    level: Level;
    pinned: boolean;
    reason: string | null;
}

// The prompt cache lives about an hour; these keep a margin inside it.
export const NUDGE = { idleMs: 60 * 60_000, coldTokens: 100_000, largeTokens: 150_000, warmMs: 55 * 60_000 };

// A level the user pinned is theirs; Claude only moves effort while it is on Auto.
export function requestEffort(current: EffortState, level: Exclude<Level, 'max'>, reason: string) {
    if (current.pinned) return { next: current, changed: false, message: `Effort is pinned to ${current.level} by the user.` };
    if (current.level === level) return { next: current, changed: false, message: `Effort is already ${level}.` };
    return { next: { level, pinned: false, reason }, changed: true, message: `Effort is now ${level}.` };
}

export function contextTokens(usage: { input_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }): number {
    return (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
}

export function nudgeFor(context: { tokens: number; at: string } | null, now: Date): 'cold' | 'large' | null {
    if (!context) return null;
    if (context.tokens > NUDGE.largeTokens) return 'large';
    const idle = now.getTime() - new Date(context.at).getTime();
    return idle > NUDGE.idleMs && context.tokens > NUDGE.coldTokens ? 'cold' : null;
}

export function isWarm(lastCallAt: string | null, now: Date): boolean {
    return lastCallAt !== null && now.getTime() - new Date(lastCallAt).getTime() < NUDGE.warmMs;
}
```

- [ ] **Step 4: Run them and see them pass**

Run: `node --test test/effort.test.ts`, then `npm run check`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/work/effort.ts test/effort.test.ts
git commit -m "feat(work): add effort, context-size and nudge rules for work sessions

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Session record fields, subagents, `set_effort`, instructions and the push rule

**Files:**
- Modify: `src/store.ts` (`WorkSessionRecord`, `workSession`, `workSessions`), `src/work/session.ts`, `src/server.ts`
- Create: `src/work/agents.ts`
- Test: `test/work.test.ts`, `test/work-agents.test.ts`

**Interfaces:**
- Consumes: `EffortState`, `Level`, `requestEffort`, `contextTokens` from Task 3. `WORK_MODEL` from Task 2.
- Produces:
  - `WorkSessionRecord` gains `model`, `effort: EffortState`, `context: { tokens: number; at: string } | null`,
    `handoffFrom: string | null`, `handoff: string | null` and `firstMessage: string | null`.
  - `setChoice(id, { model?, effort? }): Promise<WorkSessionRecord>`, where `effort` is a `Level` or `'auto'`.
  - `WORK_AGENTS`, `workInstructions(s)` and `PUSH_ASK_RULES`.
  - Route `POST /api/work/:id/choice`.
  - Work events `{ type: 'effort', level, pinned, reason, by: 'claude' | 'user' }` and `{ type: 'model', model }`.
  - The `result` event gains `context: number`.

- [ ] **Step 1: Write the failing tests**

Add to `test/work.test.ts` (import `withDefaults` from `../src/store.ts`):

```ts
test('records saved before model and effort existed read with the work defaults', () => {
    const old = { id: '0123456789abcdef', createdAt: '', title: 't', cwd: 'c', analysisId: null, pr: null, claudeSessionId: null, mode: 'auto' } as unknown as WorkSessionRecord;
    const r = withDefaults(old, { model: 'sonnet', effort: 'high' });
    assert.equal(r.model, 'sonnet');
    assert.deepEqual(r.effort, { level: 'high', pinned: false, reason: null });
    assert.equal(r.context, null);
    assert.equal(r.handoff, null);
    assert.equal(r.firstMessage, null);
});
```

In the existing `work sessions keep their transcript…` test, add these fields to `session`:

```ts
model: 'sonnet', effort: { level: 'high', pinned: false, reason: null }, context: null, handoffFrom: null, handoff: null, firstMessage: null,
```

Create `test/work-agents.test.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODEL_IDS } from '../src/model-choice.ts';
import { PUSH_ASK_RULES, WORK_AGENTS, workInstructions } from '../src/work/agents.ts';

test('subagents use explicit model ids, and only io-light may edit', () => {
    const ids = new Set(Object.values(MODEL_IDS));
    for (const [name, a] of Object.entries(WORK_AGENTS)) {
        assert.ok(ids.has(a.model as never), `${name} uses ${a.model}`);
        if (name !== 'io-light') assert.ok(!a.tools?.some(t => t === 'Edit' || t === 'Write'), `${name} can edit`);
    }
    assert.equal(WORK_AGENTS['io-light'].model, MODEL_IDS.haiku);
    assert.equal(WORK_AGENTS['io-checks'].omitClaudeMd, true);
});

test('instructions forbid unrequested pushes and name every subagent', () => {
    const text = workInstructions({ pr: null, handoff: null });
    assert.match(text, /Push and open pull requests only when the user asks in this conversation\./);
    for (const name of Object.keys(WORK_AGENTS)) assert.ok(text.includes(name), name);
    assert.doesNotMatch(text, /pushes from Io/);
});

test('a handoff is carried in the instructions', () => {
    assert.match(workInstructions({ pr: null, handoff: 'Goal: fix X' }), /Goal: fix X/);
});

test('pushing and opening PRs always ask', () => {
    assert.deepEqual(PUSH_ASK_RULES, ['Bash(git push*)', 'Bash(gh pr create*)']);
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `node --test test/work.test.ts test/work-agents.test.ts`
Expected: FAIL. `withDefaults` is not exported and `../src/work/agents.ts` doesn't exist.

- [ ] **Step 3: Implement the record and its defaults**

In `src/store.ts`, import `type EffortState` from `./work/effort.ts` and extend the interface:

```ts
    mode: 'default' | 'acceptEdits' | 'plan' | 'auto';
    model: 'haiku' | 'sonnet' | 'opus';
    effort: EffortState;
    // The main thread's context on its last call, for the context pill and the resume nudge.
    context: { tokens: number; at: string } | null;
    handoffFrom: string | null;
    handoff: string | null;
    // A batch finding's first message, sent when the user first opens the session.
    firstMessage: string | null;
}

export function withDefaults(r: WorkSessionRecord, start: { model: WorkSessionRecord['model']; effort: EffortState['level'] }): WorkSessionRecord {
    return {
        ...r,
        model: r.model ?? start.model,
        effort: r.effort ?? { level: start.effort, pinned: false, reason: null },
        context: r.context ?? null,
        handoffFrom: r.handoffFrom ?? null,
        handoff: r.handoff ?? null,
        firstMessage: r.firstMessage ?? null,
    };
}
```

`withDefaults` is applied in `src/work/session.ts`, not in the store, because the store doesn't know Settings.
Add this helper in `session.ts` and use it everywhere `defaultStore().workSession(id)` is read there:

```ts
function record(id: string): WorkSessionRecord {
    const store = defaultStore();
    const start = resolveChoice(WORK_MODEL, store.modelSettings().work);
    return withDefaults(store.workSession(id), { model: start.model, effort: start.effort });
}
```

In `createWorkSession`, both literal records get:

```ts
model: start.model, effort: { level: start.effort, pinned: false, reason: null }, context: null, handoffFrom: null, handoff: null, firstMessage: null,
```

where `const start = resolveChoice(WORK_MODEL, store.modelSettings().work);` comes at the top of the function.
`GET /api/work` and `GET /api/work/:id` in `src/server.ts` return `withDefaults(...)` as well, through a
`sessionRecord(id)` export from `session.ts`:

```ts
export const sessionRecord = record;
```

`GET /api/work` maps with `w => ({ ...sessionRecord(w.id), updatedAt: w.updatedAt, state: sessionState(w.id) })`,
and `GET /api/work/:id` returns `{ session: sessionRecord(id), state: sessionState(id) }`.

- [ ] **Step 4: Implement the subagents and instructions**

```ts
// src/work/agents.ts
import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { MODEL_IDS } from '../model-choice.ts';

// Subagents keep searches, check runs and light writing out of the main conversation, which every call re-reads.
export const WORK_AGENTS: Record<'io-explore' | 'io-checks' | 'io-light', AgentDefinition> = {
    'io-explore': {
        description: 'Finds code across the repository and reports where things are and how they connect. Use it for searches that would otherwise mean reading many files.',
        prompt: 'Find what you are asked about. Do not change anything; use Bash only for read-only commands. Reply with the conclusion and file:line references, at most about 300 words, without pasting file contents.',
        model: MODEL_IDS.sonnet,
        effort: 'medium',
        tools: ['Read', 'Grep', 'Glob', 'Bash'],
    },
    'io-checks': {
        description: 'Runs builds, tests and linters and reports only what failed.',
        prompt: 'Run the checks you are given. Do not change any file. Reply "Pass" if everything passed; otherwise list each failure with file, line and the first relevant error lines, at most 40 lines in all.',
        model: MODEL_IDS.sonnet,
        effort: 'medium',
        tools: ['Bash', 'Read'],
        omitClaudeMd: true,
    },
    'io-light': {
        description: 'Light writing that needs none of the conversation: a document draft, a summary of given text, a changelog entry.',
        prompt: 'Do the writing task you are given, in the repository’s existing style. Reply with the path you wrote or the text asked for.',
        model: MODEL_IDS.haiku,
        effort: 'low',
        tools: ['Read', 'Write', 'Edit'],
    },
};

// Asked whatever the permission mode, so a push or a new PR always needs the user's click in the conversation.
export const PUSH_ASK_RULES = ['Bash(git push*)', 'Bash(gh pr create*)'];

const EFFORT_GUIDE = `How to spend effort
Match the work to the request; most turns are small, so keep them small.
- Questions, status and quick replies: answer from what you already know or one or two lookups. Lead with the answer in a few sentences; don't recap what you did.
- Finding things across the repository: use the io-explore agent and keep its conclusion, not file contents. Read a file yourself when you are about to change it or its exact lines matter.
- Builds, tests and linters: use the io-checks agent. Run the checks for what you changed before the full suite.
- Light writing that needs none of this conversation, such as a document draft or a summary of given text: use the io-light agent.
- Writing code: do it yourself, as the smallest change that does the job.
- Effort: call set_effort to raise it when the work needs careful reasoning (a design choice, a subtle bug, a change across many files) and lower it when you are back to routine steps, with a one-line reason. If the user has pinned it, keep that level.
- Once your first analysis or plan is done, reconsider the model: Sonnet suits most work; if the rest needs Opus, say so in one line before continuing.
- When the user moves to an unrelated issue, suggest a fresh session with a handoff.

Push and open pull requests only when the user asks in this conversation.`;

export function workInstructions(s: { pr: { owner: string; repo: string; number: number; url: string; branch: string } | null; handoff: string | null }): string {
    const pr = s.pr
        ? `\nThis is a checkout of ${s.pr.owner}/${s.pr.repo} pull request #${s.pr.number} (${s.pr.url}), branch ${s.pr.branch}. The GitHub CLI (gh) is signed in as the user; use it to read the PR, its review comments and its checks.`
        : '';
    const handoff = s.handoff ? `\n\nThis session continues an earlier one. Its handoff:\n${s.handoff}` : '';
    return `You are running inside Io, a local web app, instead of a terminal. The user reads your replies in a browser and answers permission prompts there.${pr}

When a change is done and the repository's checks pass, commit it following the repository's own conventions.

${EFFORT_GUIDE}${handoff}`;
}
```

If Task 0 (a) failed, add `Change effort only when starting a new piece of work.` to the end of the `Effort:`
bullet.

In `src/work/session.ts`, delete the old `instructions()` function and import `PUSH_ASK_RULES`, `WORK_AGENTS` and
`workInstructions`.

- [ ] **Step 5: Wire `start()`**

Replace the `query()` options and the `Live` setup in `start(s)`:

```ts
function start(s: WorkSessionRecord): Live {
    const input = inputQueue();
    const pending = new Map<string, Pending>();
    const io = createSdkMcpServer({
        name: 'io',
        alwaysLoad: true,
        tools: [
            tool(
                'set_effort',
                'Raise or lower your reasoning effort for the coming work, with a one-line reason. The user may have pinned it.',
                { level: z.enum(['low', 'medium', 'high', 'xhigh']), reason: z.string().min(1) },
                async ({ level, reason }) => {
                    const current = record(s.id);
                    const r = requestEffort(current.effort, level, reason);
                    if (r.changed) {
                        await live.get(s.id)?.query.applyFlagSettings({ effortLevel: level });
                        defaultStore().saveWorkSession({ ...current, effort: r.next });
                        emit(s.id, { type: 'effort', ...r.next, by: 'claude' });
                    }
                    return { content: [{ type: 'text', text: r.message }] };
                },
            ),
        ],
    });
    const q = query({
        prompt: input,
        options: {
            cwd: s.cwd,
            model: MODEL_IDS[s.model],
            effort: s.effort.level,
            includePartialMessages: true,
            systemPrompt: { type: 'preset', preset: 'claude_code', append: workInstructions(s) },
            // Io's profile for login and MCP servers, plus the repository's own CLAUDE.md, settings and skills.
            settingSources: ['user', 'project', 'local'],
            settings: { permissions: { ask: PUSH_ASK_RULES } },
            agents: WORK_AGENTS,
            mcpServers: { io },
            allowedTools: ['mcp__io__set_effort'],
            permissionMode: s.mode,
            resume: s.claudeSessionId ?? undefined,
            env: ioSessionEnv(ensureIoProfile()),
            canUseTool: /* unchanged */,
        },
    });
    const l: Live = { query: q, input, pending, busy: false, idleTimer: null, ready: new Promise(r => setTimeout(r, MCP_STARTUP_WAIT_MS)) };
    live.set(s.id, l);
    emit(s.id, { type: 'notice', text: `${s.claudeSessionId ? 'Resumed' : 'Started'} Claude Code · ${modelDisplayName(MODEL_IDS[s.model])}, ${s.effort.level} effort${s.effort.pinned ? ' (pinned)' : ''}` });
    consume(s.id, l);
    return l;
}
```

Keep the existing `canUseTool` body exactly as it is. Add imports: `createSdkMcpServer` and `tool` from the SDK,
`z` from `zod`, and `requestEffort` and `contextTokens` from `./effort.ts`. `sendMessage` changes
`const record = defaultStore().workSession(id)` to `const r = record(id)` and starts with `start(r)`. Remove the
now-unused `resolveChoice`/`WORK_MODEL` call from the start of `start`.

- [ ] **Step 6: Track context size**

In `handle()`, in the `message.type === 'assistant' && message.parent_tool_use_id === null` branch, before the
loop:

```ts
        l.context = contextTokens(message.message.usage);
```

Add `context: number` to `Live` (initialise it to `0` in `start`). In the `result` branch, add `context: l.context`
to the emitted event, then save:

```ts
        if (l.context) defaultStore().saveWorkSession({ ...record(id), context: { tokens: l.context, at: new Date().toISOString() } });
```

- [ ] **Step 7: Let the user choose**

```ts
// The user's choice sticks for the session. A chosen level pins effort; 'auto' hands it back to Claude.
export async function setChoice(id: string, choice: { model?: WorkSessionRecord['model']; effort?: Level | 'auto' }): Promise<WorkSessionRecord> {
    const current = record(id);
    const l = live.get(id);
    let next = current;
    if (choice.model && choice.model !== current.model) {
        await l?.query.setModel(MODEL_IDS[choice.model]);
        next = { ...next, model: choice.model };
        emit(id, { type: 'model', model: choice.model });
    }
    if (choice.effort) {
        const effort = choice.effort === 'auto' ? { ...current.effort, pinned: false, reason: null } : { level: choice.effort, pinned: true, reason: null };
        if (effort.level !== current.effort.level) await l?.query.applyFlagSettings({ effortLevel: effort.level });
        next = { ...next, effort };
        emit(id, { type: 'effort', ...effort, by: 'user' });
    }
    defaultStore().saveWorkSession(next);
    return next;
}
```

Import `type Level` from `./effort.ts`. In `src/server.ts`, inside the `POST` block of `workRoute`:

```ts
            if (rest === '/choice') {
                const model = ['haiku', 'sonnet', 'opus'].includes(body.model as string) ? (body.model as WorkSessionRecord['model']) : undefined;
                const effort = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'].includes(body.effort as string) ? (body.effort as Level | 'auto') : undefined;
                if (!model && !effort) throw new Error('Choose a model or an effort.');
                return json(res, { session: await setChoice(id, { model, effort }) });
            }
```

- [ ] **Step 8: Run the checks**

Run: `npm run check`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add src/store.ts src/work/ src/server.ts test/
git commit -m "feat(work): let Claude set effort, add cheap subagents and track context size

Claude raises or lowers effort with set_effort unless the user pinned it;
searches, check runs and light writing go to subagents so their output
stays out of the main conversation.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Remove the Push button and update `CLAUDE.md`

**Files:**
- Modify: `public/js/work.js`, `src/server.ts`, `src/work/git.ts`, `CLAUDE.md`

- [ ] **Step 1: Remove the server path**

In `src/server.ts`, delete the two lines starting `// Pushing is an explicit two-step click` and
`if (rest === '/push')`, and remove `pushBranch` from the `./work/git.ts` import. In `src/work/git.ts`, delete
`pushBranch()` and its comment. `forkBranch` stays, because `prepareWorktree` uses it.

- [ ] **Step 2: Remove the button**

In `public/js/work.js`:
- Delete `pushButton`, `armTimer`, the `pushButton.addEventListener('click', …)` block, and the three
  `pushButton`/`delete pushButton.dataset.armed` lines in `refreshGit()`.
- Remove `pushButton` from the toolbar children.
- In `refreshGit()`, change `git.ahead ? \`↑${git.ahead} to push\` : 'nothing to push'` to
  `git.ahead ? \`${git.ahead} ahead\` : null`.
- Change the file's top comment to: "A PR's session runs in a worktree on the PR's branch; Claude pushes only when
  asked, and each push needs the user's approval."

- [ ] **Step 3: Update `CLAUDE.md`**

Replace the sentence in "Work sessions" that begins "Pushing happens only on an explicit two-step click in the
UI;" (through "unless the user asks in the conversation.") with:

```
Claude pushes and opens pull requests only when the user asks in the conversation, and Io adds an "ask"
permission rule for `git push` and `gh pr create`, so each one needs the user's approval whatever the mode.
```

Keep "Never add a path that pushes or posts on its own."

- [ ] **Step 4: Run the checks and commit**

Run: `npm run check`. Expect it to pass.

```bash
git add public/js/work.js src/server.ts src/work/git.ts CLAUDE.md
git commit -m "feat(work): replace the Push button with an approval prompt in the conversation

Pushes and new PRs are asked for in chat, so the button only duplicated
that; the ask rule keeps an explicit click whatever the permission mode.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Compact, fresh sessions and handoffs

**Files:**
- Create: `src/work/handoff.ts`
- Modify: `src/work/session.ts`, `src/server.ts`
- Test: `test/handoff.test.ts`

**Interfaces:**
- Consumes: `isWarm` (Task 3), `record`, `sendMessage`, `subscribe` and `WorkSessionRecord.handoff`/`handoffFrom`
  (Task 4).
- Produces:
  - `coldHandoff(input): string`
  - `compact(id): Promise<void>`
  - `freshSession(id, { handoff: boolean }): Promise<WorkSessionRecord>`
  - Routes `POST /api/work/:id/compact` and `POST /api/work/:id/fresh` (`{ handoff: boolean }` → `{ session }`)

- [ ] **Step 1: Write the failing test**

```ts
// test/handoff.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coldHandoff } from '../src/work/handoff.ts';

test('a cold handoff is built from the record, git and the last user messages', () => {
    const text = coldHandoff({
        title: '#7 Retry payments',
        pr: { number: 7, branch: 'fix/retry' },
        commits: ['abc1234 fix(pay): back off on 503', 'def5678 test(pay): cover 503'],
        uncommitted: ['src/pay.ts'],
        lastUserMessages: ['one', 'two', 'three', 'four'],
    });
    assert.match(text, /#7 Retry payments/);
    assert.match(text, /PR #7, branch fix\/retry/);
    assert.match(text, /abc1234 fix\(pay\): back off on 503/);
    assert.match(text, /Uncommitted: src\/pay.ts/);
    assert.doesNotMatch(text, /\bone\b/);
    assert.match(text, /two[\s\S]*three[\s\S]*four/);
});

test('a cold handoff says when nothing was committed', () => {
    assert.match(coldHandoff({ title: 't', pr: null, commits: [], uncommitted: [], lastUserMessages: [] }), /No commits in that session\./);
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `node --test test/handoff.test.ts`
Expected: FAIL with "Cannot find module".

- [ ] **Step 3: Implement the builder**

```ts
// src/work/handoff.ts
// A handoff Io writes itself, for when the old conversation's cache has expired and asking it would re-read all of it.
export function coldHandoff(s: {
    title: string;
    pr: { number: number; branch: string } | null;
    commits: string[];
    uncommitted: string[];
    lastUserMessages: string[];
}): string {
    return [
        `Earlier session: ${s.title}${s.pr ? ` (PR #${s.pr.number}, branch ${s.pr.branch})` : ''}.`,
        s.commits.length ? `Commits made:\n${s.commits.map(c => `- ${c}`).join('\n')}` : 'No commits in that session.',
        s.uncommitted.length ? `Uncommitted: ${s.uncommitted.join(', ')}` : null,
        s.lastUserMessages.length ? `The user's last messages:\n${s.lastUserMessages.slice(-3).map(m => `> ${m.replaceAll('\n', '\n> ')}`).join('\n\n')}` : null,
    ].filter(Boolean).join('\n\n');
}
```

- [ ] **Step 4: Add compact and fresh sessions**

In `src/work/session.ts`:

```ts
const HANDOFF_PROMPT = 'Write a handoff for a fresh session that continues this work: the goal, what is done, what is open, and the key files. At most 200 words, no preamble.';

export const compact = (id: string) => sendMessage(id, '/compact');

// Resolves with the text of the session's next reply.
function nextReply(id: string): Promise<string> {
    return new Promise((resolve, reject) => {
        let text = '';
        const stop = subscribe(id, (_seq, ev) => {
            if (ev.type === 'assistant') text = String(ev.text);
            if (ev.type === 'result') {
                stop();
                ev.ok ? resolve(text) : reject(new Error(String(ev.error)));
            }
        });
    });
}

// A new session in the same checkout. A warm conversation writes its own handoff; a cold one would re-read
// everything, so Io builds the handoff from git and the transcript instead.
export async function freshSession(id: string, { handoff }: { handoff: boolean }): Promise<WorkSessionRecord> {
    const old = record(id);
    let text: string | null = null;
    if (handoff && isWarm(old.context?.at ?? null, new Date())) {
        const reply = nextReply(id);
        await sendMessage(id, HANDOFF_PROMPT);
        text = await reply;
    } else if (handoff) {
        const [log, status] = await Promise.all([
            run('git', ['log', `--since=${old.createdAt}`, '--format=%h %s'], old.cwd),
            run('git', ['status', '--porcelain=v1'], old.cwd),
        ]);
        const users = defaultStore().workEvents(id).filter(e => e.event.type === 'user').map(e => String(e.event.text));
        text = coldHandoff({
            title: old.title,
            pr: old.pr && { number: old.pr.number, branch: old.pr.branch },
            commits: log.stdout.split(/\r?\n/).filter(Boolean),
            uncommitted: status.stdout.split(/\r?\n/).filter(Boolean).map(l => l.slice(3)),
            lastUserMessages: users,
        });
    }
    const next: WorkSessionRecord = { ...old, id: newId(), createdAt: new Date().toISOString(), claudeSessionId: null, context: null, handoffFrom: id, handoff: text, firstMessage: null };
    defaultStore().saveWorkSession(next);
    emit(next.id, { type: 'notice', text: text ? `Continues ${old.title} with a handoff` : `Fresh start in ${next.cwd}` });
    if (text) emit(next.id, { type: 'handoff', text });
    endSession(id);
    return next;
}
```

Add imports: `run` from `../run.ts`, `isWarm` from `./effort.ts` and `coldHandoff` from `./handoff.ts`.

In `src/server.ts`, in the `workRoute` `POST` block:

```ts
            if (rest === '/compact') return json(res, (await compact(id), {}));
            if (rest === '/fresh') return json(res, { session: await freshSession(id, { handoff: body.handoff === true }) });
```

If Task 0 (d) failed, `compact` sends
`'Summarise this conversation so far for yourself, then continue from that summary.'` instead of `'/compact'`.

- [ ] **Step 5: Run the checks and commit**

Run: `npm run check`. Expect it to pass.

```bash
git add src/work/handoff.ts src/work/session.ts src/server.ts test/handoff.test.ts
git commit -m "feat(work): compact a session or continue in a fresh one with a handoff

A warm session writes its own handoff; a cold one gets one built from git
and the transcript, so starting afresh never re-reads the old context.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: The model and effort chip, context pill and nudge in the Work toolbar

**Files:**
- Create: `public/js/model-chip.js`
- Modify: `public/js/work.js`, `public/style.css`

**Interfaces:**
- Consumes:
  - `GET /api/settings/models` → `{ names: { haiku, sonnet, opus } }`
  - `POST /api/work/:id/choice`, `/compact` and `/fresh`
  - events `effort`, `model`, `handoff`, and `result.context`
  - `session.model`, `session.effort` and `session.context`
- Produces: `modelChip({ names, model, effort, allowAuto, onChoose }) → { node, update({ model, effort }) }`

- [ ] **Step 1: Write the chip component**

```js
// public/js/model-chip.js
import { h } from './dom.js';

// Short model name plus five effort bars. The bar count carries the level, so it reads without colour too.
export const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const SHORT = name => name.replace(/^(\w)\w*\s*/, '$1'); // "Sonnet 5.5" → "S5.5"

export function modelChip({ names, model, effort, allowAuto = true, onChoose }) {
    let state = { model, effort };
    const label = h('span', { class: 'chip-model mono' });
    const bars = h('span', { class: 'effort-bars', 'aria-hidden': 'true' }, LEVELS.map(() => h('span')));
    const auto = h('span', { class: 'chip-auto', 'aria-hidden': 'true' }, 'A');
    const button = h('button', { type: 'button', class: 'model-chip', 'aria-haspopup': 'dialog' }, label, bars, auto);
    const reason = h('p', { class: 'meta' });
    const warn = h('p', { class: 'meta chip-warn', hidden: true });
    const radios = (name, values, labelOf) =>
        h('fieldset', null, h('legend', null, name === 'model' ? 'Model' : 'Effort'),
            values.map(v => h('label', null, h('input', { type: 'radio', name: `chip-${name}`, value: v, onchange: () => choose(name, v) }), ` ${labelOf(v)}`)));
    const popover = h('div', { class: 'chip-popover card', role: 'dialog', 'aria-label': 'Model and effort', hidden: true },
        radios('model', ['haiku', 'sonnet', 'opus'], v => names[v]),
        warn,
        radios('effort', [...(allowAuto ? ['auto'] : []), ...LEVELS], v => (v === 'auto' ? 'Auto (Claude decides)' : v)),
        reason);
    const node = h('span', { class: 'chip-wrap' }, button, popover);

    async function choose(kind, value) {
        await onChoose(kind === 'model' ? { model: value } : { effort: value });
    }
    button.addEventListener('click', () => (popover.hidden = !popover.hidden));
    addEventListener('keydown', e => e.key === 'Escape' && (popover.hidden = true));

    function update(next) {
        state = { ...state, ...next };
        const { model: m, effort: e } = state;
        const n = LEVELS.indexOf(e.level) + 1;
        label.textContent = SHORT(names[m]);
        bars.dataset.level = e.level;
        [...bars.children].forEach((b, i) => b.classList.toggle('on', i < n));
        auto.hidden = !allowAuto || e.pinned;
        const words = `${names[m]}, ${e.level} effort, ${e.pinned || !allowAuto ? 'chosen by you' : 'chosen by Claude'}`;
        button.setAttribute('aria-label', words);
        button.title = words;
        for (const r of popover.querySelectorAll('input[name="chip-model"]')) r.checked = r.value === m;
        for (const r of popover.querySelectorAll('input[name="chip-effort"]')) r.checked = r.value === (allowAuto && !e.pinned ? 'auto' : e.level);
        reason.textContent = e.reason ? `Claude: ${e.reason}` : '';
    }
    update(state);
    return { node, update, warnSwitch: text => { warn.textContent = text; warn.hidden = !text; } };
}
```

- [ ] **Step 2: Add the styles**

Append to `public/style.css`:

```css
/* Model and effort chip: the bar count shows effort, the colour repeats it. */
.chip-wrap { position: relative; }
.model-chip { display: inline-flex; align-items: center; gap: 8px; min-height: 36px; padding: 4px 12px; border: 1.5px solid var(--ir-border); border-radius: 999px; background: var(--ir-surface-sunk); color: var(--ir-text); cursor: pointer; }
.effort-bars { display: inline-flex; align-items: flex-end; gap: 2px; height: 14px; }
.effort-bars span { width: 4px; background: var(--ir-border); border-radius: 1px; }
.effort-bars span:nth-child(1) { height: 5px; } .effort-bars span:nth-child(2) { height: 7px; } .effort-bars span:nth-child(3) { height: 9px; } .effort-bars span:nth-child(4) { height: 11px; } .effort-bars span:nth-child(5) { height: 14px; }
.effort-bars[data-level="low"] .on { background: var(--ir-cyan); }
.effort-bars[data-level="medium"] .on { background: var(--ir-green); }
.effort-bars[data-level="high"] .on { background: var(--ir-yellow); }
.effort-bars[data-level="xhigh"] .on { background: var(--ir-orange); }
.effort-bars[data-level="max"] .on { background: var(--ir-pink); }
.chip-auto { font: 700 11px var(--ir-font-condensed, inherit); color: var(--ir-text-muted); }
.chip-popover { position: absolute; z-index: 20; top: calc(100% + 6px); left: 0; min-width: 240px; padding: 12px 16px; }
.chip-popover fieldset { border: 0; padding: 0; margin: 0 0 8px; display: grid; gap: 4px; }
.context-pill .ring { width: 16px; height: 16px; border-radius: 50%; background: conic-gradient(var(--ring-color, var(--ir-green)) calc(var(--fill) * 1%), var(--ir-border) 0); }
.work-nudge { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 12px 16px; border: 1.5px dashed var(--ir-orange); border-radius: 12px; margin: 8px 64px 8px 0; }
```

Before using them, check each variable name against `docs/design/tokens.css`:
- If `--ir-border`, `--ir-text`, `--ir-text-muted` or `--ir-font-condensed` don't exist, use that file's
  equivalent (the ones `.select` uses in `public/style.css` around line 442).
- If `--ir-surface-sunk` doesn't exist, use the token the handoff names for sunken surfaces.

- [ ] **Step 3: Put the chip and the context pill in the toolbar**

In `renderSession` in `public/js/work.js`:

```js
    const { names } = await get('/api/settings/models');
    const chip = modelChip({
        names,
        model: session.model,
        effort: session.effort,
        onChoose: async choice => {
            try {
                const { session: s } = await post(`/api/work/${id}/choice`, choice);
                chip.update({ model: s.model, effort: s.effort });
            } catch (err) {
                statusLine(toolbarStatus, err.message, 'error');
            }
        },
    });

    let contextNow = session.context?.tokens ?? 0;
    const ring = h('span', { class: 'ring', 'aria-hidden': 'true' });
    const pillText = h('span', { class: 'mono' });
    const pillMenu = h('div', { class: 'chip-popover card', role: 'menu', hidden: true },
        h('button', { type: 'button', class: 'btn btn-ghost', role: 'menuitem', onclick: () => doCompact() }, 'Compact conversation'),
        h('button', { type: 'button', class: 'btn btn-ghost', role: 'menuitem', onclick: () => doFresh(true) }, 'Fresh session with handoff'),
        h('button', { type: 'button', class: 'btn btn-ghost', role: 'menuitem', onclick: () => doFresh(false) }, 'Fresh session'));
    const pill = h('span', { class: 'chip-wrap context-pill' },
        h('button', { type: 'button', class: 'model-chip', 'aria-haspopup': 'menu', onclick: () => (pillMenu.hidden = !pillMenu.hidden) }, ring, pillText),
        pillMenu);
    const showContext = tokens => {
        contextNow = tokens;
        const k = Math.round(tokens / 1000);
        pillText.textContent = tokens ? `${k}k` : '—';
        ring.style.setProperty('--fill', String(Math.min(100, (tokens / 200_000) * 100)));
        ring.style.setProperty('--ring-color', tokens > 150_000 ? 'var(--ir-orange)' : tokens > 100_000 ? 'var(--ir-yellow)' : 'var(--ir-green)');
        pill.firstElementChild.setAttribute('aria-label', `Conversation size: ${k}k tokens. Compact or start fresh.`);
        chip.warnSwitch(tokens > 50_000 ? `Switching model re-caches ~${k}k tokens.` : '');
    };
    showContext(contextNow);

    async function doCompact() {
        pillMenu.hidden = true;
        nudge.hidden = true;
        await post(`/api/work/${id}/compact`, {}).catch(err => statusLine(toolbarStatus, err.message, 'error'));
    }
    async function doFresh(handoff) {
        pillMenu.hidden = true;
        statusLine(toolbarStatus, handoff ? 'Writing the handoff…' : 'Starting a fresh session…');
        try {
            const { session: s } = await post(`/api/work/${id}/fresh`, { handoff });
            location.hash = `#work/${s.id}`;
        } catch (err) {
            statusLine(toolbarStatus, err.message, 'error');
        }
    }
```

Change the toolbar children to:

```js
            mode, chip.node, pill, activity, stop, h('span', { class: 'spacer' }), gitText, toolbarStatus,
```

Add `import { modelChip } from './model-chip.js';`.

- [ ] **Step 4: Add the nudge above the composer**

This mirrors `nudgeFor` from Task 3. The thresholds are copied here because `public/` can't import `src/`.

```js
    const NUDGE = { idleMs: 60 * 60_000, coldTokens: 100_000, largeTokens: 150_000 };
    const nudgeText = h('span');
    const nudge = h('div', { class: 'work-nudge', role: 'status', hidden: true },
        nudgeText,
        h('button', { type: 'button', class: 'btn btn-secondary accent-orange', onclick: () => doCompact() }, 'Compact'),
        h('button', { type: 'button', class: 'btn btn-secondary accent-orange', onclick: () => doFresh(true) }, 'Fresh with handoff'),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => doFresh(false) }, 'Fresh'),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => { nudge.hidden = true; nudgeDismissed = contextNow; } }, 'Continue'));
    let nudgeDismissed = 0;
    const checkNudge = (context, idleMs) => {
        const k = Math.round(context / 1000);
        const kind = context > NUDGE.largeTokens ? 'large' : idleMs > NUDGE.idleMs && context > NUDGE.coldTokens ? 'cold' : null;
        if (!kind || context <= nudgeDismissed) return void (nudge.hidden = true);
        nudgeText.textContent = kind === 'cold'
            ? `This conversation is ${k}k tokens and its cache expired, so your next message re-reads all of it.`
            : `This conversation is ${k}k tokens; every call re-reads it.`;
        nudge.hidden = false;
    };
    checkNudge(session.context?.tokens ?? 0, session.context ? Date.now() - new Date(session.context.at).getTime() : 0);
```

`nudge` goes into `root.replaceChildren(...)` between `log` and `composer`. Leaving `nudgeDismissed` at the
dismissed size makes the nudge come back once the context grows past that size.

- [ ] **Step 5: Render the new events**

In `render(ev)`:

```js
            case 'effort':
                chip.update({ effort: { level: ev.level, pinned: ev.pinned, reason: ev.reason } });
                add(h('li', { class: 'step' }, ev.by === 'claude' ? `Claude set effort to ${ev.level}: ${ev.reason}` : `Effort: ${ev.pinned ? `${ev.level} (pinned)` : 'Auto'}`));
                break;
            case 'model':
                chip.update({ model: ev.model });
                add(h('li', { class: 'step' }, `Model: ${names[ev.model]}`));
                break;
            case 'handoff':
                add(h('li', { class: 'step' }, h('details', { class: 'tool' }, h('summary', null, 'Handoff from the earlier session'), h('pre', null, ev.text))));
                break;
```

In `case 'result':` add `if (ev.context) { showContext(ev.context); checkNudge(ev.context, 0); }`.

- [ ] **Step 6: Check it in the app**

Run `npm run check` (expect it to pass), then use the `run` skill to start Io and open a work session. Verify:
- The chip shows `S5.5` and three yellow bars with an "A".
- Choosing `medium` pins it (no "A") and logs "Effort: medium (pinned)". Choosing Auto brings the "A" back.
- After a reply, the pill shows a size. The pill menu's Compact posts and the transcript shows the compaction.
- "Fresh session with handoff" opens a new session whose transcript starts with the handoff step.
- In Auto mode, asking Claude to `git push --dry-run` shows a permission card.

- [ ] **Step 7: Commit**

```bash
git add public/js/model-chip.js public/js/work.js public/style.css
git commit -m "feat(work): add the model and effort chip, context pill and fresh-start nudge

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: One session per batch finding

**Files:**
- Create: `src/work/batch.ts`
- Modify: `src/work/session.ts`, `src/server.ts`, `public/js/batch.js`, `public/js/work.js`
- Test: `test/batch.test.ts`

**Interfaces:**
- Consumes: `WorkSessionRecord.firstMessage` (Task 4) and `createWorkSession` (existing).
- Produces:
  - `findingMessage(item: { label: string; text: string }): string`
  - `createBatchSessions(analysisId, items): Promise<WorkSessionRecord[]>`
  - Routes `POST /api/work/batch` (`{ analysisId, items }` → `{ sessions }`) and `POST /api/work/:id/first`

- [ ] **Step 1: Write the failing test**

```ts
// test/batch.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findingMessage } from '../src/work/batch.ts';

test('each finding becomes its own first message', () => {
    const text = findingMessage({ label: 'C2 · Retries back off', text: '  Use exponential backoff.  ' });
    assert.match(text, /^Work on this finding on this PR\./);
    assert.match(text, /C2 · Retries back off\nUse exponential backoff\.$/);
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `node --test test/batch.test.ts`
Expected: FAIL with "Cannot find module".

- [ ] **Step 3: Implement**

```ts
// src/work/batch.ts
export function findingMessage(item: { label: string; text: string }): string {
    return `Work on this finding on this PR. Make the change, run the relevant checks, and commit it, unless its note says otherwise. If it is unclear, ask before changing anything.\n\n${item.label}\n${item.text.trim()}`;
}
```

In `src/work/session.ts`, give `createWorkSession` a second parameter, `{ fresh = false } = {}`, and skip the
`existing` lookup when `fresh` is set:

```ts
        const existing = fresh ? undefined : store.workSessions().find(s => s.analysisId === from.analysisId && s.cwd.toLowerCase() === cwd.toLowerCase());
```

Then add:

```ts
// One session per finding keeps each conversation small. They share the PR's checkout, so the user opens them
// one at a time; each sends its message only when first opened.
export async function createBatchSessions(analysisId: string, items: { label: string; text: string }[]): Promise<WorkSessionRecord[]> {
    const out: WorkSessionRecord[] = [];
    for (const item of items) {
        const s = await createWorkSession({ analysisId }, { fresh: true });
        const r = { ...s, title: `${s.title} · ${item.label}`, firstMessage: findingMessage(item) };
        defaultStore().saveWorkSession(r);
        out.push(r);
    }
    return out;
}

export async function sendFirstMessage(id: string): Promise<void> {
    const r = record(id);
    if (!r.firstMessage) return;
    defaultStore().saveWorkSession({ ...r, firstMessage: null });
    await sendMessage(id, r.firstMessage);
}
```

In `src/server.ts`, put this before the `workRoute` match, because `batch` is not a 16-hex id:

```ts
    if (route === 'POST /api/work/batch') {
        const { analysisId, items } = await readJson(req);
        if (typeof analysisId !== 'string' || !Array.isArray(items) || !items.length) throw new Error('Nothing to start.');
        const clean = items.map(i => ({ label: String(i?.label ?? ''), text: String(i?.text ?? '') })).filter(i => i.text.trim());
        return json(res, { sessions: await createBatchSessions(analysisId, clean) });
    }
```

In the `workRoute` `POST` block: `if (rest === '/first') return json(res, (await sendFirstMessage(id), {}));`.

- [ ] **Step 4: Update the browser side**

In `public/js/batch.js`:
- Replace `batchMessage` with nothing and remove its export.
- Change the start button's handler to:

```js
            try {
                const { sessions } = await post('/api/work/batch', { analysisId: a.id, items: itemsOf(a.id) });
                setItems(a.id, []);
                location.hash = `#work/${sessions[0].id}`;
            } catch (err) {
                if (err.data?.needsRepo) return workOnPr(a.id);
                statusLine(status, err.message, 'error');
                start.disabled = false;
            }
```

- Change the panel's meta line to: `'Each finding gets its own work session in this PR’s checkout. Open them one at a time. Nothing is posted to GitHub.'`
- Import `post` from `./api.js` if it isn't already.

Run `grep -rn batchMessage public src`. Expect no remaining references.

In `public/js/work.js`, in `renderSession`, right after the first `state` event sets `replayed = true`:

```js
                    if (session.firstMessage) post(`/api/work/${id}/first`, {}).catch(err => statusLine(toolbarStatus, err.message, 'error'));
```

- [ ] **Step 5: Run the checks, try it in the app, and commit**

Run `npm run check` and expect it to pass. Then, in the app:
1. Batch two findings on a PR and click Start.
2. The first session opens and sends its message.
3. The Work list shows both sessions.
4. The second sends its message only when you open it.

```bash
git add src/work/batch.ts src/work/session.ts src/server.ts public/js/batch.js public/js/work.js test/batch.test.ts
git commit -m "feat(batch): start one work session per finding

A batch in one conversation made every later fix re-read the earlier
ones; separate sessions keep each one small.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: The chip in the self-edit sidebar

**Files:**
- Modify: `public/index.html` (`.chat-header`), `public/js/chat.js`

**Interfaces:**
- Consumes: `modelChip` (Task 7), and `GET`/`POST /api/settings/models`, whose `models.selfEdit` is
  `{ model: 'auto' | …, effort: 'auto' | … }`.

- [ ] **Step 1: Add the mount point**

In `public/index.html`, inside `.chat-header`, insert this just before the `#chat-close` button:

```html
        <span id="chat-model"></span>
```

- [ ] **Step 2: Mount the chip**

In `public/js/chat.js`, add `import { modelChip } from './model-chip.js';` and, where the sidebar is initialised:

```js
// Self-edits have no ongoing session: the chip reads and writes the self-edit choice in Settings.
async function mountModelChip() {
    const { models, names } = await get('/api/settings/models');
    const AUTO = { model: 'sonnet', effort: 'high' }; // SELF_EDIT_MODEL in src/model-choice.ts
    const shown = s => ({
        model: s.model === 'auto' ? AUTO.model : s.model,
        effort: { level: s.effort === 'auto' ? AUTO.effort : s.effort, pinned: s.effort !== 'auto', reason: null },
    });
    let all = models;
    const chip = modelChip({
        names,
        ...shown(all.selfEdit),
        onChoose: async choice => {
            const selfEdit = { ...all.selfEdit, ...choice };
            all = (await post('/api/settings/models', { models: { ...all, selfEdit } })).models;
            chip.update(shown(all.selfEdit));
        },
    });
    $('chat-model').replaceChildren(chip.node);
}
mountModelChip().catch(() => undefined);
```

When effort is on Auto, the chip's "chosen by Claude" wording would be wrong here, so add an `autoLabel` option
to `modelChip`, defaulting to `'Claude'`:
- In the `words` line, use `` `chosen by ${autoLabel}` `` in place of `'chosen by Claude'`.
- In the effort radio label, use `` `Auto (${autoLabel === 'Claude' ? 'Claude decides' : autoLabel})` ``.
- Pass `autoLabel: 'Io’s default'` here.

- [ ] **Step 3: Check it in the app and commit**

Run `npm run check` and expect it to pass. Then, in the app:
1. Open "Change this app". The header shows `S5.5` with three bars and an "A".
2. Choose Opus. Settings → Models now shows self-edit on Opus.
3. Choose Auto. It goes back.

```bash
git add public/index.html public/js/chat.js public/js/model-chip.js
git commit -m "feat(chat): show and change the self-edit model and effort in the sidebar

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: "Send now" in work sessions

The user's messages typed while Claude is working wait until the turn ends, so urgent ones are not seen in time.

**Files:**
- Modify: `src/work/session.ts` (`inputQueue`, `sendMessage`), `src/server.ts` (`/message` route), `public/js/work.js` (composer)
- Test: `test/work.test.ts`

**Interfaces:**
- Produces: `sendMessage(id, text, { now = false } = {})`. `POST /api/work/:id/message` accepts `{ text, now?: boolean }`.

- [ ] **Step 1: Find out what the priorities do (throwaway).** Use Task 0's probe pattern, without the `/compact`
  and push steps:
  1. Start a turn that runs for a while, e.g. "Run `sleep 20` with Bash, then reply DONE".
  2. Two seconds in, push `{ type: 'user', message: { role: 'user', content: 'Also say PINEAPPLE.' }, parent_tool_use_id: null, priority: 'now' }`.
  3. Record whether PINEAPPLE appears before the first turn's result, and whether that turn was interrupted.
  4. Repeat with `'next'`.
  5. Delete the probe.
- [ ] **Step 2: Write the failing test.** `inputQueue().push(text, priority)` yields an `SDKUserMessage` that carries
  `priority` only when one is given:

```ts
test('a message sent now carries its priority', async () => {
    const q = inputQueue();
    q.push('plain');
    q.push('urgent', 'now');
    q.close();
    const out: SDKUserMessage[] = [];
    for await (const m of q) out.push(m);
    assert.equal(out[0].priority, undefined);
    assert.equal(out[1].priority, 'now');
});
```

  Export `inputQueue` from `src/work/session.ts` for this test, and import `type SDKUserMessage` from the SDK.
- [ ] **Step 3: Implement.**
  - `push(text: string, priority?: 'now' | 'next')` spreads `...(priority ? { priority } : {})` into the message.
  - `sendMessage(id, text, { now = false } = {})` pushes with the priority Step 1 showed to reach Claude mid-turn
    (`'now'` if it works, otherwise `'next'`). It is used only when the session is busy.
  - If neither priority reaches Claude before the turn ends, `sendMessage` with `now` calls `interrupt(id)`, then
    pushes normally.
  - The emitted `user` event gains `now: true`.
  - In `src/server.ts`, the `/message` route passes `{ now: body.now === true }`.
- [ ] **Step 4: Update the composer.**
  - **Ctrl+Enter** (and **Cmd+Enter**) sends now.
  - While the session is busy, a **"Send now"** button (`btn btn-secondary accent-pink`) appears beside the send
    button.
  - Plain Enter keeps today's behaviour.
  - A user bubble sent now gets a small "sent now" label.
  - The placeholder becomes: "Ask Claude to change something. Enter sends, Ctrl+Enter sends now while Claude is
    working, Shift+Enter for a new line, Shift+Tab changes the mode."
- [ ] **Step 5:** Run `npm run check`, then try it in the app: send a message during a long turn with Ctrl+Enter and
  see Claude respond to it before the turn ends.
- [ ] **Step 6: Commit** `feat(work): send a message now while Claude is working`, with the Co-Authored-By trailer.

---

### Task 10: Final verification

- [ ] **Step 1:** Run `npm run check`. Expect it to pass, with test files including `effort`, `handoff`, `batch`
  and `work-agents`.
- [ ] **Step 2:** Run `git status --short`. Expect a clean tree: nothing under `data/` and no `.io-*.tmp.ts`.
- [ ] **Step 3: Walk through the app with the `run` skill.**
  1. Start a work session, then ask a status question. The answer should be short, with no subagent.
  2. Ask for a repo-wide search. It should go through `io-explore`, shown as an `Agent` step.
  3. Ask for the tests. They should go through `io-checks`.
  4. Ask for something tricky. Claude should call `set_effort`, and a transcript step should appear.
  5. Pin effort, then ask again. Claude's `set_effort` should report that it's pinned.
  6. Resume a session idle for more than an hour with over 100k of context. The cold nudge should show.
- [ ] **Step 4: Report to the user.** Include what passed, anything that didn't, and the Task 1 decision. Do not
  push.
