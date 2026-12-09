export class WireError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WireError';
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}
