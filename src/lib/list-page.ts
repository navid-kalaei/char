/**
 * How many rows a personal list loads per "Show more" (mobile M-24): the
 * server's page size AND the client's offset step, so it lives in one place.
 * Those lists used to render EVERYTHING: a 2,000-character library was a
 * ~30 MB page. 48 fills whole rows at 2, 3, 4 and 6 columns.
 */
export const LIST_PAGE_SIZE = 48;
