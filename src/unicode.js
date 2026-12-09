export function hasUnpairedSurrogate(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const low = text.charCodeAt(++i);
      if (!(low >= 0xDC00 && low <= 0xDFFF)) return true;
    } else if (code >= 0xDC00 && code <= 0xDFFF) return true;
  }
  return false;
}
