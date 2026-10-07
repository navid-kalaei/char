// The App Router runs on Next's vendored React canary, which exports
// `ViewTransition` and `addTransitionType` (components/page-transition.tsx,
// lib/hooks/nav-progress.ts). @types/react only declares them behind this
// reference; without it the imports fail typecheck while the bundle works.
/// <reference types="react/canary" />
