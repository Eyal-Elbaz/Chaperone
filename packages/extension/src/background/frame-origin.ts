/**
 * A content-script reply carries the origin of the frame that produced it.
 * It must match the attached tab's top origin: a sub-frame is a different
 * security context, and its responses must never be attributed to the tab.
 */
export function verifyFrameOrigin(frameOrigin: string | undefined, tabOrigin: string): void {
  if (frameOrigin !== undefined && frameOrigin !== tabOrigin) {
    throw new Error(
      `frame origin ${frameOrigin} does not match the attached tab origin ${tabOrigin}; refusing the response`,
    );
  }
}
