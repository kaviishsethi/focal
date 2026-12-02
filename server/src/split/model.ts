import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { ResponseInput, ResponseUsage } from "openai/resources/responses/responses";
import type { z } from "zod";
import { splitConfig } from "./config.ts";

export type SplitClient = Pick<OpenAI, "responses">;

export interface ModelDeps {
  client?: SplitClient;
  model?: string;
}

let defaultClient: OpenAI | undefined;

// One strict-schema call, set up like the belief reader. Throws when the read itself failed, so callers can tell
// "nothing there" from "nothing read".
export async function readStructured(
  what: string,
  schema: z.ZodType,
  instructions: string,
  input: string | ResponseInput,
  deps: ModelDeps,
): Promise<{ output: unknown; usage: ResponseUsage | null }> {
  const client = deps.client ?? (defaultClient ??= new OpenAI());
  const response = await client.responses.create({
    model: deps.model ?? splitConfig.model,
    instructions,
    input,
    reasoning: { effort: splitConfig.reasoningEffort },
    text: { format: zodTextFormat(schema, what.replaceAll(" ", "_")) },
    max_output_tokens: splitConfig.maxOutputTokens,
    store: false,
  }, { timeout: splitConfig.timeoutMs });

  if (response.status !== "completed") {
    throw new Error(`${what} ${response.status}: ${response.incomplete_details?.reason ?? "no reason given"}`);
  }
  const refused = response.output.some((item) =>
    item.type === "message" && item.content.some((part) => part.type === "refusal"));
  if (refused) throw new Error(`${what} refused`);
  try {
    return { output: JSON.parse(response.output_text), usage: response.usage ?? null };
  } catch {
    throw new Error(`${what} returned invalid JSON`);
  }
}
