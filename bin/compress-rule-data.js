// Recompresses the pattern rules in data/mixed-groups/*.json (written by bin/mixed-groups.js, deflated) with LZMA,
// which is about 30% smaller, for the hint and generation workers that download them (see BinaryRuleCollection
// .deserialize and src/util/lzmaDecompress.ts). Needs the `xz` command (XZ Utils). Run it after bin/mixed-groups.js:
//   node bin/compress-rule-data.js
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const directory = path.join(import.meta.dirname, '../data/mixed-groups');

for (const file of fs.readdirSync(directory).filter((file) => file.endsWith('.json'))) {
  const filename = path.join(directory, file);
  const mixedGroup = JSON.parse(fs.readFileSync(filename, 'utf8'));
  const collection = mixedGroup.collection;
  if (collection.rulesFormat === 'lzma') {
    console.log(`${file}: already LZMA`);
    continue;
  }

  const rules = zlib.inflateSync(Buffer.from(collection.rules, 'base64'));
  const compressed = execFileSync('xz', ['--format=lzma', '-9e', '--stdout'], {
    input: rules,
    maxBuffer: 1024 * 1024 * 1024,
  });
  // xz leaves the uncompressed size unknown (when compressing a stream), but the decoder needs it
  compressed.writeBigUInt64LE(BigInt(rules.length), 5);

  const { patternBoards, highlander } = collection;
  mixedGroup.collection = { patternBoards, rules: compressed.toString('base64'), rulesFormat: 'lzma', highlander };
  fs.writeFileSync(filename, JSON.stringify(mixedGroup), 'utf8');
  console.log(`${file}: ${collection.rules.length} => ${mixedGroup.collection.rules.length} characters`);
}
