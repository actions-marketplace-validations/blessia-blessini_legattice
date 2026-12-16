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
// The lock files a scan read, and whether a product's are those
// (locks.mjs, docs/notices.md 4.5).
//
// The scan records the SHA-256 of every lock file of the product
// it scanned (lockRecord); notice-additions.json carries the
// record under source.locks. A product's CI then asks: were my
// lock files scanned? (scannedLockProblems): the lock files its
// notices settings name must be in the record, with the same
// content. Line ends do not count (a Windows checkout).
//
// Since 1.4.0 (LGT-REQ-32) the record also names the product's own
// packages in each lock file (ownPackages) and the SHA-256 of the
// file without them (thirdPartySha256). A lock file whose only
// change is in the product's own packages -- a version bump -- then
// still counts as scanned; every other entry counts, a path
// dependency outside the workspace folder included.
//**************************************************************

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { findCargoLock } from './audit-tools.mjs';

/** The lock files Legattice knows, by file name. */
export const LOCK_FILE_NAMES = Object.freeze(['Cargo.lock', 'package-lock.json']);
/** Folders never searched: version control, installed packages, build output. */
const SKIPPED_FOLDERS = new Set(['.git', 'node_modules', 'target']);
const SHA256_RE = /^[0-9a-f]{64}$/;
/** How long `cargo metadata --no-deps` may take. */
const CARGO_TIMEOUT_MS = 120_000;


//**************************************************************
// lockSha256
//**************************************************************
/**
 * The SHA-256 of a lock file's text, line ends as LF.
 * @param {string} file
 * @returns {string} 64 lower-case hex characters
 */
export function lockSha256(file) {
    return sha256(readLf(file));
}
// lockSha256 END **********************************************


const readLf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');


//**************************************************************
// withoutOwnPackages
//**************************************************************
/**
 * A lock file's text without the product's own packages, and which of
 * them were left out (sorted).
 * - Cargo.lock, split into its tables at each header line ([[package]],
 *   [metadata], [[patch.unused]], ...): a [[package]] table without a
 *   `source` line whose name is in `own` is left out; every other table
 *   stays. `own`: at the scan the workspace members, at the check the
 *   recorded own packages.
 * - package-lock.json: at the scan (`own` null) the product itself
 *   (PRODUCT_ITSELF: top-level name and version, packages[""]) and its
 *   workspace folders (keys of packages inside the product's folder,
 *   outside node_modules; a `file:../x` dependency outside it stays);
 *   at the check exactly the recorded ones. The rest is written with
 *   sorted keys.
 * @param {string} file the lock file
 * @param {string[]|null} [own] see above
 * @returns {{text: string, own: string[]}}
 */
export function withoutOwnPackages(file, own = null) {
    const text = readLf(file);
    return path.basename(file) === 'Cargo.lock' ? cargoWithoutOwn(text, own ?? []) : npmWithoutOwn(text, own);
}
// withoutOwnPackages END **************************************


/** The name a lock record gives the product itself in a package-lock.json. */
export const PRODUCT_ITSELF = '(the product)';


/** Cargo.lock without the own [[package]] tables (withoutOwnPackages). */
function cargoWithoutOwn(text, own) {
    const ownNames = new Set(own);
    const left = new Set();
    // Each piece starts at a header line; the first one is what comes before the first table.
    const kept = text.split(/^(?=\[)/m).filter((table) => {
        if (!table.startsWith('[[package]]\n')) return true;
        const name = table.match(/^name = "([^"]+)"$/m)?.[1];
        const isOwn = name !== undefined && ownNames.has(name) && !/^source = /m.test(table);
        if (isOwn) left.add(name);
        return !isOwn;
    });
    return { text: kept.join(''), own: [...left].sort() };
}


/** A package-lock.json key inside the product's folder and outside node_modules: a workspace folder. */
const isWorkspaceFolder = (key) => key !== '' && !/(^|\/)node_modules\//.test(key)
    && !key.startsWith('../') && key !== '..' && !key.startsWith('/') && !/^[A-Za-z]:/.test(key);


