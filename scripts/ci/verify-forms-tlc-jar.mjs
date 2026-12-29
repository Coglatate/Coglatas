import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const qualifiedSha256 = 'b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7';

const jarName = 'tla2tools.jar';
const manifestName = 'manifest.json';
// The pin authenticates the complete JAR, including its META-INF/MANIFEST.MF revision.
// Compare exact bytes so duplicate JSON keys, alternate encodings and extra records fail closed.
const manifest = Buffer.from(JSON.stringify({
  schemaVersion: 1,
  file: jarName,
  sourceRevision: '7c00e6c4f31e587b17fdd8a9a619ddd150d2bd6e',
  digestAlgorithm: 'sha256',
  contentDigest: qualifiedSha256,
}) + '\n');

function readQualifiedJar(jar) {
  let contents;
  try {
    contents = readFileSync(jar);
  } catch (error) {
    throw new Error(`Could not read the qualified TLC jar (${error.code}). Model execution did not start.`, { cause: error });
  }

  const sha256 = createHash('sha256').update(contents).digest('hex');
  if (sha256 !== qualifiedSha256) {
    throw new Error(
      `TLC jar SHA-256 mismatch. Expected ${qualifiedSha256}, observed ${sha256} for ${contents.length} bytes. ` +
      'Model execution did not start.',
    );
  }
  console.log(`Verified TLC jar SHA-256 ${sha256} (${contents.length} bytes).`);
  return contents;
}

export function stageFormsTlcCache(jar, directory) {
  const contents = readQualifiedJar(jar);
  // Never overwrite a retained copy. A partial write cannot produce a valid cache.
  mkdirSync(directory, { mode: 0o700 });
  writeFileSync(join(directory, jarName), contents, { flag: 'wx' });
  writeFileSync(join(directory, manifestName), manifest, { flag: 'wx' });
}

export function verifyFormsTlcJar(input) {
  let jar = resolve(input);
  if (statSync(jar, { throwIfNoEntry: false })?.isDirectory()) {
    const files = readdirSync(jar, { withFileTypes: true });
    if (files.length !== 2 || !files.every(file => file.isFile() && [manifestName, jarName].includes(file.name))) {
      throw new Error('Expected only the TLC manifest and jar as regular files. Model execution did not start.');
    }
    if (!readFileSync(join(jar, manifestName)).equals(manifest)) {
      throw new Error('TLC cache manifest does not match the qualified identity. Model execution did not start.');
    }
    jar = join(jar, jarName);
  }
  readQualifiedJar(jar);
  return jar;
}
