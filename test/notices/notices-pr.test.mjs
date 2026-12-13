// LEGAL NOTE:
// LEGATTICE (tm) - FOSS scans and the ledger of what they leave open
// Copyright (C) 2026 Owner of blessini.com (a.k.a Blessia)
// email: blessia AT blessini.com
// Dual-licensed: AGPL-3.0-or-later (notice below) or a commercial licence,
// see README.md, section LICENSING.
// LEGATTICE is a trademark of the owner of blessini.com. Neither licence grants
// any right to the name; see README.md, section TRADEMARKS.
//
// GNU AFFERO GENERAL PUBLIC LICENSE V3 NOTICE:
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as
// published by the Free Software Foundation, either version 3 of the
// License, or (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.
//
// See LICENSE file in GitHub root folder of the repository.
// END OF NOTE

//**************************************************************
// Tests of the notices pull request: src/notices/notices-pr.mjs and
// the command notices-pull-request of src/scan/cli.mjs. git and gh
// are a fake (`vcs`): no test talks to GitHub or runs git.
//**************************************************************

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { BlockedError, main, UsageError } from '../../src/scan/cli.mjs';
import { isRefusal, pullRequestTexts, refusedCheatSheet } from '../../src/notices/notices-pr.mjs';

const COMMIT = '2fc6dc38886030633e277d4dbcd52275f7d300ae';
const BRANCH = 'foss-notices-2fc6dc388860';
const REFUSAL = 'pull request create failed: GraphQL: GitHub Actions is not permitted to create or approve pull requests (createPullRequest)';
const LOCKS = [{ file: 'Cargo.lock', sha256: 'a'.repeat(64) }];
const addition = (topic) => ({
    topic, package: { ecosystem: 'cargo', name: 'x', version: '1' }, licences: ['ISC'],
    files: [{ path: 'a.asm', sha1: '0'.repeat(40), lines: [[1, 2]] }], copyrights: [],
});


