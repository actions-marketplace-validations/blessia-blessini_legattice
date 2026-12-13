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
//**************************************************************

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { findCargoLock } from './audit-tools.mjs';

/** The lock files Legattice knows, by file name. */
export const LOCK_FILE_NAMES = Object.freeze(['Cargo.lock', 'package-lock.json']);
/** Folders never searched: version control, installed packages, build output. */
const SKIPPED_FOLDERS = new Set(['.git', 'node_modules', 'target']);
const SHA256_RE = /^[0-9a-f]{64}$/;


//**************************************************************
// lockSha256
//**************************************************************
/**
 * The SHA-256 of a lock file's text, line ends as LF.
 * @param {string} file
 * @returns {string} 64 lower-case hex characters
 */
export function lockSha256(file) {
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}
// lockSha256 END **********************************************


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
 * What the scan records: each lock file with its SHA-256.
 * @param {string} root the product's folder
 * @returns {{file: string, sha256: string}[]} sorted by file
 */
export function lockRecord(root) {
    return findLockFiles(root).map((file) => ({ file, sha256: lockSha256(path.join(root, file)) }));
}
// lockRecord END **********************************************


//**************************************************************
// validateLockRecord
//**************************************************************
/**
 * Checks the shape of a lock record (a list of { file, sha256 }).
 * @param {unknown} record
 * @param {string} where named in the error
 * @returns {{file: string, sha256: string}[]}
 * @throws {Error} naming the first malformed entry
 */
export function validateLockRecord(record, where) {
    if (!Array.isArray(record)) throw new Error(`${where}: the lock files must be a list`);
    for (const entry of record) {
        if (typeof entry?.file !== 'string' || !entry.file || !SHA256_RE.test(entry?.sha256 ?? '')) {
            throw new Error(`${where}: each lock file needs "file" and "sha256" (64 hex digits), not ${JSON.stringify(entry)}`);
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
    const byFile = new Map(record.map((r) => [r.file, r.sha256]));
    const { files, problems } = settingsLockFiles(config, root);
    for (const file of files) {
        const full = path.join(root, file);
        if (!fs.existsSync(full)) problems.push(`${file} does not exist`);
        else if (!byFile.has(file)) problems.push(`${file} was not scanned (the scan read ${record.map((r) => r.file).join(', ') || 'no lock file'})`);
        else if (byFile.get(file) !== lockSha256(full)) problems.push(`${file} changed since the scan`);
    }
    return problems;
}
// scannedLockProblems END *************************************
