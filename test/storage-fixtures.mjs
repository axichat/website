import { TextReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js/lib/zip-core-native.js';

export const original = 'From: Sender <sender@example.net>\r\nSubject: Test\r\n\r\nSynthetic content.\r\n';
export const folders = JSON.stringify({'message.eml': ['inbox']});

export function messageZip(count, part = 1) {
  const names = Array.from({length: count}, (_, i) => `message-${part}-${i}.eml`);
  return zipFixture({
    ...Object.fromEntries(names.map(name => [name, original + name])),
    'folders.json': JSON.stringify(Object.fromEntries(names.map(name => [name, ['inbox']]))),
  });
}

export async function zipFixture(entries = {'message.eml': original, 'folders.json': folders}, level = 6) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), {useWebWorkers: false, level});
  for (const [name, text] of Object.entries(entries)) await writer.add(name, new TextReader(text));
  return writer.close();
}
