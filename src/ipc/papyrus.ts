import { z } from "zod";
import { commands } from "./bindings";

const records = z.array(
  z.object({
    area: z.enum(["manuscript", "outline", "entry", "material", "board", "guide", "preference"]),
    session: z.string(),
    nodes: z.array(z.unknown()),
  }),
);
export async function loadPapyrus(work: string) {
  return records.parse(JSON.parse(await commands.agentPapyrus(work, null)));
}
export async function savePapyrus(work: string, area: string, session: string, nodes: unknown[]) {
  await commands.agentPapyrus(work, JSON.stringify({ area, session, nodes }));
}
