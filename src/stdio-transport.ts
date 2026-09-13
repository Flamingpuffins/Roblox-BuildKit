import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Transform, type Readable, type Writable } from "node:stream";

// Interactive terminals can send Enter; MCP clients still get strict SDK parsing.
export class BuildKitStdioTransport extends StdioServerTransport {
  private readonly terminalFilter?: Transform;

  constructor(private readonly input: Readable & { isTTY?: boolean } = process.stdin, output: Writable = process.stdout) {
    let hasContent = false;
    const filter = input.isTTY ? new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        const filtered = Buffer.allocUnsafe(chunk.length);
        let length = 0;
        for (const byte of chunk) {
          if (!hasContent && (byte === 32 || byte === 9 || byte === 13 || byte === 10)) continue;
          filtered[length++] = byte;
          hasContent = byte !== 10;
        }
        callback(null, filtered.subarray(0, length));
      },
    }) : undefined;
    super(filter ?? input, output);
    this.terminalFilter = filter;
  }

  override async start() {
    await super.start();
    if (this.terminalFilter) this.input.pipe(this.terminalFilter);
  }

  override async close() {
    if (this.terminalFilter) {
      this.input.unpipe(this.terminalFilter);
      this.terminalFilter.destroy();
    }
    await super.close();
  }
}
