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
// Running the audit tools (audit-tools.mjs)
//
// The audit command's reports, when the product gives none: `npm
// audit --json` (GitHub advisory database) on the settings' npm
// lock file, and `cargo audit --json` (RustSec) on the Cargo.lock
// of each of the settings' cargo manifests (docs/notices.md, 7).
// Sorting the findings is audit.mjs.
//**************************************************************

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Time limit per tool run: cargo audit fetches the RustSec database first. */
export const AUDIT_TIMEOUT_MS = 10 * 60 * 1000;
/**
 * The cargo-audit release `audit --install-tools` installs where cargo-audit
 * is missing: its release binary for Linux x64, pinned by version and SHA-256
 * (one pin for every product, docs/notices.md 7). Other platforms install
 * cargo-audit themselves.
 */
export const CARGO_AUDIT_RELEASE = Object.freeze({
    version: '0.22.2',
    target: 'x86_64-unknown-linux-gnu',
    sha256: 'ab28a1bdb54db4d5d8ad5981cf1f959410370b3d28250dbd35f6a44248620e39',
});
/** Time limit of the download of the cargo-audit release. */
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;
/** npm audit reads the lock file only, development packages included: the audit decides what ships. */
const NPM_AUDIT = 'npm audit --json --package-lock-only';


//**************************************************************
// findCargoLock
//**************************************************************
/**
 * The Cargo.lock of a manifest: beside it, or in the nearest folder above
 * it, up to the product's root (a workspace member's lock file is the
 * workspace's).
 * @param {string} root the product's root folder
 * @param {string} manifest a Cargo.toml, relative to root
 * @returns {string|null} relative to root, '/'-separated; null when there is none
 */
export function findCargoLock(root, manifest) {
    const top = path.resolve(root);
    for (let dir = path.dirname(path.resolve(top, manifest)); ; dir = path.dirname(dir)) {
        // Never look outside the root, not even a sibling whose name starts like it.
        const rel = path.relative(top, dir);
        if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
        const lock = path.join(dir, 'Cargo.lock');
        if (fs.existsSync(lock)) return path.relative(top, lock).split(path.sep).join('/');
        if (dir === top) return null;
    }
}
// findCargoLock END *******************************************


//**************************************************************
// auditTools
//**************************************************************
/**
 * The tool runs the settings ask for: npm audit in the npm lock file's
 * folder, cargo audit once per distinct Cargo.lock. npm goes through a
 * shell because on Windows it is a .cmd script; its command line is one
 * constant string (Node deprecates arguments next to `shell`, DEP0190).
 * @param {object} config validated settings
 * @param {string} root the product's root folder
 * @param {string|null} [cargoAudit] a cargo-audit binary to run instead of `cargo audit` (installCargoAudit)
 * @returns {{tools: {ecosystem: string, label: string, file: string, args: string[], shell: boolean, cwd: string}[], errors: string[]}}
 *   errors: a cargo manifest without a lock file
 */
export function auditTools(config, root, cargoAudit = null) {
    const tools = [];
    const errors = [];
    if (config.npm) {
        tools.push({ ecosystem: 'npm', label: 'npm audit', file: NPM_AUDIT, args: [], shell: true, cwd: path.resolve(root, path.dirname(config.npm.lockfile)) });
    }
    const locks = new Set();
    for (const manifest of config.cargo?.manifests ?? []) {
        const lock = findCargoLock(root, manifest);
        if (lock) locks.add(lock);
        else errors.push(`cargo audit: no Cargo.lock for ${manifest}`);
    }
    for (const lock of [...locks].sort()) {
        // The binary takes its subcommand name first, as cargo passes it.
        tools.push({ ecosystem: 'cargo', label: `cargo audit (${lock})`, file: cargoAudit ?? 'cargo', args: ['audit', '--json', '--file', lock], shell: false, cwd: path.resolve(root) });
    }
    return { tools, errors };
}
// auditTools END **********************************************


//**************************************************************
// installCargoAudit
//**************************************************************
/**
 * audit --install-tools: null when `cargo audit` already runs; else, on
 * Linux x64, downloads CARGO_AUDIT_RELEASE into `dir`, checks its SHA-256,
 * unpacks it and returns the binary's path. Never a build, never a
 * third-party action; with a time limit on each step.
 * @param {{dir: string, exec?: typeof execFileAsync, download?: (url: string) => Promise<Buffer>,
 *   platform?: string, arch?: string}} input injectable for tests
 * @returns {Promise<string|null>}
 * @throws {Error} when it is missing and cannot be installed (the audit then reports "not audited")
 */
