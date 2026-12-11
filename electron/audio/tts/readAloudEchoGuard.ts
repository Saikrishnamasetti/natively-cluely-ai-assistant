import { createEchoGuard } from '../../../src/lib/readAloudEcho.mjs';

/**
 * What read-aloud is saying (src/lib/readAloudEcho.mjs). main.ts drops it from
 * meeting audio; the answer pipelines skip edits to an answer it is reading.
 * Its own module so they need not load the voice process code to ask.
 */
export const readAloudEcho = createEchoGuard();
