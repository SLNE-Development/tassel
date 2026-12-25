import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// `tauri build` refuses to run when an npm package and its crate differ in major or minor version. No other check
// builds the app before a release, so this one compares the two lock files.

const read = (name: string) => readFileSync(name, 'utf8');
const minor = (version: string) => version.split('.').slice(0, 2).join('.');

/** The crate behind an npm package, or undefined for packages without one (such as the CLI). */
function crateOf(npmName: string): string | undefined {
  if (npmName === '@tauri-apps/api') return 'tauri';
  return npmName.startsWith('@tauri-apps/plugin-') ? npmName.replace('@tauri-apps/', 'tauri-') : undefined;
}

/** Every npm package with a crate: [npm name, npm version, crate, crate versions]. */
function pairs(packageLock: string, cargoLock: string) {
  const crates = [...cargoLock.matchAll(/^name = "([^"]+)"\r?\nversion = "([^"]+)"/gm)];
  const packages = JSON.parse(packageLock).packages as Record<string, { version?: string }>;
  return Object.entries(packages).flatMap(([path, { version = '' }]) => {
    const npm = path.split('node_modules/').pop()!;
    const crate = crateOf(npm);
    return crate ? [{ npm, version, crate, crateVersions: crates.filter((c) => c[1] === crate).map((c) => c[2]) }] : [];
  });
}

const mismatches = (packageLock: string, cargoLock: string) =>
  pairs(packageLock, cargoLock)
    .filter((p) => !p.crateVersions.some((v) => minor(v) === minor(p.version)))
    .map((p) => `${p.npm} ${p.version} needs ${p.crate} ${minor(p.version)}.x, Cargo.lock has ${p.crateVersions.join(', ') || 'none'}`);

describe('Tauri versions', () => {
  it('are on the same minor version in package-lock.json and Cargo.lock', () => {
    const files = [read('package-lock.json'), read('src-tauri/Cargo.lock')] as const;
    expect(pairs(...files).map((p) => p.npm)).toEqual(expect.arrayContaining(['@tauri-apps/api', '@tauri-apps/plugin-dialog']));
    expect(mismatches(...files)).toEqual([]);
  });

  it('are reported when only one side was raised', () => {
    const npm = JSON.stringify({
      packages: {
        'node_modules/@tauri-apps/api': { version: '2.13.0' },
        'node_modules/@tauri-apps/cli': { version: '2.99.0' },
        'node_modules/@tauri-apps/plugin-dialog': { version: '2.9.0' },
      },
    });
    const cargo = (tauri: string, dialog: string) =>
      `[[package]]\nname = "tauri"\nversion = "${tauri}"\n\n[[package]]\nname = "tauri-plugin-dialog"\nversion = "${dialog}"\n`;
    expect(mismatches(npm, cargo('2.13.1', '2.9.3'))).toEqual([]);
    expect(mismatches(npm, cargo('2.12.7', '2.8.4'))).toEqual([
      '@tauri-apps/api 2.13.0 needs tauri 2.13.x, Cargo.lock has 2.12.7',
      '@tauri-apps/plugin-dialog 2.9.0 needs tauri-plugin-dialog 2.9.x, Cargo.lock has 2.8.4',
    ]);
  });
});
