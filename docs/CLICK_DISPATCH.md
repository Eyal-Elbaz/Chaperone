# Click dispatch

What a Chaperone `click` actually does, and what that means for safety.

## Mechanism

1. The agent names an element by ref (`e12`) from the latest snapshot.
2. The background re-describes the element and classifies its risk.
3. Policy is evaluated; commit-class targets need approval.
4. After approval, the background records the approved fingerprint and sends the
   action to the content script.
5. The content script, synchronously in the same call:
   - scrolls the element into view,
   - hit-tests the element's center with `document.elementFromPoint`,
   - refuses if another element is on top,
   - focuses the element and calls `element.click()`.

## Why `element.click()`

The click is a synthetic DOM event dispatched on the exact node the user
approved, not a pointer event at a coordinate. That is deliberate: coordinates
can be retargeted by anything that moves the page between the decision and the
dispatch, while a node reference cannot. The trade-off is that the event has
`isTrusted: false`, so pages that require trusted events (some payment widgets,
file pickers) will not respond - the agent sees the page's own reaction, or the
lack of it, rather than a silently different action.

## Overlay and clickjacking handling

A page can place an element over the target. A human clicking there would hit
the overlay; the agent must not click something the user cannot see. Before
dispatching, the content script asks the browser what is actually at the
target's center point:

- the target itself, its descendant, or an ancestor that contains it -> proceed
  (these receive the click anyway);
- anything else -> abort with `target is covered by <tag>`.

`elementFromPoint` respects `pointer-events`, so a `pointer-events: none`
decoration (the common cookie banner or gradient pattern) does not abort a
legitimate click, while a transparent but clickable overlay does.

Inverse clickjacking (an overlay that tricks the *user*) is out of scope: the
agent never clicks by coordinate, so it cannot be steered onto a decoy.

## What is not covered

- **Iframes**: the content script runs in the top frame only, so elements inside
  frames are neither visible in snapshots nor clickable by ref.
- **Closed shadow roots**: not walked by the snapshot.
- **Trusted events**: `isTrusted` is false; see above.
- **Pages that move the element after the hit test**: the element reference is
  fixed and the fingerprint is re-verified in the same call, so the click still
  lands on the approved node, though its position may have changed.
- **Native dialogs**: file inputs and print/alert dialogs are outside the model.

## Tests

- `packages/extension/test/click-dispatch.test.ts` - dispatch, overlay abort,
  invisible overlay, `pointer-events: none`, ancestor and descendant hits, and
  the no-layout fallback, with explicit hit testers.
- `e2e/extension.e2e.test.ts` - the same cases in real Chromium on
  `fixtures/site/overlay.html`, using the browser's real `elementFromPoint`.
