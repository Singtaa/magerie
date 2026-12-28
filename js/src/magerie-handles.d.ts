// Who releases what a binding hands back (#926 A4). Every member that returns
// one of these, or passes one to its callback, says so in its JSDoc:
// `@owns <how to release>` or `@borrowed <who frees it>`
// (scripts/check-handle-ownership.mjs). Plain values at runtime. Import the
// types from ./magerie.

/** A texture id holding one reference for the caller: release it with
 *  `magerie.gpu.releaseTexture`, or hand it to a holder that does. "" (a
 *  failure) holds nothing. */
export type OwnedTexture = string

/** A texture id the caller must not release: its holder (a canvas, a video
 *  session, a live frame request) frees it. `retainTexture` keeps it past
 *  the holder's next change. */
export type BorrowedTexture = string

/** An id naming a native object the caller must close with the member its
 *  `@owns` names (a session, a reader, an export). Nothing closes it on
 *  document close or when the id is dropped. "" (a failure) names nothing. */
export type OwnedId = string

/** A native subscription: `unsubscribe()` frees it. Dropping the object keeps
 *  the callback alive. */
export interface Subscription {
  unsubscribe(): void
}
