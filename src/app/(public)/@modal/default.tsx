// The `modal` slot's fallback: nothing, on every hard load and on every route
// the intercepting `(.)c/[id]` doesn't match. Required by Next for a parallel
// slot — without it an unmatched slot 404s the whole (public) tree.
export default function ModalDefault() {
  return null;
}
