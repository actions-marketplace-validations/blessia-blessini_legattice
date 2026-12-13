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
// The notices pull request (notices-pr.mjs, docs/notices.md 4.6):
// the decisions of the command notices-pull-request, without I/O
// to Git or GitHub -- which files a scan changed, the names and
// texts of the branch and the pull request, and the commands a
// person runs when GitHub refuses the pull request.
//**************************************************************

import fs from 'node:fs';
import path from 'node:path';

import { additionsDifference, canonicalJson } from './apply-additions.mjs';

/** Characters of the scanned commit in the branch name and the texts. */
export const SHORT_SHA_LENGTH = 12;
/** What GitHub answers when Actions may not open pull requests in the repository. */
const REFUSAL_RE = /not permitted to create or approve pull requests/i;


//**************************************************************
// sameText
//**************************************************************
/** Two texts with the same content, line ends not counted (a Windows checkout). */
const sameText = (a, b) => a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
// sameText END ************************************************


//**************************************************************
// sameNoticesData
//**************************************************************
/**
 * Two notices.json texts with the same content: `additionsSource` (which
 * scan, when, which run) and the order of keys do not count.
 */
function sameNoticesData(made, committed) {
    const strip = (text) => {
        const { additionsSource, ...rest } = JSON.parse(text);
        return canonicalJson(rest);
    };
    try {
        return strip(made) === strip(committed);
    } catch {
        return false; // a committed file that is no JSON is out of date
    }
}
// sameNoticesData END *****************************************


//**************************************************************
// headerMatches
//**************************************************************
/**
 * Whether the committed notices.json was made from the committed
 * additions: its `additionsSource` equals their `source` (key order not
 * counted). A missing notices.json counts as matching -- it is out of date
 * on its own; one that is no JSON does not.
 */
function headerMatches(dataPath, committed) {
    if (!fs.existsSync(dataPath)) return true;
    try {
        const { additionsSource } = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
        return canonicalJson(additionsSource ?? null) === canonicalJson(committed?.source ?? null);
    } catch {
        return false;
    }
}
// headerMatches END *******************************************


//**************************************************************
// changedNoticeFiles
//**************************************************************
/**
 * The product's files a scan changes: each notices output (made under
 * `madeDir`, as `notices --out-dir` writes them) compared with the
 * committed one, and the notice additions -- by content and by the lock
 * files the scan read (source.locks), not by the rest of `source`.
 * When the additions change, notices.json changes with them: its
 * `additionsSource` is the additions' `source`, and `notices --check`
 * compares the whole file. A committed notices.json whose
 * `additionsSource` is not the committed additions' `source` (left behind
 * by an earlier pull request) is out of date too: both files come again,
 * from this scan, so that the next `notices --check` passes.
 * @param {{root: string, madeDir: string, outputs: string[], dataFile: string,
 *   additionsFile: string, committed: object|null, scanned: object}} input
 *   outputs: relative paths (outputFiles); dataFile: the notices.json among them
 * @returns {string[]} the changed files, relative to the product, in the order given
 * @throws {Error} when a made file is missing
 */
export function changedNoticeFiles({ root, madeDir, outputs, dataFile, additionsFile, committed, scanned }) {
    const locks = (data) => canonicalJson(data?.source?.locks ?? null);
    const additionsChanged = !committed || !additionsDifference(committed, scanned).equal || locks(committed) !== locks(scanned)
        || !headerMatches(path.join(root, dataFile), committed);
    const changed = [];
    for (const rel of outputs) {
        const made = path.join(madeDir, rel);
        if (!fs.existsSync(made)) throw new Error(`${made} not found: make the notices with --out-dir ${madeDir} first`);
        const file = path.join(root, rel);
        const madeText = fs.readFileSync(made, 'utf8');
        const committedText = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
        const same = committedText !== null
            && (rel === dataFile ? !additionsChanged && sameNoticesData(madeText, committedText) : sameText(madeText, committedText));
        if (!same) changed.push(rel);
    }
    if (additionsChanged) changed.push(additionsFile);
    return changed;
}
// changedNoticeFiles END **************************************


