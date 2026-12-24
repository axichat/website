import { BlobReader, TextWriter, ZipReader } from "@zip.js/zip.js/lib/zip-core-native.js";

export async function validateArchive(blob: Blob, signal: AbortSignal) {
  const reader = new ZipReader(new BlobReader(blob), {
    useWebWorkers: false, strictness: "strict", filenameValidation: "strict",
    checkSignature: true, checkOverlappingEntry: true,
  });
  const files = new Set<string>();
  let manifest: unknown;
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      signal.throwIfAborted();
      const name = entry.filename;
      if (entry.directory || entry.encrypted || !entry.uncompressedSize) throw new Error("Invalid export entry");
      if (name === "folders.json") {
        if (manifest !== undefined || entry.uncompressedSize > 8 * 1024 ** 2) throw new Error("Invalid manifest");
        manifest = JSON.parse(await entry.getData(new TextWriter(), { signal }));
      } else {
        if (!name.endsWith(".eml") || files.has(name)) throw new Error("Unexpected export entry");
        files.add(name);
        await entry.getData(new WritableStream<Uint8Array>(), { signal });
      }
    }
  } finally {
    await reader.close();
  }
  if (!files.size || !manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("Incomplete export");
  const entries = Object.entries(manifest);
  if (entries.length !== files.size || !entries.every(([name, ids]) =>
    files.has(name) && Array.isArray(ids) && ids.every(id => typeof id === "string" && id.length > 0))) {
    throw new Error("Invalid folder mapping");
  }
  return files.size;
}
