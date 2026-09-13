import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { BuildKitStdioTransport } from "../src/stdio-transport.js";

it("ignores terminal blank lines across chunks without hiding malformed JSON or breaking Unicode", async () => {
  const input = Object.assign(new PassThrough(), { isTTY: true });
  const transport = new BuildKitStdioTransport(input, new PassThrough());
  const message = { jsonrpc: "2.0", method: "ping", params: { text: "fire 🔥" } };
  transport.onmessage = vi.fn();
  transport.onerror = vi.fn();
  await transport.start();
  for (const byte of Buffer.from("\r\n \t\r\n" + JSON.stringify(message) + "\n\n")) input.write(Buffer.from([byte]));
  expect(transport.onerror).not.toHaveBeenCalled();
  expect(transport.onmessage).toHaveBeenCalledExactlyOnceWith(message);
  input.write("{\n");
  expect(transport.onerror).toHaveBeenCalledOnce();
  await transport.close();
  expect(input.listenerCount("data")).toBe(0);
});

it("retains strict parsing on MCP client pipes", async () => {
  const input = new PassThrough();
  const transport = new BuildKitStdioTransport(input, new PassThrough());
  transport.onerror = vi.fn();
  await transport.start();
  input.write("\n");
  expect(transport.onerror).toHaveBeenCalledOnce();
  await transport.close();
});