/** package-lock.json without the product and its workspace folders (withoutOwnPackages). */
function npmWithoutOwn(text, own) {
    const lock = JSON.parse(text);
    if (lock === null || typeof lock !== 'object' || Array.isArray(lock)) throw new Error('not a package-lock.json');
    const packages = lock.packages && typeof lock.packages === 'object' ? lock.packages : {};
    const hasProduct = 'name' in lock || 'version' in lock || '' in packages;
    const wanted = own === null
        ? [...(hasProduct ? [PRODUCT_ITSELF] : []), ...Object.keys(packages).filter(isWorkspaceFolder)]
        : own;
    const left = new Set();
    for (const key of wanted) {
        if (key === PRODUCT_ITSELF) {
            if (!hasProduct) continue;
            delete lock.name;
            delete lock.version;
            delete packages[''];
        } else if (Object.hasOwn(packages, key)) {
            delete packages[key];
        } else {
            continue;
        }
        left.add(key);
    }
    return { text: stableJson(lock), own: [...left].sort() };
}


/**
 * JSON with the keys of every object sorted: the same data gives the same
 * text. Written key by key on purpose: an object rebuilt with
 * Object.fromEntries would put integer-like keys first again.
 */
function stableJson(value) {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
    if (value !== null && typeof value === 'object') {
        return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}


//**************************************************************
// cargoWorkspaceMembers
//**************************************************************
/**
 * The names of the workspace members of the Cargo.toml beside a
 * Cargo.lock: `cargo metadata --no-deps` (reads the manifests only,
 * no download). Cargo's own rule: a path dependency inside the
 * workspace folder is a member too (its code is in the product's
 * repository, which the scan covers as the product's own); one
 * outside it is not. Throws when cargo fails or is missing.
 * @param {string} manifest the Cargo.toml
 * @returns {string[]}
 */
export function cargoWorkspaceMembers(manifest) {
    const run = spawnSync('cargo', ['metadata', '--no-deps', '--format-version', '1', '--manifest-path', manifest],
        { encoding: 'utf8', timeout: CARGO_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
    if (run.error) throw new Error(`cargo metadata --no-deps: ${run.error.message}`);
    if (run.status !== 0) throw new Error(`cargo metadata --no-deps: ${(run.stderr ?? '').trim() || `exit code ${run.status}`}`);
    const meta = JSON.parse(run.stdout);
    const members = new Set(meta.workspace_members ?? []);
    return (meta.packages ?? []).filter((p) => members.has(p.id)).map((p) => p.name).sort();
}
// cargoWorkspaceMembers END ***********************************


//**************************************************************
// findLockFiles
//**************************************************************
/**
 * Every lock file in a product's tree (LOCK_FILE_NAMES), outside
 * SKIPPED_FOLDERS; symbolic links are not followed.
 * @param {string} root the product's folder
 * @returns {string[]} relative to root, '/'-separated, sorted
 */
export function findLockFiles(root) {
    const found = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (!SKIPPED_FOLDERS.has(entry.name)) walk(full);
            } else if (entry.isFile() && LOCK_FILE_NAMES.includes(entry.name)) {
                found.push(path.relative(root, full).split(path.sep).join('/'));
            }
        }
    };
    walk(path.resolve(root));
    return found.sort();
}
// findLockFiles END *******************************************


//**************************************************************
// lockRecord
//**************************************************************
/**
 * What the scan records: each lock file with its SHA-256 and, when
 * `members` is given (LGT-REQ-32), the product's own packages in it
 * and the SHA-256 without them. When the own packages cannot be told
 * (cargo fails, a lock file is no JSON), that lock file keeps the
 * SHA-256 alone and `warn` says why: the check then compares the whole
 * file, as before 1.4.0.
 * @param {string} root the product's folder
 * @param {{members?: (manifest: string) => string[], warn?: (text: string) => void}} [options]
 *   members: the workspace members of a Cargo.toml (cargoWorkspaceMembers)
 * @returns {{file: string, sha256: string, ownPackages?: string[], thirdPartySha256?: string}[]} sorted by file
 */
export function lockRecord(root, { members = null, warn = () => {} } = {}) {
    return findLockFiles(root).map((file) => {
        const full = path.join(root, file);
        const entry = { file, sha256: lockSha256(full) };
        if (members === null) return entry;
        try {
            const own = path.basename(file) === 'Cargo.lock'
                ? members(path.join(path.dirname(full), 'Cargo.toml'))
                : null;
            const result = withoutOwnPackages(full, own);
            return { ...entry, ownPackages: result.own, thirdPartySha256: sha256(result.text) };
        } catch (e) {
            warn(`${file}: the product's own packages could not be told (${e?.message ?? e}); recorded as a whole`);
            return entry;
        }
    });
}
// lockRecord END **********************************************


