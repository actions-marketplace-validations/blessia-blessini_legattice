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
// Tests of the scanned lock files: src/notices/locks.mjs, the
// command `locks` and `notices --require-scan` of src/scan/cli.mjs.
//**************************************************************

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { BlockedError, main, UsageError } from '../../src/scan/cli.mjs';
import {
    findLockFiles, lockRecord, lockSha256, scannedLockProblems, settingsLockFiles, validateLockRecord,
} from '../../src/notices/locks.mjs';

const CARGO_LOCK = 'version = 4\n\n[[package]]\nname = "app"\nversion = "0.1.0"\n';
/** `cargo metadata` of a product without dependencies. */
const APP_ONLY = {
    packages: [{ id: 'path+file:///product#app@0.1.0', name: 'app', version: '0.1.0', source: null, license: 'MIT', authors: [], manifest_path: '/product/Cargo.toml', targets: [{ kind: ['bin'] }] }],
    resolve: { root: 'path+file:///product#app@0.1.0', nodes: [{ id: 'path+file:///product#app@0.1.0', deps: [] }] },
};
const CONFIG = { format: 1, product: { name: 'demo-cli' }, cargo: { manifests: ['Cargo.toml'] }, additions: 'foss/notice-additions.json' };


describe('locks.mjs', () => {
    let product;
    const put = (rel, text) => {
        fs.mkdirSync(path.dirname(path.join(product, rel)), { recursive: true });
        fs.writeFileSync(path.join(product, rel), text);
    };

    beforeEach(() => { product = fs.mkdtempSync(path.join(os.tmpdir(), 'legattice-locks-')); });
    afterEach(() => fs.rmSync(product, { recursive: true, force: true }));

    it('finds every lock file, sorted, outside .git, node_modules and target', () => {
        put('Cargo.lock', CARGO_LOCK);
        put('web/package-lock.json', '{}\n');
        put('node_modules/x/package-lock.json', '{}\n');
        put('target/debug/Cargo.lock', CARGO_LOCK);
        put('.git/Cargo.lock', CARGO_LOCK);
        put('Cargo.lock.bak', CARGO_LOCK);
        assert.deepEqual(findLockFiles(product), ['Cargo.lock', 'web/package-lock.json']);
    });

    it('hashes the text with line ends as LF, so a Windows checkout gives the same record', () => {
        put('a/Cargo.lock', CARGO_LOCK);
        put('b/Cargo.lock', CARGO_LOCK.replace(/\n/g, '\r\n'));
        const sha = lockSha256(path.join(product, 'a', 'Cargo.lock'));
        assert.match(sha, /^[0-9a-f]{64}$/);
        assert.equal(lockSha256(path.join(product, 'b', 'Cargo.lock')), sha);
        assert.deepEqual(lockRecord(product), [{ file: 'a/Cargo.lock', sha256: sha }, { file: 'b/Cargo.lock', sha256: sha }]);
    });

    it('takes the settings\' lock files: a workspace member\'s Cargo.lock above it, and the npm lock file', () => {
        put('Cargo.lock', CARGO_LOCK);
        const config = { cargo: { manifests: ['crates/cli/Cargo.toml', 'Cargo.toml'] }, npm: { lockfile: 'package-lock.json', manifest: 'package.json' } };
        assert.deepEqual(settingsLockFiles(config, product), { files: ['Cargo.lock', 'package-lock.json'], problems: [] });
        fs.rmSync(path.join(product, 'Cargo.lock'));
        assert.deepEqual(settingsLockFiles({ cargo: { manifests: ['Cargo.toml'] } }, product).problems, ['no Cargo.lock for Cargo.toml']);
    });

    it('says whether the scan read the lock files as they are: same, changed, not scanned, no record, no additions', () => {
        put('Cargo.lock', CARGO_LOCK);
        const record = lockRecord(product);
        const additions = (locks) => ({ format: 1, source: { locks }, additions: [] });
        assert.deepEqual(scannedLockProblems(additions(record), CONFIG, product), []);
        put('Cargo.lock', `${CARGO_LOCK}\n[[package]]\nname = "new"\n`);
        assert.deepEqual(scannedLockProblems(additions(record), CONFIG, product), ['Cargo.lock changed since the scan']);
        assert.deepEqual(scannedLockProblems(additions([]), CONFIG, product), ['Cargo.lock was not scanned (the scan read no lock file)']);
        assert.match(scannedLockProblems({ format: 1, source: {}, additions: [] }, CONFIG, product)[0], /records no lock files: .*before Legattice 1\.2\.0/);
        assert.match(scannedLockProblems(null, CONFIG, product)[0], /no notice-additions\.json/);
        assert.match(scannedLockProblems(additions([{ file: 'Cargo.lock' }]), CONFIG, product)[0], /needs "file" and "sha256"/);
    });

    it('refuses a record that is not a list of { file, sha256 }', () => {
        assert.throws(() => validateLockRecord({}, 'x'), /x: the lock files must be a list/);
        assert.throws(() => validateLockRecord([{ file: '', sha256: 'a'.repeat(64) }], 'x'), /needs "file"/);
        assert.deepEqual(validateLockRecord([], 'x'), []);
    });
});


