import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const qualifiedSha256 = 'b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7';

export function verifyFormsTlcJar(jarPath) {
  const jar = resolve(jarPath);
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
  return jar;
}
