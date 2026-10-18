// The ONE import of `sharp` in src/ (lint: no-restricted-imports). Setting the
// libvips knobs here, at module load, means every encoder runs with them.
// Design: docs/roadmap/engineering/image-storage-format-and-avatar-store-2026-10-18.md §6.4.
import sharp from "sharp";

// libvips sizes its thread pool to the CPU count; a burst of deliveries would
// saturate every core of the small app host and starve request handling.
const LIBVIPS_THREADS = 2;
// The operation cache pins decoded buffers; across thousands of distinct images
// it never hits and only grows RSS.
const LIBVIPS_CACHE = false;

sharp.concurrency(LIBVIPS_THREADS);
sharp.cache(LIBVIPS_CACHE);

export default sharp;