describe('notices-pr.mjs', () => {
    it('names one branch per scanned commit and says what changed', () => {
        const t = pullRequestTexts({ commit: COMMIT, ref: 'dev.ai', base: 'dev', changed: ['THIRD-PARTY-NOTICES.md'], runUrl: 'https://github.com/o/p/actions/runs/1' });
        assert.equal(t.branch, BRANCH);
        assert.equal(t.title, 'CHORE: Third-party notices from the FOSS scan of dev.ai (2fc6dc388860)');
        assert.match(t.body, /changes these files on dev: THIRD-PARTY-NOTICES\.md\..*Made by run https:\/\/github\.com\/o\/p\/actions\/runs\/1\.$/);
    });

    it('recognises the refusal and gives commands for any folder: read the setting, allow it, open the pull request', () => {
        assert.equal(isRefusal(REFUSAL), true);
        assert.equal(isRefusal('HTTP 502'), false);
        const sheet = refusedCheatSheet({ repository: 'o/p', base: 'dev', branch: BRANCH, title: 'CHORE: a "b" $c', body: 'x `y`', refused: true, serverUrl: 'https://github.com' });
        assert.match(sheet, /^## Legattice: notices pull request NOT opened\n/);
        assert.match(sheet, /in any folder/);
        assert.match(sheet, /\ngh api repos\/o\/p\/actions\/permissions\/workflow\n/);
        assert.match(sheet, /gh api -X PUT repos\/o\/p\/actions\/permissions\/workflow -f default_workflow_permissions="\$\(gh api repos\/o\/p\/actions\/permissions\/workflow --jq \.default_workflow_permissions\)" -F can_approve_pull_request_reviews=true/);
        // Nothing either shell would expand inside the quotes.
        assert.match(sheet, /gh pr create --repo o\/p --base dev --head foss-notices-2fc6dc388860 --title "CHORE: a b c" --body "x y"/);
        const other = refusedCheatSheet({ repository: 'o/p', base: 'dev', branch: BRANCH, title: 't', body: 'b', refused: false, serverUrl: 'https://github.com' });
        assert.doesNotMatch(other, /permissions\/workflow/);
        assert.match(other, /gh pr create --repo o\/p/);
    });
});


describe('notices-pull-request command', () => {
    let base;
    let product;
    let made;
    let scanned;
    let calls;
    let answers;
    let logs;
    const env = () => ({
        GITHUB_REPOSITORY: 'o/p', GITHUB_SERVER_URL: 'https://github.com', GITHUB_RUN_ID: '7',
        GITHUB_OUTPUT: path.join(base, 'github-output'), GITHUB_STEP_SUMMARY: path.join(base, 'summary.md'),
    });
    /** The fake git and gh: answers by "file subcommand", default success with no output. */
    const vcs = (file, args, { cwd }) => {
        calls.push([file, ...args].join(' '));
        assert.equal(cwd, product);
        return answers[`${file} ${args[0]}`] ?? { status: 0, stdout: '', stderr: '' };
    };
    const run = (...more) => main(['notices-pull-request', '--product', product, '--made', made, '--scanned', scanned,
        '--base', 'dev', '--commit', COMMIT, '--ref', 'dev.ai', ...more], { env: env(), log: (l) => logs.push(l), vcs });
    const put = (dir, rel, text) => {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), text);
    };
    const data = (extra) => JSON.stringify({ format: 1, product: { name: 'demo' }, components: [], ...extra });
    const additions = (list, source) => JSON.stringify({ format: 1, source, additions: list });
    /** A run whose gh finds no pull request and opens one. */
    const runOpening = () => main(['notices-pull-request', '--product', product, '--made', made, '--scanned', scanned, '--base', 'dev', '--commit', COMMIT, '--ref', 'dev'],
        { env: env(), log: (l) => logs.push(l), vcs: (file, args, opts) => {
            const r = vcs(file, args, opts);
            return file === 'gh' ? { status: 0, stdout: args[1] === 'create' ? 'https://github.com/o/p/pull/10\n' : '', stderr: '' } : r;
        } });
    /** notices.json and the additions committed as the scan made them; the unchanged notices text untouched. */
    const assertBothBrought = () => {
        assert.equal(changed(), 'changed=true');
        assert.ok(calls.includes('git add -- foss/notices.json foss/notice-additions.json'), calls.join('\n'));
        assert.equal(fs.readFileSync(path.join(product, 'foss', 'notices.json'), 'utf8'), fs.readFileSync(path.join(made, 'foss', 'notices.json'), 'utf8'));
        assert.equal(fs.readFileSync(path.join(product, 'foss', 'THIRD-PARTY-NOTICES.md'), 'utf8'), '# Notices\r\n\r\nx 1.0\r\n');
    };
    const changed = () => fs.readFileSync(path.join(base, 'github-output'), 'utf8').trim().split('\n').at(-1);
    const summary = () => fs.readFileSync(path.join(base, 'summary.md'), 'utf8');

    beforeEach(() => {
        base = fs.mkdtempSync(path.join(os.tmpdir(), 'legattice-notices-pr-'));
        product = path.join(base, 'product');
        made = path.join(base, 'made');
        scanned = path.join(base, 'scanned-additions.json');
        put(product, 'foss/notices-config.json', JSON.stringify({ format: 1, product: { name: 'demo' }, cargo: { manifests: ['Cargo.toml'] }, additions: 'foss/notice-additions.json', output: { notices: 'foss/THIRD-PARTY-NOTICES.md', data: 'foss/notices.json' } }));
        // Committed: made by an earlier scan; the made ones differ only where a new scan always differs.
        put(product, 'foss/THIRD-PARTY-NOTICES.md', '# Notices\r\n\r\nx 1.0\r\n');
        put(product, 'foss/notices.json', data({ additionsSource: { date: '2026-12-07', locks: LOCKS } })); // = the additions' source
        put(product, 'foss/notice-additions.json', additions([addition('LT-0000000001')], { date: '2026-12-07', locks: LOCKS }));
        put(made, 'foss/THIRD-PARTY-NOTICES.md', '# Notices\n\nx 1.0\n');
        put(made, 'foss/notices.json', data({ additionsSource: { date: '2026-12-12', run: 'r' } }));
        fs.writeFileSync(scanned, additions([addition('LT-0000000001')], { date: '2026-12-12', locks: LOCKS }));
        calls = [];
        answers = { 'git ls-remote': { status: 2, stdout: '', stderr: '' }, 'gh pr': { status: 0, stdout: '', stderr: '' } };
        logs = [];
    });
    afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

    it('opens nothing when only the scan\'s date, run and line ends differ', async () => {
        await run();
        assert.equal(changed(), 'changed=false');
        assert.deepEqual(calls, []);
        assert.match(summary(), /nothing to bring/);
    });

    it('counts other notices, other additions and other scanned lock files as changes', async () => {
        put(made, 'foss/THIRD-PARTY-NOTICES.md', '# Notices\n\nx 1.1\n');
        fs.writeFileSync(scanned, additions([addition('LT-0000000001')], { date: '2026-12-12', locks: [{ file: 'Cargo.lock', sha256: 'b'.repeat(64) }] }));
        answers['gh pr'] = { status: 0, stdout: 'OPEN https://github.com/o/p/pull/9\n', stderr: '' }; // the list finds one
        await run();
        assert.equal(changed(), 'changed=true');
        assert.ok(logs.includes('notices-pull-request: different from dev: foss/THIRD-PARTY-NOTICES.md, foss/notices.json, foss/notice-additions.json'), logs.join('\n'));
    });

    it('brings notices.json with the additions when only a scanned lock file changed (its additionsSource names the locks)', async () => {
        // A version bump: same notices, same additions, a new Cargo.lock. notices --check compares
        // the whole notices.json, so leaving it behind would fail the next check (and a tag build).
        fs.writeFileSync(scanned, additions([addition('LT-0000000001')], { date: '2026-12-12', locks: [{ file: 'Cargo.lock', sha256: 'b'.repeat(64) }] }));
        await runOpening();
        assertBothBrought();
    });

    it('repairs a notices.json left behind: its additionsSource is not the committed additions\' source', async () => {
        // The state an earlier pull request left (before 1.3.1): additions with the new lock,
        // notices.json still naming the old one. The scan sees the same additions and notices.
        const newLocks = [{ file: 'Cargo.lock', sha256: 'b'.repeat(64) }];
        put(product, 'foss/notice-additions.json', additions([addition('LT-0000000001')], { date: '2026-12-08', locks: newLocks }));
        fs.writeFileSync(scanned, additions([addition('LT-0000000001')], { date: '2026-12-12', locks: newLocks }));
        await runOpening();
        assertBothBrought();
        assert.equal(fs.readFileSync(path.join(product, 'foss', 'notice-additions.json'), 'utf8'), fs.readFileSync(scanned, 'utf8'));
    });

    it('counts a committed notices.json that is no JSON as out of date, with the additions', async () => {
        put(product, 'foss/notices.json', '{ broken');
        await runOpening();
        assertBothBrought();
    });

    it('reuses a pull request of the branch in any state: no branch, no second pull request', async () => {
        put(made, 'foss/notices.json', data({ components: [{ name: 'new' }] }));
        answers['gh pr'] = { status: 0, stdout: 'MERGED https://github.com/o/p/pull/7\n', stderr: '' };
        await run();
        assert.deepEqual(calls, [`gh pr list --repo o/p --base dev --head ${BRANCH} --state all --json state,url --jq .[0] // empty | "\\(.state) \\(.url)"`]);
        assert.match(summary(), /already exists: MERGED https:\/\/github\.com\/o\/p\/pull\/7/);
    });

    it('commits only the changed files to the branch, pushes it and opens the pull request', async () => {
        put(made, 'foss/notices.json', data({ components: [{ name: 'new' }] }));
        fs.writeFileSync(scanned, additions([addition('LT-0000000002')], { date: '2026-12-12', locks: LOCKS }));
        let listed = false;
        answers['gh pr'] = undefined;
        const created = 'https://github.com/o/p/pull/8';
        const fake = vcs;
        const ordered = (file, args, opts) => {
            if (file === 'gh' && args[1] === 'list') { listed = true; fake(file, args, opts); return { status: 0, stdout: '', stderr: '' }; }
            if (file === 'gh' && args[1] === 'create') { fake(file, args, opts); return { status: 0, stdout: `${created}\n`, stderr: '' }; }
            return fake(file, args, opts);
        };
        await main(['notices-pull-request', '--product', product, '--made', made, '--scanned', scanned, '--base', 'dev', '--commit', COMMIT, '--ref', 'dev.ai'],
            { env: env(), log: (l) => logs.push(l), vcs: ordered });
        assert.equal(listed, true);
        assert.deepEqual(calls.slice(1, 6).map((c) => c.split(' -m ')[0]), [
            `git ls-remote --exit-code --heads origin ${BRANCH}`,
            `git switch -c ${BRANCH}`,
            'git add -- foss/notices.json foss/notice-additions.json',
            'git -c user.name=GitHub Actions -c user.email=actions@github.com commit',
            `git push origin ${BRANCH}`,
        ]);
        assert.match(calls[6], /^gh pr create --repo o\/p --base dev --head foss-notices-2fc6dc388860 --title CHORE: Third-party notices/);
        // The files in the checkout are now the scan's; the unchanged one is untouched.
        assert.equal(fs.readFileSync(path.join(product, 'foss', 'notice-additions.json'), 'utf8'), fs.readFileSync(scanned, 'utf8'));
        assert.equal(fs.readFileSync(path.join(product, 'foss', 'THIRD-PARTY-NOTICES.md'), 'utf8'), '# Notices\r\n\r\nx 1.0\r\n');
        assert.match(summary(), /Opened https:\/\/github\.com\/o\/p\/pull\/8/);
    });

    it('reuses a pushed branch, and on GitHub\'s refusal fails with the commands in the summary', async () => {
        put(made, 'foss/notices.json', data({ components: [{ name: 'new' }] }));
        answers['git ls-remote'] = { status: 0, stdout: `abc\trefs/heads/${BRANCH}\n`, stderr: '' };
        const fake = vcs;
        const refusing = (file, args, opts) => {
            const r = fake(file, args, opts);
            return file === 'gh' && args[1] === 'create' ? { status: 1, stdout: '', stderr: REFUSAL } : (file === 'gh' ? { status: 0, stdout: '', stderr: '' } : r);
        };
        await assert.rejects(main(['notices-pull-request', '--product', product, '--made', made, '--scanned', scanned, '--base', 'dev', '--commit', COMMIT],
            { env: env(), log: (l) => logs.push(l), vcs: refusing }),
        (e) => e instanceof BlockedError && /pull request from foss-notices-2fc6dc388860 into dev not opened/.test(e.message));
        assert.ok(!calls.some((c) => /^git (switch|commit|push)/.test(c)), calls.join('\n'));
        assert.match(summary(), /NOT opened[\s\S]*can_approve_pull_request_reviews=true[\s\S]*gh pr create --repo o\/p --base dev --head foss-notices-2fc6dc388860/);
        assert.ok(logs.some((l) => l.startsWith('::error title=Notices pull request not opened::GitHub Actions may not open pull requests in o/p')));
    });

    it('fails when a git step fails, naming it', async () => {
        put(made, 'foss/notices.json', data({ components: [{ name: 'new' }] }));
        answers['git push'] = { status: 128, stdout: '', stderr: 'remote: Permission denied' };
        await assert.rejects(run(), (e) => e instanceof BlockedError && /pushing the branch \(the job needs permissions: contents: write\) failed/.test(e.message));
        assert.ok(logs.includes('remote: Permission denied'));
    });

    it('refuses missing options, a made file not made, no GITHUB_REPOSITORY and a commit that is no SHA', async () => {
        await assert.rejects(main(['notices-pull-request', '--product', product], { env: env(), log: () => {}, vcs }), /--made is required/);
        fs.rmSync(path.join(made, 'foss', 'notices.json'));
        await assert.rejects(run(), (e) => e instanceof UsageError && /notices\.json not found: make the notices with --out-dir/.test(e.message));
        await assert.rejects(main(['notices-pull-request', '--product', product, '--made', made, '--scanned', scanned, '--base', 'dev', '--commit', COMMIT],
            { env: {}, log: () => {}, vcs }), /GITHUB_REPOSITORY/);
        await assert.rejects(run('--commit', 'main'), /--commit must be a commit SHA/);
        assert.deepEqual(calls, []);
    });
});
