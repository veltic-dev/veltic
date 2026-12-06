import { z } from "zod";

export const spendingLimit = z.number().positive().max(1000);
