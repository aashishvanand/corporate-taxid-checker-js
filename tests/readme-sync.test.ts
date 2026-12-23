/**
 * Guards generated sections in `README.md` against drifting from `src/data.json`
 * and ensures every runtime export from `src/index.ts` is documented in `README.md`.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import * as mainExports from '../src/index';

const rootDir = path.resolve(__dirname, '..');
const readmePath = path.join(rootDir, 'README.md');
const scriptPath = path.join(rootDir, 'scripts', 'generate-readme.js');

describe('README sync', () => {
    const readme = fs.readFileSync(readmePath, 'utf8');

    test('generated country counts and table match src/data.json', () => {
        expect(() => {
            execFileSync(process.execPath, [scriptPath, '--check'], {
                cwd: rootDir,
                stdio: 'pipe',
            });
        }).not.toThrow();
    });

    test('documents every runtime export from src/index.ts', () => {
        const exportsToCheck = Object.keys(mainExports).filter((name) => name !== 'default');
        const missing = exportsToCheck.filter((name) => {
            const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            return !new RegExp(`\`${escaped}(?:\`|\\()`).test(readme);
        });
        expect(missing).toEqual([]);
    });

    test('documents sub-path entry points', () => {
        expect(readme).toContain('corporate-taxid-checker-js/offline');
        expect(readme).toContain('corporate-taxid-checker-js/online');
        expect(readme).toContain('corporate-taxid-checker-js/tools');
    });
});
