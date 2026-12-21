// A c64u REST mock behind a proxy on 127.0.0.1 that can answer or drop single requests.
import http from "node:http";
import { once } from "node:events";
import { C64Client } from "../../src/c64Client.js";
import { startMockC64Server } from "../../scripts/mockC64Server.mjs";

/**
 * Runs `fn({ client, mock, control })`. `control.fault(method, url)` may return "drop" (the connection is closed without a
 * response) or `{ status, body }`; any other request reaches the mock. `control.log` lists every request that arrived.
 */
export async function withFaultProxy(fn) {
  const mock = await startMockC64Server();
  const target = new URL(mock.baseUrl);
  const control = { log: [], fault: undefined };
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const url = decodeURIComponent(request.url);
      control.log.push(`${request.method} ${url}`);
      const fault = control.fault?.(request.method, url);
      if (fault === "drop") {
        request.socket.destroy();
        return;
      }
      if (fault) {
        response.writeHead(fault.status, { "content-type": "application/json" });
        response.end(JSON.stringify(fault.body));
        return;
      }
      const forwarded = http.request(
        { host: target.hostname, port: target.port, method: request.method, path: request.url, headers: request.headers },
        (answer) => {
          response.writeHead(answer.statusCode, answer.headers);
          answer.pipe(response);
        },
      );
      forwarded.end(Buffer.concat(chunks));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await fn({ client: new C64Client(`http://127.0.0.1:${server.address().port}`), mock, control });
  } finally {
    server.closeAllConnections();
    server.close();
    await mock.close();
  }
}
