export class BytePosition {
  read = 0;
  start = 0;
  record = 0;
  advance(bytes) { this.read += bytes; }
  endFrame() {
    const location = this.current();
    this.advance(1);
    this.start = this.read;
    this.record += 1;
    return location;
  }
  current() { return { byte: this.start, record: this.record }; }
}
