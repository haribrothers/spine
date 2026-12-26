import { createServer, type IncomingMessage } from "node:http";

export interface FakeBucket {
  url: string;
  /** Object key (without the bucket) → bytes. */
  objects: Map<string, Buffer>;
  /** Answer every upload with this S3 error, as a bucket with an expired key would. */
  refuse: { status: number; code: string } | null;
  /** Change what comes back on a read, as a damaged copy would. */
  damage: boolean;
  close: () => Promise<void>;
}

/** The SDK sends streams in signed or unsigned chunks (`aws-chunked`): `<hex size>[;…]\r\n<bytes>\r\n`, then a zero chunk and trailers. */
function unchunk(body: Buffer): Buffer {
  const parts: Buffer[] = [];
  let at = 0;
  for (;;) {
    const end = body.indexOf("\r\n", at);
    const size = parseInt(body.subarray(at, end).toString().split(";")[0]!, 16);
    if (!size) return Buffer.concat(parts);
    parts.push(body.subarray(end + 2, end + 2 + size));
    at = end + 2 + size + 2;
  }
}

async function read(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** A tiny S3-compatible bucket in memory: put, get and delete one object (path-style addresses). */
export async function fakeBucket(): Promise<FakeBucket> {
  const bucket: FakeBucket = { url: "", objects: new Map(), refuse: null, damage: false, close: () => new Promise((resolve) => server.close(() => resolve())) };
  const server = createServer((req, res) => {
    void (async () => {
      const key = decodeURIComponent(new URL(req.url!, "http://x").pathname.split("/").slice(2).join("/"));
      const error = (status: number, code: string) => {
        res.writeHead(status, { "Content-Type": "application/xml" });
        res.end(`<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`);
      };
      const body = await read(req);
      if (req.method === "PUT") {
        if (bucket.refuse) return error(bucket.refuse.status, bucket.refuse.code);
        bucket.objects.set(key, /aws-chunked/.test(String(req.headers["content-encoding"])) ? unchunk(body) : body);
        res.writeHead(200, { ETag: '"x"' }).end();
      } else if (req.method === "GET") {
        const bytes = bucket.objects.get(key);
        if (!bytes) return error(404, "NoSuchKey");
        const out = Buffer.from(bytes);
        if (bucket.damage) out[out.length - 1]! ^= 1;
        res.writeHead(200, { "Content-Length": out.length }).end(out);
      } else if (req.method === "DELETE") {
        bucket.objects.delete(key);
        res.writeHead(204).end();
      } else error(405, "MethodNotAllowed");
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  bucket.url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  return bucket;
}
