// A second OS process that calls the REAL `nativeInsert` (vector-store.ts) once,
// for make-private-tests.mjs. It exists because `nativeInsert` loads the ONNX
// embedder, whose teardown aborts the process at exit (`mutex lock failed`,
// exit 134) — in the suite's own process that turns a green run red. Here the
// crash, if any, is this worker's: the parent reads the answer and kills it.
// Forked with the parent's execArgv (the TS loader). → {ok} | {ok:false,error}.
const { userId, collectionId, hash, text } = JSON.parse(process.argv[2] ?? "{}");
try {
  const vs = await import("../../src/lib/memory/vector-store.ts");
  await vs.nativeInsert(userId, collectionId, [{ hash, text, index: 0 }]);
  process.send?.({ ok: true });
} catch (e) {
  process.send?.({ ok: false, error: String(e?.message ?? e) });
}
// Stay alive until the parent kills us: never run the embedder's teardown.
setInterval(() => {}, 1 << 30);