export async function installCargoAudit({ dir, exec = execFileAsync, download = downloadBytes, platform = process.platform, arch = process.arch }) {
    try {
        await exec('cargo', ['audit', '--version'], { timeout: 60 * 1000 });
        return null;
    } catch {
        // Not installed: install it below.
    }
    const { version, target, sha256 } = CARGO_AUDIT_RELEASE;
    if (platform !== 'linux' || arch !== 'x64') throw new Error(`cargo-audit is not installed, and --install-tools has a release only for Linux x64 (here: ${platform} ${arch})`);
    const name = `cargo-audit-${target}-v${version}`;
    const url = `https://github.com/rustsec/rustsec/releases/download/cargo-audit%2Fv${version}/${name}.tgz`;
    const bytes = await download(url);
    const actual = crypto.createHash('sha256').update(bytes).digest('hex');
    if (actual !== sha256) throw new Error(`cargo-audit ${version}: the download has SHA-256 ${actual}, not the pinned ${sha256}`);
    fs.mkdirSync(dir, { recursive: true });
    const archive = path.join(dir, `${name}.tgz`);
    fs.writeFileSync(archive, bytes);
    await exec('tar', ['-xzf', archive, '-C', dir], { timeout: 60 * 1000 });
    const binary = path.join(dir, name, 'cargo-audit');
    if (!fs.existsSync(binary)) throw new Error(`cargo-audit ${version}: ${name}.tgz holds no ${name}/cargo-audit`);
    fs.chmodSync(binary, 0o755);
    return binary;
}
// installCargoAudit END ***************************************


//**************************************************************
// downloadBytes
//**************************************************************
/** A URL's body, with a time limit; fails on a status other than 2xx. */
async function downloadBytes(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout(INSTALL_TIMEOUT_MS), redirect: 'follow' });
    if (!response.ok) throw new Error(`download of ${url} failed: HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
}
// downloadBytes END *******************************************


//**************************************************************
// runAuditTool
//**************************************************************
/**
 * Runs one audit tool and returns what it printed. Both tools exit 1 when
 * they find a vulnerability, so a non-zero exit with output on stdout is a
 * report, not a failure. A run stopped at the time limit or by a signal is a
 * failure, even with partial output. The limit is a timer of its own: it
 * settles the run at the limit even when a grandchild (npm under the shell,
 * cargo-audit under cargo) keeps the output pipes open, stops the direct
 * child and closes this side of its pipes, so this process can still exit; a
 * grandchild left running ends with the CI job.
 * @param {{label: string, file: string, args: string[], shell: boolean, cwd: string}} tool from auditTools
 * @param {typeof execFileAsync} [exec] injectable for tests
 * @param {number} [limitMs] the time limit, injectable for tests
 * @returns {Promise<string>} the report
 * @throws {Error} when the tool cannot run or prints nothing
 */
export async function runAuditTool(tool, exec = execFileAsync, limitMs = AUDIT_TIMEOUT_MS) {
    let timer;
    try {
        const running = exec(tool.file, tool.args, { cwd: tool.cwd, shell: tool.shell, maxBuffer: 64 * 1024 * 1024 });
        const limit = new Promise((_, reject) => {
            timer = setTimeout(() => {
                const child = running.child;
                child?.kill();
                // A grandchild may hold the pipes; closing this side lets this process exit.
                for (const stream of [child?.stdin, child?.stdout, child?.stderr]) stream?.destroy();
                child?.unref?.();
                reject(Object.assign(new Error('time limit'), { killed: true }));
            }, limitMs);
        });
        const { stdout } = await Promise.race([running, limit]);
        if (stdout.trim()) return stdout;
        throw Object.assign(new Error('no output'), { stdout, stderr: '' });
    } catch (e) {
        if (e.killed) throw new Error(`${tool.label} failed: did not finish within ${limitMs / 1000} seconds`);
        if (e.signal) throw new Error(`${tool.label} failed: stopped by ${e.signal}`);
        if (typeof e.stdout === 'string' && e.stdout.trim()) return e.stdout;
        // cargo puts a "help:" line after its "error:" line; the error says more.
        const lines = (e.stderr?.toString().trim() || e.message || '').toString().trim().split('\n').map((l) => l.trim());
        throw new Error(`${tool.label} failed: ${lines.find((l) => /^error\b/i.test(l)) ?? lines.pop()}`);
    } finally {
        clearTimeout(timer);
    }
}
// runAuditTool END ********************************************


//**************************************************************
// runAuditTools
//**************************************************************
/**
 * Runs every tool, one after the other.
 * @param {object[]} tools from auditTools
 * @param {typeof execFileAsync} [exec] injectable for tests
 * @returns {Promise<{reports: {ecosystem: string, label: string, text: string}[], errors: string[]}>}
 *   errors: the tools that could not report (the audit then says "not audited")
 */
export async function runAuditTools(tools, exec = execFileAsync) {
    const reports = [];
    const errors = [];
    for (const tool of tools) {
        try {
            reports.push({ ecosystem: tool.ecosystem, label: tool.label, text: await runAuditTool(tool, exec) });
        } catch (e) {
            errors.push(e.message);
        }
    }
    return { reports, errors };
}
// runAuditTools END *******************************************
