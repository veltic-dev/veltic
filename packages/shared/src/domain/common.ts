import { z } from "zod";

export const id = z.uuid();
export const revision = z.number().int().nonnegative();
export const timestamp = z.iso.datetime({ offset: true });
/* Free-form JSON documents (settings, workspace bodies) until their domain types them. */
export const json = z.record(z.string(), z.unknown());
