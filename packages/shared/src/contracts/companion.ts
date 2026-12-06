import { z } from "zod";
import { companionHome } from "../domain/companion.ts";
import { query } from "./helpers.ts";
export const companionContracts = {
  companionHome: query({
    name: "companion.home",
    path: "/companion/home",
    summary: "Your phone's Home: Needs you, working agents, Morning brief and Today pins",
    scope: "account",
    input: z.object({}),
    output: companionHome,
  }),
};
