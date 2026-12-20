/**
 * Smoke-tests the packed npm tarball (CJS, ESM, UMD, ./tools, and TypeScript declarations).
 */
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');

async function main() {
    const repoRoot = path.resolve(__dirname, '..');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taxid-pack-smoke-'));
    let tarballPath = null;

    try {
        const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
        const packOut = execFileSync(npmCmd, ['pack', '--pack-destination', tmpDir, '--json'], {
            cwd: repoRoot,
            encoding: 'utf8',
            shell: process.platform === 'win32',
        });
        const [{ filename }] = JSON.parse(packOut);
        tarballPath = path.join(tmpDir, filename);

        const extractDir = path.join(tmpDir, 'unpacked');
        fs.mkdirSync(extractDir, { recursive: true });
        execFileSync('tar', ['-xzf', tarballPath, '-C', extractDir]);

        const pkgDir = path.join(extractDir, 'package');
        const requiredFiles = [
            'package.json',
            'lib/index.js',
            'lib/tools.js',
            'esm/index.mjs',
            'esm/tools.mjs',
            'dist/corporate-taxid-checker.js',
            'types/index.d.ts',
            'types/tools.d.ts',
        ];
        for (const rel of requiredFiles) {
            const full = path.join(pkgDir, rel);
            assert.ok(fs.existsSync(full), `Missing packed artifact: ${rel}`);
        }

        // CJS root
        const cjs = require(path.join(pkgDir, 'lib/index.js'));
        assert.equal(typeof cjs.validateTaxId, 'function', 'CJS validateTaxId missing');
        assert.equal(typeof cjs.maskTaxId, 'function', 'CJS maskTaxId missing');
        const cjsRes = await cjs.validateTaxId('DE', 'DE136695976');
        assert.equal(cjsRes.isValid, true, 'CJS DE VAT validation failed');

        // CJS ./tools
        const cjsTools = require(path.join(pkgDir, 'lib/tools.js'));
        assert.ok(Array.isArray(cjsTools.taxIdTools) && cjsTools.taxIdTools.length > 0, 'CJS taxIdTools missing');

        // ESM root
        const esm = await import(pathToFileURL(path.join(pkgDir, 'esm/index.mjs')).href);
        assert.equal(typeof esm.validateTaxId, 'function', 'ESM validateTaxId missing');
        const esmRes = await esm.validateTaxId('BE', 'BE0477472701');
        assert.equal(esmRes.isValid, true, 'ESM BE VAT validation failed');

        // ESM ./tools
        const esmTools = await import(pathToFileURL(path.join(pkgDir, 'esm/tools.mjs')).href);
        assert.ok(Array.isArray(esmTools.taxIdTools) && esmTools.taxIdTools.length > 0, 'ESM taxIdTools missing');

        // UMD browser bundle
        const umdSource = fs.readFileSync(path.join(pkgDir, 'dist/corporate-taxid-checker.js'), 'utf8');
        const sandbox = { console, fetch: undefined };
        sandbox.window = sandbox;
        sandbox.self = sandbox;
        sandbox.globalThis = sandbox;
        vm.runInNewContext(umdSource, sandbox);
        const umdGlobal = sandbox.TaxidValidator || sandbox.window.TaxidValidator || sandbox.globalThis.TaxidValidator;
        assert.ok(umdGlobal && typeof umdGlobal.validateTaxId === 'function', 'UMD global validateTaxId missing');
        const umdRes = await umdGlobal.validateTaxId('DE', 'DE136695976');
        assert.equal(umdRes.isValid, true, 'UMD DE VAT validation failed');

        // Type declarations
        const indexDts = fs.readFileSync(path.join(pkgDir, 'types/index.d.ts'), 'utf8');
        const toolsDts = fs.readFileSync(path.join(pkgDir, 'types/tools.d.ts'), 'utf8');
        assert.match(indexDts, /validateTaxId/, 'types/index.d.ts missing validateTaxId');
        assert.match(toolsDts, /taxIdTools/, 'types/tools.d.ts missing taxIdTools');

        console.log(`Smoke-tested packed tarball (${filename}): CJS, ESM, UMD, ./tools, and types OK.`);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