describe('locks command and notices --require-scan', () => {
    let base;
    let product;
    let logs;
    const env = () => ({ GITHUB_STEP_SUMMARY: path.join(base, 'summary.md') });
    const notices = (...args) => main(['notices', '--product', product, ...args],
        { env: env(), log: (l) => logs.push(l), today: '2026-12-12', cargoMetadata: async () => APP_ONLY });
    const additionsFile = () => path.join(product, 'foss', 'notice-additions.json');
    const writeAdditions = (locks) => fs.writeFileSync(additionsFile(),
        JSON.stringify({ format: 1, source: { product: { repository: 'o/p', ref: 'a' }, ...(locks ? { locks } : {}) }, additions: [] }));

    beforeEach(() => {
        base = fs.mkdtempSync(path.join(os.tmpdir(), 'legattice-require-scan-'));
        product = path.join(base, 'product');
        fs.mkdirSync(path.join(product, 'foss'), { recursive: true });
        fs.writeFileSync(path.join(product, 'foss', 'notices-config.json'), JSON.stringify(CONFIG));
        fs.writeFileSync(path.join(product, 'Cargo.toml'), '[package]\nname = "app"\n');
        fs.writeFileSync(path.join(product, 'Cargo.lock'), CARGO_LOCK);
        logs = [];
    });
    afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

    it('locks writes the record the scan hands to topics --locks', async () => {
        const out = path.join(base, 'out', 'locks.json');
        await main(['locks', '--product', product, '--out', out], { log: (l) => logs.push(l) });
        assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { format: 1, locks: lockRecord(product) });
        assert.match(logs.at(-1), /^locks: Cargo\.lock -> /);
        await assert.rejects(main(['locks', '--product', product], { log: () => {} }), /--out is required/);
        await assert.rejects(main(['locks', '--product', path.join(base, 'none'), '--out', out], { log: () => {} }),
            (e) => e instanceof UsageError && /is not a folder/.test(e.message));
    });

    it('passes when the scan read this Cargo.lock, with --check too', async () => {
        writeAdditions(lockRecord(product));
        await notices('--require-scan');
        await notices('--check', '--require-scan');
        assert.match(logs.at(-1), /are up to date \(0 components\)/); // the product's own crate is not a component
    });

    it('fails before writing anything when Cargo.lock changed since the scan, and says so in the summary', async () => {
        writeAdditions(lockRecord(product));
        fs.appendFileSync(path.join(product, 'Cargo.lock'), '\n[[package]]\nname = "new"\n');
        await assert.rejects(notices('--require-scan'),
            (e) => e instanceof BlockedError && /not the ones the last scan read: run the FOSS scan/.test(e.message));
        assert.equal(fs.existsSync(path.join(product, 'THIRD-PARTY-NOTICES.md')), false);
        assert.ok(logs.includes('::error title=Not scanned::Cargo.lock changed since the scan'), logs.join('\n'));
        assert.match(fs.readFileSync(path.join(base, 'summary.md'), 'utf8'), /Cargo\.lock changed since the scan/);
    });

    it('fails on additions without a lock record or without an additions file; without the option nothing is asked', async () => {
        writeAdditions(null);
        await assert.rejects(notices('--require-scan'), BlockedError);
        await notices();
        fs.rmSync(additionsFile());
        await assert.rejects(notices('--require-scan'), BlockedError);
        assert.ok(logs.some((l) => /no notice-additions\.json, so no scan is recorded/.test(l)));
    });
});
