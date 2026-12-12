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
// The Microsoft Store package of a Windows program (msix.mjs)
//
// The Store signs an MSIX package itself and accepts it unsigned;
// an unsigned Win32 installer it rejects (policy 10.2.9). This
// makes one unsigned .msix per processor architecture from the
// product's manifest template and files (settings "msix",
// docs/notices.md, 9), always with the product's third-party
// notices inside, packs it with makeappx (Windows SDK), unpacks it
// again and checks that every file is there; and bundles the
// architectures into one .msixbundle. The manifest gets the
// 4-part version the Store wants (revision 0) and the
// architecture; its identity (name, publisher) is the product's,
// as the Store assigned it.
//**************************************************************
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The processor architectures a package can be made for. */
export const MSIX_ARCHES = Object.freeze(['x64', 'arm64']);
/** Inside a package the manifest has this name (makeappx requires it). */
export const PACKAGE_MANIFEST = 'AppxManifest.xml';
/** Time limit of one makeappx run. */
export const MAKEAPPX_TIMEOUT_MS = 10 * 60 * 1000;
/** The largest part of a package version (16 bits). */
const MAX_VERSION_PART = 65535;


//**************************************************************
// msixVersion
//**************************************************************
/**
 * The 4-part package version of a product version: `0.7.51` ->
 * `0.7.51.0`. The Store wants revision 0 and parts of at most 65535;
 * a pre-release suffix has no place in it.
 * @param {string} version major[.minor[.patch]]
 * @returns {string}
 * @throws {Error} for anything else
 */
export function msixVersion(version) {
    const parts = String(version ?? '').split('.');
    const ok = parts.length >= 1 && parts.length <= 3
        && parts.every((p) => /^(0|[1-9][0-9]*)$/.test(p) && Number(p) <= MAX_VERSION_PART);
    if (!ok) throw new Error(`version ${version} cannot be a package version: give major[.minor[.patch]], numbers up to ${MAX_VERSION_PART}, no suffix`);
    while (parts.length < 3) parts.push('0');
    return `${parts.join('.')}.0`;
}
// msixVersion END *********************************************


//**************************************************************
// packagePath
//**************************************************************
/** A path inside the package: relative, '/'-separated, never leaving it. */
function packagePath(to, where) {
    const text = String(to ?? '').replace(/\\/g, '/');
    const norm = path.posix.normalize(text);
    if (!text || path.posix.isAbsolute(text) || /^[A-Za-z]:/.test(text) || norm === '.' || norm.startsWith('../') || norm === '..') {
        throw new Error(`${where}: "${to}" must be a path inside the package`);
    }
    return norm;
}
// packagePath END *********************************************


//**************************************************************
// validateMsixConfig
//**************************************************************
/**
 * Checks the settings "msix" (docs/notices.md, 9): the manifest template
 * and the files to pack, each { "from": path in the product (a file, or a
 * folder copied whole), "to": path in the package }.
 * @param {unknown} msix
 * @returns {{manifest: string, files: {from: string, to: string}[]}}
 * @throws {Error} naming the first malformed field
 */
export function validateMsixConfig(msix) {
    const fail = (what) => { throw new Error(`notices settings: "msix"${what}`); };
    if (msix === undefined) fail(' is missing: name the manifest template and the files to pack (docs/notices.md, 9)');
    if (!msix || typeof msix !== 'object' || Array.isArray(msix)) fail(' must be an object');
    if (typeof msix.manifest !== 'string' || !msix.manifest) fail('.manifest must be the path of the manifest template');
    if (!Array.isArray(msix.files) || !msix.files.length) fail('.files must list at least the program: { "from", "to" }');
    const files = msix.files.map((f, i) => {
        if (!f || typeof f.from !== 'string' || !f.from || typeof f.to !== 'string') fail(`.files[${i}] must be { "from", "to" }`);
        let to;
        try {
            to = packagePath(f.to, `"msix".files[${i}].to`);
        } catch (e) {
            fail(`.files[${i}].to: "${f.to}" must be a path inside the package`);
        }
        if (to.toLowerCase() === PACKAGE_MANIFEST.toLowerCase()) fail(`.files[${i}].to: ${PACKAGE_MANIFEST} is the manifest's place`);
        return { from: f.from, to };
    });
    return { manifest: msix.manifest, files };
}
// validateMsixConfig END **************************************


