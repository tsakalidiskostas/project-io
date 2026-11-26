import { get, post } from './api.js';
import { badge, h, statusLine } from './dom.js';

const SERVER_STATUS = {
    connected: { label: 'Connected', cls: 'v-delivered' },
    'needs-auth': { label: 'Needs sign-in', cls: 'v-partial' },
    failed: { label: 'Failed', cls: 'v-missing' },
    unknown: { label: 'Unknown', cls: 'v-neutral' },
};

// `n` holds the server's display names, e.g. n.opus === 'Opus 5.5'.
const OPERATIONS = [
    { key: 'intent', label: 'Extract claims', auto: n => `${n.sonnet}, low effort. Reads only the issue and the PR description.` },
    { key: 'verify', label: 'Check claims against the code', auto: n => `By PR size: ${n.haiku} for docs-only, ${n.sonnet} for small PRs, ${n.opus} for larger ones.` },
    { key: 'flow', label: 'Draw the behavior flow', auto: () => 'Same as checking claims. Built the first time a run’s flow is opened.' },
    { key: 'comments', label: 'Draft suggested comments', auto: n => `${n.sonnet}, low effort. Drafted the first time a run’s claims are opened; reads no code.` },
    { key: 'selfEdit', label: 'Change Io', auto: n => `${n.opus}, high effort. A wrong edit to Io costs more than the tokens saved.` },
    { key: 'rewrite', label: 'Rewrite a comment', auto: n => `${n.haiku}, low effort.` },
    { key: 'work', label: 'Work sessions', auto: n => `${n.opus}, medium effort. Takes effect when a session next starts or resumes.` },
];
const modelOptions = n => [['auto', 'Auto model'], ['haiku', n.haiku], ['sonnet', n.sonnet], ['opus', n.opus]];
const EFFORTS = [['auto', 'Auto effort'], ['low', 'Low effort'], ['medium', 'Medium effort'], ['high', 'High effort'], ['xhigh', 'Extra high effort'], ['max', 'Max effort']];

function select(id, options, value, onchange) {
    const node = h('select', { id, class: 'select', onchange }, options.map(([v, text]) => h('option', { value: v }, text)));
    node.value = value;
    return node;
}

async function modelsCard() {
    const status = h('p', { class: 'status-line', role: 'status' });
    const list = h('ul', { class: 'rows' }, h('li', { class: 'meta' }, 'Loading…'));
    let models, names;
    try {
        ({ models, names } = await get('/api/settings/models'));
    } catch (err) {
        statusLine(status, err.message, 'error');
        return h('section', { class: 'card', 'aria-label': 'Models' }, h('h2', { class: 'h2-orange' }, 'Models'), status);
    }
    const save = async () => {
        statusLine(status, 'Saving…');
        try {
            models = (await post('/api/settings/models', { models })).models;
            statusLine(status, 'Saved. The next run uses it.', 'ok');
        } catch (err) {
            statusLine(status, err.message, 'error');
        }
    };
    list.replaceChildren(
        ...OPERATIONS.map(op =>
            h('li', null,
                h('span', { class: 'row-name' }, op.label),
                h('span', { class: 'row-target', style: 'font-family: var(--ir-font-body)' }, `Auto: ${op.auto(names)}`),
                h('label', { class: 'visually-hidden', for: `model-${op.key}` }, `Model for ${op.label}`),
                select(`model-${op.key}`, modelOptions(names), models[op.key].model, e => { models[op.key].model = e.target.value; save(); }),
                h('label', { class: 'visually-hidden', for: `effort-${op.key}` }, `Effort for ${op.label}`),
                select(`effort-${op.key}`, EFFORTS, models[op.key].effort, e => { models[op.key].effort = e.target.value; save(); }),
            ),
        ),
    );
    return h('section', { class: 'card', 'aria-label': 'Models' },
        h('h2', { class: 'h2-orange' }, 'Models'),
        h('p', { class: 'meta' }, 'Which Claude model, and how much effort, each operation uses. Auto picks the cheapest that still does the job well. Every model runs on Io’s Claude login, so larger models use up the session faster.'),
        list,
        status,
    );
}

const WORK_MODES = [['auto', 'Auto'], ['acceptEdits', 'Accept edits'], ['default', 'Ask before changes'], ['plan', 'Plan only']];

