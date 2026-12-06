import { HOST_FRAME_MAX, HOST_STREAM_CREDIT, encodeHostFrame } from "@veltic/shared";
import { Duplex } from "node:stream";
import type { WebSocket } from "ws";

/* Each stream keeps at most one receive window. Credit is returned on consumption, including
   when a pipe's destination applies backpressure, rather than when a frame arrives. */
export class HostStream extends Duplex {
  readonly id: number;
  private readonly control: (value: object) => void;
  private readonly wake: () => void;
  private readonly forget: () => void;
  private outgoing = HOST_STREAM_CREDIT;
  private incoming = HOST_STREAM_CREDIT;
  private replayed = 0;
  private writePending?: { data: Buffer; offset: number; done: (error?: Error | null) => void };
  private opened = false;
  private remoteClosed = false;
  private readonly timer: ReturnType<typeof setTimeout>;

  constructor(id: number, control: (value: object) => void, wake: () => void, forget: () => void) {
    super({ readableHighWaterMark: HOST_FRAME_MAX, writableHighWaterMark: HOST_FRAME_MAX, allowHalfOpen: false });
    this.id = id;
    this.control = control;
    this.wake = wake;
    this.forget = forget;
    this.timer = setTimeout(() => this.destroy(new Error("The device did not open the workspace stream.")), 10_000);
    this.on("error", () => undefined);
  }

  accept() {
    this.opened = true;
    clearTimeout(this.timer);
    this.wake();
  }
  receive(payload: Buffer) {
    if (!this.opened || this.remoteClosed || payload.length > this.incoming)
      throw new Error("Invalid stream data or credit.");
    this.incoming -= payload.length;
    this.push(payload);
  }
  addCredit(bytes: number) {
    if (!this.opened || this.outgoing + bytes > HOST_STREAM_CREDIT) throw new Error("Invalid stream credit.");
    if (!bytes) return;
    this.outgoing += bytes;
    this.wake();
  }
  override emit(event: string | symbol, ...args: unknown[]): boolean {
    const emitted = super.emit(event, ...args);
    if (event === "data" && !this.remoteClosed) {
      const length = (args[0] as Buffer).length;
      const replayed = Math.min(this.replayed, length);
      this.replayed -= replayed;
      const bytes = length - replayed;
      this.incoming += bytes;
      if (bytes) this.control({ type: "credit", stream: this.id, bytes });
    }
    return emitted;
  }
  override unshift(chunk: Uint8Array | string | null, encoding?: BufferEncoding) {
    if (chunk) this.replayed += typeof chunk === "string" ? Buffer.byteLength(chunk, encoding) : chunk.length;
    super.unshift(chunk, encoding);
  }
  override _read() {}
  override _write(data: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void) {
    if (!data.length) return done();
    if (this.remoteClosed) return done(new Error("The device closed the workspace stream."));
    this.writePending = { data, offset: 0, done };
    this.wake();
  }
  /* The hub sends one frame per stream per round, so a bulk transfer can't monopolize it. */
  sendFrame(ws: WebSocket, done: () => void): boolean {
    const write = this.writePending;
    if (!this.opened || !write || !this.outgoing || this.destroyed) return false;
    const length = Math.min(HOST_FRAME_MAX, this.outgoing, write.data.length - write.offset);
    const frame = encodeHostFrame(this.id, write.data.subarray(write.offset, write.offset + length));
    this.outgoing -= length;
    write.offset += length;
    ws.send(frame, { binary: true }, (error) => {
      if (error) this.destroy(error);
      else if (write.offset === write.data.length && this.writePending === write) {
        this.writePending = undefined;
        write.done();
      }
      done();
    });
    return true;
  }
  remoteEnd() {
    clearTimeout(this.timer);
    this.remoteClosed = true;
    if (this.writePending) this.destroy(new Error("The device closed the workspace stream during a write."));
    else this.endReadable();
  }
  override _final(done: (error?: Error | null) => void) {
    if (!this.remoteClosed) this.control({ type: "close", stream: this.id });
    this.remoteClosed = true;
    done();
    // "close" closes the whole stream and the peer won't answer with its own, so end the
    // readable side too; otherwise autoDestroy never runs and the stream keeps its slot.
    this.endReadable();
  }
  private readableDone = false;
  private endReadable() {
    if (this.readableDone) return;
    this.readableDone = true;
    this.push(null);
    // A pipe whose destination already closed stops reading, so 'end' would never come.
    if (this.readableFlowing !== true) this.resume();
  }
  override _destroy(error: Error | null, done: (error?: Error | null) => void) {
    clearTimeout(this.timer);
    if (!this.remoteClosed) this.control({ type: "close", stream: this.id });
    this.remoteClosed = true;
    this.writePending?.done(error ?? new Error("Workspace stream closed."));
    this.writePending = undefined;
    this.forget();
    done(error);
  }
  /* node:http uses a socket's tuning methods on a custom connection. */
  setTimeout(_ms: number, callback?: () => void) {
    if (callback) this.once("timeout", callback);
    return this;
  }
  setNoDelay() {
    return this;
  }
  setKeepAlive() {
    return this;
  }
  destroySoon() {
    this.end();
  }
}