//**************************************************************
// stampManifest
//**************************************************************
/**
 * The manifest template with the package version and architecture set on
 * its one <Identity> element (added when the template has none).
 * @param {string} xml
 * @param {{version: string, arch: string}} stamp 4-part version, x64 | arm64
 * @returns {string}
 * @throws {Error} unless there is exactly one <Identity> element
 */
export function stampManifest(xml, { version, arch }) {
    const text = String(xml).replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
    const found = [...text.matchAll(/<Identity\b[^>]*>/g)];
    if (found.length !== 1) throw new Error(`the manifest must have exactly one <Identity> element, it has ${found.length}`);
    const { index } = found[0];
    let element = xml.slice(index, index + found[0][0].length);
    const setAttr = (el, name, value) => {
        const re = new RegExp(`(\\s${name}\\s*=\\s*)("[^"]*"|'[^']*')`);
        if (re.test(el)) return el.replace(re, `$1"${value}"`);
        return el.replace(/\s*(\/?>)$/, ` ${name}="${value}" $1`);
    };
    element = setAttr(element, 'Version', version);
    element = setAttr(element, 'ProcessorArchitecture', arch);
    return xml.slice(0, index) + element + xml.slice(index + found[0][0].length);
}
// stampManifest END *******************************************


//**************************************************************
// listFiles
//**************************************************************
/** Every file under a folder, relative, '/'-separated, sorted. */
function listFiles(dir, prefix = '') {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) out.push(...listFiles(path.join(dir, entry.name), rel));
        else if (entry.isFile()) out.push(rel);
    }
    return out;
}
// listFiles END ***********************************************


//**************************************************************
// stageMsix
//**************************************************************
/**
 * Lays out the package's content in `dir` (emptied first): the stamped
 * manifest as AppxManifest.xml, each file of the settings, and the
 * product's notices at the package root under their own name. Checks
 * every source before anything is written.
 * @param {{root: string, msix: object, notices: string, version: string, arch: string, dir: string}} input
 *   msix: validateMsixConfig's result; notices: path of the notices, relative to root
 * @returns {string[]} the package's files, relative, '/'-separated, sorted
 * @throws {Error} on a missing source or two files with one place
 */
export function stageMsix({ root, msix, notices, version, arch, dir }) {
    const manifestFile = path.resolve(root, msix.manifest);
    if (!fs.existsSync(manifestFile)) throw new Error(`${manifestFile} not found: the manifest template of "msix"`);
    const noticesFile = path.resolve(root, notices);
    if (!fs.existsSync(noticesFile)) throw new Error(`${noticesFile} not found: make the notices first (docs/notices.md, 1); a package never goes without them`);
    const copies = [];
    for (const f of msix.files) {
        const from = path.resolve(root, f.from);
        if (!fs.existsSync(from)) throw new Error(`${from} not found ("msix".files, to ${f.to})`);
        if (fs.statSync(from).isDirectory()) {
            const inside = listFiles(from);
            if (!inside.length) throw new Error(`${from} is an empty folder ("msix".files, to ${f.to})`);
            for (const rel of inside) copies.push([path.join(from, rel), `${f.to}/${rel}`]);
        } else {
            copies.push([from, f.to]);
        }
    }
    const noticesName = path.basename(noticesFile);
    if (!copies.some(([, to]) => to === noticesName)) copies.push([noticesFile, noticesName]);
    const places = new Map();
    for (const [from, to] of copies) {
        const key = to.toLowerCase();
        if (places.has(key)) throw new Error(`two files for ${to} in the package: ${places.get(key)} and ${from}`);
        places.set(key, from);
    }
    const manifest = stampManifest(fs.readFileSync(manifestFile, 'utf8'), { version, arch });

    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, PACKAGE_MANIFEST), manifest);
    for (const [from, to] of copies) {
        const dest = path.join(dir, ...to.split('/'));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(from, dest);
    }
    return [PACKAGE_MANIFEST, ...copies.map(([, to]) => to)].sort();
}
// stageMsix END ***********************************************


//**************************************************************
// findMakeappx
//**************************************************************
/**
 * makeappx.exe of the Windows SDK: on PATH, else the newest one under
 * "Windows Kits\10\bin" (its x64 build, which arm64 Windows runs too).
 * @param {{env?: object, platform?: string, exists?: (f: string) => boolean, listDir?: (d: string) => string[]}} [deps]
 * @returns {string|null}
 */