async function workCard() {
    const status = h('p', { class: 'status-line', role: 'status' });
    const { mode } = await get('/api/settings/work');
    return h('section', { class: 'card', 'aria-label': 'Work sessions' },
        h('h2', { class: 'h2-orange' }, 'Work sessions'),
        h('p', { class: 'meta' }, 'The permission mode a new session starts in. Auto lets Claude Code run what it judges safe and still asks about risky actions. Change it per session in the session’s toolbar, or with Shift+Tab in its message box.'),
        h('ul', { class: 'rows' },
            h('li', null,
                h('label', { class: 'row-name', for: 'work-default-mode' }, 'New sessions start in'),
                select('work-default-mode', WORK_MODES, mode, async e => {
                    statusLine(status, 'Saving…');
                    try {
                        await post('/api/settings/work', { mode: e.target.value });
                        statusLine(status, 'Saved. Sessions you start from now on use it.', 'ok');
                    } catch (err) {
                        statusLine(status, err.message, 'error');
                    }
                }),
            ),
        ),
        status,
    );
}

export async function renderSettings(root) {
    const auth = h('p', { class: 'meta', role: 'status' }, 'Checking…');
    const dir = h('code', null, '…');
    const servers = h('ul', { class: 'rows' }, h('li', { class: 'meta' }, 'Checking…'));
    const importArea = h('div', null, h('p', { class: 'meta' }, 'Checking…'));
    const importStatus = h('p', { class: 'status-line', role: 'status' });

    const models = h('div');
    const work = h('div');
    root.replaceChildren(
        h('h1', null, 'Settings'),
        models,
        work,
        h('section', { class: 'card', 'aria-label': 'Claude profile' },
            h('h2', { class: 'h2-yellow' }, 'Io’s Claude profile'),
            h('p', null, 'Io runs Claude Code in a profile of its own, whichever shell or profile you start it from. Its login and MCP servers live in ', dir, '. GitHub goes through the GitHub CLI (', h('code', null, 'gh auth login'), ').'),
            auth,
        ),
        h('section', { class: 'card', 'aria-label': 'MCP servers' },
            h('h2', { class: 'h2-green' }, 'MCP servers in Io'),
            servers,
            h('p', { class: 'meta' }, 'A server marked “needs sign-in”: run ', h('code', null, 'npm run claude'), ' in Io’s folder, type ', h('code', null, '/mcp'), ', pick the server and choose Authenticate.'),
        ),
        h('section', { class: 'card', 'aria-label': 'Import MCP servers' },
            h('h2', { class: 'h2-purple' }, 'Import from your other Claude profiles'),
            h('p', { class: 'meta' }, 'Copies a server’s definition into Io’s profile. Sign-ins don’t carry over, so servers that use OAuth need one sign-in in Io.'),
            importArea,
            importStatus,
        ),
    );

    modelsCard().then(card => models.replaceWith(card));
    workCard().then(card => work.replaceWith(card)).catch(() => work.remove());

    let profile;
    try {
        profile = await get('/api/profile');
    } catch (err) {
        auth.textContent = `Could not read Io’s profile: ${err.message}`;
        return;
    }
    dir.textContent = profile.dir;
    auth.textContent = profile.auth.loggedIn
        ? `Signed in${profile.auth.email ? ` as ${profile.auth.email}` : ''} (${profile.auth.authMethod}).`
        : 'Not signed in. In Io’s folder, run:  npm run claude -- auth login';

    servers.replaceChildren(
        ...(profile.servers.length
            ? profile.servers.map(s => h('li', null, h('span', { class: 'row-name' }, s.name), h('span', { class: 'row-target' }, s.target), badge(SERVER_STATUS[s.status])))
            : [h('li', { class: 'meta' }, 'None yet. Import some below. Connectors from your claude.ai account are available too.')]),
    );

    importArea.replaceChildren();
    if (!profile.importable.length) importArea.append(h('p', { class: 'meta' }, 'No other Claude profiles with MCP servers were found.'));
    for (const p of profile.importable) {
        importArea.append(
            h('h3', { class: 'profile-label eyebrow' }, p.label),
            h('ul', { class: 'rows' },
                p.servers.map(s =>
                    h('li', null,
                        h('span', { class: 'row-name' }, s.name),
                        h('span', { class: 'row-target' }, `${s.target} · ${s.scope}`),
                        s.inIo
                            ? badge({ label: 'In Io', cls: 'v-neutral' })
                            : h('button', {
                                  type: 'button',
                                  class: 'btn btn-secondary accent-purple',
                                  'aria-label': `Import ${s.name} from ${p.label}`,
                                  onclick: async e => {
                                      e.currentTarget.disabled = true;
                                      statusLine(importStatus, `Importing ${s.name}…`);
                                      try {
                                          await post('/api/profile/import', { profile: p.label, name: s.name, scope: s.scope });
                                          await renderSettings(root);
                                      } catch (err) {
                                          statusLine(importStatus, `Could not import ${s.name}: ${err.message}`, 'error');
                                      }
                                  },
                              }, 'Import'),
                    ),
                ),
            ),
        );
    }
}
