// Faithful local mock of Novita's documented txt2img async API, for testing the
// real client code path (submit → poll → download → save) without a real key or
// network. Used by scripts/test-pipeline.mjs (npm run test:pipeline).
//
//   POST /v3/async/txt2img        -> { task_id }            (400 on bad JSON)
//   GET  /v3/async/task-result    -> PROCESSING then SUCCEED with images[].image_url
//   GET  /img.png                 -> a tiny valid PNG
//
// Usage: node scripts/novita-mock.mjs [port]   (default 18080)
import http from "node:http";

const PORT = Number(process.argv[2] || 18080);
// 1x1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64"
);
const polls = new Map(); // task_id -> times polled

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (req.method === "POST" && url.pathname === "/v3/async/txt2img") {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      // Echo a parse so a malformed body would 400 like the real API.
      try { JSON.parse(body); } catch { res.writeHead(400).end("bad json"); return; }
      const id = "mocktask-123";
      polls.set(id, 0);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ task_id: id }));
    });
    return;
  }
  if (req.method === "GET" && url.pathname === "/v3/async/task-result") {
    const id = url.searchParams.get("task_id");
    const n = (polls.get(id) ?? 0) + 1;
    polls.set(id, n);
    // First poll: still processing; second: done — exercises the poll loop.
    const body =
      n < 2
        ? { task: { status: "TASK_STATUS_PROCESSING", progress_percent: 40 } }
        : {
            task: { status: "TASK_STATUS_SUCCEED", progress_percent: 100 },
            images: [
              { image_url: `http://127.0.0.1:${PORT}/img.png`, image_type: "png", image_url_ttl: 3600 },
            ],
          };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
    return;
  }
  if (req.method === "GET" && url.pathname === "/img.png") {
    res.writeHead(200, { "content-type": "image/png" });
    res.end(PNG);
    return;
  }
  res.writeHead(404).end("not found");
});
server.listen(PORT, () => console.error(`mock-novita listening on ${PORT}`));