export function findMakeappx({ env = process.env, platform = process.platform, exists = fs.existsSync, listDir = (d) => fs.readdirSync(d) } = {}) {
    if (platform !== 'win32') return null;
    for (const dir of String(env.PATH ?? env.Path ?? '').split(';').filter(Boolean)) {
        const file = path.win32.join(dir, 'makeappx.exe');
        if (exists(file)) return file;
    }
    const kits = path.win32.join(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Windows Kits', '10', 'bin');
    let versions;
    try {
        versions = listDir(kits);
    } catch {
        return null;
    }
    const byVersion = (a, b) => {
        const pa = a.split('.').map(Number);
        const pb = b.split('.').map(Number);
        for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
            if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pb[i] ?? 0) - (pa[i] ?? 0);
        }
        return 0;
    };
    for (const v of versions.filter((n) => /^\d+(\.\d+)*$/.test(n)).sort(byVersion)) {
        const file = path.win32.join(kits, v, 'x64', 'makeappx.exe');
        if (exists(file)) return file;
    }
    return null;
}
// findMakeappx END ********************************************


//**************************************************************
// runMakeappx
//**************************************************************
/** One makeappx run, with its time limit: {status, stdout, stderr}. */
export function runMakeappx(file, args) {
    const r = spawnSync(file, args, { encoding: 'utf8', timeout: MAKEAPPX_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
    if (r.error) return { status: null, stdout: '', stderr: String(r.error.message) };
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
// runMakeappx END *********************************************


//**************************************************************
// mustRun
//**************************************************************
/** Runs makeappx; throws with its output when it fails. */
function mustRun(run, makeappx, args, what) {
    const r = run(makeappx, args);
    if (r.status !== 0) {
        const output = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim();
        throw new Error(`makeappx ${args[0]} failed (${what}, exit ${r.status ?? 'none: not run or time limit'})${output ? `:\n${output}` : ''}`);
    }
}
// mustRun END *************************************************


//**************************************************************
// packMsix
//**************************************************************
/**
 * Packs the staged folder into an unsigned .msix, unpacks it again into a
 * temporary folder and checks that every staged file is inside, byte for
 * byte.
 * @param {{makeappx: string, dir: string, files: string[], out: string, run?: Function, tmp?: string}} input
 * @throws {Error} when makeappx fails or a file is missing or different
 */
export function packMsix({ makeappx, dir, files, out, run = runMakeappx, tmp = os.tmpdir() }) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    mustRun(run, makeappx, ['pack', '/d', dir, '/p', out, '/o'], `packing ${out}`);
    if (!fs.existsSync(out)) throw new Error(`makeappx pack wrote no ${out}`);
    const check = fs.mkdtempSync(path.join(tmp, 'legattice-msix-'));
    try {
        mustRun(run, makeappx, ['unpack', '/p', out, '/d', check, '/o'], `checking ${out}`);
        for (const rel of files) {
            const inside = path.join(check, ...rel.split('/'));
            if (!fs.existsSync(inside)) throw new Error(`${out} lacks ${rel}`);
            if (!fs.readFileSync(inside).equals(fs.readFileSync(path.join(dir, ...rel.split('/'))))) throw new Error(`${out}: ${rel} differs from the staged file`);
        }
    } finally {
        fs.rmSync(check, { recursive: true, force: true });
    }
}
// packMsix END ************************************************


//**************************************************************
// bundleMsix
//**************************************************************
/**
 * Bundles single-architecture packages into one unsigned .msixbundle,
 * with the bundle version given (without /bv makeappx would stamp the
 * date). makeappx refuses packages whose identities differ.
 * @param {{makeappx: string, packages: string[], version: string, out: string, run?: Function, tmp?: string}} input
 */
export function bundleMsix({ makeappx, packages, version, out, run = runMakeappx, tmp = os.tmpdir() }) {
    const names = packages.map((p) => path.basename(p).toLowerCase());
    const twice = names.find((n, i) => names.indexOf(n) !== i);
    if (twice) throw new Error(`two packages named ${twice}: a bundle tells them apart by file name`);
    const dir = fs.mkdtempSync(path.join(tmp, 'legattice-msixbundle-'));
    try {
        for (const p of packages) fs.copyFileSync(p, path.join(dir, path.basename(p)));
        fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
        mustRun(run, makeappx, ['bundle', '/d', dir, '/p', out, '/bv', version, '/o'], `bundling ${out}`);
        if (!fs.existsSync(out)) throw new Error(`makeappx bundle wrote no ${out}`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
// bundleMsix END **********************************************