//**************************************************************
// pullRequestTexts
//**************************************************************
/**
 * Branch, commit and pull-request texts for a scanned commit: one branch
 * per scanned commit, so a re-run finds what an earlier run made.
 * @param {{commit: string, ref: string, base: string, changed: string[], runUrl: string|null}} input
 * @returns {{branch: string, title: string, body: string}}
 */
export function pullRequestTexts({ commit, ref, base, changed, runUrl }) {
    const short = commit.slice(0, SHORT_SHA_LENGTH);
    const made = runUrl ? ` Made by run ${runUrl}.` : '';
    return {
        branch: `foss-notices-${short}`,
        title: `CHORE: Third-party notices from the FOSS scan of ${ref} (${short})`,
        body: `The FOSS scan of ${ref} at ${short} changes these files on ${base}: ${changed.join(', ')}.`
            + ` This brings them as the scan made them; merging is the approval.${made}`,
    };
}
// pullRequestTexts END ****************************************


//**************************************************************
// isRefusal
//**************************************************************
/** GitHub refused because Actions may not open pull requests in the repository. */
export const isRefusal = (stderr) => REFUSAL_RE.test(stderr ?? '');
// isRefusal END ***********************************************


//**************************************************************
// shellQuote
//**************************************************************
/**
 * A word in double quotes for both bash and PowerShell: the characters
 * either shell would expand inside them are left out (the texts are
 * Legattice's own, so nothing of meaning is lost).
 */
const shellQuote = (text) => `"${String(text).replace(/["`$\\]/g, '')}"`;
// shellQuote END **********************************************


//**************************************************************
// refusedCheatSheet
//**************************************************************
/**
 * The job-summary section when the pull request was not opened: why, and
 * the commands that open it by hand. They name the repository (--repo),
 * so they run in any folder -- no clone needed -- with `gh` logged in as
 * someone who may write to it; the same lines work in bash and PowerShell.
 * @param {{repository: string, base: string, branch: string, title: string, body: string,
 *   refused: boolean, serverUrl: string}} input refused: GitHub refused (the setting)
 * @returns {string} Markdown
 */
export function refusedCheatSheet({ repository, base, branch, title, body, refused, serverUrl }) {
    const create = `gh pr create --repo ${repository} --base ${base} --head ${branch} --title ${shellQuote(title)} --body ${shellQuote(body)}`;
    const setting = `${serverUrl}/${repository}/settings/actions`;
    const lines = [
        '## Legattice: notices pull request NOT opened',
        '',
        refused
            ? `GitHub Actions may not open pull requests in ${repository}. The branch \`${branch}\` is pushed.`
            : `\`gh pr create\` failed (the step's log says why). The branch \`${branch}\` is pushed.`,
        '',
        '### What to do now',
        '',
        'In any terminal, in any folder, with `gh` logged in as someone who may write to the repository:',
        '',
        '```sh',
    ];
    if (refused) {
        lines.push(
            '# 1. Read the setting (can_approve_pull_request_reviews: false is the cause)',
            `gh api repos/${repository}/actions/permissions/workflow`,
            '# 2. Allow GitHub Actions to create pull requests; keeps the default token permissions as they are',
            `gh api -X PUT repos/${repository}/actions/permissions/workflow -f default_workflow_permissions="$(gh api repos/${repository}/actions/permissions/workflow --jq .default_workflow_permissions)" -F can_approve_pull_request_reviews=true`,
            '# 3. Open this pull request now (or re-run the failed job: it reuses the pushed branch)',
        );
    } else {
        lines.push('# Open the pull request by hand (or fix the cause and re-run the failed job: it reuses the pushed branch)');
    }
    lines.push(create, '```', '');
    if (refused) lines.push(`Without a terminal: ${setting}, box "Workflow permissions", tick "Allow GitHub Actions to create and approve pull requests", Save.`, '');
    return lines.join('\n');
}
// refusedCheatSheet END ***************************************
