/**
 * Turns a `file://` URI into the plain filesystem path a native module can open.
 *
 * File URIs are percent-encoded: a staged upload lives in `Library/Application Support`, so its
 * URI carries `Application%20Support`. Native code that only drops the `file://` prefix would
 * look for a directory literally named `Application%20Support` and not find the file. A plain
 * path (no scheme) is returned as is, so a literal `%` in it is never decoded.
 */
export function toNativeFilePath(uri: string): string {
  const match = /^file:\/\/(?:localhost)?(\/.*)$/i.exec(uri);
  if (!match) return uri;
  const encodedPath = match[1];
  try {
    return decodeURIComponent(encodedPath);
  } catch {
    return encodedPath;
  }
}