//**************************************************************
// validateLockRecord
//**************************************************************
/**
 * Checks the shape of a lock record (a list of { file, sha256 }).
 * @param {unknown} record
 * @param {string} where named in the error
 * @returns {{file: string, sha256: string, ownPackages?: string[], thirdPartySha256?: string}[]}
 * @throws {Error} naming the first malformed entry
 */
export function validateLockRecord(record, where) {
    if (!Array.isArray(record)) throw new Error(`${where}: the lock files must be a list`);
    for (const entry of record) {
        if (typeof entry?.file !== 'string' || !entry.file || !SHA256_RE.test(entry?.sha256 ?? '')) {
            throw new Error(`${where}: each lock file needs "file" and "sha256" (64 hex digits), not ${JSON.stringify(entry)}`);
        }
        // LGT-REQ-32: both or neither.
        const hasOwn = entry.ownPackages !== undefined;
        const hasThirdParty = entry.thirdPartySha256 !== undefined;
        if (hasOwn !== hasThirdParty
            || (hasOwn && (!Array.isArray(entry.ownPackages) || !entry.ownPackages.every((n) => typeof n === 'string')))
            || (hasThirdParty && !SHA256_RE.test(entry.thirdPartySha256))) {
            throw new Error(`${where}: "ownPackages" (a list of names) and "thirdPartySha256" (64 hex digits) go together, not ${JSON.stringify(entry)}`);
        }
    }
    return record;
}
// validateLockRecord END **************************************


//**************************************************************
// settingsLockFiles
//**************************************************************
/**
 * The lock files a product's notices are made from: the Cargo.lock of
 * each cargo manifest (beside it or above it) and the npm lock file.
 * @param {object} config validated notices settings
 * @param {string} root the product's folder
 * @returns {{files: string[], problems: string[]}} files relative to root, sorted;
 *   problems: a cargo manifest without a lock file
 */
export function settingsLockFiles(config, root) {
    const files = new Set();
    const problems = [];
    for (const manifest of config.cargo?.manifests ?? []) {
        const lock = findCargoLock(root, manifest);
        if (lock) files.add(lock);
        else problems.push(`no Cargo.lock for ${manifest}`);
    }
    if (config.npm) files.add(config.npm.lockfile.split(path.sep).join('/'));
    return { files: [...files].sort(), problems };
}
// settingsLockFiles END ***************************************


//**************************************************************
// scannedLockProblems
//**************************************************************
/**
 * Whether the scan that made a notice-additions.json read the product's
 * lock files as they are now. Empty: yes.
 * @param {object|null} additions the notice-additions.json used (null: none)
 * @param {object} config validated notices settings
 * @param {string} root the product's folder
 * @returns {string[]} one sentence per problem
 */
export function scannedLockProblems(additions, config, root) {
    if (!additions) return ['there is no notice-additions.json, so no scan is recorded'];
    const recorded = additions.source?.locks;
    if (recorded === undefined || recorded === null) {
        return ['the notice-additions.json records no lock files: it was made by a scan before Legattice 1.2.0'];
    }
    let record;
    try {
        record = validateLockRecord(recorded, 'notice-additions.json, source.locks');
    } catch (e) {
        return [e.message];
    }
    const byFile = new Map(record.map((r) => [r.file, r]));
    const { files, problems } = settingsLockFiles(config, root);
    for (const file of files) {
        const full = path.join(root, file);
        const scanned = byFile.get(file);
        if (!fs.existsSync(full)) problems.push(`${file} does not exist`);
        else if (!scanned) problems.push(`${file} was not scanned (the scan read ${record.map((r) => r.file).join(', ') || 'no lock file'})`);
        else if (scanned.sha256 !== lockSha256(full) && !onlyOwnChanged(scanned, full)) {
            problems.push(`${file} changed since the scan`);
        }
    }
    return problems;
}
// scannedLockProblems END *************************************


/**
 * Whether a lock file changed only in the product's own packages since
 * the scan (LGT-REQ-32): the record's own packages left out, the rest
 * is as scanned. A record from before 1.4.0, or a file that cannot be
 * read so, never passes here.
 */
function onlyOwnChanged(scanned, full) {
    if (scanned.thirdPartySha256 === undefined) return false;
    try {
        return sha256(withoutOwnPackages(full, scanned.ownPackages).text) === scanned.thirdPartySha256;
    } catch {
        return false;
    }
}
