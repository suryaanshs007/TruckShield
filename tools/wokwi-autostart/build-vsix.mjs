#!/usr/bin/env node
// Packages tools/wokwi-autostart/ into a standard VS Code .vsix archive using macOS/Unix zip.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(DIR, 'package.json'), 'utf8'));
const outVsix = path.join(DIR, `${pkg.name}-${pkg.version}.vsix`);

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-vsix-'));
try {
  const extDir = path.join(stage, 'extension');
  fs.mkdirSync(extDir, { recursive: true });
  fs.copyFileSync(path.join(DIR, 'package.json'), path.join(extDir, 'package.json'));
  fs.copyFileSync(path.join(DIR, 'extension.js'), path.join(extDir, 'extension.js'));

  const contentTypes = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json" />
  <Default Extension=".js" ContentType="application/javascript" />
  <Default Extension=".vsixmanifest" ContentType="text/xml" />
</Types>
`;
  fs.writeFileSync(path.join(stage, '[Content_Types].xml'), contentTypes, 'utf8');

  const manifest = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${pkg.name}" Version="${pkg.version}" Publisher="${pkg.publisher}" />
    <DisplayName>${pkg.displayName}</DisplayName>
    <Description xml:space="preserve">${pkg.description}</Description>
    <Categories>Other</Categories>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
  </Assets>
</PackageManifest>
`;
  fs.writeFileSync(path.join(stage, 'extension.vsixmanifest'), manifest, 'utf8');

  try { fs.unlinkSync(outVsix); } catch { /* ignore */ }
  const r = spawnSync('zip', ['-qr', outVsix, '[Content_Types].xml', 'extension.vsixmanifest', 'extension'], {
    cwd: stage,
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    console.error('zip failed:', r.stderr || r.stdout);
    process.exit(1);
  }
  console.log(`built ${outVsix}`);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
