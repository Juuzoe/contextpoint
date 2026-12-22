// For files that are written back as UTF-8, which would damage any other
// encoding. UTF-16 without a byte order mark can decode as UTF-8, but it has
// NUL bytes.
export function decodeUtf8(bytes: Buffer): string {
  const text = bytes.toString("utf8");
  if (bytes.includes(0) || !Buffer.from(text, "utf8").equals(bytes)) {
    throw new Error("it is not UTF-8 text. Save it as UTF-8 so Contextpoint can update it.");
  }
  return text;
}
