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
// Tests of the Microsoft Store package: src/notices/msix.mjs and the
// commands msix and msix-bundle of src/scan/cli.mjs. makeappx is a
// fake (`msixTools.run`): "pack" writes the folder's files into one
// JSON file, "unpack" writes them back, "bundle" lists the packages.
//**************************************************************

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { BlockedError, main, UsageError } from '../../src/scan/cli.mjs';
import { findMakeappx, msixVersion, stampManifest, validateMsixConfig } from '../../src/notices/msix.mjs';

const MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<!-- <Identity> is assigned by the Store -->
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10">
  <Identity Name="Publisher.product" Publisher="CN=0000" Version="0.0.1.0" ProcessorArchitecture="x64" />
</Package>
`;

//**************************************************************
// listTree
//**************************************************************
/** Every file under dir: relative '/'-path -> base64 content. */
function listTree(dir, prefix = '') {
    const out = {};
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.isDirectory()) Object.assign(out, listTree(path.join(dir, e.name), rel));
        else out[rel] = fs.readFileSync(path.join(dir, e.name)).toString('base64');
    }
    return out;
}
// listTree END ************************************************


//**************************************************************
// fakeMakeappx
//**************************************************************
/** A makeappx stand-in; `drop` names a file "unpack" leaves out. */
function fakeMakeappx({ drop = null, fail = null } = {}) {
    const calls = [];
    const run = (file, args) => {
        calls.push([file, ...args]);
        const [verb] = args;
        if (fail === verb) return { status: 1, stdout: 'MakeAppx : error: bad manifest', stderr: '' };
        const at = (flag) => args[args.indexOf(flag) + 1];
        if (verb === 'pack') fs.writeFileSync(at('/p'), JSON.stringify(listTree(at('/d'))));
        else if (verb === 'unpack') {
            for (const [rel, data] of Object.entries(JSON.parse(fs.readFileSync(at('/p'), 'utf8')))) {
                if (rel === drop) continue;
                const dest = path.join(at('/d'), ...rel.split('/'));
                fs.mkdirSync(path.dirname(dest), { recursive: true });
                fs.writeFileSync(dest, Buffer.from(data, 'base64'));
            }
        } else if (verb === 'bundle') fs.writeFileSync(at('/p'), JSON.stringify({ version: at('/bv'), packages: Object.keys(listTree(at('/d'))).sort() }));
        return { status: 0, stdout: '', stderr: '' };
    };
    return { calls, tools: { find: () => 'C:\\SDK\\makeappx.exe', run } };
}
// fakeMakeappx END ********************************************


describe('msix.mjs', () => {
    it('makes the 4-part package version, revision 0, and refuses what the Store cannot take', () => {
        assert.equal(msixVersion('0.7.51'), '0.7.51.0');
        assert.equal(msixVersion('1.2'), '1.2.0.0');
        assert.equal(msixVersion('3'), '3.0.0.0');
        for (const bad of ['0.7.51-rc1', '1.2.3.4', '01.2.3', '65536.0.0', '', 'v1.0.0', undefined]) {
            assert.throws(() => msixVersion(bad), /cannot be a package version/, String(bad));
        }
    });

    it('stamps version and architecture on the one <Identity>, ignoring comments, keeping the rest', () => {
        const out = stampManifest(MANIFEST, { version: '0.7.51.0', arch: 'arm64' });
        assert.match(out, /<Identity Name="Publisher\.product" Publisher="CN=0000" Version="0\.7\.51\.0" ProcessorArchitecture="arm64" \/>/);
        assert.match(out, /<!-- <Identity> is assigned by the Store -->/);
        const bare = stampManifest('<Package><Identity Name="a" Publisher="CN=1"/></Package>', { version: '1.0.0.0', arch: 'x64' });
        assert.match(bare, /<Identity Name="a" Publisher="CN=1" Version="1\.0\.0\.0" ProcessorArchitecture="x64" \/>/);
        assert.throws(() => stampManifest('<Package/>', { version: '1.0.0.0', arch: 'x64' }), /exactly one <Identity> element, it has 0/);
        assert.throws(() => stampManifest('<Identity/><Identity/>', { version: '1.0.0.0', arch: 'x64' }), /it has 2/);
    });

    it('checks the settings: a manifest, files inside the package, not the manifest\'s place', () => {
        const ok = validateMsixConfig({ manifest: 'm.xml', files: [{ from: 'a.exe', to: 'bin\\a.exe' }] });
        assert.deepEqual(ok.files, [{ from: 'a.exe', to: 'bin/a.exe' }]);
        assert.throws(() => validateMsixConfig(undefined), /"msix" is missing/);
        assert.throws(() => validateMsixConfig({ files: [{ from: 'a', to: 'a' }] }), /\.manifest/);
        assert.throws(() => validateMsixConfig({ manifest: 'm', files: [] }), /\.files must list/);
        for (const to of ['../x', '/x', 'C:/x', '.', '']) {
            assert.throws(() => validateMsixConfig({ manifest: 'm', files: [{ from: 'a', to }] }), /inside the package/, to);
        }
        assert.throws(() => validateMsixConfig({ manifest: 'm', files: [{ from: 'a', to: 'appxmanifest.XML' }] }), /manifest's place/);
    });

    it('finds makeappx on PATH, else the newest SDK, and only on Windows', () => {
        const env = { PATH: 'C:\\a;C:\\b', 'ProgramFiles(x86)': 'C:\\PF86' };
        assert.equal(findMakeappx({ env, platform: 'win32', exists: (f) => f === 'C:\\b\\makeappx.exe', listDir: () => [] }), 'C:\\b\\makeappx.exe');
        const sdk = (f) => f === 'C:\\PF86\\Windows Kits\\10\\bin\\10.0.9.0\\x64\\makeappx.exe' || f === 'C:\\PF86\\Windows Kits\\10\\bin\\10.0.22621.0\\x64\\makeappx.exe';
        assert.equal(findMakeappx({ env, platform: 'win32', exists: sdk, listDir: () => ['10.0.9.0', 'x64', '10.0.22621.0'] }),
            'C:\\PF86\\Windows Kits\\10\\bin\\10.0.22621.0\\x64\\makeappx.exe');
        assert.equal(findMakeappx({ env, platform: 'win32', exists: () => false, listDir: () => { throw new Error('none'); } }), null);
        assert.equal(findMakeappx({ env, platform: 'linux', exists: () => true }), null);
    });
});


describe('msix and msix-bundle commands', () => {
    let product;
    let out;
    const logs = [];
    const log = (l) => logs.push(l);
    const settings = (msix) => fs.writeFileSync(path.join(product, 'foss', 'notices-config.json'), JSON.stringify({
        format: 1, product: { name: 'psu' }, cargo: { manifests: ['Cargo.toml'] },
        output: { notices: 'foss/THIRD-PARTY-NOTICES.md', data: 'foss/notices.json' }, msix,
    }));
    const MSIX = {
        manifest: 'packaging/Package.appxmanifest',
        files: [{ from: 'target/release/psu.exe', to: 'psu.exe' }, { from: 'LICENSE', to: 'LICENSE' }, { from: 'packaging/Assets', to: 'Assets' }],
    };

    beforeEach(() => {
        logs.length = 0;
        product = fs.mkdtempSync(path.join(os.tmpdir(), 'msix-product-'));
        out = fs.mkdtempSync(path.join(os.tmpdir(), 'msix-out-'));
        for (const [rel, text] of [['packaging/Package.appxmanifest', MANIFEST], ['target/release/psu.exe', 'MZ'], ['LICENSE', 'MIT'],
            ['packaging/Assets/StoreLogo.png', 'png1'], ['packaging/Assets/Square44x44Logo.png', 'png2'], ['foss/THIRD-PARTY-NOTICES.md', '# notices']]) {
            fs.mkdirSync(path.dirname(path.join(product, rel)), { recursive: true });
            fs.writeFileSync(path.join(product, rel), text);
        }
        settings(MSIX);
    });
    afterEach(() => {
        fs.rmSync(product, { recursive: true, force: true });
        fs.rmSync(out, { recursive: true, force: true });
    });

    const pack = (fake, arch = 'x64', version = '0.7.51') => main(['msix', '--product', product, '--arch', arch, '--version', version, '--out', path.join(out, `psu-${arch}.msix`)], { log, msixTools: fake.tools });

    it('packs the stamped manifest, the files, a folder whole and the notices; unpacks and checks it; cleans up', async () => {
        const fake = fakeMakeappx();
        await pack(fake, 'arm64');
        const packed = JSON.parse(fs.readFileSync(path.join(out, 'psu-arm64.msix'), 'utf8'));
        assert.deepEqual(Object.keys(packed).sort(), ['AppxManifest.xml', 'Assets/Square44x44Logo.png', 'Assets/StoreLogo.png', 'LICENSE', 'THIRD-PARTY-NOTICES.md', 'psu.exe']);
        const manifest = Buffer.from(packed['AppxManifest.xml'], 'base64').toString();
        assert.match(manifest, /Version="0\.7\.51\.0" ProcessorArchitecture="arm64"/);
        assert.equal(Buffer.from(packed['THIRD-PARTY-NOTICES.md'], 'base64').toString(), '# notices');
        assert.deepEqual(fake.calls.map((c) => c[1]), ['pack', 'unpack']);
        assert.equal(fs.existsSync(path.join(out, 'psu-arm64.msix.content')), false);
        assert.match(logs.at(-1), /^msix: psu-arm64\.msix \(arm64, version 0\.7\.51\.0\), 6 files, checked inside: AppxManifest\.xml, /);
    });

    it('keeps the notices where the settings put them, once', async () => {
        settings({ ...MSIX, files: [...MSIX.files, { from: 'foss/THIRD-PARTY-NOTICES.md', to: 'THIRD-PARTY-NOTICES.md' }] });
        await pack(fakeMakeappx());
        assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(out, 'psu-x64.msix'), 'utf8'))).filter((f) => /NOTICES/.test(f)).length, 1);
    });

    it('fails when a file is missing from the packed package', async () => {
        await assert.rejects(pack(fakeMakeappx({ drop: 'THIRD-PARTY-NOTICES.md' })), (e) => e instanceof BlockedError && /lacks THIRD-PARTY-NOTICES\.md/.test(e.message));
    });

    it('fails with makeappx\'s output when it fails', async () => {
        await assert.rejects(pack(fakeMakeappx({ fail: 'pack' })), (e) => e instanceof BlockedError && /makeappx pack failed .*exit 1.*\n.*bad manifest/s.test(e.message));
    });

    it('writes nothing without the notices, a source file, makeappx or valid options', async () => {
        fs.rmSync(path.join(product, 'foss', 'THIRD-PARTY-NOTICES.md'));
        await assert.rejects(pack(fakeMakeappx()), (e) => e instanceof UsageError && /make the notices first/.test(e.message));
        fs.writeFileSync(path.join(product, 'foss', 'THIRD-PARTY-NOTICES.md'), '# n');
        fs.rmSync(path.join(product, 'LICENSE'));
        await assert.rejects(pack(fakeMakeappx()), (e) => e instanceof UsageError && /LICENSE not found \("msix"\.files, to LICENSE\)/.test(e.message));
        fs.writeFileSync(path.join(product, 'LICENSE'), 'MIT');
        await assert.rejects(pack(fakeMakeappx(), 'x86'), (e) => e instanceof UsageError && /--arch must be x64 or arm64/.test(e.message));
        await assert.rejects(pack(fakeMakeappx(), 'x64', '0.7.51-rc1'), (e) => e instanceof UsageError && /cannot be a package version/.test(e.message));
        const none = { tools: { find: () => null, run: () => assert.fail('no run') } };
        await assert.rejects(pack(none), (e) => e instanceof UsageError && /makeappx\.exe \(Windows SDK\) not found/.test(e.message));
        settings(undefined);
        await assert.rejects(pack(fakeMakeappx()), (e) => e instanceof UsageError && /"msix" is missing/.test(e.message));
        assert.deepEqual(fs.readdirSync(out), []);
    });

    it('fails on two files for one place in the package', async () => {
        settings({ ...MSIX, files: [...MSIX.files, { from: 'LICENSE', to: 'psu.exe' }] });
        await assert.rejects(pack(fakeMakeappx()), (e) => e instanceof UsageError && /two files for psu\.exe/.test(e.message));
    });

    it('bundles the packages with the bundle version given', async () => {
        const fake = fakeMakeappx();
        await pack(fake, 'x64');
        await pack(fake, 'arm64');
        const bundle = path.join(out, 'psu.msixbundle');
        await main(['msix-bundle', '--version', '0.7.51', '--packages', `${path.join(out, 'psu-x64.msix')}, ${path.join(out, 'psu-arm64.msix')}`, '--out', bundle], { log, msixTools: fake.tools });
        assert.deepEqual(JSON.parse(fs.readFileSync(bundle, 'utf8')), { version: '0.7.51.0', packages: ['psu-arm64.msix', 'psu-x64.msix'] });
        assert.match(logs.at(-1), /^msix-bundle: psu\.msixbundle \(version 0\.7\.51\.0\) of psu-x64\.msix, psu-arm64\.msix$/);
        await assert.rejects(main(['msix-bundle', '--version', '0.7.51', '--packages', path.join(out, 'nope.msix'), '--out', bundle], { log, msixTools: fake.tools }),
            (e) => e instanceof UsageError && /nope\.msix not found/.test(e.message));
        await assert.rejects(main(['msix-bundle', '--version', '0.7.51', '--packages', `${path.join(out, 'psu-x64.msix')},${path.join(out, 'psu-x64.msix')}`, '--out', bundle], { log, msixTools: fake.tools }),
            (e) => e instanceof BlockedError && /two packages named psu-x64\.msix/.test(e.message));
    });
});
