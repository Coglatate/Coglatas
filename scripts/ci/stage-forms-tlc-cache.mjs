import { stageFormsTlcCache, verifyFormsTlcJar } from './verify-forms-tlc-jar.mjs';

const [jar, directory, ...extra] = process.argv.slice(2);
if (!jar || !directory || extra.length) {
  throw new Error('Supply a qualified raw TLC JAR and a new local cache directory.');
}
stageFormsTlcCache(jar, directory);
verifyFormsTlcJar(directory);
